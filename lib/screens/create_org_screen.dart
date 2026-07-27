import 'package:flutter/material.dart';
import '../main.dart' show auth;
import '../models/models.dart';
import '../services/database.dart';
import '../services/session.dart';
import '../theme/app_theme.dart';
import '../widgets/common.dart';

class CreateOrgScreen extends StatefulWidget {
  const CreateOrgScreen({super.key});
  @override
  State<CreateOrgScreen> createState() => _CreateOrgScreenState();
}

class _CreateOrgScreenState extends State<CreateOrgScreen> {
  final _formKey = GlobalKey<FormState>();
  final _name = TextEditingController();
  final _tagline = TextEditingController();
  final _industry = TextEditingController();
  final _phone = TextEditingController();
  final _email = TextEditingController();
  bool _busy = false;
  String? _error;

  @override
  void dispose() {
    for (final c in [_name, _tagline, _industry, _phone, _email]) {
      c.dispose();
    }
    super.dispose();
  }

  Future<void> _create() async {
    if (!_formKey.currentState!.validate()) return;
    final user = Session.user;
    if (user == null) return;
    setState(() { _busy = true; _error = null; });
    try {
      final o = Organization(
        name: _name.text.trim(),
        tagline: _tagline.text.trim(),
        industry: _industry.text.trim(),
        phone: _phone.text.trim(),
        email: _email.text.trim(),
      );
      final created = await Database.createOrg(ownerUserId: user.id, o: o);
      await auth.refreshOrgs(activate: created.id);
      if (!mounted) return;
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
          constraints: const BoxConstraints(maxWidth: 520),
          child: SingleChildScrollView(
            child: Container(
              margin: const EdgeInsets.all(24),
              padding: const EdgeInsets.all(32),
              decoration: BoxDecoration(
                color: Colors.white,
                borderRadius: BorderRadius.circular(16),
                border: Border.all(color: AppTheme.border),
              ),
              child: Form(
                key: _formKey,
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.stretch,
                  children: [
                    Container(
                      width: 56, height: 56,
                      decoration: BoxDecoration(
                        color: AppTheme.accent,
                        borderRadius: BorderRadius.circular(12),
                      ),
                      child: const Center(
                        child: Icon(Icons.business_outlined,
                            size: 28, color: Colors.white),
                      ),
                    ),
                    const SizedBox(height: 20),
                    Text('Create your organization',
                        style: Theme.of(context).textTheme.headlineSmall),
                    const SizedBox(height: 6),
                    Text(
                      'This is the workspace your quotes, invoices, and employee '
                      'records will belong to. You can edit details later.',
                      style: Theme.of(context).textTheme.bodySmall,
                    ),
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
                            style: const TextStyle(
                                color: Color(0xFF991B1B), fontSize: 13)),
                      ),
                      const SizedBox(height: 16),
                    ],
                    TField(label: 'Company name', controller: _name,
                        hint: 'e.g. Acme Pvt. Ltd.'),
                    const SizedBox(height: 12),
                    TField(label: 'Tagline (optional)', controller: _tagline),
                    const SizedBox(height: 12),
                    TField(label: 'Industry (optional)',
                        controller: _industry, hint: 'e.g. Consulting'),
                    const SizedBox(height: 12),
                    Row(children: [
                      Expanded(child: TField(label: 'Phone (optional)',
                          controller: _phone, keyboard: TextInputType.phone)),
                      const SizedBox(width: 12),
                      Expanded(child: TField(label: 'Email (optional)',
                          controller: _email,
                          keyboard: TextInputType.emailAddress)),
                    ]),
                    const SizedBox(height: 24),
                    ElevatedButton.icon(
                      onPressed: _busy ? null : _create,
                      icon: _busy
                          ? const SizedBox(
                              width: 16, height: 16,
                              child: CircularProgressIndicator(
                                  strokeWidth: 2, color: Colors.white))
                          : const Icon(Icons.add, size: 18),
                      label: Text(_busy ? 'Creating…' : 'Create organization'),
                    ),
                    const SizedBox(height: 8),
                    TextButton(
                      onPressed: _busy ? null : () => auth.signOut(),
                      child: const Text('Sign out'),
                    ),
                  ],
                ),
              ),
            ),
          ),
        ),
      ),
    );
  }
}

// Note: this screen relies on TField from widgets/common.dart. If it isn't
// exported there, replace with TextFormField inline.
