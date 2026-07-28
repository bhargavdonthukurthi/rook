import 'package:flutter/foundation.dart';

class Config {
  static const String tursoUrl = 'libsql://business-saas-test-bhargavdonthukurthi.aws-ap-south-1.turso.io';
  static const String tursoToken =
      'eyJhbGciOiJFZERTQSIsInR5cCI6IkpXVCJ9.eyJhIjoicnciLCJpYXQiOjE3ODUwODQ2NjMsImlkIjoiMDE5ZTkxZjUtYjUwMS03NzE5LTgzMDMtYTc3ZjliMWNkMTdkIiwia2lkIjoibUpKZjA4WkRXOEx4YU4tQzBBZl91NTNUM2hvc0FCOUtWVlFPSUJUZ3FfUSIsInJpZCI6IjYxYzc3ZjliLTE4ZTEtNGY1Zi1iYjc5LTM2OWU4NjlkODk0YyJ9.LaduKkNXOEgDidAF3yfiBcg40nTgcBFOGR0bHBVUfjL8uUk3ul11tiMZ1RPYKKD2mzJGDEBDZFna9aLV0yvhDA';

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

  /// Optional OCI Pre-Authenticated Request URL for object storage uploads.
  static String get ociParUrl {
    const fromEnv = String.fromEnvironment('ROOK_OCI_PAR_URL');
    return fromEnv;
  }
}
