import 'package:flutter/material.dart';
import '../main.dart' show auth;
import '../models/models.dart';
import '../services/database.dart';
import '../services/session.dart';
import '../theme/app_theme.dart';
import '../widgets/common.dart';
import '../widgets/deleted_orgs_panel.dart';

/// One business preset configuration
class BusinessTypePreset {
  final String id;
  final String title;
  final String subtitle;
  final String badge;
  final IconData icon;
  final List<String> defaultModules;
  final int defaultDueDays;
  final String defaultPaymentTerms;
  final double defaultRetentionPercent;

  const BusinessTypePreset({
    required this.id,
    required this.title,
    required this.subtitle,
    required this.badge,
    required this.icon,
    required this.defaultModules,
    required this.defaultDueDays,
    required this.defaultPaymentTerms,
    this.defaultRetentionPercent = 0.0,
  });
}

/// Module description for Step 2
class ModuleInfo {
  final String id;
  final String name;
  final String description;
  final IconData icon;
  final bool isCore;

  const ModuleInfo({
    required this.id,
    required this.name,
    required this.description,
    required this.icon,
    this.isCore = false,
  });
}

class CreateOrgScreen extends StatefulWidget {
  const CreateOrgScreen({super.key});

  @override
  State<CreateOrgScreen> createState() => _CreateOrgScreenState();
}

class _CreateOrgScreenState extends State<CreateOrgScreen> {
  int _currentStep = 0; // 0 = Business Type, 1 = Modules, 2 = Details

  // Available Presets
  static const List<BusinessTypePreset> _presets = [
    BusinessTypePreset(
      id: 'subcontractor',
      title: 'Subcontracting & Construction',
      subtitle: 'Progress milestone claims, 5% retention withholding, site expenses & doc stamper.',
      badge: 'Recommended for Trades & Builders',
      icon: Icons.construction_rounded,
      defaultModules: ['dashboard', 'projects', 'clients', 'quotes', 'invoices', 'payments', 'doc_stamper'],
      defaultDueDays: 30,
      defaultPaymentTerms: 'Net 30 Days. 5% Retention withheld until practical completion.',
      defaultRetentionPercent: 5.0,
    ),
    BusinessTypePreset(
      id: 'agency',
      title: 'Digital Agency & IT Consulting',
      subtitle: 'Client proposals, 50/50 advance split, project sprints, and team directory.',
      badge: 'Recommended for Software & Creative',
      icon: Icons.laptop_chromebook_rounded,
      defaultModules: ['dashboard', 'projects', 'clients', 'quotes', 'invoices', 'payments', 'team', 'employees'],
      defaultDueDays: 15,
      defaultPaymentTerms: '50% Advance on project kickoff, 50% upon final delivery.',
      defaultRetentionPercent: 0.0,
    ),
    BusinessTypePreset(
      id: 'professional',
      title: 'Professional Services',
      subtitle: 'Client KYC, formal engagement letters, tax invoicing, and official company seals.',
      badge: 'Recommended for Legal & Accounting',
      icon: Icons.account_balance_rounded,
      defaultModules: ['dashboard', 'clients', 'quotes', 'invoices', 'payments', 'letters', 'doc_stamper', 'team'],
      defaultDueDays: 14,
      defaultPaymentTerms: 'Payment due within 14 days of invoice date.',
      defaultRetentionPercent: 0.0,
    ),
    BusinessTypePreset(
      id: 'retail',
      title: 'Direct Sales & Quick Retail',
      subtitle: 'Direct tax invoices, walk-in counter sales, and fast receipt dispatch.',
      badge: 'Recommended for Shops & Counters',
      icon: Icons.point_of_sale_rounded,
      defaultModules: ['dashboard', 'clients', 'invoices', 'payments'],
      defaultDueDays: 0,
      defaultPaymentTerms: 'Due upon receipt.',
      defaultRetentionPercent: 0.0,
    ),
    BusinessTypePreset(
      id: 'custom',
      title: 'Custom Setup',
      subtitle: 'Open module selection. Tailor every workflow to your exact requirements.',
      badge: 'Full Suite',
      icon: Icons.tune_rounded,
      defaultModules: [
        'dashboard', 'projects', 'clients', 'quotes', 'invoices',
        'payments', 'employees', 'team', 'letters', 'doc_stamper'
      ],
      defaultDueDays: 15,
      defaultPaymentTerms: 'Net 15 Days.',
      defaultRetentionPercent: 0.0,
    ),
  ];

