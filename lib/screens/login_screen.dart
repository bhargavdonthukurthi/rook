import 'dart:convert';
import 'package:flutter/material.dart';
import 'package:http/http.dart' as http;
import 'package:shared_preferences/shared_preferences.dart';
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
    WidgetsBinding.instance.addPostFrameCallback((_) {
      _checkUrlCode();
    });
  }

  Future<void> _checkUrlCode() async {
    final code = Uri.base.queryParameters['code'];
    final accountsServer = Uri.base.queryParameters['accounts-server'];
    if (code != null && code.isNotEmpty) {
      setState(() { _busy = true; _error = null; });
      try {
        final accountsUrl = (accountsServer != null && accountsServer.isNotEmpty)
            ? Uri.decodeComponent(accountsServer)
            : Config.zohoAccountsUrl;

        final response = await http.post(
          Uri.parse('$accountsUrl/oauth/v2/token'),
          body: {
            'code': code,
            'client_id': Config.zohoClientId,
            'client_secret': Config.zohoClientSecret,
            'redirect_uri': Config.zohoRedirectUri,
            'grant_type': 'authorization_code',
          },
        );
        if (response.statusCode != 200) {
          throw Exception('Failed to exchange code: ${response.body}');
        }
        final tokenData = jsonDecode(response.body) as Map<String, dynamic>;
        final accessToken = tokenData['access_token'] as String;
        final refreshToken = tokenData['refresh_token'] as String?;

        final prefs = await SharedPreferences.getInstance();
        if (refreshToken != null) {
          await prefs.setString('zoho_refresh_token', refreshToken);
        }
        await prefs.setString('zoho_accounts_url', accountsUrl);

        final profileResponse = await http.get(
          Uri.parse('$accountsUrl/oauth/v2/userinfo'),
          headers: {'Authorization': 'Zoho-oauthtoken $accessToken'},
        );
        if (profileResponse.statusCode != 200) {
          throw Exception('Failed to fetch Zoho profile: ${profileResponse.body}');
        }
        final profileData = jsonDecode(profileResponse.body) as Map<String, dynamic>;
        final email = profileData['email'] as String;
        final name = profileData['display_name'] ?? profileData['name'] ?? email.split('@').first;

        await prefs.setString('zoho_user_email', email);

        final err = await auth.signInWithZoho(
          email: email,
          displayName: name,
          username: email.split('@').first,
        );
        if (!mounted) return;
        setState(() { _busy = false; _error = err; });
      } catch (e) {
        if (!mounted) return;
        setState(() { _busy = false; _error = 'Zoho URL Login failed: $e'; });
      }
    }
  }

  @override
  void dispose() {
    _userCtrl.dispose();
    _passCtrl.dispose();
    super.dispose();
  }

  Future<void> _signIn() async {
    if (!_formKey.currentState!.validate()) return;
    setState(() { _busy = true; _error = null; });
    final err = await auth.signIn(_userCtrl.text, _passCtrl.text);
    if (!mounted) return;
    setState(() { _busy = false; _error = err; });
  }

  Future<void> _signInWithZoho() async {
    final result = await showDialog<Map<String, String>>(
      context: context,
      barrierDismissible: false,
      builder: (_) => const ZohoLoginDialog(),
    );
    if (result == null) return;

    setState(() { _busy = true; _error = null; });
    try {
      final email = result['email']!;
      final displayName = result['displayName']!;
      final username = result['username']!;
      
      final err = await auth.signInWithZoho(
        email: email,
        displayName: displayName,
        username: username,
      );
      if (!mounted) return;
      setState(() { _busy = false; _error = err; });
    } catch (e) {
      if (!mounted) return;
      setState(() { _busy = false; _error = e.toString(); });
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
            decoration: BoxDecoration(
              color: Colors.white,
              borderRadius: BorderRadius.circular(16),
              border: Border.all(color: AppTheme.border),
            ),
            child: Form(
              key: _formKey,
              child: Column(
                mainAxisSize: MainAxisSize.min,
                crossAxisAlignment: CrossAxisAlignment.stretch,
                children: [
                  Container(
                    width: 56, height: 56,
                    decoration: BoxDecoration(
                      color: AppTheme.accent,
                      borderRadius: BorderRadius.circular(12),
                    ),
                    child: const Center(
                      child: Text('B',
                          style: TextStyle(color: Colors.white, fontSize: 28, fontWeight: FontWeight.w700)),
                    ),
                  ),
                  const SizedBox(height: 20),
                  Text('Business Suite',
                      style: Theme.of(context).textTheme.headlineSmall),
                  const SizedBox(height: 6),
                  Text('Sign in with your username and password.',
                      style: Theme.of(context).textTheme.bodySmall),
                  const SizedBox(height: 24),
                  if (_error != null) ...[
                    Container(
                      padding: const EdgeInsets.all(12),
                      decoration: BoxDecoration(
                        color: const Color(0xFFFEF2F2),
                        borderRadius: BorderRadius.circular(8),
                        border: Border.all(color: const Color(0xFFFECACA)),
                      ),
                      child: Text(_error!,
                          style: const TextStyle(color: Color(0xFF991B1B), fontSize: 13)),
                    ),
                    const SizedBox(height: 16),
                  ],
                  TextFormField(
                    controller: _userCtrl,
                    autofillHints: const [AutofillHints.username],
                    textInputAction: TextInputAction.next,
                    decoration: const InputDecoration(
                      labelText: 'Username',
                      prefixIcon: Icon(Icons.person_outline, size: 18),
                    ),
                    validator: (v) =>
                        (v == null || v.trim().isEmpty) ? 'Enter username' : null,
                  ),
                  const SizedBox(height: 12),
                  TextFormField(
                    controller: _passCtrl,
                    obscureText: _obscure,
                    autofillHints: const [AutofillHints.password],
                    textInputAction: TextInputAction.done,
                    onFieldSubmitted: (_) => _signIn(),
                    decoration: InputDecoration(
                      labelText: 'Password',
                      prefixIcon: const Icon(Icons.lock_outline, size: 18),
                      suffixIcon: IconButton(
                        icon: Icon(_obscure ? Icons.visibility_off : Icons.visibility, size: 18),
                        onPressed: () => setState(() => _obscure = !_obscure),
                      ),
                    ),
                    validator: (v) =>
                        (v == null || v.isEmpty) ? 'Enter password' : null,
                  ),
                  const SizedBox(height: 20),
                  ElevatedButton.icon(
                    onPressed: _busy ? null : _signIn,
                    icon: _busy
                        ? const SizedBox(width: 16, height: 16,
                            child: CircularProgressIndicator(strokeWidth: 2, color: Colors.white))
                        : const Icon(Icons.login, size: 18),
                    label: Text(_busy ? 'Signing in…' : 'Sign in'),
                  ),
                  const SizedBox(height: 16),
                  const Row(
                    children: [
                      Expanded(child: Divider()),
                      Padding(
                        padding: EdgeInsets.symmetric(horizontal: 12),
                        child: Text('OR', style: TextStyle(color: Colors.grey, fontSize: 12)),
                      ),
                      Expanded(child: Divider()),
                    ],
                  ),
                  const SizedBox(height: 16),
                  OutlinedButton.icon(
                    onPressed: _busy ? null : _signInWithZoho,
                    style: OutlinedButton.styleFrom(
                      foregroundColor: AppTheme.text,
                      side: BorderSide(color: Colors.grey.shade300),
                      padding: const EdgeInsets.symmetric(vertical: 12),
                    ),
                    icon: Row(
                      mainAxisSize: MainAxisSize.min,
                      children: [
                        Container(width: 8, height: 8, color: Colors.red),
                        const SizedBox(width: 2),
                        Container(width: 8, height: 8, color: Colors.blue),
                        const SizedBox(width: 2),
                        Container(width: 8, height: 8, color: Colors.green),
                        const SizedBox(width: 2),
                        Container(width: 8, height: 8, color: Colors.yellow),
                        const SizedBox(width: 8),
                      ],
                    ),
                    label: const Text('Sign in with Zoho Directory'),
                  ),
                ],
              ),
            ),
          ),
        ),
      ),
    );
  }
}

