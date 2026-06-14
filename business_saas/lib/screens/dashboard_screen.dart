import 'package:flutter/material.dart';
import '../models/models.dart';
import '../services/database.dart';
import '../theme/app_theme.dart';
import '../widgets/common.dart';

class DashboardScreen extends StatefulWidget {
  const DashboardScreen({super.key});
  @override
  State<DashboardScreen> createState() => _DashboardScreenState();
}

class _DashboardScreenState extends State<DashboardScreen> {
  Organization? _org;
  DashboardStats _stats = const DashboardStats();
  bool _loading = true;
  String? _error;

  @override
  void initState() { super.initState(); _load(); }

  Future<void> _load() async {
    setState(() { _loading = true; _error = null; });
    try {
      final org = await Database.getOrganization();
      final stats = await Database.getStats();
      if (!mounted) return;
      setState(() { _org = org; _stats = stats; _loading = false; });
    } catch (e) {
      if (!mounted) return;
      setState(() { _error = e.toString(); _loading = false; });
    }
  }

  Future<void> _editOrg() async {
    final result = await showDialog<Organization>(
      context: context, builder: (_) => OrgEditDialog(existing: _org),
    );
    if (result == null) return;
    try {
      final saved = await Database.saveOrganization(result);
      if (!mounted) return;
      setState(() => _org = saved);
      showSnack(context, 'Organization saved');
    } catch (e) {
      if (mounted) showSnack(context, 'Error: $e');
    }
  }

  @override
  Widget build(BuildContext context) {
    final hasOrg = _org?.isSetup ?? false;
    return ModulePage(
      title: 'Overview',
      subtitle: hasOrg ? 'Your organization at a glance.' : 'Set up your organization to get started.',
      actions: [
        if (hasOrg)
          OutlinedButton.icon(
            onPressed: _editOrg,
            icon: const Icon(Icons.edit_outlined, size: 16),
            label: const Text('Edit details'),
          ),
      ],
      body: _loading
          ? const Padding(padding: EdgeInsets.all(40), child: Center(child: CircularProgressIndicator()))
          : Column(children: [
              if (_error != null) _ErrorBanner(error: _error!, onRetry: _load),
              if (!hasOrg) _OrgEmptyState(onSetup: _editOrg) else _OrgCard(org: _org!),
              const SizedBox(height: 16),
              _StatsRow(stats: _stats),
              const SizedBox(height: 24),
              Align(
                alignment: Alignment.centerLeft,
                child: Text('Quick actions', style: Theme.of(context).textTheme.titleMedium),
              ),
              const SizedBox(height: 12),
              const _QuickActions(),
            ]),
    );
  }
}

class _OrgEmptyState extends StatelessWidget {
  final VoidCallback onSetup;
  const _OrgEmptyState({required this.onSetup});
  @override
  Widget build(BuildContext context) {
    return Container(
      width: double.infinity, padding: const EdgeInsets.all(40),
      decoration: BoxDecoration(
        color: Colors.white, borderRadius: BorderRadius.circular(12),
        border: Border.all(color: AppTheme.border),
      ),
      child: Column(children: [
        Container(
          width: 56, height: 56,
          decoration: BoxDecoration(color: AppTheme.subtle, borderRadius: BorderRadius.circular(12)),
          child: const Icon(Icons.business_outlined, size: 28, color: AppTheme.accent),
        ),
        const SizedBox(height: 16),
        Text('Set up your organization', style: Theme.of(context).textTheme.titleMedium),
        const SizedBox(height: 4),
        Text(
          'Add your company details — they\'ll appear on every quote, invoice, and letter you generate.',
          textAlign: TextAlign.center,
          style: Theme.of(context).textTheme.bodySmall,
        ),
        const SizedBox(height: 20),
        ElevatedButton.icon(
          onPressed: onSetup,
          icon: const Icon(Icons.add, size: 18),
          label: const Text('Add organization details'),
        ),
      ]),
    );
  }
}

class _ErrorBanner extends StatelessWidget {
  final String error;
  final VoidCallback onRetry;
  const _ErrorBanner({required this.error, required this.onRetry});
  @override
  Widget build(BuildContext context) {
    return Container(
      margin: const EdgeInsets.only(bottom: 12), padding: const EdgeInsets.all(14),
      decoration: BoxDecoration(
        color: const Color(0xFFFEF2F2), borderRadius: BorderRadius.circular(8),
        border: Border.all(color: const Color(0xFFFECACA)),
      ),
      child: Row(children: [
        const Icon(Icons.cloud_off_outlined, size: 18, color: Color(0xFF991B1B)),
        const SizedBox(width: 10),
        Expanded(
          child: Text('Can\'t reach Turso — $error',
              style: const TextStyle(color: Color(0xFF991B1B), fontSize: 13)),
        ),
        TextButton(onPressed: onRetry, child: const Text('Retry')),
      ]),
    );
  }
}

