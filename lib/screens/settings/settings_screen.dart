import 'package:flutter/material.dart';
import '../../theme/app_theme.dart';
import '../team_screen.dart';
import 'branding_section.dart';
import 'general_preferences_section.dart';
import 'org_profile_section.dart';
import 'placeholder_section.dart';
import 'security_section.dart';
import 'taxes_section.dart';

/// One entry in the settings sidebar. Adding a section later is appending one
/// entry here -- nothing else about SettingsScreen needs to change shape.
class SettingsSection {
  final String id;
  final String label;
  final IconData icon;
  final WidgetBuilder builder;
  const SettingsSection({
    required this.id,
    required this.label,
    required this.icon,
    required this.builder,
  });
}

class SettingsScreen extends StatefulWidget {
  const SettingsScreen({super.key});
  @override
  State<SettingsScreen> createState() => _SettingsScreenState();
}

class _SettingsScreenState extends State<SettingsScreen> {
  static final List<SettingsSection> _sections = [
    SettingsSection(
      id: 'org_profile',
      label: 'Organization Profile',
      icon: Icons.business_outlined,
      builder: (_) => const OrgProfileSection(),
    ),
    SettingsSection(
      id: 'branding',
      label: 'Branding',
      icon: Icons.palette_outlined,
      builder: (_) => const BrandingSection(),
    ),
    SettingsSection(
      id: 'general',
      label: 'General Preferences',
      icon: Icons.tune_outlined,
      builder: (_) => const GeneralPreferencesSection(),
    ),
    SettingsSection(
      id: 'taxes',
      label: 'Taxes',
      icon: Icons.percent_outlined,
      builder: (_) => const TaxesSection(),
    ),
    SettingsSection(
      id: 'users',
      label: 'Users',
      icon: Icons.group_outlined,
      builder: (_) => const TeamScreen(),
    ),
    SettingsSection(
      id: 'notifications',
      label: 'Notifications',
      icon: Icons.notifications_outlined,
      builder: (_) => const PlaceholderSection(
        title: 'Notifications',
        description:
            'Notification preferences are coming soon. Every business and security '
            'event is already being recorded — this section will let you choose who '
            'gets notified about what, without needing to re-instrument anything.',
      ),
    ),
    SettingsSection(
      id: 'security',
      label: 'Security',
      icon: Icons.shield_outlined,
      builder: (_) => const SecuritySection(),
    ),
    SettingsSection(
      id: 'billing',
      label: 'Billing & Subscription',
      icon: Icons.credit_card_outlined,
      builder: (_) => const PlaceholderSection(
        title: 'Billing & Subscription',
        description:
            'Per-module subscription billing is coming soon. This will manage which '
            'modules are enabled for your organization and reflect your active plan.',
      ),
    ),
    SettingsSection(
      id: 'integrations',
      label: 'Integrations & API',
      icon: Icons.extension_outlined,
      builder: (_) => const PlaceholderSection(
        title: 'Integrations & API',
        description: 'API keys, webhooks, and third-party integrations are coming soon.',
      ),
    ),
    SettingsSection(
      id: 'data_export',
      label: 'Data & Export',
      icon: Icons.cloud_download_outlined,
      builder: (_) => const PlaceholderSection(
        title: 'Data & Export',
        description: 'Organization data export and backup tools are coming soon.',
      ),
    ),
  ];

  late String _selected = _sections.first.id;

  @override
  Widget build(BuildContext context) {
    final wide = MediaQuery.of(context).size.width >= 900;
    return Scaffold(
      backgroundColor: AppTheme.bg,
      appBar: AppBar(
        title: const Text('Settings'),
        backgroundColor: AppTheme.surface,
        elevation: 0,
        foregroundColor: AppTheme.text,
      ),
      body: wide ? _buildWide() : _buildNarrow(),
    );
  }

  Widget _buildWide() {
    final section = _sections.firstWhere((s) => s.id == _selected);
    return Row(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        _SettingsSidebar(
          sections: _sections,
          selected: _selected,
          onSelect: (id) => setState(() => _selected = id),
        ),
        VerticalDivider(width: 1, color: AppTheme.border),
        Expanded(
          key: ValueKey(section.id),
          child: section.builder(context),
        ),
      ],
    );
  }

  Widget _buildNarrow() {
    return ListView.separated(
      padding: EdgeInsets.zero,
      itemCount: _sections.length,
      separatorBuilder: (_, __) => Divider(height: 1, color: AppTheme.border),
      itemBuilder: (context, i) {
        final s = _sections[i];
        return ListTile(
          leading: Icon(s.icon, color: AppTheme.muted),
          title: Text(s.label, style: TextStyle(color: AppTheme.text, fontWeight: FontWeight.w500)),
          trailing: Icon(Icons.chevron_right, size: 18, color: AppTheme.muted),
          onTap: () => Navigator.push(
            context,
            MaterialPageRoute(
              builder: (_) => Scaffold(
                backgroundColor: AppTheme.bg,
                appBar: AppBar(
                  title: Text(s.label),
                  backgroundColor: AppTheme.surface,
                  elevation: 0,
                  foregroundColor: AppTheme.text,
                ),
                body: s.builder(context),
              ),
            ),
          ),
        );
      },
    );
  }
}

class _SettingsSidebar extends StatelessWidget {
  final List<SettingsSection> sections;
  final String selected;
  final ValueChanged<String> onSelect;
  const _SettingsSidebar({required this.sections, required this.selected, required this.onSelect});

  @override
  Widget build(BuildContext context) {
    return Container(
      width: 260,
      color: AppTheme.surface,
      padding: const EdgeInsets.symmetric(vertical: 12, horizontal: 8),
      child: ListView(
        children: [
          for (final s in sections)
            _SettingsSidebarTile(section: s, active: s.id == selected, onTap: () => onSelect(s.id)),
        ],
      ),
    );
  }
}

class _SettingsSidebarTile extends StatelessWidget {
  final SettingsSection section;
  final bool active;
  final VoidCallback onTap;
  const _SettingsSidebarTile({required this.section, required this.active, required this.onTap});

  @override
  Widget build(BuildContext context) {
    return Padding(
      padding: const EdgeInsets.symmetric(vertical: 2),
      child: Material(
        color: Colors.transparent,
        child: InkWell(
          borderRadius: BorderRadius.circular(8),
          onTap: onTap,
          child: Container(
            padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 11),
            decoration: BoxDecoration(
              color: active ? AppTheme.accentSoft : Colors.transparent,
              borderRadius: BorderRadius.circular(8),
            ),
            child: Row(children: [
              Icon(section.icon, size: 18, color: active ? AppTheme.accent : AppTheme.muted),
              const SizedBox(width: 12),
              Expanded(
                child: Text(section.label,
                    maxLines: 1,
                    overflow: TextOverflow.ellipsis,
                    style: TextStyle(
                      fontSize: 13.5,
                      fontWeight: active ? FontWeight.w700 : FontWeight.w500,
                      color: active ? AppTheme.accent : AppTheme.text,
                    )),
              ),
            ]),
          ),
        ),
      ),
    );
  }
}