class ZohoLoginDialog extends StatefulWidget {
  const ZohoLoginDialog({super.key});
  @override
  State<ZohoLoginDialog> createState() => _ZohoLoginDialogState();
}

class _ZohoLoginDialogState extends State<ZohoLoginDialog> {
  final _emailCtrl = TextEditingController();
  final _nameCtrl = TextEditingController();
  final _codeCtrl = TextEditingController();
  final bool _useRealFlow = Config.zohoClientId.isNotEmpty;
  bool _busy = false;
  String? _error;

  @override
  void dispose() {
    _emailCtrl.dispose();
    _nameCtrl.dispose();
    _codeCtrl.dispose();
    super.dispose();
  }

  Future<void> _submitMock() async {
    final email = _emailCtrl.text.trim();
    final name = _nameCtrl.text.trim();
    if (email.isEmpty || name.isEmpty) {
      setState(() => _error = 'Please fill out all fields.');
      return;
    }
    if (!email.contains('@')) {
      setState(() => _error = 'Please enter a valid Active Directory email.');
      return;
    }
    Navigator.pop(context, {
      'email': email,
      'displayName': name,
      'username': email.split('@').first,
    });
  }

  Future<void> _submitReal() async {
    final code = _codeCtrl.text.trim();
    if (code.isEmpty) {
      setState(() => _error = 'Please enter the authorization code.');
      return;
    }
    setState(() { _busy = true; _error = null; });
    try {
      final response = await http.post(
        Uri.parse('${Config.zohoAccountsUrl}/oauth/v2/token'),
        body: {
          'code': code,
          'client_id': Config.zohoClientId,
          'client_secret': Config.zohoClientSecret,
          'redirect_uri': Config.zohoRedirectUri,
          'grant_type': 'authorization_code',
        },
      );
      if (response.statusCode != 200) {
        throw Exception('Failed to exchange code: ${response.body}');
      }
      final tokenData = jsonDecode(response.body) as Map<String, dynamic>;
      final accessToken = tokenData['access_token'] as String;
      final refreshToken = tokenData['refresh_token'] as String?;

      final profileResponse = await http.get(
        Uri.parse('${Config.zohoAccountsUrl}/oauth/v2/userinfo'),
        headers: {'Authorization': 'Zoho-oauthtoken $accessToken'},
      );
      if (profileResponse.statusCode != 200) {
        throw Exception('Failed to fetch Zoho profile: ${profileResponse.body}');
      }
      final profileData = jsonDecode(profileResponse.body) as Map<String, dynamic>;
      final email = profileData['email'] as String;
      final name = profileData['display_name'] ?? profileData['name'] ?? email.split('@').first;

      final prefs = await SharedPreferences.getInstance();
      if (refreshToken != null) {
        await prefs.setString('zoho_refresh_token', refreshToken);
      }
      await prefs.setString('zoho_user_email', email);

      if (!mounted) return;
      Navigator.pop(context, {
        'email': email,
        'displayName': name,
        'username': email.split('@').first,
      });
    } catch (e) {
      if (!mounted) return;
      setState(() { _busy = false; _error = e.toString(); });
    }
  }

