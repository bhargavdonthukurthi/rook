use std::collections::HashSet;
use std::io;

use axum::body::Bytes;
use flate2::{Compress, Compression, Crc, FlushCompress, Status};
use tokio::sync::mpsc;

const CHUNK_FLUSH_THRESHOLD: usize = 32 * 1024;
const DEFLATE_SCRATCH_BYTES: usize = 32 * 1024;
const DOS_VALID_DATE: u16 = 0x5421; // 2022-01-01
const FLAG_DATA_DESCRIPTOR_UTF8: u16 = 0x0008 | 0x0800;
const METHOD_DEFLATE: u16 = 8;

struct CentralRecord {
    name_bytes: Vec<u8>,
    crc: u32,
    compressed_size: u32,
    uncompressed_size: u32,
    local_header_offset: u64,
}

/// Sanitize a path inside a ZIP archive (reject traversal, normalize slashes).
pub fn sanitize_zip_path(raw: &str) -> String {
    let mut parts: Vec<String> = Vec::new();
    for seg in raw.replace('\\', "/").split('/') {
        let trimmed = seg.trim();
        if trimmed.is_empty() || trimmed == "." || trimmed == ".." {
            continue;
        }
        let cleaned: String = trimmed
            .chars()
            .map(|c| {
                if c.is_control() || matches!(c, '<' | '>' | ':' | '"' | '|' | '?' | '*') {
                    '_'
                } else {
                    c
                }
            })
            .collect();
        if !cleaned.is_empty() {
            parts.push(cleaned);
        }
    }
    if parts.is_empty() {
        "file".to_string()
    } else {
        parts.join("/")
    }
}

/// Streaming PKZIP writer backed by `tokio::sync::mpsc` and `flate2`.
/// Writes deflate streams using Data Descriptors so file sizes and CRCs do not
/// need to be buffered in memory ahead of streaming to HTTP clients.
pub struct StreamingZipWriter {
    tx: mpsc::Sender<Result<Bytes, io::Error>>,
    pending_buf: Vec<u8>,
    offset: u64,
    records: Vec<CentralRecord>,
    used_paths: HashSet<String>,
}

pub struct ZipEntryDeflater {
    name_bytes: Vec<u8>,
    local_header_offset: u64,
    crc: Crc,
    compress: Compress,
}

impl StreamingZipWriter {
    pub fn new(tx: mpsc::Sender<Result<Bytes, io::Error>>) -> Self {
        Self {
            tx,
            pending_buf: Vec::with_capacity(CHUNK_FLUSH_THRESHOLD),
            offset: 0,
            records: Vec::new(),
            used_paths: HashSet::new(),
        }
    }

    fn unique_path(&mut self, raw: &str) -> String {
        let base = sanitize_zip_path(raw);
        if self.used_paths.insert(base.clone()) {
            return base;
        }
        let (stem, ext) = match base.rsplit_once('.') {
            Some((s, e)) if !s.ends_with('/') && !e.contains('/') => (s, Some(e)),
            _ => (base.as_str(), None),
        };
        let mut idx = 2_u32;
        loop {
            let candidate = match ext {
                Some(e) => format!("{}_{}.{}", stem, idx, e),
                None => format!("{}_{}", stem, idx),
            };
            if self.used_paths.insert(candidate.clone()) {
                return candidate;
            }
            idx += 1;
        }
    }

    async fn write_raw(&mut self, data: &[u8]) -> Result<(), io::Error> {
        self.pending_buf.extend_from_slice(data);
        self.offset += data.len() as u64;
        if self.pending_buf.len() >= CHUNK_FLUSH_THRESHOLD {
            self.flush().await?;
        }
        Ok(())
    }

    async fn flush(&mut self) -> Result<(), io::Error> {
        if self.pending_buf.is_empty() {
            return Ok(());
        }
        let chunk = std::mem::replace(
            &mut self.pending_buf,
            Vec::with_capacity(CHUNK_FLUSH_THRESHOLD),
        );
        self.tx
            .send(Ok(Bytes::from(chunk)))
            .await
            .map_err(|_| io::Error::new(io::ErrorKind::BrokenPipe, "ZIP stream receiver dropped"))
    }

