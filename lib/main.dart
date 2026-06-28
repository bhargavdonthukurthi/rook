import 'package:flutter/material.dart';
import 'theme/app_theme.dart';
import 'services/auth_service.dart';
import 'services/database.dart';
import 'screens/auth_gate.dart';

final auth = AuthService();

void main() async {
  WidgetsFlutterBinding.ensureInitialized();
  try {
    await Database.migrate();
  } catch (e) {
    // ignore: avoid_print
    print('Migration failed: $e');
  }
  await auth.init();
  runApp(const BusinessSuiteApp());
}

class BusinessSuiteApp extends StatelessWidget {
  const BusinessSuiteApp({super.key});
  @override
  Widget build(BuildContext context) {
    return MaterialApp(
      title: 'SoloHQ',
      debugShowCheckedModeBanner: false,
      theme: AppTheme.light,
      home: const AuthGate(),
    );
  }
}
