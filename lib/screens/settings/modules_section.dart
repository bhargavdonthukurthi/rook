import 'package:flutter/material.dart';
import 'package:lucide_icons_flutter/lucide_icons.dart';
import '../../services/database.dart';
import '../../theme/app_theme.dart';
import '../../widgets/common.dart';

class ModuleItem {
  final String id;
  final String name;
  final String description;
  final IconData icon;
  final bool isCore;

  const ModuleItem({
    required this.id,
    required this.name,
    required this.description,
    required this.icon,
    this.isCore = false,
  });
}

class ModulesSection extends StatefulWidget {
  const ModulesSection({super.key});

  @override
  State<ModulesSection> createState() => _ModulesSectionState();
}

class _ModulesSectionState extends State<ModulesSection> {
  static const List<ModuleItem> _modules = [
    ModuleItem(
      id: 'dashboard',
      name: 'Dashboard & Overview',
      description: 'Centralized KPIs, cashflow aggregates, and billing target progress.',
      icon: LucideIcons.layoutDashboard,
      isCore: true,
    ),
    ModuleItem(
      id: 'projects',
      name: 'Projects & Milestones',
      description: 'Contract tracking, milestone billing, site costs, and job profitability.',
      icon: LucideIcons.folderKanban,
    ),
    ModuleItem(
      id: 'clients',
      name: 'Client Directory (CRM)',
      description: 'Customer contact records, billing addresses, and payment histories.',
      icon: LucideIcons.building2,
    ),
    ModuleItem(
      id: 'quotes',
      name: 'Quotes & Proposals',
      description: 'Cost estimates, client proposals, and 1-click quote conversion.',
      icon: LucideIcons.fileSpreadsheet,
    ),
    ModuleItem(
      id: 'invoices',
      name: 'Invoices & Billing',
      description: 'Progress claims, retention withholding, tax math, and PDF generation.',
      icon: LucideIcons.receipt,
    ),
    ModuleItem(
      id: 'payments',
      name: 'Payments Received',
      description: 'Settlement recording, partial payment allocations, and balance tracking.',
      icon: LucideIcons.wallet,
    ),
    ModuleItem(
      id: 'doc_stamper',
      name: 'Doc Stamper & Signer',
      description: 'Apply official digital company stamps and authorized signatures to PDFs.',
      icon: LucideIcons.stamp,
    ),
    ModuleItem(
      id: 'team',
      name: 'Team & Accounts',
      description: 'App user logins and role-based permissions (Admin, Member, Viewer).',
      icon: LucideIcons.users,
    ),
    ModuleItem(
      id: 'employees',
      name: 'Staff & Employees (HR)',
      description: 'Staff directory, salary records, passport details, and ID tracking.',
      icon: LucideIcons.contact,
    ),
    ModuleItem(
      id: 'letters',
      name: 'HR Letter Generator',
      description: 'Generate Offer Letters, Experience Certificates, and Relieving Letters.',
      icon: LucideIcons.fileText,
    ),
  ];

  Set<String> _enabled = {'dashboard'};
  bool _loading = true;
  bool _saving = false;
  String? _error;

  @override
  void initState() {
    super.initState();
    _load();
  }

