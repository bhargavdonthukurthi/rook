import 'dart:convert';
import 'dart:typed_data';

import 'package:archive/archive.dart';
import 'package:excel/excel.dart';
import 'package:xml/xml.dart';

Uint8List workbookBytes(void Function(Excel) configure) {
  final workbook = Excel.createExcel();
  configure(workbook);
  return Uint8List.fromList(workbook.encode()!);
}

Uint8List mergedWorkbookBytes() => workbookBytes((workbook) {
  final sheet = workbook['Sheet1'];
  for (final row in [
    ['Description', 'Detail', 'Amount'],
    ['Rectangle', '', '10'],
    ['', '', '20'],
    ['Horizontal', '', '30'],
    ['Vertical', 'Row A', '40'],
    ['', 'Row B', '50'],
  ]) {
    sheet.appendRow(row.map(TextCellValue.new).toList());
  }
  for (final range in ['A2:B3', 'A4:B4', 'A5:A6']) {
    final ends = range.split(':');
    sheet.merge(
      CellIndex.indexByString(ends[0]),
      CellIndex.indexByString(ends[1]),
    );
  }
});

Uint8List patchWorksheet(Uint8List bytes, void Function(XmlDocument) patch) {
  final archive = ZipDecoder().decodeBytes(bytes);
  final file = archive.files.firstWhere(
    (file) =>
        file.name.startsWith('xl/worksheets/') && file.name.endsWith('.xml'),
  );
  final document = XmlDocument.parse(utf8.decode(file.content as List<int>));
  patch(document);
  final content = utf8.encode(document.toXmlString());
  archive.addFile(ArchiveFile(file.name, content.length, content));
  return Uint8List.fromList(ZipEncoder().encode(archive)!);
}
