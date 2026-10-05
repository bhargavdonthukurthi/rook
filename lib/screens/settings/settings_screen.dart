import 'package:flutter/material.dart';
import '../../services/session.dart';
import '../../theme/app_theme.dart';
import '../home_shell.dart';
import '../team_screen.dart';
import 'branding_section.dart';
import 'api_keys_section.dart';
import 'data_export_section.dart';
import 'general_preferences_section.dart';
import 'modules_section.dart';
import 'notifications_section.dart';
import 'org_profile_section.dart';
import 'security_section.dart';
import 'taxes_section.dart';

/// Single section entry in settings
class SettingsSection {
  final String id;
  final String label;
  final String description;
  final IconData icon;
  final WidgetBuilder builder;
  final String? badge;

  const SettingsSection({
    required this.id,
    required this.label,
    required this.description,
    required this.icon,
    required this.builder,
    this.badge,
  });
}

/// Category group in settings
class SettingsCategory {
  final String title;
  final List<SettingsSection> sections;

  const SettingsCategory({
    required this.title,
    required this.sections,
  });
}

class SettingsScreen extends StatefulWidget {
  final String? initialSectionId;
  const SettingsScreen({super.key, this.initialSectionId});

  @override
  State<SettingsScreen> createState() => _SettingsScreenState();
}

class _SettingsScreenState extends State<SettingsScreen> {
  static final List<SettingsCategory> _categories = [
    SettingsCategory(
      title: 'ORGANIZATION & WORKSPACE',
      sections: [
        SettingsSection(
          id: 'org_profile',
          label: 'Organization Profile',
          description: 'Company name, address, industry, and registration numbers.',
          icon: Icons.business_outlined,
          builder: (_) => const OrgProfileSection(),
        ),
        SettingsSection(
          id: 'branding',
          label: 'Branding & Assets',
          description: 'Official company logo, brand color, stamp, and letterhead.',
          icon: Icons.palette_outlined,
          builder: (_) => const BrandingSection(),
        ),
        SettingsSection(
          id: 'modules',
          label: 'Modules & Features',
          description: 'Configure active business tools and industry presets.',
          icon: Icons.view_module_outlined,
          badge: 'Active',
          builder: (_) => const ModulesSection(),
        ),
      ],
    ),
    SettingsCategory(
      title: 'FINANCIAL & COMMERCIAL',
      sections: [
        SettingsSection(
          id: 'general',
          label: 'General Preferences',
          description: 'Invoice/quote numbering prefixes, payment terms, and currency defaults.',
          icon: Icons.tune_outlined,
          builder: (_) => const GeneralPreferencesSection(),
        ),
        SettingsSection(
          id: 'taxes',
          label: 'Taxes & VAT',
          description: 'Manage tax rates, GST/VAT percentages, and default tax rules.',
          icon: Icons.percent_outlined,
          builder: (_) => const TaxesSection(),
        ),
      ],
    ),
    SettingsCategory(
      title: 'TEAM & SECURITY',
      sections: [
        SettingsSection(
          id: 'users',
          label: 'Team & Accounts',
          description: 'Manage app logins, invite members, and configure role access.',
          icon: Icons.group_outlined,
          builder: (_) => const TeamScreen(),
        ),
        SettingsSection(
          id: 'security',
          label: 'Security & Access',
          description: 'Session activity, password management, and security credentials.',
          icon: Icons.shield_outlined,
          builder: (_) => const SecuritySection(),
        ),
      ],
    ),
    SettingsCategory(
      title: 'SYSTEM & DATA',
      sections: [
        SettingsSection(
          id: 'notifications',
          label: 'Notifications',
          description: 'Review the payment reminders and alerts Rook has prepared for you.',
          icon: Icons.notifications_outlined,
          builder: (_) => const NotificationsSection(),
        ),
        SettingsSection(
          id: 'integrations',
          label: 'Integrations & API',
          description: 'API keys, webhooks, and third-party accounting connections.',
          icon: Icons.extension_outlined,
          builder: (_) => const ApiKeysSection(),
        ),
        SettingsSection(
          id: 'data_export',
          label: 'Data & Export',
          description: 'Export everything in this organization, or delete it.',
          icon: Icons.cloud_download_outlined,
          builder: (_) => const DataExportSection(),
        ),
      ],
    ),
  ];

  late String _selected;

  List<SettingsSection> get _allSections =>
      _categories.expand((c) => c.sections).toList();