class _OrgCard extends StatelessWidget {
  final Organization org;
  const _OrgCard({required this.org});
  @override
  Widget build(BuildContext context) {
    final items = <MapEntry<String, String>>[
      if (org.address.isNotEmpty) MapEntry('Address', org.address),
      if (org.phone.isNotEmpty) MapEntry('Phone', org.phone),
      if (org.email.isNotEmpty) MapEntry('Email', org.email),
      if (org.website.isNotEmpty) MapEntry('Website', org.website),
      if (org.taxId.isNotEmpty) MapEntry('Tax ID', org.taxId),
      if (org.registrationNumber.isNotEmpty) MapEntry('Registration', org.registrationNumber),
      if (org.foundedYear.isNotEmpty) MapEntry('Founded', org.foundedYear),
      if (org.companySize.isNotEmpty) MapEntry('Company size', org.companySize),
    ];
    return Container(
      decoration: BoxDecoration(
        color: Colors.white, borderRadius: BorderRadius.circular(12),
        border: Border.all(color: AppTheme.border),
      ),
      padding: const EdgeInsets.all(28),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Row(children: [
            _Logo(name: org.name),
            const SizedBox(width: 18),
            Expanded(
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text(org.name,
                      style: const TextStyle(fontSize: 22, fontWeight: FontWeight.w700, color: AppTheme.text)),
                  const SizedBox(height: 4),
                  Wrap(spacing: 8, runSpacing: 4, crossAxisAlignment: WrapCrossAlignment.center, children: [
                    if (org.tagline.isNotEmpty)
                      Text(org.tagline, style: Theme.of(context).textTheme.bodySmall),
                    if (org.tagline.isNotEmpty && org.industry.isNotEmpty)
                      const Text('·', style: TextStyle(color: AppTheme.muted)),
                    if (org.industry.isNotEmpty)
                      Container(
                        padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 3),
                        decoration: BoxDecoration(color: AppTheme.subtle, borderRadius: BorderRadius.circular(10)),
                        child: Text(org.industry,
                            style: const TextStyle(fontSize: 11.5, fontWeight: FontWeight.w600, color: AppTheme.text)),
                      ),
                  ]),
                ],
              ),
            ),
          ]),
          const SizedBox(height: 24),
          const Divider(height: 1),
          const SizedBox(height: 20),
          if (items.isEmpty)
            Text(
              'No additional details yet — click "Edit details" to add them.',
              style: Theme.of(context).textTheme.bodySmall,
            )
          else
            LayoutBuilder(builder: (_, c) {
              final cols = c.maxWidth > 900 ? 4 : c.maxWidth > 560 ? 2 : 1;
              return GridView.count(
                shrinkWrap: true, physics: const NeverScrollableScrollPhysics(),
                crossAxisCount: cols, mainAxisSpacing: 20, crossAxisSpacing: 24,
                childAspectRatio: cols == 1 ? 6 : 3.2,
                children: [for (final e in items) _DetailField(label: e.key, value: e.value)],
              );
            }),
        ],
      ),
    );
  }
}

class _Logo extends StatelessWidget {
  final String name;
  const _Logo({required this.name});
  String get _initials {
    final parts = name.trim().split(RegExp(r'\s+'));
    if (parts.isEmpty || parts.first.isEmpty) return '?';
    if (parts.length == 1) return parts.first.substring(0, 1).toUpperCase();
    return (parts.first.substring(0, 1) + parts.last.substring(0, 1)).toUpperCase();
  }
  @override
  Widget build(BuildContext context) {
    return Container(
      width: 64, height: 64,
      decoration: BoxDecoration(color: AppTheme.accent, borderRadius: BorderRadius.circular(12)),
      child: Center(child: Text(_initials,
          style: const TextStyle(color: Colors.white, fontSize: 22, fontWeight: FontWeight.w700))),
    );
  }
}

class _DetailField extends StatelessWidget {
  final String label;
  final String value;
  const _DetailField({required this.label, required this.value});
  @override
  Widget build(BuildContext context) {
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start, mainAxisAlignment: MainAxisAlignment.center,
      children: [
        Text(label.toUpperCase(),
            style: const TextStyle(fontSize: 10.5, fontWeight: FontWeight.w600, letterSpacing: 0.6, color: AppTheme.muted)),
        const SizedBox(height: 4),
        Text(value,
            style: const TextStyle(fontSize: 13.5, fontWeight: FontWeight.w500, color: AppTheme.text),
            maxLines: 2, overflow: TextOverflow.ellipsis),
      ],
    );
  }
}