    pub async fn begin_entry(&mut self, raw_path: &str) -> Result<ZipEntryDeflater, io::Error> {
        let path = self.unique_path(raw_path);
        let mut name_bytes = path.into_bytes();
        if name_bytes.len() > u16::MAX as usize {
            name_bytes.truncate(u16::MAX as usize);
        }
        let local_header_offset = self.offset;

        let mut header = Vec::with_capacity(30 + name_bytes.len());
        header.extend_from_slice(&0x0403_4b50_u32.to_le_bytes());
        header.extend_from_slice(&20_u16.to_le_bytes()); // version needed: 2.0
        header.extend_from_slice(&FLAG_DATA_DESCRIPTOR_UTF8.to_le_bytes());
        header.extend_from_slice(&METHOD_DEFLATE.to_le_bytes());
        header.extend_from_slice(&0_u16.to_le_bytes()); // mod time
        header.extend_from_slice(&DOS_VALID_DATE.to_le_bytes()); // mod date
        header.extend_from_slice(&0_u32.to_le_bytes()); // crc-32 (in data descriptor)
        header.extend_from_slice(&0_u32.to_le_bytes()); // compressed size
        header.extend_from_slice(&0_u32.to_le_bytes()); // uncompressed size
        header.extend_from_slice(&(name_bytes.len() as u16).to_le_bytes());
        header.extend_from_slice(&0_u16.to_le_bytes()); // extra len
        header.extend_from_slice(&name_bytes);
        self.write_raw(&header).await?;

        Ok(ZipEntryDeflater {
            name_bytes,
            local_header_offset,
            crc: Crc::new(),
            compress: Compress::new(Compression::default(), false),
        })
    }

    pub async fn write_bytes_entry(
        &mut self,
        raw_path: &str,
        data: &[u8],
    ) -> Result<(), io::Error> {
        let mut entry = self.begin_entry(raw_path).await?;
        if !data.is_empty() {
            entry.write_chunk(self, data).await?;
        }
        entry.finish(self).await
    }

    pub async fn finish(mut self) -> Result<(), io::Error> {
        let cd_offset = u32::try_from(self.offset).unwrap_or(u32::MAX);
        let records = std::mem::take(&mut self.records);

        for rec in &records {
            let mut cd = Vec::with_capacity(46 + rec.name_bytes.len());
            cd.extend_from_slice(&0x0201_4b50_u32.to_le_bytes());
            cd.extend_from_slice(&((3_u16 << 8) | 20_u16).to_le_bytes()); // Unix 2.0
            cd.extend_from_slice(&20_u16.to_le_bytes()); // version needed
            cd.extend_from_slice(&FLAG_DATA_DESCRIPTOR_UTF8.to_le_bytes());
            cd.extend_from_slice(&METHOD_DEFLATE.to_le_bytes());
            cd.extend_from_slice(&0_u16.to_le_bytes());
            cd.extend_from_slice(&DOS_VALID_DATE.to_le_bytes());
            cd.extend_from_slice(&rec.crc.to_le_bytes());
            cd.extend_from_slice(&rec.compressed_size.to_le_bytes());
            cd.extend_from_slice(&rec.uncompressed_size.to_le_bytes());
            cd.extend_from_slice(&(rec.name_bytes.len() as u16).to_le_bytes());
            cd.extend_from_slice(&0_u16.to_le_bytes()); // extra len
            cd.extend_from_slice(&0_u16.to_le_bytes()); // comment len
            cd.extend_from_slice(&0_u16.to_le_bytes()); // disk start
            cd.extend_from_slice(&0_u16.to_le_bytes()); // internal attrs
            cd.extend_from_slice(&(0o10_0644_u32 << 16).to_le_bytes()); // external attrs
            cd.extend_from_slice(
                &u32::try_from(rec.local_header_offset)
                    .unwrap_or(u32::MAX)
                    .to_le_bytes(),
            );
            cd.extend_from_slice(&rec.name_bytes);
            self.write_raw(&cd).await?;
        }

        let cd_size = u32::try_from(self.offset.saturating_sub(u64::from(cd_offset)))
            .unwrap_or(u32::MAX);
        let count = u16::try_from(records.len()).unwrap_or(u16::MAX);

        let mut eocd = Vec::with_capacity(22);
        eocd.extend_from_slice(&0x0605_4b50_u32.to_le_bytes());
        eocd.extend_from_slice(&0_u16.to_le_bytes()); // disk num
        eocd.extend_from_slice(&0_u16.to_le_bytes()); // cd disk
        eocd.extend_from_slice(&count.to_le_bytes());
        eocd.extend_from_slice(&count.to_le_bytes());
        eocd.extend_from_slice(&cd_size.to_le_bytes());
        eocd.extend_from_slice(&cd_offset.to_le_bytes());
        eocd.extend_from_slice(&0_u16.to_le_bytes()); // comment len
        self.write_raw(&eocd).await?;
        self.flush().await
    }
}

impl ZipEntryDeflater {
    pub async fn write_chunk(
        &mut self,
        writer: &mut StreamingZipWriter,
        chunk: &[u8],
    ) -> Result<(), io::Error> {
        if chunk.is_empty() {
            return Ok(());
        }
        self.crc.update(chunk);

        let mut pos = 0;
        let mut out = [0_u8; DEFLATE_SCRATCH_BYTES];
        while pos < chunk.len() {
            let before_in = self.compress.total_in();
            let before_out = self.compress.total_out();
            let status = self
                .compress
                .compress(&chunk[pos..], &mut out, FlushCompress::None)
                .map_err(|e| io::Error::other(e.to_string()))?;
            let consumed = (self.compress.total_in() - before_in) as usize;
            let produced = (self.compress.total_out() - before_out) as usize;

            if produced > 0 {
                writer.write_raw(&out[..produced]).await?;
            }
            pos += consumed;
            if consumed == 0 && produced == 0 && status != Status::Ok {
                break;
            }
        }
        Ok(())
    }

