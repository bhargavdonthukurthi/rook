import 'dart:async';

import 'package:flutter/foundation.dart';
import 'package:http/http.dart' as http;

import '../services/api_client.dart';

enum ErrorContext {
  general,
  auth,
}

/// Centralized utility to sanitize, categorize, and humanize error messages.
///
/// Guarantees that internal technical artifacts (such as backend URIs, IP addresses,
/// internal ports, stack traces, and runtime exception type names) are NEVER displayed
/// in the user interface, while preserving full diagnostic telemetry in developer logs.
class ErrorSanitizer {
  ErrorSanitizer._();

  static const String _defaultNetworkError =
      'Unable to connect to the server. Please check your network connection or try again later.';
  static const String _defaultTimeoutError =
      'The request timed out. Please try again.';
  static const String _defaultServerError =
      'Our service is temporarily experiencing an issue. Please try again shortly.';
  static const String _defaultAuthError =
      'Invalid email or password. Please check your credentials and try again.';
  static const String _defaultSessionExpired =
      'Your session has expired. Please sign in again.';
  static const String _defaultPermissionError =
      'You do not have permission to perform this action.';
  static const String _defaultNotFoundError =
      'The requested resource was not found.';
  static const String _defaultGenericError =
      'An unexpected error occurred. Please try again.';

  static final RegExp _uriRegex =
      RegExp(r'https?://[^\s)\]]+', caseSensitive: false);
  static final RegExp _ipRegex =
      RegExp(r'\b\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}(:\d+)?\b');
  static final RegExp _techPrefixRegex = RegExp(
    r'^(ClientException:\s*|SocketException:\s*|Exception:\s*|HttpException:\s*|FormatException:\s*)+',
    caseSensitive: false,
  );

  /// Logs detailed technical diagnostic info in [kDebugMode] only.
  static void log(dynamic error, [StackTrace? stack, String? context]) {
    if (kDebugMode) {
      final tag = context != null ? '[$context] ' : '';
      debugPrint('[ErrorSanitizer] $tag$error');
      if (stack != null) {
        debugPrint(stack.toString());
      }
    }
  }

  /// Formats any caught error into a safe, human-readable user message.
  static String format(dynamic error, {ErrorContext context = ErrorContext.general}) {
    if (error == null) return _defaultGenericError;

    // 1. Timeout detection
    if (error is TimeoutException) {
      return _defaultTimeoutError;
    }

    // 2. Transport / Network failure detection
    if (_isNetworkError(error)) {
      return _defaultNetworkError;
    }

    // 3. API exception classification by HTTP status code
    if (error is ApiException) {
      return _formatApiException(error, context);
    }

    // 4. String or other error fallback with strict redaction
    final rawMessage = error.toString().trim();
    if (_isNetworkErrorString(rawMessage)) {
      return _defaultNetworkError;
    }

    return _redactTechnicalArtifacts(rawMessage);
  }

  static bool _isNetworkError(dynamic error) {
    if (error is http.ClientException) return true;
    final errStr = error.toString().toLowerCase();
    return _isNetworkErrorString(errStr);
  }

  static bool _isNetworkErrorString(String str) {
    final lower = str.toLowerCase();
    return lower.contains('failed to fetch') ||
        lower.contains('clientexception') ||
        lower.contains('socketexception') ||
        lower.contains('connection refused') ||
        lower.contains('networkerror') ||
        lower.contains('network request failed') ||
        lower.contains('xmlhttprequest error') ||
        lower.contains('failed host lookup') ||
        lower.contains('connection closed') ||
        lower.contains('connection reset') ||
        lower.contains('handshakeexception') ||
        lower.contains('errno = 111') ||
        lower.contains('os error:');
  }

  static String _formatApiException(ApiException error, ErrorContext context) {
    final status = error.statusCode;

    switch (status) {
      case 400:
        if (error.message.isNotEmpty && !_looksLikeTechnicalDump(error.message)) {
          return _redactTechnicalArtifacts(error.message);
        }
        return 'Invalid request. Please check the entered data.';

      case 401:
        if (context == ErrorContext.auth) {
          return _defaultAuthError;
        }
        return _defaultSessionExpired;

      case 403:
        return _defaultPermissionError;

      case 404:
        return _defaultNotFoundError;

      case 409:
        if (error.message.isNotEmpty && !_looksLikeTechnicalDump(error.message)) {
          return _redactTechnicalArtifacts(error.message);
        }
        return 'A record with this information already exists.';

      case 422:
        return _formatValidationDetail(error.detail) ??
            'Invalid input. Please check the entered information.';

      case 429:
        return 'Too many requests. Please wait a moment and try again.';

      default:
        if (status >= 500) {
          return _defaultServerError;
        }
        if (error.message.isNotEmpty && !_looksLikeTechnicalDump(error.message)) {
          return _redactTechnicalArtifacts(error.message);
        }
        return _defaultGenericError;
    }
  }

  /// Parses FastAPI / Pydantic validation structures into clean sentences.
  static String? _formatValidationDetail(dynamic detail) {
    if (detail == null) return null;

    if (detail is String) {
      if (!_looksLikeTechnicalDump(detail)) {
        return _redactTechnicalArtifacts(detail);
      }
      return null;
    }

    if (detail is List && detail.isNotEmpty) {
      final first = detail.first;
      if (first is Map) {
        final msg = first['msg']?.toString();
        final loc = first['loc'] is List ? (first['loc'] as List).last?.toString() : null;
        if (msg != null && msg.isNotEmpty) {
          final capitalizedMsg = msg[0].toUpperCase() + msg.substring(1);
          if (loc != null && loc.isNotEmpty && loc != 'body') {
            return '$loc: $capitalizedMsg';
          }
          return capitalizedMsg;
        }
      }
    }

    return null;
  }

  static bool _looksLikeTechnicalDump(String str) {
    return _isNetworkErrorString(str) ||
        str.contains('http://') ||
        str.contains('https://') ||
        str.contains('Traceback (most recent call last)') ||
        str.contains('OperationalError') ||
        str.contains('IntegrityError') ||
        str.contains('Internal Server Error') ||
        str.contains('sqlite3') ||
        str.contains('SyntaxError');
  }

  /// Scrubs URLs, IP addresses, ports, and internal exception headers.
  static String _redactTechnicalArtifacts(String message) {
    if (_looksLikeTechnicalDump(message)) {
      return _defaultGenericError;
    }

    var cleaned = message
        .replaceAll(_uriRegex, '')
        .replaceAll(_ipRegex, '')
        .replaceAll(_techPrefixRegex, '')
        .trim();

    // Clean up dangling punctuation from stripping URIs, e.g. "Failed to fetch, uri="
    cleaned = cleaned.replaceAll(RegExp(r',\s*uri=\s*$'), '').trim();
    cleaned = cleaned.replaceAll(RegExp(r'uri=\s*$'), '').trim();

    if (cleaned.isEmpty) {
      return _defaultGenericError;
    }

    // Capitalize first character
    return cleaned[0].toUpperCase() + cleaned.substring(1);
  }
}