  static const List<ModuleInfo> _allModules = [
    ModuleInfo(
      id: 'dashboard',
      name: 'Dashboard & Analytics',
      description: 'Cashflow overview, overdue receivables, and billing targets.',
      icon: Icons.grid_view_rounded,
      isCore: true,
    ),
    ModuleInfo(
      id: 'projects',
      name: 'Projects & Milestones',
      description: 'Track contracts, milestone billing, site costs, and job profitability.',
      icon: Icons.folder_open_rounded,
    ),
    ModuleInfo(
      id: 'clients',
      name: 'Client Directory (CRM)',
      description: 'Customer contact info, billing addresses, and payment histories.',
      icon: Icons.corporate_fare_rounded,
    ),
    ModuleInfo(
      id: 'quotes',
      name: 'Quotes & Proposals',
      description: 'Create estimates and convert them into projects or invoices in 1 click.',
      icon: Icons.request_quote_rounded,
    ),
    ModuleInfo(
      id: 'invoices',
      name: 'Invoicing Engine',
      description: 'Tax/VAT invoices, retention withholding, and PDF generation.',
      icon: Icons.receipt_long_rounded,
    ),
    ModuleInfo(
      id: 'payments',
      name: 'Payments Received',
      description: 'Record settlements, partial payments, and track outstanding balance.',
      icon: Icons.payments_rounded,
    ),
    ModuleInfo(
      id: 'doc_stamper',
      name: 'Doc Stamper & Signer',
      description: 'Visually apply official company stamps and authorized signatures to PDFs.',
      icon: Icons.verified_rounded,
    ),
    ModuleInfo(
      id: 'team',
      name: 'Team & Accounts',
      description: 'Manage app user accounts and role permissions (Admin, Member, Viewer).',
      icon: Icons.admin_panel_settings_rounded,
    ),
    ModuleInfo(
      id: 'employees',
      name: 'Staff & Employees (HR)',
      description: 'Staff directory, salary records, passport numbers, and nationality tracking.',
      icon: Icons.badge_rounded,
    ),
    ModuleInfo(
      id: 'letters',
      name: 'HR Letter Generator',
      description: 'Generate branded Offer Letters, Experience Certificates, and Relieving Letters.',
      icon: Icons.article_rounded,
    ),
  ];

  // Selected state
  late BusinessTypePreset _selectedPreset;
  late Set<String> _enabledModules;

  // Form controllers (Step 3)
  final _formKey = GlobalKey<FormState>();
  final _name = TextEditingController();
  final _tagline = TextEditingController();
  final _industry = TextEditingController();
  final _phone = TextEditingController();
  final _email = TextEditingController();
  final _taxId = TextEditingController();
  String _selectedCurrency = '₹';

  static const List<Map<String, String>> _currencyOptions = [
    {'symbol': '₹', 'label': '₹ INR (India)'},
    {'symbol': '\$', 'label': '\$ USD (US/Intl)'},
    {'symbol': '€', 'label': '€ EUR (Europe)'},
    {'symbol': '£', 'label': '£ GBP (UK)'},
    {'symbol': 'د.إ', 'label': 'AED (UAE)'},
    {'symbol': 'ر.س', 'label': 'SAR (Saudi)'},
  ];

  bool _busy = false;
  String? _error;

  @override
  void initState() {
    super.initState();
    _selectedPreset = _presets.first;
    _enabledModules = Set.from(_selectedPreset.defaultModules);
  }