  @override
  Widget build(BuildContext context) {
    final zohoAuthUrl = '${Config.zohoAccountsUrl}/oauth/v2/auth'
        '?scope=profile'
        '&client_id=${Config.zohoClientId}'
        '&response_type=code'
        '&redirect_uri=${Config.zohoRedirectUri}'
        '&access_type=offline';

    return Dialog(
      shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(16)),
      child: ConstrainedBox(
        constraints: const BoxConstraints(maxWidth: 420),
        child: Padding(
          padding: const EdgeInsets.all(28.0),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              Row(
                mainAxisAlignment: MainAxisAlignment.center,
                children: [
                  Container(width: 12, height: 12, color: Colors.red),
                  const SizedBox(width: 3),
                  Container(width: 12, height: 12, color: Colors.blue),
                  const SizedBox(width: 3),
                  Container(width: 12, height: 12, color: Colors.green),
                  const SizedBox(width: 3),
                  Container(width: 12, height: 12, color: Colors.yellow),
                  const SizedBox(width: 10),
                  const Text(
                    'ZOHO DIRECTORY',
                    style: TextStyle(
                      fontWeight: FontWeight.w900,
                      fontSize: 16,
                      letterSpacing: 1.2,
                      color: Color(0xFF1E293B),
                    ),
                  ),
                ],
              ),
              const SizedBox(height: 12),
              const Text(
                'Active Directory Identity Sync SSO',
                textAlign: TextAlign.center,
                style: TextStyle(fontSize: 13, color: Colors.grey, fontWeight: FontWeight.w500),
              ),
              const SizedBox(height: 20),
              if (_error != null) ...[
                Container(
                  padding: const EdgeInsets.all(10),
                  decoration: BoxDecoration(
                    color: const Color(0xFFFEF2F2),
                    borderRadius: BorderRadius.circular(8),
                    border: Border.all(color: const Color(0xFFFECACA)),
                  ),
                  child: Text(_error!, style: const TextStyle(color: Color(0xFF991B1B), fontSize: 12)),
                ),
                const SizedBox(height: 16),
              ],
              
              if (_useRealFlow) ...[
                const Text(
                  '1. Authorize application on Zoho Accounts:',
                  style: TextStyle(fontWeight: FontWeight.bold, fontSize: 13),
                ),
                const SizedBox(height: 8),
                ElevatedButton.icon(
                  onPressed: () async {
                    final uri = Uri.parse(zohoAuthUrl);
                    try {
                      if (!await launchUrl(uri, mode: LaunchMode.externalApplication)) {
                        if (context.mounted) {
                          showSnack(context, 'Could not launch browser. URL:\n$zohoAuthUrl');
                        }
                      }
                    } catch (e) {
                      if (context.mounted) {
                        showSnack(context, 'Error launching browser: $e\nURL: $zohoAuthUrl');
                      }
                    }
                  },
                  icon: const Icon(Icons.open_in_new, size: 16),
                  label: const Text('Open Login Portal'),
                ),
                const SizedBox(height: 16),
                const Text(
                  '2. Paste the authorization code received:',
                  style: TextStyle(fontWeight: FontWeight.bold, fontSize: 13),
                ),
                const SizedBox(height: 8),
                TextFormField(
                  controller: _codeCtrl,
                  decoration: const InputDecoration(
                    labelText: 'Authorization Code',
                    isDense: true,
                  ),
                ),
                const SizedBox(height: 20),
                ElevatedButton(
                  onPressed: _busy ? null : _submitReal,
                  child: _busy
                      ? const SizedBox(width: 18, height: 18, child: CircularProgressIndicator(strokeWidth: 2, color: Colors.white))
                      : const Text('Complete Verification'),
                ),
              ] else ...[
                const Text(
                  'AD Employee SSO Login (Simulation)',
                  style: TextStyle(fontWeight: FontWeight.bold, fontSize: 13),
                ),
                const SizedBox(height: 12),
                TextFormField(
                  controller: _emailCtrl,
                  decoration: const InputDecoration(
                    labelText: 'Active Directory User Email',
                    hintText: 'e.g. employee@company.com',
                    prefixIcon: Icon(Icons.mail_outline, size: 16),
                    isDense: true,
                  ),
                ),
                const SizedBox(height: 12),
                TextFormField(
                  controller: _nameCtrl,
                  decoration: const InputDecoration(
                    labelText: 'Employee Display Name',
                    hintText: 'e.g. John Doe',
                    prefixIcon: Icon(Icons.badge_outlined, size: 16),
                    isDense: true,
                  ),
                ),
                const SizedBox(height: 20),
                ElevatedButton(
                  onPressed: _submitMock,
                  child: const Text('Simulate AD Login via Zoho'),
                ),
              ],
              const SizedBox(height: 12),
              TextButton(
                onPressed: () => Navigator.pop(context),
                child: const Text('Cancel', style: TextStyle(color: Colors.grey)),
              ),
            ],
          ),
        ),
      ),
    );
  }
}
