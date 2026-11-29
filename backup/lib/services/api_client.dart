import 'dart:convert';

import 'package:flutter/foundation.dart';
import 'package:http/http.dart' as http;
import 'package:shared_preferences/shared_preferences.dart';

import '../config.dart';
import 'session.dart';

class ApiException implements Exception {
  final int statusCode;
  final String message;
  final dynamic detail;
  const ApiException(this.statusCode, this.message, {this.detail});
  @override
  String toString() => message;
}

/// Small authenticated JSON/multipart client shared by all Flutter services.
class ApiClient {
  static final http.Client _http = http.Client();
  static String? _accessToken;
  static Future<bool>? _refreshFuture;
  static VoidCallback? onUnauthorized;

  static void setAccessToken(String? token) => _accessToken = token;

  static Uri _uri(String path, [Map<String, String>? query]) {
    final base = Config.apiBaseUrl.replaceFirst(RegExp(r'/+$'), '');
    return Uri.parse('$base/api/v1$path').replace(queryParameters: query);
  }

  static Map<String, String> _headers({bool json = true}) => {
        if (json) 'Content-Type': 'application/json',
        if (_accessToken != null) 'Authorization': 'Bearer $_accessToken',
      };

  static Future<bool> refreshToken() async {
    if (_refreshFuture != null) return _refreshFuture!;
    _refreshFuture = _doRefresh();
    try {
      return await _refreshFuture!;
    } finally {
      _refreshFuture = null;
    }
  }

  static Future<bool> _doRefresh() async {
    final sessionRefresh = Session.refreshToken;
    final sessionId = Session.refreshSessionId;
    if (sessionRefresh == null || sessionId == null) return false;
    try {
      final base = Config.apiBaseUrl.replaceFirst(RegExp(r'/+$'), '');
      final uri = Uri.parse('$base/api/v1/auth/refresh');
      final resp = await _http.post(
        uri,
        headers: {'Content-Type': 'application/json'},
        body: jsonEncode({
          'session_id': sessionId,
          'refresh_token': sessionRefresh,
        }),
      );
      if (resp.statusCode == 200) {
        final data = jsonDecode(resp.body) as Map<String, dynamic>;
        final tokens = data['tokens'] as Map<String, dynamic>;
        Session.accessToken = tokens['access_token'] as String?;
        Session.refreshToken = tokens['refresh_token'] as String?;
        Session.refreshSessionId = tokens['session_id'] as String?;
        setAccessToken(Session.accessToken);
        final prefs = await SharedPreferences.getInstance();
        await prefs.setString('api_access_token', Session.accessToken ?? '');
        await prefs.setString('api_refresh_token', Session.refreshToken ?? '');
        await prefs.setString('api_refresh_session_id', Session.refreshSessionId ?? '');
        return true;
      }
    } catch (_) {}
    return false;
  }

  static Future<dynamic> get(String path, {Map<String, String>? query}) async {
    var response = await _http.get(_uri(path, query), headers: _headers(json: false));
    if (response.statusCode == 401 && !path.startsWith('/auth/')) {
      if (await refreshToken()) {
        response = await _http.get(_uri(path, query), headers: _headers(json: false));
      } else {
        onUnauthorized?.call();
      }
    }
    return _decode(response);
  }

  static Future<dynamic> post(String path, {Object? body}) async {
    var response = await _http.post(_uri(path), headers: _headers(), body: body == null ? null : jsonEncode(body));
    if (response.statusCode == 401 && !path.startsWith('/auth/')) {
      if (await refreshToken()) {
        response = await _http.post(_uri(path), headers: _headers(), body: body == null ? null : jsonEncode(body));
      } else {
        onUnauthorized?.call();
      }
    }
    return _decode(response);
  }

  static Future<dynamic> put(String path, {Object? body}) async {
    var response = await _http.put(_uri(path), headers: _headers(), body: body == null ? null : jsonEncode(body));
    if (response.statusCode == 401 && !path.startsWith('/auth/')) {
      if (await refreshToken()) {
        response = await _http.put(_uri(path), headers: _headers(), body: body == null ? null : jsonEncode(body));
      } else {
        onUnauthorized?.call();
      }
    }
    return _decode(response);
  }

  static Future<dynamic> patch(String path, {Object? body}) async {
    var response = await _http.patch(_uri(path), headers: _headers(), body: body == null ? null : jsonEncode(body));
    if (response.statusCode == 401 && !path.startsWith('/auth/')) {
      if (await refreshToken()) {
        response = await _http.patch(_uri(path), headers: _headers(), body: body == null ? null : jsonEncode(body));
      } else {
        onUnauthorized?.call();
      }
    }
    return _decode(response);
  }

  static Future<void> delete(String path) async {
    var response = await _http.delete(_uri(path), headers: _headers(json: false));
    if (response.statusCode == 401 && !path.startsWith('/auth/')) {
      if (await refreshToken()) {
        response = await _http.delete(_uri(path), headers: _headers(json: false));
      } else {
        onUnauthorized?.call();
      }
    }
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
    var response = await http.Response.fromStream(await request.send());
    if (response.statusCode == 401 && !path.startsWith('/auth/')) {
      if (await refreshToken()) {
        final req2 = http.MultipartRequest('POST', _uri(path));
        req2.headers.addAll(_headers(json: false));
        req2.fields.addAll(fields);
        req2.files.add(http.MultipartFile.fromBytes('file', bytes, filename: filename));
        response = await http.Response.fromStream(await req2.send());
      } else {
        onUnauthorized?.call();
      }
    }
    return _decode(response);
  }

  static Future<Uint8List> download(String path) async {
    var response = await _http.get(_uri(path), headers: _headers(json: false));
    if (response.statusCode == 401 && !path.startsWith('/auth/')) {
      if (await refreshToken()) {
        response = await _http.get(_uri(path), headers: _headers(json: false));
      } else {
        onUnauthorized?.call();
      }
    }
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
      final decoded = jsonDecode(response.body);
      if (decoded is Map<String, dynamic>) {
        final detail = decoded['detail'] ?? decoded['message'];
        if (detail is String && detail.isNotEmpty) {
          return ApiException(response.statusCode, detail, detail: detail);
        } else if (detail != null) {
          return ApiException(response.statusCode, 'Validation error', detail: detail);
        }
      }
      return ApiException(response.statusCode, 'Request failed (${response.statusCode})');
    } catch (_) {
      return ApiException(response.statusCode, 'Request failed (${response.statusCode})');
    }
  }
}

