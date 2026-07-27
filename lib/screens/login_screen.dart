import 'package:flutter/material.dart';
import 'package:url_launcher/url_launcher.dart';

import '../config.dart';
import '../main.dart' show auth;
import '../theme/app_theme.dart';
import '../widgets/common.dart' show showSnack;

class LoginScreen extends StatefulWidget {
  const LoginScreen({super.key});
  @override
  State<LoginScreen> createState() => _LoginScreenState();
}

class _LoginScreenState extends State<LoginScreen> {
  final _formKey = GlobalKey<FormState>();
  final _userCtrl = TextEditingController();
  final _passCtrl = TextEditingController();
  bool _busy = false;
  bool _obscure = true;
  String? _error;

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addPostFrameCallback((_) => _consumeOAuthCode());
  }

  @override
  void dispose() {
    _userCtrl.dispose();
    _passCtrl.dispose();
    super.dispose();
  }

  Future<void> _consumeOAuthCode() async {
    final code = Uri.base.queryParameters['code'];
    if (code == null || code.isEmpty) return;
    setState(() { _busy = true; _error = null; });
    final error = await auth.signInWithZohoCode(code);
    if (mounted) setState(() { _busy = false; _error = error; });
  }

  Future<void> _signIn() async {
    if (!_formKey.currentState!.validate()) return;
    setState(() { _busy = true; _error = null; });
    final error = await auth.signIn(_userCtrl.text, _passCtrl.text);
    if (mounted) setState(() { _busy = false; _error = error; });
  }

  Future<void> _signInWithZoho() async {
    final base = Config.apiBaseUrl.replaceFirst(RegExp(r'/+$'), '');
    final uri = Uri.parse('$base/api/v1/auth/zoho/start').replace(
      queryParameters: {'return_uri': Config.oauthReturnUri},
    );
    try {
      if (!await launchUrl(uri, mode: LaunchMode.externalApplication) && mounted) {
        showSnack(context, 'Could not open the Zoho sign-in page.');
      }
    } catch (e) {
      if (mounted) showSnack(context, 'Could not start Zoho sign-in: $e');
    }
  }

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      body: Center(
        child: ConstrainedBox(
          constraints: const BoxConstraints(maxWidth: 420),
          child: Container(
            margin: const EdgeInsets.all(24),
            padding: const EdgeInsets.all(36),
            decoration: BoxDecoration(color: Colors.white, borderRadius: BorderRadius.circular(16), border: Border.all(color: AppTheme.border)),
            child: Form(
              key: _formKey,
              child: Column(mainAxisSize: MainAxisSize.min, crossAxisAlignment: CrossAxisAlignment.stretch, children: [
                Container(width: 56, height: 56, decoration: BoxDecoration(color: AppTheme.accent, borderRadius: BorderRadius.circular(12)), child: const Center(child: Text('R', style: TextStyle(color: Colors.white, fontSize: 28, fontWeight: FontWeight.w700)))),
                const SizedBox(height: 20),
                Text('Rook', style: Theme.of(context).textTheme.headlineSmall),
                const SizedBox(height: 6),
                Text('Sign in to your workspace.', style: Theme.of(context).textTheme.bodySmall),
                const SizedBox(height: 24),
                if (_error != null) ...[
                  Container(padding: const EdgeInsets.all(12), decoration: BoxDecoration(color: const Color(0xFFFEF2F2), borderRadius: BorderRadius.circular(8), border: Border.all(color: const Color(0xFFFECACA))), child: Text(_error!, style: const TextStyle(color: Color(0xFF991B1B), fontSize: 13))),
                  const SizedBox(height: 16),
                ],
                TextFormField(controller: _userCtrl, autofillHints: const [AutofillHints.username], textInputAction: TextInputAction.next, decoration: const InputDecoration(labelText: 'Username', prefixIcon: Icon(Icons.person_outline, size: 18)), validator: (value) => value == null || value.trim().isEmpty ? 'Enter username' : null),
                const SizedBox(height: 12),
                TextFormField(controller: _passCtrl, obscureText: _obscure, autofillHints: const [AutofillHints.password], textInputAction: TextInputAction.done, onFieldSubmitted: (_) => _signIn(), decoration: InputDecoration(labelText: 'Password', prefixIcon: const Icon(Icons.lock_outline, size: 18), suffixIcon: IconButton(icon: Icon(_obscure ? Icons.visibility_off : Icons.visibility, size: 18), onPressed: () => setState(() => _obscure = !_obscure))), validator: (value) => value == null || value.isEmpty ? 'Enter password' : null),
                const SizedBox(height: 20),
                ElevatedButton.icon(onPressed: _busy ? null : _signIn, icon: _busy ? const SizedBox(width: 16, height: 16, child: CircularProgressIndicator(strokeWidth: 2, color: Colors.white)) : const Icon(Icons.login, size: 18), label: Text(_busy ? 'Signing in…' : 'Sign in')),
                const SizedBox(height: 16),
                const Row(children: [Expanded(child: Divider()), Padding(padding: EdgeInsets.symmetric(horizontal: 12), child: Text('OR', style: TextStyle(color: Colors.grey, fontSize: 12))), Expanded(child: Divider())]),
                const SizedBox(height: 16),
                OutlinedButton.icon(onPressed: _busy ? null : _signInWithZoho, icon: const Icon(Icons.account_circle_outlined), label: const Text('Sign in with Zoho Directory')),
              ]),
            ),
          ),
        ),
      ),
    );
  }
}
