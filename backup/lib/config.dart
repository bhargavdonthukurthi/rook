import 'dart:io' show Platform;

import 'package:flutter/foundation.dart';

class Config {
  /// The only service endpoint the client needs. Set with
  /// `--dart-define=ROOK_API_URL=https://api.example.com` for each build.
  static String get apiBaseUrl {
    const fromEnv = String.fromEnvironment('ROOK_API_URL');
    if (fromEnv.isNotEmpty) return fromEnv;
    return kIsWeb ? 'http://localhost:8000' : 'http://10.0.2.2:8000';
  }

  /// Firebase (firebase_core/firebase_auth/google_sign_in) only ships native
  /// support for Android, iOS, macOS, and Web — not Windows or Linux.
  static bool get firebaseAuthSupported =>
      kIsWeb || Platform.isAndroid || Platform.isIOS || Platform.isMacOS;

  /// Firebase Crashlytics natively supports Android, iOS, and macOS.
  static bool get firebaseCrashlyticsSupported =>
      !kIsWeb && (Platform.isAndroid || Platform.isIOS || Platform.isMacOS);

  /// Optional OCI Pre-Authenticated Request URL for object storage uploads.
  static String get ociParUrl {
    const fromEnv = String.fromEnvironment('ROOK_OCI_PAR_URL');
    return fromEnv;
  }
}
