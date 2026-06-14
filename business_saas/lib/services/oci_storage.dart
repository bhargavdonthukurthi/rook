import 'dart:typed_data';
import 'package:http/http.dart' as http;
import '../config.dart';

class OciStorage {
  static Uri _uri(String key) =>
      Uri.parse('${Config.ociParUrl}${Uri.encodeComponent(key)}');

  static Future<String> upload({
    required String key,
    required Uint8List bytes,
    String contentType = 'application/pdf',
  }) async {
    final resp = await http.put(
      _uri(key),
      headers: {'Content-Type': contentType},
      body: bytes,
    );
    if (resp.statusCode != 200 && resp.statusCode != 201) {
      throw Exception(
          'OCI upload failed (${resp.statusCode}): ${resp.body}');
    }
    return key;
  }

  /// Returns the public download URL for [key] (via PAR).
  static String downloadUrl(String key) =>
      '${Config.ociParUrl}${Uri.encodeComponent(key)}';

  /// Download raw bytes for [key].
  static Future<Uint8List> download(String key) async {
    final resp = await http.get(_uri(key));
    if (resp.statusCode != 200) {
      throw Exception(
          'OCI download failed (${resp.statusCode}): ${resp.body}');
    }
    return resp.bodyBytes;
  }

  /// Delete [key] from the bucket.
  static Future<void> delete(String key) async {
    final resp = await http.delete(_uri(key));
    // 404 is fine — object may already be gone
    if (resp.statusCode != 200 &&
        resp.statusCode != 204 &&
        resp.statusCode != 404) {
      throw Exception(
          'OCI delete failed (${resp.statusCode}): ${resp.body}');
    }
  }

  /// Builds a deterministic object key for a document PDF.
  static String keyFor({
    required int orgId,
    required String kind,
    required String reference,
  }) {
    final safe = reference.replaceAll(RegExp(r'[^a-zA-Z0-9_\-]'), '_');
    return '$orgId/$kind/$safe.pdf';
  }
}