class _StatsRow extends StatelessWidget {
  final DashboardStats stats;
  const _StatsRow({required this.stats});
  @override
  Widget build(BuildContext context) {
    return LayoutBuilder(builder: (_, c) {
      final cols = c.maxWidth > 700 ? 3 : 1;
      return GridView.count(
        shrinkWrap: true, physics: const NeverScrollableScrollPhysics(),
        crossAxisCount: cols, mainAxisSpacing: 12, crossAxisSpacing: 12,
        childAspectRatio: cols == 1 ? 5 : 3,
        children: [
          _StatCard(icon: Icons.people_alt_outlined, label: 'Employees', value: stats.employees.toString()),
          _StatCard(icon: Icons.request_quote_outlined, label: 'Quotes', value: stats.quotes.toString()),
          _StatCard(icon: Icons.receipt_long_outlined, label: 'Invoices', value: stats.invoices.toString()),
        ],
      );
    });
  }
}

class _StatCard extends StatelessWidget {
  final IconData icon;
  final String label;
  final String value;
  const _StatCard({required this.icon, required this.label, required this.value});
  @override
  Widget build(BuildContext context) {
    return Container(
      decoration: BoxDecoration(
        color: Colors.white, borderRadius: BorderRadius.circular(12),
        border: Border.all(color: AppTheme.border),
      ),
      padding: const EdgeInsets.all(20),
      child: Row(children: [
        Container(
          width: 40, height: 40,
          decoration: BoxDecoration(color: AppTheme.subtle, borderRadius: BorderRadius.circular(8)),
          child: Icon(icon, size: 20, color: AppTheme.accent),
        ),
        const SizedBox(width: 14),
        Expanded(
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start, mainAxisAlignment: MainAxisAlignment.center,
            children: [
              Text(value,
                  style: const TextStyle(fontSize: 22, fontWeight: FontWeight.w700, color: AppTheme.text)),
              Text(label, style: Theme.of(context).textTheme.bodySmall),
            ],
          ),
        ),
      ]),
    );
  }
}

class _QuickActions extends StatelessWidget {
  const _QuickActions();
  static const _tiles = [
    _Tile('Quotes', Icons.request_quote_outlined, 'Generate client quotes with line items & tax'),
    _Tile('Invoices', Icons.receipt_long_outlined, 'Bill clients with due dates & totals'),
    _Tile('Employees', Icons.people_alt_outlined, 'Add, edit, and manage your team'),
    _Tile('Offer Letter', Icons.mail_outline, 'Create formal offer letters in seconds'),
    _Tile('Letters', Icons.description_outlined, 'Experience, warning, appreciation & more'),
  ];
  @override
  Widget build(BuildContext context) {
    return LayoutBuilder(builder: (_, c) {
      final cols = c.maxWidth > 1100 ? 3 : c.maxWidth > 720 ? 2 : 1;
      return GridView.count(
        shrinkWrap: true, physics: const NeverScrollableScrollPhysics(),
        crossAxisCount: cols, mainAxisSpacing: 12, crossAxisSpacing: 12, childAspectRatio: 2.8,
        children: [for (final t in _tiles) _TileCard(t)],
      );
    });
  }
}

class _Tile {
  final String title;
  final IconData icon;
  final String desc;
  const _Tile(this.title, this.icon, this.desc);
}

class _TileCard extends StatelessWidget {
  final _Tile t;
  const _TileCard(this.t);
  @override
  Widget build(BuildContext context) {
    return Container(
      decoration: BoxDecoration(
        color: Colors.white, borderRadius: BorderRadius.circular(12),
        border: Border.all(color: AppTheme.border),
      ),
      padding: const EdgeInsets.all(20),
      child: Row(children: [
        Container(
          width: 44, height: 44,
          decoration: BoxDecoration(color: AppTheme.subtle, borderRadius: BorderRadius.circular(10)),
          child: Icon(t.icon, color: AppTheme.accent, size: 22),
        ),
        const SizedBox(width: 14),
        Expanded(
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start, mainAxisAlignment: MainAxisAlignment.center,
            children: [
              Text(t.title, style: Theme.of(context).textTheme.titleMedium),
              const SizedBox(height: 4),
              Text(t.desc, style: Theme.of(context).textTheme.bodySmall,
                  maxLines: 2, overflow: TextOverflow.ellipsis),
            ],
          ),
        ),
      ]),
    );
  }
}