  Future<void> _load() async {
    setState(() {
      _loading = true;
      _error = null;
    });
    try {
      final mods = await Database.getEnabledModules();
      if (!mounted) return;
      setState(() {
        _enabled = Set.from(mods)..add('dashboard');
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

  void _applyPreset(List<String> presetModules) {
    setState(() {
      _enabled = Set.from(presetModules)..add('dashboard');
    });
    _save();
  }

  Future<void> _toggle(String moduleId, bool value) async {
    if (moduleId == 'dashboard') return;
    setState(() {
      if (value) {
        _enabled.add(moduleId);
      } else {
        _enabled.remove(moduleId);
      }
    });
    await _save();
  }

  Future<void> _save() async {
    setState(() => _saving = true);
    try {
      final updated = await Database.updateEnabledModules(_enabled.toList());
      if (!mounted) return;
      setState(() {
        _enabled = Set.from(updated)..add('dashboard');
        _saving = false;
      });
      showSnack(context, 'Modules updated successfully');
    } catch (e) {
      if (!mounted) return;
      setState(() => _saving = false);
      showSnack(context, 'Failed to update modules: $e');
    }
  }

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final isDark = theme.brightness == Brightness.dark;

    if (_loading) {
      return const Center(child: CircularProgressIndicator());
    }

    if (_error != null) {
      return Center(
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            Icon(Icons.error_outline, size: 36, color: theme.colorScheme.error),
            const SizedBox(height: 12),
            Text('Failed to load modules: $_error'),
            const SizedBox(height: 12),
            FilledButton.tonal(onPressed: _load, child: const Text('Retry')),
          ],
        ),
      );
    }

    return SingleChildScrollView(
      padding: const EdgeInsets.all(24),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Row(
            mainAxisAlignment: MainAxisAlignment.spaceBetween,
            children: [
              Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text(
                    'Modules & Features',
                    style: theme.textTheme.headlineSmall?.copyWith(fontWeight: FontWeight.bold),
                  ),
                  const SizedBox(height: 4),
                  Text(
                    'Customize which capabilities appear in your navigation. Changes take effect immediately.',
                    style: theme.textTheme.bodyMedium?.copyWith(color: theme.colorScheme.onSurfaceVariant),
                  ),
                ],
              ),
              if (_saving)
                const SizedBox(
                  width: 20,
                  height: 20,
                  child: CircularProgressIndicator(strokeWidth: 2),
                ),
            ],
          ),
          const SizedBox(height: 20),

          // Quick Presets Bar
          Container(
            padding: const EdgeInsets.all(16),
            decoration: BoxDecoration(
              color: isDark ? const Color(0xFF1E293B) : const Color(0xFFF1F5F9),
              borderRadius: BorderRadius.circular(12),
              border: Border.all(color: theme.dividerColor.withOpacity(0.15)),
            ),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(
                  'QUICK BUSINESS PRESETS',
                  style: TextStyle(
                    fontSize: 11,
                    fontWeight: FontWeight.bold,
                    letterSpacing: 1.1,
                    color: theme.colorScheme.onSurfaceVariant,
                  ),
                ),
                const SizedBox(height: 10),
                Wrap(
                  spacing: 8,
                  runSpacing: 8,
                  children: [
                    _presetChip(
                      label: '🏗️ Subcontracting',
                      onTap: () => _applyPreset([
                        'dashboard', 'projects', 'clients', 'quotes',
                        'invoices', 'payments', 'doc_stamper'
                      ]),
                    ),
                    _presetChip(
                      label: '💻 Digital Agency',
                      onTap: () => _applyPreset([
                        'dashboard', 'projects', 'clients', 'quotes',
                        'invoices', 'payments', 'team', 'employees'
                      ]),
                    ),
                    _presetChip(
                      label: '⚖️ Professional Services',
                      onTap: () => _applyPreset([
                        'dashboard', 'clients', 'quotes', 'invoices',
                        'payments', 'letters', 'doc_stamper', 'team'
                      ]),
                    ),
                    _presetChip(
                      label: '🛒 Quick Retail',
                      onTap: () => _applyPreset([
                        'dashboard', 'clients', 'invoices', 'payments'
                      ]),
                    ),
                    _presetChip(
                      label: '⚙️ Enable All (10)',
                      onTap: () => _applyPreset(_modules.map((m) => m.id).toList()),
                    ),
                  ],
                ),
              ],
            ),
          ),
          const SizedBox(height: 24),

          // Module Toggle List
          ListView.separated(
            shrinkWrap: true,
            physics: const NeverScrollableScrollPhysics(),
            itemCount: _modules.length,
            separatorBuilder: (_, __) => const SizedBox(height: 10),
            itemBuilder: (context, i) {
              final mod = _modules[i];
              final isEnabled = _enabled.contains(mod.id);

              return Container(
                padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 12),
                decoration: BoxDecoration(
                  borderRadius: BorderRadius.circular(12),
                  border: Border.all(
                    color: isEnabled
                        ? AppTheme.accent.withOpacity(0.35)
                        : theme.dividerColor.withOpacity(0.12),
                  ),
                  color: isEnabled ? AppTheme.accent.withOpacity(0.02) : Colors.transparent,
                ),
                child: Row(
                  children: [
                    Container(
                      width: 38,
                      height: 38,
                      decoration: BoxDecoration(
                        color: isEnabled
                            ? AppTheme.accent.withOpacity(0.1)
                            : theme.colorScheme.surfaceVariant.withOpacity(0.4),
                        borderRadius: BorderRadius.circular(8),
                      ),
                      child: Icon(
                        mod.icon,
                        size: 20,
                        color: isEnabled ? AppTheme.accent : theme.colorScheme.onSurfaceVariant,
                      ),
                    ),
                    const SizedBox(width: 14),
                    Expanded(
                      child: Column(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [
                          Row(
                            children: [
                              Text(
                                mod.name,
                                style: TextStyle(
                                  fontSize: 14,
                                  fontWeight: FontWeight.w600,
                                  color: isEnabled
                                      ? theme.colorScheme.onSurface
                                      : theme.colorScheme.onSurfaceVariant,
                                ),
                              ),
                              if (mod.isCore) ...[
                                const SizedBox(width: 8),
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
                          const SizedBox(height: 2),
                          Text(
                            mod.description,
                            style: TextStyle(
                              fontSize: 12,
                              color: theme.colorScheme.onSurfaceVariant,
                            ),
                          ),
                        ],
                      ),
                    ),
                    Switch.adaptive(
                      value: isEnabled,
                      onChanged: mod.isCore ? null : (val) => _toggle(mod.id, val),
                      activeColor: AppTheme.accent,
                    ),
                  ],
                ),
              );
            },
          ),
        ],
      ),
    );
  }

  Widget _presetChip({required String label, required VoidCallback onTap}) {
    return ActionChip(
      label: Text(label),
      onPressed: onTap,
      labelStyle: const TextStyle(fontSize: 12, fontWeight: FontWeight.w500),
      backgroundColor: Colors.white,
      shape: RoundedRectangleBorder(
        borderRadius: BorderRadius.circular(8),
        side: BorderSide(color: AppTheme.border),
      ),
    );
  }
}