  @override
  void dispose() {
    for (final c in [_name, _tagline, _industry, _phone, _email, _taxId]) {
      c.dispose();
    }
    super.dispose();
  }

  void _onSelectPreset(BusinessTypePreset preset) {
    setState(() {
      _selectedPreset = preset;
      _enabledModules = Set.from(preset.defaultModules);
      if (preset.id == 'agency' || preset.id == 'professional') {
        _selectedCurrency = '\$';
      } else {
        _selectedCurrency = '₹';
      }
    });
  }

  void _toggleModule(String moduleId, bool enabled) {
    if (moduleId == 'dashboard') return; // Core module
    setState(() {
      if (enabled) {
        _enabledModules.add(moduleId);
      } else {
        _enabledModules.remove(moduleId);
      }
    });
  }

  Future<void> _create() async {
    if (!_formKey.currentState!.validate()) return;
    final user = Session.user;
    if (user == null) return;
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      final o = Organization(
        name: _name.text.trim(),
        tagline: _tagline.text.trim(),
        industry: _industry.text.trim(),
        phone: _phone.text.trim(),
        email: _email.text.trim(),
        currency: _selectedCurrency,
        taxId: _taxId.text.trim(),
        defaultDueDays: _selectedPreset.defaultDueDays,
        defaultPaymentTerms: _selectedPreset.defaultPaymentTerms,
        businessType: _selectedPreset.id,
        metaJson: {
          'default_retention_percent': _selectedPreset.defaultRetentionPercent,
        },
      );
      final created = await Database.createOrg(
        ownerUserId: user.id,
        o: o,
        businessType: _selectedPreset.id,
        metaJson: {
          'default_retention_percent': _selectedPreset.defaultRetentionPercent,
        },
        enabledModules: _enabledModules.toList(),
      );
      await auth.refreshOrgs(activate: created.id);
    } catch (e) {
      if (!mounted) return;
      setState(() {
        _busy = false;
        _error = e.toString();
      });
    }
  }

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final isDark = theme.brightness == Brightness.dark;

    return Scaffold(
      backgroundColor: isDark ? const Color(0xFF0F172A) : const Color(0xFFF8FAFC),
      body: SafeArea(
        child: Center(
          child: ConstrainedBox(
            constraints: const BoxConstraints(maxWidth: 760),
            child: SingleChildScrollView(
              padding: const EdgeInsets.symmetric(horizontal: 20, vertical: 24),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.stretch,
                children: [
                  // App Branding Header
                  Center(
                    child: Row(
                      mainAxisSize: MainAxisSize.min,
                      children: [
                        Container(
                          width: 36,
                          height: 36,
                          padding: const EdgeInsets.all(4),
                          decoration: BoxDecoration(
                            color: isDark ? Colors.white.withOpacity(0.08) : Colors.black.withOpacity(0.04),
                            borderRadius: BorderRadius.circular(8),
                            border: Border.all(
                              color: isDark ? Colors.white.withOpacity(0.12) : Colors.black.withOpacity(0.08),
                            ),
                          ),
                          child: Image.asset(
                            'assets/logo.png',
                            fit: BoxFit.contain,
                          ),
                        ),
                        const SizedBox(width: 10),
                        Text(
                          'ROOK',
                          style: TextStyle(
                            fontSize: 18,
                            fontWeight: FontWeight.w800,
                            letterSpacing: 1.5,
                            color: theme.colorScheme.onSurface,
                          ),
                        ),
                      ],
                    ),
                  ),
                  const SizedBox(height: 24),

                  // An owner who deleted an organization by mistake can bring it back from here.
                  if (_currentStep == 0) const DeletedOrgsPanel(),

                  // Stepper Progress Indicator
                  _buildStepperHeader(context),
                  const SizedBox(height: 24),

                  // Main Wizard Card
                  Container(
                    padding: const EdgeInsets.all(28),
                    decoration: BoxDecoration(
                      color: isDark ? const Color(0xFF1E293B) : Colors.white,
                      borderRadius: BorderRadius.circular(16),
                      border: Border.all(
                        color: isDark ? const Color(0xFF334155) : const Color(0xFFE2E8F0),
                      ),
                      boxShadow: [
                        BoxShadow(
                          color: Colors.black.withOpacity(0.04),
                          blurRadius: 16,
                          offset: const Offset(0, 4),
                        ),
                      ],
                    ),
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.stretch,
                      children: [
                        if (_error != null) ...[
                          Container(
                            padding: const EdgeInsets.all(12),
                            decoration: BoxDecoration(
                              color: const Color(0xFFFEF2F2),
                              borderRadius: BorderRadius.circular(8),
                              border: Border.all(color: const Color(0xFFFECACA)),
                            ),
                            child: Row(
                              children: [
                                const Icon(Icons.error_outline, size: 18, color: Color(0xFF991B1B)),
                                const SizedBox(width: 8),
                                Expanded(
                                  child: Text(_error!,
                                      style: const TextStyle(
                                          color: Color(0xFF991B1B), fontSize: 13)),
                                ),
                              ],
                            ),
                          ),
                          const SizedBox(height: 20),
                        ],

                        // Step Content
                        if (_currentStep == 0) _buildStep1BusinessType(context),
                        if (_currentStep == 1) _buildStep2ModulesReview(context),
                        if (_currentStep == 2) _buildStep3CompanyDetails(context),

                        const SizedBox(height: 28),

                        // Wizard Navigation Actions
                        Row(
                          mainAxisAlignment: MainAxisAlignment.spaceBetween,
                          children: [
                            if (_currentStep > 0)
                              OutlinedButton.icon(
                                onPressed: _busy ? null : () => setState(() => _currentStep--),
                                icon: const Icon(Icons.arrow_back, size: 16),
                                label: const Text('Back'),
                                style: OutlinedButton.styleFrom(
                                  padding: const EdgeInsets.symmetric(horizontal: 18, vertical: 14),
                                  shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(8)),
                                ),
                              )
                            else
                              TextButton(
                                onPressed: _busy ? null : () => auth.signOut(),
                                child: const Text('Sign out'),
                              ),
                            ElevatedButton.icon(
                              onPressed: _busy
                                  ? null
                                  : () {
                                      if (_currentStep < 2) {
                                        setState(() => _currentStep++);
                                      } else {
                                        _create();
                                      }
                                    },
                              icon: _busy
                                  ? const SizedBox(
                                      width: 16,
                                      height: 16,
                                      child: CircularProgressIndicator(
                                          strokeWidth: 2, color: Colors.white),
                                    )
                                  : Icon(
                                      _currentStep == 2 ? Icons.check_circle_outline : Icons.arrow_forward,
                                      size: 18,
                                    ),
                              label: Text(_busy
                                  ? 'Creating Workspace…'
                                  : (_currentStep == 2 ? 'Launch Workspace' : 'Continue')),
                              style: ElevatedButton.styleFrom(
                                padding: const EdgeInsets.symmetric(horizontal: 24, vertical: 14),
                                shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(8)),
                                backgroundColor: AppTheme.accent,
                                foregroundColor: Colors.white,
                              ),
                            ),
                          ],
                        ),
                      ],
                    ),
                  ),
                ],
              ),
            ),
          ),
        ),
      ),
    );
  }

  // --------------------------------------------------------------------------
  // Stepper Header
  // --------------------------------------------------------------------------
  Widget _buildStepperHeader(BuildContext context) {
    final steps = ['Business Type', 'Modules', 'Company Details'];
    final theme = Theme.of(context);

    return Row(
      children: List.generate(steps.length * 2 - 1, (index) {
        if (index.isOdd) {
          final stepBefore = index ~/ 2;
          final isCompleted = _currentStep > stepBefore;
          return Expanded(
            child: Container(
              height: 2,
              color: isCompleted ? AppTheme.accent : theme.dividerColor.withOpacity(0.15),
            ),
          );
        }
        final stepIndex = index ~/ 2;
        final isActive = _currentStep == stepIndex;
        final isCompleted = _currentStep > stepIndex;

        return Row(
          mainAxisSize: MainAxisSize.min,
          children: [
            Container(
              width: 28,
              height: 28,
              decoration: BoxDecoration(
                shape: BoxShape.circle,
                color: isCompleted
                    ? AppTheme.accent
                    : (isActive ? AppTheme.accent : theme.dividerColor.withOpacity(0.1)),
                border: Border.all(
                  color: isActive ? AppTheme.accent : Colors.transparent,
                  width: 2,
                ),
              ),
              child: Center(
                child: isCompleted
                    ? const Icon(Icons.check, size: 14, color: Colors.white)
                    : Text(
                        '${stepIndex + 1}',
                        style: TextStyle(
                          fontSize: 12,
                          fontWeight: FontWeight.bold,
                          color: isActive || isCompleted
                              ? Colors.white
                              : theme.colorScheme.onSurfaceVariant,
                        ),
                      ),
              ),
            ),
            const SizedBox(width: 8),
            Text(
              steps[stepIndex],
              style: TextStyle(
                fontSize: 13,
                fontWeight: isActive ? FontWeight.bold : FontWeight.w500,
                color: isActive ? theme.colorScheme.onSurface : theme.colorScheme.onSurfaceVariant,
              ),
            ),
          ],
        );
      }),
    );
  }

  // --------------------------------------------------------------------------
  // Step 1: Business Type Selector
  // --------------------------------------------------------------------------
  Widget _buildStep1BusinessType(BuildContext context) {
    final theme = Theme.of(context);

    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Text(
          'What type of business are you setting up?',
          style: theme.textTheme.titleLarge?.copyWith(fontWeight: FontWeight.bold),
        ),
        const SizedBox(height: 6),
        Text(
          'We configure your active modules, payment terms, and document workflows based on your trade.',
          style: theme.textTheme.bodyMedium?.copyWith(color: theme.colorScheme.onSurfaceVariant),
        ),
        const SizedBox(height: 20),

        ListView.separated(
          shrinkWrap: true,
          physics: const NeverScrollableScrollPhysics(),
          itemCount: _presets.length,
          separatorBuilder: (_, __) => const SizedBox(height: 12),
          itemBuilder: (context, i) {
            final p = _presets[i];
            final isSelected = _selectedPreset.id == p.id;

            return InkWell(
              onTap: () => _onSelectPreset(p),
              borderRadius: BorderRadius.circular(12),
              child: Container(
                padding: const EdgeInsets.all(16),
                decoration: BoxDecoration(
                  borderRadius: BorderRadius.circular(12),
                  border: Border.all(
                    color: isSelected ? AppTheme.accent : theme.dividerColor.withOpacity(0.2),
                    width: isSelected ? 2 : 1,
                  ),
                  color: isSelected ? AppTheme.accent.withOpacity(0.04) : Colors.transparent,
                ),
                child: Row(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Container(
                      padding: const EdgeInsets.all(10),
                      decoration: BoxDecoration(
                        color: isSelected
                            ? AppTheme.accent.withOpacity(0.12)
                            : theme.colorScheme.surfaceVariant.withOpacity(0.5),
                        borderRadius: BorderRadius.circular(10),
                      ),
                      child: Icon(p.icon,
                          color: isSelected ? AppTheme.accent : theme.colorScheme.onSurfaceVariant,
                          size: 24),
                    ),
                    const SizedBox(width: 14),
                    Expanded(
                      child: Column(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [
                          Row(
                            children: [
                              Text(
                                p.title,
                                style: TextStyle(
                                  fontSize: 15,
                                  fontWeight: FontWeight.bold,
                                  color: isSelected ? AppTheme.accent : theme.colorScheme.onSurface,
                                ),
                              ),
                              const Spacer(),
                              Container(
                                padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 3),
                                decoration: BoxDecoration(
                                  color: isSelected
                                      ? AppTheme.accent.withOpacity(0.1)
                                      : theme.colorScheme.surfaceVariant.withOpacity(0.5),
                                  borderRadius: BorderRadius.circular(6),
                                ),
                                child: Text(
                                  p.badge,
                                  style: TextStyle(
                                    fontSize: 10.5,
                                    fontWeight: FontWeight.w600,
                                    color: isSelected ? AppTheme.accent : theme.colorScheme.onSurfaceVariant,
                                  ),
                                ),
                              ),
                            ],
                          ),
                          const SizedBox(height: 6),
                          Text(
                            p.subtitle,
                            style: TextStyle(
                              fontSize: 12.5,
                              color: theme.colorScheme.onSurfaceVariant,
                              height: 1.4,
                            ),
                          ),
                        ],
                      ),
                    ),
                  ],
                ),
              ),
            );
          },
        ),
      ],
    );
  }

  // --------------------------------------------------------------------------
  // Step 2: Module Review & Tailoring
  // --------------------------------------------------------------------------
  Widget _buildStep2ModulesReview(BuildContext context) {
    final theme = Theme.of(context);

    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Row(
          mainAxisAlignment: MainAxisAlignment.spaceBetween,
          children: [
            Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(
                  'Review Your Active Modules',
                  style: theme.textTheme.titleLarge?.copyWith(fontWeight: FontWeight.bold),
                ),
                const SizedBox(height: 4),
                Text(
                  'Pre-configured for ${_selectedPreset.title}. Toggle any module on or off.',
                  style: theme.textTheme.bodyMedium?.copyWith(color: theme.colorScheme.onSurfaceVariant),
                ),
              ],
            ),
            Container(
              padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 4),
              decoration: BoxDecoration(
                color: AppTheme.accent.withOpacity(0.1),
                borderRadius: BorderRadius.circular(8),
              ),
              child: Text(
                '${_enabledModules.length} Active',
                style: TextStyle(
                  color: AppTheme.accent,
                  fontSize: 12,
                  fontWeight: FontWeight.bold,
                ),
              ),
            ),
          ],
        ),
        const SizedBox(height: 16),

        ListView.separated(
          shrinkWrap: true,
          physics: const NeverScrollableScrollPhysics(),
          itemCount: _allModules.length,
          separatorBuilder: (_, __) => const SizedBox(height: 8),
          itemBuilder: (context, i) {
            final mod = _allModules[i];
            final isEnabled = _enabledModules.contains(mod.id);

            return Container(
              padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 10),
              decoration: BoxDecoration(
                borderRadius: BorderRadius.circular(10),
                border: Border.all(
                  color: isEnabled
                      ? AppTheme.accent.withOpacity(0.4)
                      : theme.dividerColor.withOpacity(0.15),
                ),
                color: isEnabled ? AppTheme.accent.withOpacity(0.02) : Colors.transparent,
              ),
              child: Row(
                children: [
                  Container(
                    width: 34,
                    height: 34,
                    decoration: BoxDecoration(
                      color: isEnabled
                          ? AppTheme.accent.withOpacity(0.1)
                          : theme.colorScheme.surfaceVariant.withOpacity(0.4),
                      borderRadius: BorderRadius.circular(8),
                    ),
                    child: Icon(mod.icon,
                        size: 18,
                        color: isEnabled ? AppTheme.accent : theme.colorScheme.onSurfaceVariant),
                  ),
                  const SizedBox(width: 12),
                  Expanded(
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        Row(
                          children: [
                            Text(
                              mod.name,
                              style: TextStyle(
                                fontSize: 13.5,
                                fontWeight: FontWeight.w600,
                                color: isEnabled ? theme.colorScheme.onSurface : theme.colorScheme.onSurfaceVariant,
                              ),
                            ),
                            if (mod.isCore) ...[
                              const SizedBox(width: 6),
                              Container(
                                padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 2),
                                decoration: BoxDecoration(
                                  color: Colors.grey.withOpacity(0.15),
                                  borderRadius: BorderRadius.circular(4),
                                ),
                                child: const Text('CORE',
                                    style: TextStyle(fontSize: 9, fontWeight: FontWeight.bold)),
                              ),
                            ],
                          ],
                        ),
                        Text(
                          mod.description,
                          style: TextStyle(fontSize: 11.5, color: theme.colorScheme.onSurfaceVariant),
                        ),
                      ],
                    ),
                  ),
                  Switch.adaptive(
                    value: isEnabled,
                    onChanged: mod.isCore ? null : (val) => _toggleModule(mod.id, val),
                    activeColor: AppTheme.accent,
                  ),
                ],
              ),
            );
          },
        ),
      ],
    );
  }

  // --------------------------------------------------------------------------
  // Step 3: Company Details & Currency
  // --------------------------------------------------------------------------
  Widget _buildStep3CompanyDetails(BuildContext context) {
    final theme = Theme.of(context);

    return Form(
      key: _formKey,
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Text(
            'Company Details & Currency',
            style: theme.textTheme.titleLarge?.copyWith(fontWeight: FontWeight.bold),
          ),
          const SizedBox(height: 6),
          Text(
            'This information will appear on your branded invoices, quotes, and PDF documents.',
            style: theme.textTheme.bodyMedium?.copyWith(color: theme.colorScheme.onSurfaceVariant),
          ),
          const SizedBox(height: 20),

          // Company Name
          TField(
            label: 'Company Name',
            controller: _name,
            hint: 'e.g. Apex Engineering & Contracting',
          ),
          const SizedBox(height: 14),

          // Tagline & Industry
          Row(
            children: [
              Expanded(
                child: TField(
                  label: 'Tagline (Optional)',
                  controller: _tagline,
                  hint: 'e.g. Quality Civil & MEP Solutions',
                ),
              ),
              const SizedBox(width: 12),
              Expanded(
                child: TField(
                  label: 'Industry (Optional)',
                  controller: _industry,
                  hint: 'e.g. Construction / Fit-out',
                ),
              ),
            ],
          ),
          const SizedBox(height: 16),

          // Currency Selector
          Text(
            'Operational Currency',
            style: TextStyle(
              fontSize: 13,
              fontWeight: FontWeight.w600,
              color: theme.colorScheme.onSurface,
            ),
          ),
          const SizedBox(height: 8),
          Wrap(
            spacing: 8,
            runSpacing: 8,
            children: _currencyOptions.map((curr) {
              final isSelected = _selectedCurrency == curr['symbol'];
              return ChoiceChip(
                label: Text(curr['label']!),
                selected: isSelected,
                onSelected: (_) => setState(() => _selectedCurrency = curr['symbol']!),
                selectedColor: AppTheme.accent.withOpacity(0.15),
                labelStyle: TextStyle(
                  color: isSelected ? AppTheme.accent : theme.colorScheme.onSurface,
                  fontWeight: isSelected ? FontWeight.bold : FontWeight.normal,
                  fontSize: 12.5,
                ),
                shape: RoundedRectangleBorder(
                  borderRadius: BorderRadius.circular(8),
                  side: BorderSide(
                    color: isSelected ? AppTheme.accent : theme.dividerColor.withOpacity(0.2),
                  ),
                ),
              );
            }).toList(),
          ),
          const SizedBox(height: 16),

          // Tax ID & Contact Info
          TField(
            label: 'Tax ID / GST / VAT Number (Optional)',
            controller: _taxId,
            hint: 'e.g. 27AAAAA0000A1Z5',
          ),
          const SizedBox(height: 14),

          Row(
            children: [
              Expanded(
                child: TField(
                  label: 'Phone (Optional)',
                  controller: _phone,
                  keyboard: TextInputType.phone,
                  hint: '+91 98765 43210',
                ),
              ),
              const SizedBox(width: 12),
              Expanded(
                child: TField(
                  label: 'Email (Optional)',
                  controller: _email,
                  keyboard: TextInputType.emailAddress,
                  hint: 'billing@company.com',
                ),
              ),
            ],
          ),
        ],
      ),
    );
  }
}