  @override
  void initState() {
    super.initState();
    _selected = widget.initialSectionId ?? _allSections.first.id;
  }

  @override
  Widget build(BuildContext context) {
    final wide = MediaQuery.of(context).size.width >= 960;
    final theme = Theme.of(context);
    final isDark = theme.brightness == Brightness.dark;

    return Scaffold(
      backgroundColor: isDark ? const Color(0xFF0F172A) : const Color(0xFFF8FAFC),
      body: wide ? _buildWide(context) : _buildNarrow(context),
    );
  }

  // --------------------------------------------------------------------------
  // Wide Desktop & Tablet Layout (Master-Detail Split)
  // --------------------------------------------------------------------------
  Widget _buildWide(BuildContext context) {
    final currentSection = _allSections.firstWhere(
      (s) => s.id == _selected,
      orElse: () => _allSections.first,
    );
    final theme = Theme.of(context);
    final isDark = theme.brightness == Brightness.dark;

    return Row(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        // Sidebar Navigation
        Container(
          width: 290,
          decoration: BoxDecoration(
            color: isDark ? const Color(0xFF1E293B) : Colors.white,
            border: Border(
              right: BorderSide(
                color: isDark ? const Color(0xFF334155) : const Color(0xFFE2E8F0),
              ),
            ),
          ),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              // Sidebar Header / Tenant Card
              _buildSidebarHeader(context),
              Divider(
                height: 1,
                color: isDark ? const Color(0xFF334155) : const Color(0xFFE2E8F0),
              ),

              // Scrollable Navigation Categories
              Expanded(
                child: ListView(
                  padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 16),
                  children: [
                    for (final category in _categories) ...[
                      Padding(
                        padding: const EdgeInsets.only(left: 10, top: 12, bottom: 6),
                        child: Text(
                          category.title,
                          style: TextStyle(
                            fontSize: 10.5,
                            fontWeight: FontWeight.w700,
                            letterSpacing: 1.1,
                            color: theme.colorScheme.onSurfaceVariant.withOpacity(0.8),
                          ),
                        ),
                      ),
                      for (final section in category.sections)
                        _buildSidebarTile(context, section),
                      const SizedBox(height: 8),
                    ],
                  ],
                ),
              ),
            ],
          ),
        ),

        // Detail Content Pane
        Expanded(
          key: ValueKey(currentSection.id),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              // Top Breadcrumb Bar
              Container(
                height: 52,
                padding: const EdgeInsets.symmetric(horizontal: 24),
                decoration: BoxDecoration(
                  color: isDark ? const Color(0xFF1E293B) : Colors.white,
                  border: Border(
                    bottom: BorderSide(
                      color: isDark ? const Color(0xFF334155) : const Color(0xFFE2E8F0),
                    ),
                  ),
                ),
                child: Row(
                  children: [
                    IconButton(
                      icon: const Icon(Icons.arrow_back_rounded, size: 18),
                      tooltip: 'Back to app',
                      onPressed: () {
                        if (Navigator.canPop(context)) {
                          Navigator.pop(context);
                        } else {
                          Navigator.pushReplacement(
                            context,
                            MaterialPageRoute(builder: (_) => const HomeShell()),
                          );
                        }
                      },
                    ),
                    const SizedBox(width: 8),
                    Text(
                      'Settings',
                      style: TextStyle(
                        fontSize: 13,
                        color: theme.colorScheme.onSurfaceVariant,
                      ),
                    ),
                    const SizedBox(width: 8),
                    Icon(
                      Icons.chevron_right,
                      size: 16,
                      color: theme.colorScheme.onSurfaceVariant.withOpacity(0.5),
                    ),
                    const SizedBox(width: 8),
                    Text(
                      currentSection.label,
                      style: TextStyle(
                        fontSize: 13,
                        fontWeight: FontWeight.w600,
                        color: theme.colorScheme.onSurface,
                      ),
                    ),
                    if (currentSection.badge != null) ...[
                      const SizedBox(width: 10),
                      Container(
                        padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 2),
                        decoration: BoxDecoration(
                          color: AppTheme.accent.withOpacity(0.1),
                          borderRadius: BorderRadius.circular(4),
                        ),
                        child: Text(
                          currentSection.badge!,
                          style: TextStyle(
                            fontSize: 10,
                            fontWeight: FontWeight.bold,
                            color: AppTheme.accent,
                          ),
                        ),
                      ),
                    ],
                  ],
                ),
              ),

              // Section Body
              Expanded(
                child: Align(
                  alignment: Alignment.topCenter,
                  child: ConstrainedBox(
                    constraints: const BoxConstraints(maxWidth: 960),
                    child: currentSection.builder(context),
                  ),
                ),
              ),
            ],
          ),
        ),
      ],
    );
  }

  // --------------------------------------------------------------------------
  // Sidebar Header Widget
  // --------------------------------------------------------------------------
  Widget _buildSidebarHeader(BuildContext context) {
    final user = Session.user;
    final role = Session.role?.toUpperCase() ?? 'MEMBER';
    final theme = Theme.of(context);

    return Padding(
      padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 16),
      child: Row(
        children: [
          IconButton(
            icon: const Icon(Icons.arrow_back_rounded, size: 20),
            tooltip: 'Back to app',
            padding: EdgeInsets.zero,
            constraints: const BoxConstraints(minWidth: 36, minHeight: 36),
            onPressed: () {
              if (Navigator.canPop(context)) {
                Navigator.pop(context);
              } else {
                Navigator.pushReplacement(
                  context,
                  MaterialPageRoute(builder: (_) => const HomeShell()),
                );
              }
            },
          ),
          const SizedBox(width: 6),
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(
                  'Workspace Settings',
                  style: TextStyle(
                    fontSize: 14,
                    fontWeight: FontWeight.bold,
                    color: theme.colorScheme.onSurface,
                  ),
                ),
                const SizedBox(height: 2),
                Text(
                  user?.email ?? 'Organization Admin',
                  maxLines: 1,
                  overflow: TextOverflow.ellipsis,
                  style: TextStyle(
                    fontSize: 11.5,
                    color: theme.colorScheme.onSurfaceVariant,
                  ),
                ),
              ],
            ),
          ),
          Container(
            padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 2),
            decoration: BoxDecoration(
              color: theme.colorScheme.surfaceVariant,
              borderRadius: BorderRadius.circular(4),
            ),
            child: Text(
              role,
              style: TextStyle(
                fontSize: 9.5,
                fontWeight: FontWeight.w700,
                color: theme.colorScheme.onSurfaceVariant,
              ),
            ),
          ),
        ],
      ),
    );
  }

  // --------------------------------------------------------------------------
  // Sidebar Tile Widget
  // --------------------------------------------------------------------------
  Widget _buildSidebarTile(BuildContext context, SettingsSection section) {
    final isSelected = section.id == _selected;
    final theme = Theme.of(context);

    return Padding(
      padding: const EdgeInsets.symmetric(vertical: 2),
      child: InkWell(
        onTap: () => setState(() => _selected = section.id),
        borderRadius: BorderRadius.circular(8),
        child: Container(
          padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 9),
          decoration: BoxDecoration(
            borderRadius: BorderRadius.circular(8),
            color: isSelected ? AppTheme.accent.withOpacity(0.08) : Colors.transparent,
          ),
          child: Row(
            children: [
              Icon(
                section.icon,
                size: 18,
                color: isSelected ? AppTheme.accent : theme.colorScheme.onSurfaceVariant,
              ),
              const SizedBox(width: 10),
              Expanded(
                child: Text(
                  section.label,
                  maxLines: 1,
                  overflow: TextOverflow.ellipsis,
                  style: TextStyle(
                    fontSize: 13,
                    fontWeight: isSelected ? FontWeight.bold : FontWeight.w500,
                    color: isSelected ? AppTheme.accent : theme.colorScheme.onSurface,
                  ),
                ),
              ),
              if (section.badge != null) ...[
                Container(
                  padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 1.5),
                  decoration: BoxDecoration(
                    color: isSelected
                        ? AppTheme.accent.withOpacity(0.15)
                        : theme.colorScheme.surfaceVariant,
                    borderRadius: BorderRadius.circular(4),
                  ),
                  child: Text(
                    section.badge!,
                    style: TextStyle(
                      fontSize: 9.5,
                      fontWeight: FontWeight.bold,
                      color: isSelected ? AppTheme.accent : theme.colorScheme.onSurfaceVariant,
                    ),
                  ),
                ),
              ],
            ],
          ),
        ),
      ),
    );
  }

  // --------------------------------------------------------------------------
  // Narrow Mobile Layout (Grouped Inset Cards)
  // --------------------------------------------------------------------------
  Widget _buildNarrow(BuildContext context) {
    final theme = Theme.of(context);
    final isDark = theme.brightness == Brightness.dark;

    return Scaffold(
      backgroundColor: isDark ? const Color(0xFF0F172A) : const Color(0xFFF8FAFC),
      appBar: AppBar(
        leading: IconButton(
          icon: const Icon(Icons.arrow_back_rounded),
          tooltip: 'Back to app',
          onPressed: () {
            if (Navigator.canPop(context)) {
              Navigator.pop(context);
            } else {
              Navigator.pushReplacement(
                context,
                MaterialPageRoute(builder: (_) => const HomeShell()),
              );
            }
          },
        ),
        title: const Text('Settings'),
        backgroundColor: isDark ? const Color(0xFF1E293B) : Colors.white,
        elevation: 0,
        foregroundColor: theme.colorScheme.onSurface,
      ),
      body: ListView(
        padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 18),
        children: [
          for (final category in _categories) ...[
            Padding(
              padding: const EdgeInsets.only(left: 4, bottom: 8, top: 12),
              child: Text(
                category.title,
                style: TextStyle(
                  fontSize: 11,
                  fontWeight: FontWeight.w700,
                  letterSpacing: 1.1,
                  color: theme.colorScheme.onSurfaceVariant,
                ),
              ),
            ),
            Container(
              decoration: BoxDecoration(
                color: isDark ? const Color(0xFF1E293B) : Colors.white,
                borderRadius: BorderRadius.circular(12),
                border: Border.all(
                  color: isDark ? const Color(0xFF334155) : const Color(0xFFE2E8F0),
                ),
              ),
              child: Column(
                children: [
                  for (int i = 0; i < category.sections.length; i++) ...[
                    if (i > 0)
                      Divider(
                        height: 1,
                        indent: 52,
                        color: isDark ? const Color(0xFF334155) : const Color(0xFFF1F5F9),
                      ),
                    _buildMobileTile(context, category.sections[i]),
                  ],
                ],
              ),
            ),
            const SizedBox(height: 12),
          ],
        ],
      ),
    );
  }

  Widget _buildMobileTile(BuildContext context, SettingsSection section) {
    final theme = Theme.of(context);

    return ListTile(
      contentPadding: const EdgeInsets.symmetric(horizontal: 14, vertical: 4),
      leading: Container(
        width: 36,
        height: 36,
        decoration: BoxDecoration(
          color: AppTheme.accent.withOpacity(0.08),
          borderRadius: BorderRadius.circular(8),
        ),
        child: Icon(section.icon, size: 18, color: AppTheme.accent),
      ),
      title: Row(
        children: [
          Text(
            section.label,
            style: const TextStyle(fontSize: 14, fontWeight: FontWeight.w600),
          ),
          if (section.badge != null) ...[
            const SizedBox(width: 8),
            Container(
              padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 1.5),
              decoration: BoxDecoration(
                color: AppTheme.accent.withOpacity(0.1),
                borderRadius: BorderRadius.circular(4),
              ),
              child: Text(
                section.badge!,
                style: TextStyle(
                  fontSize: 9.5,
                  fontWeight: FontWeight.bold,
                  color: AppTheme.accent,
                ),
              ),
            ),
          ],
        ],
      ),
      subtitle: Text(
        section.description,
        maxLines: 1,
        overflow: TextOverflow.ellipsis,
        style: TextStyle(
          fontSize: 12,
          color: theme.colorScheme.onSurfaceVariant,
        ),
      ),
      trailing: Icon(
        Icons.chevron_right,
        size: 18,
        color: theme.colorScheme.onSurfaceVariant.withOpacity(0.6),
      ),
      onTap: () => Navigator.push(
        context,
        MaterialPageRoute(
          builder: (_) => Scaffold(
            backgroundColor: Theme.of(context).brightness == Brightness.dark
                ? const Color(0xFF0F172A)
                : const Color(0xFFF8FAFC),
            appBar: AppBar(
              title: Text(section.label),
              backgroundColor: Theme.of(context).brightness == Brightness.dark
                  ? const Color(0xFF1E293B)
                  : Colors.white,
              elevation: 0,
              foregroundColor: Theme.of(context).colorScheme.onSurface,
            ),
            body: section.builder(context),
          ),
        ),
      ),
    );
  }
}
