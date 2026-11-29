import 'package:flutter_test/flutter_test.dart';
import 'package:business_saas/config.dart';
import 'package:business_saas/firebase_options.dart';
import 'package:business_saas/main.dart';

void main() {
  group('Crashlytics & Platform Observability Tests', () {
    test('Config.firebaseCrashlyticsSupported evaluates cleanly', () {
      // In local Linux test runner, it should be false (Android, iOS, macOS only)
      expect(Config.firebaseCrashlyticsSupported, isFalse);
    });

    test('DefaultFirebaseOptions has valid web, android, and ios configs', () {
      expect(DefaultFirebaseOptions.web.appId, isNotEmpty);
      expect(DefaultFirebaseOptions.android.appId, isNotEmpty);
      expect(DefaultFirebaseOptions.ios.appId, isNotEmpty);
      expect(DefaultFirebaseOptions.android.projectId, 'rook-51d26');
    });

    test('testCrash() handles non-crashlytics platforms safely without throwing', () {
      expect(() => testCrash(), returnsNormally);
    });
  });
}
