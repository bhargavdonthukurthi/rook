import 'package:firebase_core/firebase_core.dart';
import 'package:flutter/material.dart';
import 'config.dart';
import 'debug_http_overrides.dart';
import 'firebase_options.dart';
import 'theme/app_theme.dart';
import 'theme/org_theme_controller.dart';
import 'services/auth_service.dart';
import 'screens/auth_gate.dart';

final auth = AuthService();

void main() async {
  WidgetsFlutterBinding.ensureInitialized();
  DebugHttpOverrides.install();
  if (Config.firebaseAuthSupported) {
    await Firebase.initializeApp(options: DefaultFirebaseOptions.currentPlatform);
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
