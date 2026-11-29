import 'dart:ui';

import 'package:firebase_core/firebase_core.dart';
import 'package:firebase_crashlytics/firebase_crashlytics.dart';
import 'package:flutter/foundation.dart';
import 'package:flutter/material.dart';
import 'config.dart';
import 'debug_http_overrides.dart';
import 'firebase_options.dart';
import 'theme/app_theme.dart';
import 'theme/org_theme_controller.dart';
import 'services/auth_service.dart';
import 'screens/auth_gate.dart';

final auth = AuthService();

/// Helper function to manually verify Crashlytics crash reporting in debug mode.
void testCrash() {
  if (Config.firebaseCrashlyticsSupported) {
    debugPrint('[Crashlytics] Triggering test crash...');
    FirebaseCrashlytics.instance.crash();
  } else {
    debugPrint('[Crashlytics] Test crash invoked, but Crashlytics is not supported on this platform.');
  }
}

void main() async {
  WidgetsFlutterBinding.ensureInitialized();
  DebugHttpOverrides.install();
  if (Config.firebaseAuthSupported) {
    await Firebase.initializeApp(options: DefaultFirebaseOptions.currentPlatform);
  }

  if (Config.firebaseCrashlyticsSupported) {
    try {
      if (kDebugMode) {
        await FirebaseCrashlytics.instance.setCrashlyticsCollectionEnabled(true);
      }
      // Pass all uncaught "fatal" errors from the framework to Crashlytics
      FlutterError.onError = FirebaseCrashlytics.instance.recordFlutterFatalError;

      // Pass all uncaught asynchronous errors that aren't handled by Flutter to Crashlytics
      PlatformDispatcher.instance.onError = (error, stack) {
        FirebaseCrashlytics.instance.recordError(error, stack, fatal: true);
        return true;
      };
    } catch (e) {
      debugPrint('[Crashlytics] Failed to initialize error hooks: $e');
    }
  }

  await auth.init();
  runApp(const BusinessSuiteApp());
}

class BusinessSuiteApp extends StatefulWidget {
  const BusinessSuiteApp({super.key});

  @override
  State<BusinessSuiteApp> createState() => _BusinessSuiteAppState();
}

class _BusinessSuiteAppState extends State<BusinessSuiteApp> {
  @override
  void initState() {
    super.initState();
    themeNotifier.addListener(_rebuild);
    orgThemeController.addListener(_rebuild);
  }

  @override
  void dispose() {
    themeNotifier.removeListener(_rebuild);
    orgThemeController.removeListener(_rebuild);
    super.dispose();
  }

  void _rebuild() => setState(() {});

  @override
  Widget build(BuildContext context) {
    return MaterialApp(
      title: 'SoloHQ',
      debugShowCheckedModeBanner: false,
      theme: AppTheme.light,
      darkTheme: AppTheme.dark,
      themeMode: themeNotifier.isDark ? ThemeMode.dark : ThemeMode.light,
      home: const AuthGate(),
    );
  }
}
