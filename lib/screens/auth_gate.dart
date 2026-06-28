import 'package:flutter/material.dart';
import '../main.dart' show auth;
import '../services/session.dart';
import 'create_org_screen.dart';
import 'home_shell.dart';
import 'login_screen.dart';
import 'org_picker_screen.dart';

class AuthGate extends StatefulWidget {
  const AuthGate({super.key});
  @override
  State<AuthGate> createState() => _AuthGateState();
}

class _AuthGateState extends State<AuthGate> {
  @override
  void initState() {
    super.initState();
    auth.addListener(_onAuth);
  }
  @override
  void dispose() {
    auth.removeListener(_onAuth);
    super.dispose();
  }
  void _onAuth() => setState(() {});

  @override
  Widget build(BuildContext context) {
    if (!Session.isSignedIn) return const LoginScreen();
    if (Session.orgs.isEmpty) return const CreateOrgScreen();
    if (Session.orgId == null) return const OrgPickerScreen();
    return const HomeShell();
  }
}
