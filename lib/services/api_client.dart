import 'dart:convert';
import 'dart:typed_data';

import 'package:http/http.dart' as http;

import '../config.dart';

class ApiException implements Exception {
  final int statusCode;
  final String message;
  const ApiException(this.statusCode, this.message);
  @override
  String toString() => message;
}

/// Small authenticated JSON/multipart client shared by all Flutter services.
class ApiClient {
  static final http.Client _http = http.Client();
  static String? _accessToken;

  static void setAccessToken(String? token) => _accessToken = token;

  static Uri _uri(String path, [Map<String, String>? query]) {
    final base = Config.apiBaseUrl.replaceFirst(RegExp(r'/+$'), '');
    return Uri.parse('$base/api/v1$path').replace(queryParameters: query);
  }

  static Map<String, String> _headers({bool json = true}) => {
        if (json) 'Content-Type': 'application/json',
        if (_accessToken != null) 'Authorization': 'Bearer $_accessToken',
      };

  static Future<dynamic> get(String path, {Map<String, String>? query}) async {
    final response = await _http.get(_uri(path, query), headers: _headers(json: false));
    return _decode(response);
  }

  static Future<dynamic> post(String path, {Object? body}) async {
    final response = await _http.post(_uri(path), headers: _headers(), body: body == null ? null : jsonEncode(body));
    return _decode(response);
  }

  static Future<dynamic> put(String path, {Object? body}) async {
    final response = await _http.put(_uri(path), headers: _headers(), body: body == null ? null : jsonEncode(body));
    return _decode(response);
  }

  static Future<dynamic> patch(String path, {Object? body}) async {
    final response = await _http.patch(_uri(path), headers: _headers(), body: body == null ? null : jsonEncode(body));
    return _decode(response);
  }

  static Future<void> delete(String path) async {
    final response = await _http.delete(_uri(path), headers: _headers(json: false));
    _decode(response);
  }

  static Future<dynamic> upload(
    String path, {
    required Uint8List bytes,
    required String filename,
    required String contentType,
    Map<String, String> fields = const {},
  }) async {
    final request = http.MultipartRequest('POST', _uri(path));
    request.headers.addAll(_headers(json: false));
    request.fields.addAll(fields);
    request.files.add(http.MultipartFile.fromBytes('file', bytes, filename: filename));
    final response = await http.Response.fromStream(await request.send());
    return _decode(response);
  }

  static Future<Uint8List> download(String path) async {
    final response = await _http.get(_uri(path), headers: _headers(json: false));
    if (response.statusCode < 200 || response.statusCode >= 300) {
      throw _error(response);
    }
    return response.bodyBytes;
  }

  static dynamic _decode(http.Response response) {
    if (response.statusCode < 200 || response.statusCode >= 300) {
      throw _error(response);
    }
    if (response.body.isEmpty) return null;
    return jsonDecode(response.body);
  }

  static ApiException _error(http.Response response) {
    try {
      final body = jsonDecode(response.body) as Map<String, dynamic>;
      return ApiException(response.statusCode, (body['detail'] ?? 'Request failed').toString());
    } catch (_) {
      return ApiException(response.statusCode, 'Request failed (${response.statusCode})');
    }
  }
}