    pub async fn finish(
        mut self,
        writer: &mut StreamingZipWriter,
    ) -> Result<(), io::Error> {
        let mut out = [0_u8; DEFLATE_SCRATCH_BYTES];
        loop {
            let before_out = self.compress.total_out();
            let status = self
                .compress
                .compress(&[], &mut out, FlushCompress::Finish)
                .map_err(|e| io::Error::other(e.to_string()))?;
            let produced = (self.compress.total_out() - before_out) as usize;
            if produced > 0 {
                writer.write_raw(&out[..produced]).await?;
            }
            if status == Status::StreamEnd || (produced == 0 && status != Status::Ok) {
                break;
            }
        }

        let crc = self.crc.sum();
        let compressed_size = u32::try_from(self.compress.total_out()).unwrap_or(u32::MAX);
        let uncompressed_size = u32::try_from(self.compress.total_in()).unwrap_or(u32::MAX);

        let mut dd = [0_u8; 16];
        dd[0..4].copy_from_slice(&0x0807_4b50_u32.to_le_bytes());
        dd[4..8].copy_from_slice(&crc.to_le_bytes());
        dd[8..12].copy_from_slice(&compressed_size.to_le_bytes());
        dd[12..16].copy_from_slice(&uncompressed_size.to_le_bytes());
        writer.write_raw(&dd).await?;

        writer.records.push(CentralRecord {
            name_bytes: self.name_bytes,
            crc,
            compressed_size,
            uncompressed_size,
            local_header_offset: self.local_header_offset,
        });
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use flate2::read::DeflateDecoder;
    use std::io::Read;

    fn read_u16(buf: &[u8], off: usize) -> u16 {
        u16::from_le_bytes([buf[off], buf[off + 1]])
    }

    fn read_u32(buf: &[u8], off: usize) -> u32 {
        u32::from_le_bytes([buf[off], buf[off + 1], buf[off + 2], buf[off + 3]])
    }

    #[tokio::test]
    async fn streaming_zip_roundtrips_deflated_entries() {
        let (tx, mut rx) = mpsc::channel(8);
        let handle = tokio::spawn(async move {
            let mut zip = StreamingZipWriter::new(tx);
            zip.write_bytes_entry("csv/clients.csv", b"id,name\r\n1,Acme\r\n")
                .await
                .unwrap();
            let mut streamed = zip.begin_entry("../files/doc.txt").await.unwrap();
            streamed.write_chunk(&mut zip, b"hello ").await.unwrap();
            streamed.write_chunk(&mut zip, b"world!").await.unwrap();
            streamed.finish(&mut zip).await.unwrap();
            zip.finish().await.unwrap();
        });

        let mut archive = Vec::new();
        while let Some(chunk) = rx.recv().await {
            archive.extend_from_slice(&chunk.unwrap());
        }
        handle.await.unwrap();

        // Parse central directory from EOCD at tail of archive
        let eocd_off = archive.len() - 22;
        assert_eq!(read_u32(&archive, eocd_off), 0x0605_4b50);
        assert_eq!(read_u16(&archive, eocd_off + 10), 2);
        let cd_offset = read_u32(&archive, eocd_off + 16) as usize;

        let mut cur = cd_offset;
        let mut outputs = Vec::new();
        for _ in 0..2 {
            assert_eq!(read_u32(&archive, cur), 0x0201_4b50);
            let crc = read_u32(&archive, cur + 16);
            let comp_size = read_u32(&archive, cur + 20) as usize;
            let name_len = read_u16(&archive, cur + 28) as usize;
            let local_off = read_u32(&archive, cur + 42) as usize;
            let name = std::str::from_utf8(&archive[cur + 46..cur + 46 + name_len])
                .unwrap()
                .to_string();
            cur += 46 + name_len;

            assert_eq!(read_u32(&archive, local_off), 0x0403_4b50);
            let l_name_len = read_u16(&archive, local_off + 26) as usize;
            let data_start = local_off + 30 + l_name_len;
            let compressed = &archive[data_start..data_start + comp_size];

            let mut decoder = DeflateDecoder::new(compressed);
            let mut plain = Vec::new();
            decoder.read_to_end(&mut plain).unwrap();

            let mut check_crc = Crc::new();
            check_crc.update(&plain);
            assert_eq!(check_crc.sum(), crc);

            outputs.push((name, plain));
        }

        assert_eq!(outputs[0].0, "csv/clients.csv");
        assert_eq!(outputs[0].1, b"id,name\r\n1,Acme\r\n");
        assert_eq!(outputs[1].0, "files/doc.txt");
        assert_eq!(outputs[1].1, b"hello world!");
    }
}
