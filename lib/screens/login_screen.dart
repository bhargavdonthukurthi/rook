import 'dart:async';
import 'package:app_links/app_links.dart';
import 'package:flutter/foundation.dart' show kIsWeb;
import 'package:flutter/material.dart';
import 'package:url_launcher/url_launcher.dart';

import '../config.dart';
import '../main.dart' show auth;
import '../widgets/common.dart' show showSnack;


enum AuthMode { emailOtp, password }

class LoginScreen extends StatefulWidget {
  const LoginScreen({super.key});
  @override
  State<LoginScreen> createState() => _LoginScreenState();
}

class _LoginScreenState extends State<LoginScreen> with SingleTickerProviderStateMixin {
  final _passFormKey = GlobalKey<FormState>();
  final _emailFormKey = GlobalKey<FormState>();
  final _userCtrl = TextEditingController();
  final _passCtrl = TextEditingController();
  final _emailCtrl = TextEditingController();
  final _otpCtrl = TextEditingController();

  AuthMode _mode = AuthMode.emailOtp;
  bool _otpSent = false;
  bool _busy = false;
  bool _obscure = true;
  String? _error;
  String? _infoMessage;

  int _resendCountdown = 0;
  Timer? _timer;

  StreamSubscription<Uri>? _linkSub;

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addPostFrameCallback((_) => _consumeOAuthCode());
    _initDeepLinkListener();
  }

  @override
  void dispose() {
    _userCtrl.dispose();
    _passCtrl.dispose();
    _emailCtrl.dispose();
    _otpCtrl.dispose();
    _timer?.cancel();
    _linkSub?.cancel();
    super.dispose();
  }

  /// Catches the `rook://auth/callback?code=...` redirect on Android/iOS/macOS
  /// once Zoho hands control back to the app (see Config.oauthReturnUri and
  /// the platform manifests/Info.plists that register the "rook" scheme).
  /// Flutter Web instead reads the code straight from the browser's address
  /// bar in _consumeOAuthCode, so this is skipped there.
  Future<void> _initDeepLinkListener() async {
    if (kIsWeb) return;
    final appLinks = AppLinks();
    try {
      final initialUri = await appLinks.getInitialLink();
      if (initialUri != null) _handleIncomingUri(initialUri);
    } catch (_) {
      // No platform channel available (e.g. Windows/Linux, which don't have
      // the scheme registered) — the Zoho button falls back to being a no-op
      // deep link there; nothing to recover from.
    }
    _linkSub = appLinks.uriLinkStream.listen(_handleIncomingUri, onError: (_) {});
  }

  void _handleIncomingUri(Uri uri) {
    if (uri.scheme != 'rook') return;
    final code = uri.queryParameters['code'];
    if (code == null || code.isEmpty) return;
    _exchangeZohoCode(code);
  }

  void _startResendTimer() {
    _timer?.cancel();
    setState(() => _resendCountdown = 60);
    _timer = Timer.periodic(const Duration(seconds: 1), (timer) {
      if (!mounted) return;
      if (_resendCountdown <= 1) {
        timer.cancel();
        setState(() => _resendCountdown = 0);
      } else {
        setState(() => _resendCountdown--);
      }
    });
  }

  Future<void> _consumeOAuthCode() async {
    if (!kIsWeb) return;
    final code = Uri.base.queryParameters['code'];
    if (code == null || code.isEmpty) return;
    await _exchangeZohoCode(code);
  }

  Future<void> _exchangeZohoCode(String code) async {
    if (_busy) return;
    setState(() {
      _busy = true;
      _error = null;
      _infoMessage = null;
    });
    final error = await auth.signInWithZohoCode(code);
    if (mounted) {
      setState(() {
        _busy = false;
        _error = error;
      });
    }
  }

  Future<void> _signInWithPassword() async {
    if (!_passFormKey.currentState!.validate()) return;
    setState(() {
      _busy = true;
      _error = null;
      _infoMessage = null;
    });
    final error = await auth.signIn(_userCtrl.text, _passCtrl.text);
    if (mounted) {
      setState(() {
        _busy = false;
        _error = error;
      });
    }
  }

  Future<void> _requestOtp() async {
    if (!_emailFormKey.currentState!.validate()) return;
    setState(() {
      _busy = true;
      _error = null;
      _infoMessage = null;
    });
    final error = await auth.requestOtp(_emailCtrl.text);
    if (mounted) {
      setState(() {
        _busy = false;
        if (error == null) {
          _otpSent = true;
          _infoMessage = 'Verification code sent to ${_emailCtrl.text.trim()}';
          _startResendTimer();
        } else {
          _error = error;
        }
      });
    }
  }

  Future<void> _verifyOtp() async {
    if (_otpCtrl.text.trim().length != 6) {
      setState(() => _error = 'Please enter the 6-digit verification code');
      return;
    }
    setState(() {
      _busy = true;
      _error = null;
      _infoMessage = null;
    });
    final error = await auth.verifyOtp(_emailCtrl.text, _otpCtrl.text);
    if (mounted) {
      setState(() {
        _busy = false;
        _error = error;
      });
    }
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
      backgroundColor: const Color(0xFF0F172A),
      body: Stack(
        children: [
          // Dynamic Glowing Orbs Background
          Positioned(
            top: -100,
            right: -100,
            child: Container(
              width: 350,
              height: 350,
              decoration: BoxDecoration(
                shape: BoxShape.circle,
                gradient: RadialGradient(
                  colors: [
                    const Color(0xFF0EA5E9).withOpacity(0.25),
                    Colors.transparent,
                  ],
                ),
              ),
            ),
          ),
          Positioned(
            bottom: -120,
            left: -120,
            child: Container(
              width: 400,
              height: 400,
              decoration: BoxDecoration(
                shape: BoxShape.circle,
                gradient: RadialGradient(
                  colors: [
                    const Color(0xFF6366F1).withOpacity(0.20),
                    Colors.transparent,
                  ],
                ),
              ),
            ),
          ),

          // Main Center Glass Card
          Center(
            child: SingleChildScrollView(
              padding: const EdgeInsets.symmetric(horizontal: 20, vertical: 32),
              child: ConstrainedBox(
                constraints: const BoxConstraints(maxWidth: 450),
                child: Container(
                  decoration: BoxDecoration(
                    color: const Color(0xEE1E293B),
                    borderRadius: BorderRadius.circular(24),
                    border: Border.all(color: const Color(0x3338BDF8), width: 1.5),
                    boxShadow: [
                      BoxShadow(
                        color: Colors.black.withOpacity(0.4),
                        blurRadius: 32,
                        offset: const Offset(0, 16),
                      ),
                    ],
                  ),
                  padding: const EdgeInsets.all(36),
                  child: Column(
                    mainAxisSize: MainAxisSize.min,
                    crossAxisAlignment: CrossAxisAlignment.stretch,
                    children: [
                      // Brand Logo & Header
                      Center(
                        child: Container(
                          width: 64,
                          height: 64,
                          decoration: BoxDecoration(
                            gradient: const LinearGradient(
                              colors: [Color(0xFF38BDF8), Color(0xFF0284C7)],
                              begin: Alignment.topLeft,
                              end: Alignment.bottomRight,
                            ),
                            borderRadius: BorderRadius.circular(18),
                            boxShadow: [
                              BoxShadow(
                                color: const Color(0xFF38BDF8).withOpacity(0.35),
                                blurRadius: 16,
                                offset: const Offset(0, 6),
                              ),
                            ],
                          ),
                          child: const Center(
                            child: Text(
                              'R',
                              style: TextStyle(
                                color: Colors.white,
                                fontSize: 32,
                                fontWeight: FontWeight.w900,
                                letterSpacing: 1,
                              ),
                            ),
                          ),
                        ),
                      ),
                      const SizedBox(height: 20),
                      const Text(
                        'Rook SaaS',
                        textAlign: TextAlign.center,
                        style: TextStyle(
                          color: Colors.white,
                          fontSize: 26,
                          fontWeight: FontWeight.bold,
                          letterSpacing: 0.5,
                        ),
                      ),
                      const SizedBox(height: 6),
                      const Text(
                        'Welcome back. Sign in to your workspace.',
                        textAlign: TextAlign.center,
                        style: TextStyle(
                          color: Color(0xFF94A3B8),
                          fontSize: 14,
                        ),
                      ),
                      const SizedBox(height: 28),

                      // Auth Mode Segment Switcher
                      Container(
                        padding: const EdgeInsets.all(4),
                        decoration: BoxDecoration(
                          color: const Color(0xFF0F172A),
                          borderRadius: BorderRadius.circular(12),
                          border: Border.all(color: const Color(0xFF334155)),
                        ),
                        child: Row(
                          children: [
                            Expanded(
                              child: _buildSegmentTab(
                                title: 'Email OTP',
                                icon: Icons.mark_email_read_outlined,
                                selected: _mode == AuthMode.emailOtp,
                                onTap: () => setState(() {
                                  _mode = AuthMode.emailOtp;
                                  _error = null;
                                  _infoMessage = null;
                                }),
                              ),
                            ),
                            Expanded(
                              child: _buildSegmentTab(
                                title: 'Password',
                                icon: Icons.lock_outline,
                                selected: _mode == AuthMode.password,
                                onTap: () => setState(() {
                                  _mode = AuthMode.password;
                                  _error = null;
                                  _infoMessage = null;
                                }),
                              ),
                            ),
                          ],
                        ),
                      ),
                      const SizedBox(height: 24),

                      // Error Alert Box
                      if (_error != null) ...[
                        Container(
                          padding: const EdgeInsets.all(14),
                          decoration: BoxDecoration(
                            color: const Color(0x33EF4444),
                            borderRadius: BorderRadius.circular(12),
                            border: Border.all(color: const Color(0xFFF87171)),
                          ),
                          child: Row(
                            children: [
                              const Icon(Icons.error_outline, color: Color(0xFFFCA5A5), size: 20),
                              const SizedBox(width: 10),
                              Expanded(
                                child: Text(
                                  _error!,
                                  style: const TextStyle(color: Color(0xFFFCA5A5), fontSize: 13, height: 1.3),
                                ),
                              ),
                            ],
                          ),
                        ),
                        const SizedBox(height: 20),
                      ],

                      // Info Alert Box
                      if (_infoMessage != null) ...[
                        Container(
                          padding: const EdgeInsets.all(14),
                          decoration: BoxDecoration(
                            color: const Color(0x3310B981),
                            borderRadius: BorderRadius.circular(12),
                            border: Border.all(color: const Color(0xFF34D399)),
                          ),
                          child: Row(
                            children: [
                              const Icon(Icons.check_circle_outline, color: Color(0xFF6EE7B7), size: 20),
                              const SizedBox(width: 10),
                              Expanded(
                                child: Text(
                                  _infoMessage!,
                                  style: const TextStyle(color: Color(0xFF6EE7B7), fontSize: 13, height: 1.3),
                                ),
                              ),
                            ],
                          ),
                        ),
                        const SizedBox(height: 20),
                      ],

                      // Form Body: Email OTP vs Password
                      if (_mode == AuthMode.emailOtp) _buildEmailOtpForm() else _buildPasswordForm(),

                      const SizedBox(height: 24),

                      // Divider
                      const Row(
                        children: [
                          Expanded(child: Divider(color: Color(0xFF334155))),
                          Padding(
                            padding: EdgeInsets.symmetric(horizontal: 12),
                            child: Text(
                              'OR',
                              style: TextStyle(color: Color(0xFF64748B), fontSize: 12, fontWeight: FontWeight.w600),
                            ),
                          ),
                          Expanded(child: Divider(color: Color(0xFF334155))),
                        ],
                      ),
                      const SizedBox(height: 20),

                      // Zoho OAuth Sign-in Button
                      OutlinedButton.icon(
                        onPressed: _busy ? null : _signInWithZoho,
                        style: OutlinedButton.styleFrom(
                          padding: const EdgeInsets.symmetric(vertical: 14),
                          side: const BorderSide(color: Color(0xFF334155)),
                          shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(12)),
                          foregroundColor: const Color(0xFFE2E8F0),
                        ),
                        icon: const Icon(Icons.shield_outlined, size: 20, color: Color(0xFF38BDF8)),
                        label: const Text(
                          'Sign in with Zoho Directory',
                          style: TextStyle(fontSize: 14, fontWeight: FontWeight.w600),
                        ),
                      ),
                    ],
                  ),
                ),
              ),
            ),
          ),
        ],
      ),
    );
  }

  Widget _buildSegmentTab({
    required String title,
    required IconData icon,
    required bool selected,
    required VoidCallback onTap,
  }) {
    return GestureDetector(
      onTap: onTap,
      child: AnimatedContainer(
        duration: const Duration(milliseconds: 200),
        padding: const EdgeInsets.symmetric(vertical: 10),
        decoration: BoxDecoration(
          color: selected ? const Color(0xFF0284C7) : Colors.transparent,
          borderRadius: BorderRadius.circular(8),
        ),
        child: Row(
          mainAxisAlignment: MainAxisAlignment.center,
          mainAxisSize: MainAxisSize.min,
          children: [

            Icon(
              icon,
              size: 16,
              color: selected ? Colors.white : const Color(0xFF94A3B8),
            ),
            const SizedBox(width: 8),
            Text(
              title,
              style: TextStyle(
                color: selected ? Colors.white : const Color(0xFF94A3B8),
                fontSize: 13,
                fontWeight: selected ? FontWeight.bold : FontWeight.w500,
              ),
            ),
          ],
        ),
      ),
    );
  }

  Widget _buildEmailOtpForm() {
    return Form(
      key: _emailFormKey,
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          TextFormField(
            controller: _emailCtrl,
            enabled: !_otpSent && !_busy,
            style: const TextStyle(color: Colors.white),
            keyboardType: TextInputType.emailAddress,
            textInputAction: _otpSent ? TextInputAction.next : TextInputAction.done,
            onFieldSubmitted: (_) => _otpSent ? null : _requestOtp(),
            decoration: _inputDecoration(
              labelText: 'Work Email Address',
              hintText: 'name@company.com',
              prefixIcon: Icons.email_outlined,
            ),
            validator: (val) {
              if (val == null || val.trim().isEmpty) return 'Enter your email address';
              if (!val.contains('@') || !val.contains('.')) return 'Enter a valid email address';
              return null;
            },
          ),
          if (_otpSent) ...[
            const SizedBox(height: 16),
            TextFormField(
              controller: _otpCtrl,
              enabled: !_busy,
              style: const TextStyle(color: Colors.white, letterSpacing: 4, fontWeight: FontWeight.bold, fontSize: 18),
              keyboardType: TextInputType.number,
              maxLength: 6,
              textInputAction: TextInputAction.done,
              onFieldSubmitted: (_) => _verifyOtp(),
              decoration: _inputDecoration(
                labelText: '6-Digit Verification Code',
                hintText: '• • • • • •',
                prefixIcon: Icons.key_outlined,
              ),
            ),
            const SizedBox(height: 12),
            Row(
              mainAxisAlignment: MainAxisAlignment.spaceBetween,
              children: [
                TextButton(
                  onPressed: _busy
                      ? null
                      : () => setState(() {
                            _otpSent = false;
                            _otpCtrl.clear();
                            _infoMessage = null;
                            _error = null;
                          }),
                  child: const Text(
                    'Change Email',
                    style: TextStyle(color: Color(0xFF38BDF8), fontSize: 13),
                  ),
                ),
                TextButton(
                  onPressed: (_resendCountdown > 0 || _busy) ? null : _requestOtp,
                  child: Text(
                    _resendCountdown > 0 ? 'Resend in ${_resendCountdown}s' : 'Resend Code',
                    style: TextStyle(
                      color: _resendCountdown > 0 ? const Color(0xFF64748B) : const Color(0xFF38BDF8),
                      fontSize: 13,
                    ),
                  ),
                ),
              ],
            ),
          ],
          const SizedBox(height: 20),
          ElevatedButton(
            onPressed: _busy ? null : (_otpSent ? _verifyOtp : _requestOtp),
            style: _buttonStyle(),
            child: _busy
                ? const SizedBox(
                    width: 20,
                    height: 20,
                    child: CircularProgressIndicator(strokeWidth: 2.5, color: Colors.white),
                  )
                : Text(
                    _otpSent ? 'Verify & Sign In' : 'Send Verification Code',
                    style: const TextStyle(fontSize: 15, fontWeight: FontWeight.bold),
                  ),
          ),
        ],
      ),
    );
  }

  Widget _buildPasswordForm() {
    return Form(
      key: _passFormKey,
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          TextFormField(
            controller: _userCtrl,
            enabled: !_busy,
            style: const TextStyle(color: Colors.white),
            textInputAction: TextInputAction.next,
            autofillHints: const [AutofillHints.username],
            decoration: _inputDecoration(
              labelText: 'Username or Email',
              hintText: 'admin',
              prefixIcon: Icons.person_outline,
            ),
            validator: (val) => val == null || val.trim().isEmpty ? 'Enter username or email' : null,
          ),
          const SizedBox(height: 16),
          TextFormField(
            controller: _passCtrl,
            enabled: !_busy,
            obscureText: _obscure,
            style: const TextStyle(color: Colors.white),
            textInputAction: TextInputAction.done,
            autofillHints: const [AutofillHints.password],
            onFieldSubmitted: (_) => _signInWithPassword(),
            decoration: _inputDecoration(
              labelText: 'Password',
              hintText: '••••••••',
              prefixIcon: Icons.lock_outline,
              suffixIcon: IconButton(
                icon: Icon(
                  _obscure ? Icons.visibility_off_outlined : Icons.visibility_outlined,
                  color: const Color(0xFF94A3B8),
                  size: 20,
                ),
                onPressed: () => setState(() => _obscure = !_obscure),
              ),
            ),
            validator: (val) => val == null || val.isEmpty ? 'Enter password' : null,
          ),
          const SizedBox(height: 24),
          ElevatedButton(
            onPressed: _busy ? null : _signInWithPassword,
            style: _buttonStyle(),
            child: _busy
                ? const SizedBox(
                    width: 20,
                    height: 20,
                    child: CircularProgressIndicator(strokeWidth: 2.5, color: Colors.white),
                  )
                : const Text(
                    'Sign In',
                    style: TextStyle(fontSize: 15, fontWeight: FontWeight.bold),
                  ),
          ),
        ],
      ),
    );
  }

  InputDecoration _inputDecoration({
    required String labelText,
    required String hintText,
    required IconData prefixIcon,
    Widget? suffixIcon,
  }) {
    return InputDecoration(
      labelText: labelText,
      hintText: hintText,
      hintStyle: const TextStyle(color: Color(0xFF475569), fontSize: 14),
      labelStyle: const TextStyle(color: Color(0xFF94A3B8), fontSize: 14),
      prefixIcon: Icon(prefixIcon, color: const Color(0xFF38BDF8), size: 20),
      suffixIcon: suffixIcon,
      filled: true,
      fillColor: const Color(0xFF0F172A),
      contentPadding: const EdgeInsets.symmetric(horizontal: 16, vertical: 16),
      border: OutlineInputBorder(
        borderRadius: BorderRadius.circular(12),
        borderSide: const BorderSide(color: Color(0xFF334155)),
      ),
      enabledBorder: OutlineInputBorder(
        borderRadius: BorderRadius.circular(12),
        borderSide: const BorderSide(color: Color(0xFF334155)),
      ),
      focusedBorder: OutlineInputBorder(
        borderRadius: BorderRadius.circular(12),
        borderSide: const BorderSide(color: Color(0xFF38BDF8), width: 2),
      ),
      errorBorder: OutlineInputBorder(
        borderRadius: BorderRadius.circular(12),
        borderSide: const BorderSide(color: Color(0xFFF87171)),
      ),
    );
  }

  ButtonStyle _buttonStyle() {
    return ElevatedButton.styleFrom(
      backgroundColor: const Color(0xFF0284C7),
      foregroundColor: Colors.white,
      padding: const EdgeInsets.symmetric(vertical: 16),
      elevation: 0,
      shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(12)),
    );
  }
}
