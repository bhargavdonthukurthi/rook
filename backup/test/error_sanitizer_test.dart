import 'dart:async';

import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:business_saas/services/api_client.dart';
import 'package:business_saas/utils/error_sanitizer.dart';

void main() {
  group('ErrorSanitizer Tests', () {
    test('sanitizes http.ClientException with uri (like in the screenshot)', () {
      final error = http.ClientException(
        'Failed to fetch',
        Uri.parse('http://localhost:8000/api/v1/auth/login'),
      );

      final result = ErrorSanitizer.format(error, context: ErrorContext.auth);

      expect(result, 'Unable to connect to the server. Please check your network connection or try again later.');
      expect(result.contains('8000'), isFalse);
      expect(result.contains('localhost'), isFalse);
      expect(result.contains('api/v1'), isFalse);
      expect(result.contains('ClientException'), isFalse);
    });

    test('sanitizes raw string network error leaking host and uri', () {
      const rawString =
          'Sign-in failed: ClientException: Failed to fetch, uri=http://localhost:8000/api/v1/auth/login';

      final result = ErrorSanitizer.format(rawString, context: ErrorContext.auth);

      expect(result, 'Unable to connect to the server. Please check your network connection or try again later.');
      expect(result.contains('http'), isFalse);
      expect(result.contains('uri='), isFalse);
    });

    test('sanitizes SocketException connection refused string', () {
      const socketError =
          'SocketException: Connection refused (OS Error: Connection refused, errno = 111), address = localhost, port = 8000';

      final result = ErrorSanitizer.format(socketError);

      expect(result, 'Unable to connect to the server. Please check your network connection or try again later.');
      expect(result.contains('errno'), isFalse);
      expect(result.contains('8000'), isFalse);
    });

    test('sanitizes TimeoutException', () {
      final timeout = TimeoutException('Operation timed out');
      final result = ErrorSanitizer.format(timeout);

      expect(result, 'The request timed out. Please try again.');
    });

    test('formats 401 Unauthorized differently in auth vs general context', () {
      const api401 = ApiException(401, 'Unauthorized');

      final authResult = ErrorSanitizer.format(api401, context: ErrorContext.auth);
      expect(authResult, 'Invalid email or password. Please check your credentials and try again.');

      final generalResult = ErrorSanitizer.format(api401, context: ErrorContext.general);
      expect(generalResult, 'Your session has expired. Please sign in again.');
    });

    test('formats 403 Forbidden with clean permission message', () {
      const api403 = ApiException(403, 'Forbidden');
      final result = ErrorSanitizer.format(api403);

      expect(result, 'You do not have permission to perform this action.');
    });

    test('formats 404 Not Found', () {
      const api404 = ApiException(404, 'Item not found');
      final result = ErrorSanitizer.format(api404);

      expect(result, 'The requested resource was not found.');
    });

    test('formats 422 Unprocessable Entity with Pydantic validation list', () {
      const api422 = ApiException(
        422,
        'Validation error',
        detail: [
          {
            'loc': ['body', 'email'],
            'msg': 'value is not a valid email address',
            'type': 'value_error',
          }
        ],
      );

      final result = ErrorSanitizer.format(api422);
      expect(result, 'email: Value is not a valid email address');
    });

    test('formats 500 Internal Server Error without leaking SQL / traceback', () {
      const api500 = ApiException(
        500,
        'Internal Server Error',
        detail: 'sqlite3.OperationalError: no such table: users at line 42',
      );

      final result = ErrorSanitizer.format(api500);

      expect(result, 'Our service is temporarily experiencing an issue. Please try again shortly.');
      expect(result.contains('sqlite3'), isFalse);
      expect(result.contains('OperationalError'), isFalse);
    });

    test('strips embedded URLs from any generic exception message', () {
      const errorMsg = 'Failed to sync with http://internal-service.local:9090/v2/sync';
      final result = ErrorSanitizer.format(errorMsg);

      expect(result.contains('http'), isFalse);
      expect(result.contains('9090'), isFalse);
      expect(result.contains('internal-service'), isFalse);
    });

    test('preserves clean user-facing success or info messages', () {
      const msg = 'Changes saved successfully';
      final result = ErrorSanitizer.format(msg);

      expect(result, 'Changes saved successfully');
    });
  });
}
