import 'dart:io';

import 'package:flutter/foundation.dart';

/// Debug-only: accepts nikithtechservice.com's self-signed certificate so
/// the app can be tested against prod before a real one is provisioned
/// there. `scripts/generate-certs.sh` generates that self-signed cert as an
/// explicit "for local development" fallback used when deploying if no real
/// certificate exists yet at the path nginx expects -- prod is currently
/// running on it for that reason, not because of anything client-side.
///
/// Call [install] once, early in `main()`. `kDebugMode` is a compile-time
/// constant, so the override is dead code in a release build, not just a
/// runtime no-op -- this can never relax certificate checking for a real
/// user. It also only trusts this one known host, not arbitrary servers.
class DebugHttpOverrides extends HttpOverrides {
  static void install() {
    if (kDebugMode) {
      HttpOverrides.global = DebugHttpOverrides();
    }
  }

  @override
  HttpClient createHttpClient(SecurityContext? context) {
    return super.createHttpClient(context)
      ..badCertificateCallback = (cert, host, port) => host == 'nikithtechservice.com';
  }
}
