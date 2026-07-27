import 'package:flutter/foundation.dart';

class Config {
  /// The only service endpoint the client needs. Set with
  /// `--dart-define=ROOK_API_URL=https://api.example.com` for each build.
  static String get apiBaseUrl {
    const fromEnv = String.fromEnvironment('ROOK_API_URL');
    if (fromEnv.isNotEmpty) return fromEnv;
    return kIsWeb ? 'http://localhost:8000' : 'http://10.0.2.2:8000';
  }

  /// Registered with the backend and Zoho. Web builds can override this with
  /// their public callback URL; native clients should use a deep-link URL.
  static const String oauthReturnUri = String.fromEnvironment(
    'ROOK_OAUTH_RETURN_URI',
    defaultValue: 'rook://auth/callback',
  );
}
