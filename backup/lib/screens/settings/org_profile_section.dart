import 'package:flutter/material.dart';
import '../../models/models.dart';
import '../../services/database.dart';
import '../../theme/app_theme.dart';
import '../../widgets/common.dart';

/// Company identity fields -- who the org is. Financial defaults (currency,
/// bank details, numbering) live in General Preferences instead; branding
/// assets live in Branding.
class OrgProfileSection extends StatefulWidget {
  const OrgProfileSection({super.key});
  @override
  State<OrgProfileSection> createState() => _OrgProfileSectionState();
}

class _OrgProfileSectionState extends State<OrgProfileSection> {
  Organization? _org;
  bool _loading = true;
  bool _saving = false;
  String? _error;

  late final TextEditingController _name;
  late final TextEditingController _tagline;
  late final TextEditingController _industry;
  late final TextEditingController _address;
  late final TextEditingController _phone;
  late final TextEditingController _email;
  late final TextEditingController _website;
  late final TextEditingController _taxId;
  late final TextEditingController _regNo;
  late final TextEditingController _founded;

  static const _sizes = ['1-10', '11-50', '51-200', '201-500', '501-1000', '1000+'];

  @override
  void initState() {
    super.initState();
    _name = TextEditingController();
    _tagline = TextEditingController();
    _industry = TextEditingController();
    _address = TextEditingController();
    _phone = TextEditingController();
    _email = TextEditingController();
    _website = TextEditingController();
    _taxId = TextEditingController();
    _regNo = TextEditingController();
    _founded = TextEditingController();
    _load();
  }

  Future<void> _load() async {
    setState(() {
      _loading = true;
      _error = null;
    });
    try {
      final org = await Database.getOrganization() ?? Organization();
      _name.text = org.name;
      _tagline.text = org.tagline;
      _industry.text = org.industry;
      _address.text = org.address;
      _phone.text = org.phone;
      _email.text = org.email;
      _website.text = org.website;
      _taxId.text = org.taxId;
      _regNo.text = org.registrationNumber;
      _founded.text = org.foundedYear;
      if (!mounted) return;
      setState(() {
        _org = org;
        _loading = false;
      });
    } catch (e) {
      if (!mounted) return;
      setState(() {
        _error = e.toString();
        _loading = false;
      });
    }
  }

  @override
  void dispose() {
    for (final c in [_name, _tagline, _industry, _address, _phone, _email, _website, _taxId, _regNo, _founded]) {
      c.dispose();
    }
    super.dispose();
  }

  Future<void> _save() async {
    final org = _org;
    if (org == null) return;
    org
      ..name = _name.text.trim()
      ..tagline = _tagline.text.trim()
      ..industry = _industry.text.trim()
      ..address = _address.text.trim()
      ..phone = _phone.text.trim()
      ..email = _email.text.trim()
      ..website = _website.text.trim()
      ..taxId = _taxId.text.trim()
      ..registrationNumber = _regNo.text.trim()
      ..foundedYear = _founded.text.trim();
    if (org.name.isEmpty) {
      showSnack(context, 'Company name is required');
      return;
    }
    setState(() => _saving = true);
    try {
      final saved = await Database.saveOrganization(org);
      if (!mounted) return;
      setState(() {
        _org = saved;
        _saving = false;
      });
      showSnack(context, 'Organization profile updated');
    } catch (e) {
      if (!mounted) return;
      setState(() => _saving = false);
      showSnack(context, 'Error: $e');
    }
  }

  @override
  Widget build(BuildContext context) {
    if (_loading) return const Center(child: CircularProgressIndicator());
    if (_error != null) return Center(child: Text('Error: $_error', style: TextStyle(color: AppTheme.danger)));
    final org = _org!;
    return ModulePage(
      title: 'Organization Profile',
      subtitle: 'Your company\'s identity -- used across quotes, invoices, and letters.',
      actions: [
        ElevatedButton(
          onPressed: _saving ? null : _save,
          style: ElevatedButton.styleFrom(
            backgroundColor: AppTheme.accent,
            foregroundColor: Colors.white,
            elevation: 0,
            padding: const EdgeInsets.symmetric(horizontal: 16),
          ),
          child: Text(_saving ? 'Saving…' : 'Save changes'),
        ),
      ],
      body: SectionCard(
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            _section('Basics'),
            TField(label: 'Company name', controller: _name),
            const SizedBox(height: 12),
            TField(label: 'Tagline (optional)', controller: _tagline, hint: 'e.g. "Modern software for small teams"'),
            const SizedBox(height: 12),
            TField(label: 'Industry', controller: _industry, hint: 'e.g. SaaS, Consulting, Retail'),
            const SizedBox(height: 20),
            _section('Contact'),
            TField(label: 'Address', controller: _address, lines: 2),
            const SizedBox(height: 12),
            Row(children: [
              Expanded(child: TField(label: 'Phone', controller: _phone, keyboard: TextInputType.phone)),
              const SizedBox(width: 12),
              Expanded(child: TField(label: 'Email', controller: _email, keyboard: TextInputType.emailAddress)),
            ]),
            const SizedBox(height: 12),
            TField(label: 'Website', controller: _website, keyboard: TextInputType.url, hint: 'https://'),
            const SizedBox(height: 20),
            _section('Legal & registration'),
            Row(children: [
              Expanded(child: TField(label: 'Tax ID / GSTIN', controller: _taxId)),
              const SizedBox(width: 12),
              Expanded(child: TField(label: 'Registration number', controller: _regNo)),
            ]),
            const SizedBox(height: 20),
            _section('Company info'),
            Row(children: [
              Expanded(
                child: TField(
                  label: 'Founded year',
                  controller: _founded,
                  keyboard: TextInputType.number,
                  hint: 'e.g. 2020',
                ),
              ),
              const SizedBox(width: 12),
              Expanded(
                child: Labeled(
                  label: 'Company size',
                  child: DropdownButtonFormField<String>(
                    initialValue: _sizes.contains(org.companySize) ? org.companySize : null,
                    hint: const Text('Select'),
                    items: [for (final s in _sizes) DropdownMenuItem(value: s, child: Text('$s employees'))],
                    onChanged: (v) => setState(() => org.companySize = v ?? ''),
                  ),
                ),
              ),
            ]),
          ],
        ),
      ),
    );
  }

  Widget _section(String title) => Padding(
        padding: const EdgeInsets.only(bottom: 12),
        child: Text(title.toUpperCase(),
            style: TextStyle(fontSize: 11.5, fontWeight: FontWeight.w700, letterSpacing: 0.8, color: AppTheme.muted)),
      );
}