class OrgEditDialog extends StatefulWidget {
  final Organization? existing;
  const OrgEditDialog({super.key, this.existing});
  @override
  State<OrgEditDialog> createState() => _OrgEditDialogState();
}

class _OrgEditDialogState extends State<OrgEditDialog> {
  late final Organization _o = widget.existing?.copy() ?? Organization();
  late final _name = TextEditingController(text: _o.name);
  late final _tagline = TextEditingController(text: _o.tagline);
  late final _industry = TextEditingController(text: _o.industry);
  late final _address = TextEditingController(text: _o.address);
  late final _phone = TextEditingController(text: _o.phone);
  late final _email = TextEditingController(text: _o.email);
  late final _website = TextEditingController(text: _o.website);
  late final _taxId = TextEditingController(text: _o.taxId);
  late final _regNo = TextEditingController(text: _o.registrationNumber);
  late final _founded = TextEditingController(text: _o.foundedYear);
  static const _sizes = ['1-10', '11-50', '51-200', '201-500', '501-1000', '1000+'];

  @override
  void dispose() {
    for (final c in [_name, _tagline, _industry, _address, _phone, _email,
        _website, _taxId, _regNo, _founded]) { c.dispose(); }
    super.dispose();
  }

  void _apply() {
    _o..name = _name.text.trim()
      ..tagline = _tagline.text.trim()
      ..industry = _industry.text.trim()
      ..address = _address.text.trim()
      ..phone = _phone.text.trim()
      ..email = _email.text.trim()
      ..website = _website.text.trim()
      ..taxId = _taxId.text.trim()
      ..registrationNumber = _regNo.text.trim()
      ..foundedYear = _founded.text.trim();
  }

  @override
  Widget build(BuildContext context) {
    final isEdit = widget.existing?.isSetup ?? false;
    return Dialog(
      shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(12)),
      child: ConstrainedBox(
        constraints: const BoxConstraints(maxWidth: 640, maxHeight: 720),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Padding(
              padding: const EdgeInsets.fromLTRB(24, 24, 24, 16),
              child: Row(children: [
                Expanded(child: Text(isEdit ? 'Edit organization' : 'Set up organization',
                    style: Theme.of(context).textTheme.titleMedium)),
                IconButton(onPressed: () => Navigator.pop(context),
                    icon: const Icon(Icons.close, size: 20), color: AppTheme.muted),
              ]),
            ),
            const Divider(height: 1),
            Flexible(
              child: SingleChildScrollView(
                padding: const EdgeInsets.fromLTRB(24, 20, 24, 20),
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.stretch,
                  children: [
                    _section('Basics'),
                    TField(label: 'Company name', controller: _name),
                    const SizedBox(height: 12),
                    TField(label: 'Tagline (optional)', controller: _tagline,
                        hint: 'e.g. "Modern software for small teams"'),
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
                      Expanded(child: TField(label: 'Founded year', controller: _founded,
                          keyboard: TextInputType.number, hint: 'e.g. 2020')),
                      const SizedBox(width: 12),
                      Expanded(
                        child: Labeled(
                          label: 'Company size',
                          child: DropdownButtonFormField<String>(
                            value: _sizes.contains(_o.companySize) ? _o.companySize : null,
                            hint: const Text('Select'),
                            items: [for (final s in _sizes) DropdownMenuItem(value: s, child: Text('$s employees'))],
                            onChanged: (v) => setState(() => _o.companySize = v ?? ''),
                          ),
                        ),
                      ),
                    ]),
                  ],
                ),
              ),
            ),
            const Divider(height: 1),
            Padding(
              padding: const EdgeInsets.all(20),
              child: Row(
                mainAxisAlignment: MainAxisAlignment.end,
                children: [
                  OutlinedButton(onPressed: () => Navigator.pop(context), child: const Text('Cancel')),
                  const SizedBox(width: 12),
                  ElevatedButton(
                    onPressed: () {
                      _apply();
                      if (_o.name.isEmpty) { showSnack(context, 'Company name is required'); return; }
                      Navigator.pop(context, _o);
                    },
                    child: Text(isEdit ? 'Save changes' : 'Create organization'),
                  ),
                ],
              ),
            ),
          ],
        ),
      ),
    );
  }

  Widget _section(String title) => Padding(
        padding: const EdgeInsets.only(bottom: 12),
        child: Text(title.toUpperCase(),
            style: const TextStyle(fontSize: 11, fontWeight: FontWeight.w700, letterSpacing: 0.8, color: AppTheme.muted)),
      );
}
