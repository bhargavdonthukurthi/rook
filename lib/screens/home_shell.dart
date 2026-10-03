import 'package:flutter/material.dart';
import 'package:lucide_icons_flutter/lucide_icons.dart';
import '../main.dart' show auth;
import '../services/database.dart';
import '../services/session.dart';
import '../theme/app_theme.dart';
import '../widgets/common.dart';
import 'clients_screen.dart';
import 'dashboard_screen.dart';
import 'doc_stamper_screen.dart';
import 'employees_screen.dart';
import 'invoice_form_screen.dart';
import 'invoice_list_screen.dart';
import 'letters_screen.dart';
import 'quote_list_screen.dart';
import 'quote_screen.dart';
import 'payroll_screen.dart';
import 'payments_screen.dart';
import 'projects_screen.dart';
import 'settings/settings_screen.dart';
import 'team_screen.dart';
import 'timesheets_screen.dart';

class HomeShellController extends InheritedWidget {
  final int index;
  final ValueChanged<int> onSelect;
  final ValueChanged<String> selectModule;

  const HomeShellController({
    super.key,
    required this.index,
    required this.onSelect,
    required this.selectModule,
    required super.child,
  });

  static HomeShellController? of(BuildContext context) =>
      context.dependOnInheritedWidgetOfExactType<HomeShellController>();

  @override
  bool updateShouldNotify(HomeShellController oldWidget) =>
      index != oldWidget.index;
}

/// One entry in the app's module registry -- the pricing/packaging unit for
/// the SaaS pivot. Adding a module later is appending one entry here; nothing
/// else about HomeShell needs to change shape.
class _NavItem {
  final String moduleId;
  final String label;
  final IconData icon;
  final Widget screen;
  const _NavItem(this.moduleId, this.label, this.icon, this.screen);
}

class HomeShell extends StatefulWidget {
  const HomeShell({super.key});
  @override
  State<HomeShell> createState() => _HomeShellState();
}

class _HomeShellState extends State<HomeShell> {
  int _index = 0;

  /// The full module registry. `moduleId` must match the backend's
  /// CURRENT_MODULE_IDS (backend/app/migrations.py) so entitlement filtering
  /// lines up -- keep the two in sync when adding a module.
  static final _allItems = <_NavItem>[
    const _NavItem('dashboard', 'Dashboard', LucideIcons.layoutDashboard, DashboardScreen()),
    const _NavItem('projects', 'Projects', LucideIcons.folderKanban, ProjectsScreen()),
    const _NavItem('clients', 'Clients', LucideIcons.building2, ClientsScreen()),
    const _NavItem('quotes', 'Quotes', LucideIcons.fileSpreadsheet, QuoteListScreen()),
    const _NavItem('invoices', 'Invoices', LucideIcons.receipt, InvoiceListScreen()),
    const _NavItem('payments', 'Payments Received', LucideIcons.wallet, PaymentsScreen()),
    const _NavItem('employees', 'Employees', LucideIcons.contact, EmployeesScreen()),
    const _NavItem('timesheets', 'Timesheets', LucideIcons.clock, TimesheetsScreen()),
    const _NavItem('payroll', 'Payroll', LucideIcons.banknote, PayrollScreen()),
    const _NavItem('team', 'Team & Accounts', LucideIcons.users, TeamScreen()),
    const _NavItem('letters', 'Letters', LucideIcons.fileText, LettersScreen()),
    const _NavItem('doc_stamper', 'Doc Stamper', LucideIcons.stamp, DocStamperScreen()),
  ];

  /// Entitled module ids for the active org. Defaults to "everything" so the
  /// nav doesn't flash empty before the real list loads -- matches the
  /// migration's own backfill default for existing orgs.
  List<String> _enabledModuleIds = _allItems.map((i) => i.moduleId).toList();
  List<_NavItem> get _items => _allItems.where((i) {
    if (i.moduleId == 'timesheets') {
      return _enabledModuleIds.contains('timesheets') ||
          _enabledModuleIds.contains('employees') ||
          _enabledModuleIds.contains('projects');
    }
    if (i.moduleId == 'payroll') {
      return _enabledModuleIds.contains('payroll') ||
          _enabledModuleIds.contains('employees');
    }
    return _enabledModuleIds.contains(i.moduleId);
  }).toList();

  int? _lastOrgId;

  @override
  void initState() {
    super.initState();
    _lastOrgId = Session.orgId;
    auth.addListener(_onAuthChanged);
    modulesNotifier.addListener(_loadModules);
    _loadModules();
  }

  @override
  void dispose() {
    auth.removeListener(_onAuthChanged);
    modulesNotifier.removeListener(_loadModules);
    super.dispose();
  }

  void _onAuthChanged() {
    if (_lastOrgId != Session.orgId) {
      _lastOrgId = Session.orgId;
      _loadModules();
      if (mounted) setState(() {});
    }
  }

  Future<void> _loadModules() async {
    try {
      final modules = await Database.getEnabledModules();
      if (!mounted) return;
      setState(() {
        _enabledModuleIds = modules;
        if (_index >= _items.length) _index = 0;
      });
    } catch (_) {
      // Keep the optimistic "everything enabled" default on failure -- a
      // transient entitlements-fetch error shouldn't lock a paying org out
      // of their own modules.
    }
  }

  /// Bottom-tab labels on mobile: Dashboard, Invoices, Clients, Projects.
  /// Everything else lives behind "More" -- picked as the presumed
  /// highest-frequency modules; swap freely once real usage is known.
  /// Referenced by moduleId (not index) so filtering never shifts which
  /// modules count as "primary".
  static const _mobilePrimaryIds = ['dashboard', 'invoices', 'clients', 'projects'];

  void _select(int i) => setState(() => _index = i);

  /// Navigate by module id instead of a raw index -- safe against the nav
  /// list being filtered by entitlements, unlike a hardcoded position.
  void _selectModule(String moduleId) {
    final items = _items;
    final i = items.indexWhere((item) => item.moduleId == moduleId);
    if (i != -1) _select(i);
  }

  Future<void> _openMore() async {
    final items = _items;
    final primary = _mobilePrimaryIds.toSet();
    final chosen = await showModalBottomSheet<int>(
      context: context,
      showDragHandle: true,
      backgroundColor: AppTheme.surface,
      builder: (context) => SafeArea(
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            for (int i = 0; i < items.length; i++)
              if (!primary.contains(items[i].moduleId))
                ListTile(
                  leading: Icon(items[i].icon, color: AppTheme.text),
                  title: Text(items[i].label, style: TextStyle(color: AppTheme.text)),
                  onTap: () => Navigator.pop(context, i),
                ),
          ],
        ),
      ),
    );
    if (chosen != null) _select(chosen);
  }

  @override
  Widget build(BuildContext context) {
    final wide = MediaQuery.of(context).size.width >= 900;
    return HomeShellController(
      index: _index,
      onSelect: _select,
      selectModule: _selectModule,
      child: wide ? _buildWide() : _buildNarrow(),
    );
  }

  Widget _buildWide() {
    final items = _items;
    final index = _index < items.length ? _index : 0;
    return Scaffold(
      body: Row(children: [
        _Rail(items: items, selected: index, onSelect: _select),
        Expanded(
          child: Column(children: [
            const _GlobalAppBar(),
            Expanded(
              child: KeyedSubtree(
                key: ValueKey(Session.orgId),
                child: IndexedStack(
                  index: index,
                  children: [for (final item in items) item.screen],
                ),
              ),
            ),
          ]),
        ),
      ]),
    );
  }

  Widget _buildNarrow() {
    final items = _items;
    final index = _index < items.length ? _index : 0;
    return Scaffold(
      appBar: AppBar(
        backgroundColor: AppTheme.surface,
        elevation: 0,
        titleSpacing: 20,
        title: Text(items[index].label,
            style: TextStyle(color: AppTheme.text, fontWeight: FontWeight.w700, fontSize: 17)),
        actions: const [Padding(padding: EdgeInsets.only(right: 16), child: _AvatarMenuButton())],
      ),
      body: KeyedSubtree(
        key: ValueKey(Session.orgId),
        child: IndexedStack(
          index: index,
          children: [for (final item in items) item.screen],
        ),
      ),
      bottomNavigationBar: _MobileBottomBar(
        items: items,
        primaryModuleIds: _mobilePrimaryIds.toSet(),
        selected: index,
        onSelect: _select,
        onMore: _openMore,
      ),
    );
  }
}

// ─────────────────────────────────────────────────────────
//  Desktop rail -- navigation only, nothing else lives here.
//  Deliberately fixed-dark regardless of the app's light/dark toggle.
// ─────────────────────────────────────────────────────────

class _Rail extends StatelessWidget {
  final List<_NavItem> items;
  final int selected;
  final ValueChanged<int> onSelect;
  const _Rail({required this.items, required this.selected, required this.onSelect});

  @override
  Widget build(BuildContext context) {
    return Container(
      width: 232,
      color: AppTheme.railBg,
      padding: const EdgeInsets.symmetric(vertical: 20, horizontal: 12),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Padding(
            padding: const EdgeInsets.fromLTRB(10, 4, 10, 24),
            child: Row(children: [
              Container(
                width: 34,
                height: 34,
                padding: const EdgeInsets.all(4),
                decoration: BoxDecoration(
                  color: Colors.white.withOpacity(0.08),
                  borderRadius: BorderRadius.circular(9),
                  border: Border.all(color: Colors.white.withOpacity(0.12)),
                ),
                child: Image.asset(
                  'assets/logo.png',
                  fit: BoxFit.contain,
                ),
              ),
              const SizedBox(width: 12),
              Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                mainAxisSize: MainAxisSize.min,
                children: [
                  Text('Rook', style: TextStyle(fontWeight: FontWeight.w700, fontSize: 15, color: AppTheme.railInk, letterSpacing: -0.3)),
                  Text('Enterprise Suite', style: TextStyle(fontSize: 10.5, fontWeight: FontWeight.w500, color: AppTheme.railInkSoft, letterSpacing: 0.2)),
                ],
              ),
            ]),
          ),
          for (int i = 0; i < items.length; i++)
            _RailTile(item: items[i], active: selected == i, onTap: () => onSelect(i)),
        ],
      ),
    );
  }
}

class _RailTile extends StatelessWidget {
  final _NavItem item;
  final bool active;
  final VoidCallback onTap;
  const _RailTile({required this.item, required this.active, required this.onTap});

  @override
  Widget build(BuildContext context) {
    return Padding(
      padding: const EdgeInsets.symmetric(vertical: 2),
      child: Material(
        color: Colors.transparent,
        child: InkWell(
          borderRadius: BorderRadius.circular(10),
          onTap: onTap,
          child: AnimatedContainer(
            duration: const Duration(milliseconds: 150),
            padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 10),
            decoration: BoxDecoration(
              color: active ? AppTheme.accent : Colors.transparent,
              borderRadius: BorderRadius.circular(10),
              boxShadow: active
                  ? [
                      BoxShadow(
                        color: AppTheme.accent.withOpacity(0.3),
                        blurRadius: 8,
                        offset: const Offset(0, 2),
                      ),
                    ]
                  : null,
            ),
            child: Row(children: [
              Icon(item.icon, size: 19, color: active ? Colors.white : AppTheme.railInkSoft),
              const SizedBox(width: 12),
              Expanded(
                child: Text(item.label,
                    maxLines: 1,
                    overflow: TextOverflow.ellipsis,
                    style: TextStyle(
                      fontSize: 13.5,
                      fontWeight: active ? FontWeight.w600 : FontWeight.w500,
                      color: active ? Colors.white : AppTheme.railInkSoft,
                      letterSpacing: -0.1,
                    )),
              ),
            ]),
          ),
        ),
      ),
    );
  }
}

// ─────────────────────────────────────────────────────────
//  Desktop app bar -- search, org switcher, quick-create, avatar menu.
//  Everything the sidebar used to carry now lives here instead.
// ─────────────────────────────────────────────────────────

class _GlobalAppBar extends StatefulWidget {
  const _GlobalAppBar();
  @override
  State<_GlobalAppBar> createState() => _GlobalAppBarState();
}

class _GlobalAppBarState extends State<_GlobalAppBar> {
  @override
  void initState() {
    super.initState();
    auth.addListener(_refresh);
  }

  @override
  void dispose() {
    auth.removeListener(_refresh);
    super.dispose();
  }

  void _refresh() => setState(() {});

  Future<void> _selectOrg(int orgId) async {
    if (orgId != Session.orgId) await auth.selectOrg(orgId);
  }

  void _openSettings() {
    Navigator.push(context, MaterialPageRoute(builder: (_) => const SettingsScreen()));
  }

  Future<void> _createFrom(String choice, BuildContext context) async {
    switch (choice) {
      case 'invoice':
        Navigator.push(context, MaterialPageRoute(builder: (_) => const InvoiceFormScreen(), fullscreenDialog: true));
        break;
      case 'quote':
        Navigator.push(context, MaterialPageRoute(builder: (_) => const QuoteFormScreen(), fullscreenDialog: true));
        break;
      case 'employee':
        HomeShellController.of(context)?.selectModule('employees');
        break;
      case 'letter':
        HomeShellController.of(context)?.selectModule('letters');
        break;
    }
  }

  @override
  Widget build(BuildContext context) {
    final currentOrg = Session.orgs.where((o) => o.id == Session.orgId).firstOrNull;
    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 24, vertical: 12),
      decoration: BoxDecoration(
        color: AppTheme.surface,
        border: Border(bottom: BorderSide(color: AppTheme.border)),
      ),
      child: Row(children: [
        InkWell(
          borderRadius: BorderRadius.circular(10),
          onTap: () => showSnack(context, 'Global search is coming soon'),
          child: Container(
            width: 320,
            padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 9),
            decoration: BoxDecoration(
              color: AppTheme.subtle,
              borderRadius: BorderRadius.circular(10),
              border: Border.all(color: AppTheme.border),
            ),
            child: Row(children: [
              Icon(LucideIcons.search, size: 16, color: AppTheme.muted),
              const SizedBox(width: 10),
              Expanded(
                child: Text('Search clients, invoices, quotes…',
                    maxLines: 1, overflow: TextOverflow.ellipsis,
                    style: TextStyle(fontSize: 13, color: AppTheme.muted)),
              ),
              Container(
                padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 2),
                decoration: BoxDecoration(
                  color: AppTheme.surface,
                  border: Border.all(color: AppTheme.border),
                  borderRadius: BorderRadius.circular(6),
                ),
                child: Text('/', style: TextStyle(fontSize: 11, fontWeight: FontWeight.w600, color: AppTheme.muted)),
              ),
            ]),
          ),
        ),
        const Spacer(),
        if (currentOrg != null) ...[
          PopupMenuButton<int>(
            tooltip: 'Switch organization',
            enabled: Session.orgs.length > 1,
            onSelected: _selectOrg,
            itemBuilder: (context) => [
              for (final o in Session.orgs)
                PopupMenuItem(
                  value: o.id,
                  child: Row(children: [
                    if (o.id == Session.orgId) const Icon(LucideIcons.check, size: 16) else const SizedBox(width: 16),
                    const SizedBox(width: 8),
                    Text(o.name),
                  ]),
                ),
            ],
            child: Container(
              padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 8),
              decoration: BoxDecoration(
                border: Border.all(color: AppTheme.border),
                borderRadius: BorderRadius.circular(10),
              ),
              constraints: const BoxConstraints(maxWidth: 220),
              child: Row(mainAxisSize: MainAxisSize.min, children: [
                Icon(Icons.circle, size: 8, color: AppTheme.success),
                const SizedBox(width: 8),
                Flexible(
                  child: Text(currentOrg.name,
                      maxLines: 1, overflow: TextOverflow.ellipsis,
                      style: TextStyle(fontSize: 13, fontWeight: FontWeight.w600, color: AppTheme.text)),
                ),
                if (Session.orgs.length > 1) ...[
                  const SizedBox(width: 6),
                  Icon(LucideIcons.chevronDown, size: 16, color: AppTheme.muted),
                ],
              ]),
            ),
          ),
          const SizedBox(width: 10),
        ],
        PopupMenuButton<String>(
          tooltip: 'Create',
          onSelected: (choice) => _createFrom(choice, context),
          itemBuilder: (context) => const [
            PopupMenuItem(value: 'invoice', child: Text('New invoice')),
            PopupMenuItem(value: 'quote', child: Text('New quote')),
            PopupMenuItem(value: 'employee', child: Text('Add employee')),
            PopupMenuItem(value: 'letter', child: Text('Generate letter')),
          ],
          child: Container(
            padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 9),
            decoration: BoxDecoration(
              color: AppTheme.accent,
              borderRadius: BorderRadius.circular(10),
              boxShadow: [
                BoxShadow(
                  color: AppTheme.accent.withOpacity(0.3),
                  blurRadius: 8,
                  offset: const Offset(0, 2),
                ),
              ],
            ),
            child: const Row(mainAxisSize: MainAxisSize.min, children: [
              Icon(LucideIcons.plus, size: 16, color: Colors.white),
              SizedBox(width: 6),
              Text('Create', style: TextStyle(color: Colors.white, fontWeight: FontWeight.w700, fontSize: 13)),
            ]),
          ),
        ),
        const SizedBox(width: 8),
        IconButton(
          tooltip: 'Notifications',
          onPressed: () => showSnack(context, 'No new notifications'),
          icon: Icon(LucideIcons.bell, color: AppTheme.muted, size: 18),
        ),
        IconButton(
          tooltip: 'Settings',
          onPressed: _openSettings,
          icon: Icon(LucideIcons.slidersHorizontal, color: AppTheme.muted, size: 18),
        ),
        const SizedBox(width: 6),
        const _AvatarMenuButton(),
      ]),
    );
  }
}

// ─────────────────────────────────────────────────────────
//  Avatar menu -- account info, theme toggle, sign out.
//  Shared between the desktop app bar and the mobile app bar.
// ─────────────────────────────────────────────────────────

class _AvatarMenuButton extends StatefulWidget {
  const _AvatarMenuButton();
  @override
  State<_AvatarMenuButton> createState() => _AvatarMenuButtonState();
}

class _AvatarMenuButtonState extends State<_AvatarMenuButton> {
  @override
  void initState() {
    super.initState();
    auth.addListener(_refresh);
    themeNotifier.addListener(_refresh);
  }

  @override
  void dispose() {
    auth.removeListener(_refresh);
    themeNotifier.removeListener(_refresh);
    super.dispose();
  }

  void _refresh() => setState(() {});

  Future<void> _confirmSignOut() async {
    final ok = await showDialog<bool>(
      context: context,
      builder: (_) => AlertDialog(
        title: const Text('Sign out?'),
        content: const Text('You\'ll need to sign in again to access the app.'),
        actions: [
          TextButton(onPressed: () => Navigator.pop(context, false), child: const Text('Cancel')),
          ElevatedButton(onPressed: () => Navigator.pop(context, true), child: const Text('Sign out')),
        ],
      ),
    );
    if (ok == true) await auth.signOut();
  }

  @override
  Widget build(BuildContext context) {
    final user = auth.current;
    final name = user?.displayName ?? user?.email ?? 'Not signed in';
    final initial = (name.isNotEmpty ? name[0] : '?').toUpperCase();

    return PopupMenuButton<String>(
      tooltip: 'Account',
      offset: const Offset(0, 44),
      itemBuilder: (context) => [
        PopupMenuItem(
          enabled: false,
          child: Text(name, style: const TextStyle(fontWeight: FontWeight.w600)),
        ),
        if (user?.email.isNotEmpty == true)
          PopupMenuItem(enabled: false, child: Text(user!.email, style: TextStyle(color: AppTheme.muted, fontSize: 12))),
        const PopupMenuDivider(),
        PopupMenuItem(
          value: 'theme',
          child: Row(children: [
            Icon(themeNotifier.isDark ? LucideIcons.sun : LucideIcons.moon, size: 16),
            const SizedBox(width: 10),
            Text(themeNotifier.isDark ? 'Switch to light mode' : 'Switch to dark mode'),
          ]),
        ),
        const PopupMenuItem(
          value: 'signOut',
          child: Row(children: [
            Icon(LucideIcons.logOut, size: 16),
            SizedBox(width: 10),
            Text('Sign out'),
          ]),
        ),
      ],
      onSelected: (value) {
        if (value == 'theme') themeNotifier.toggle();
        if (value == 'signOut') _confirmSignOut();
      },
      child: Container(
        decoration: BoxDecoration(
          shape: BoxShape.circle,
          border: Border.all(color: AppTheme.border, width: 1.5),
        ),
        child: CircleAvatar(
          radius: 16,
          backgroundColor: AppTheme.accentSoft,
          child: Text(initial, style: TextStyle(fontSize: 12, fontWeight: FontWeight.w700, color: AppTheme.accent)),
        ),
      ),
    );
  }
}

// ─────────────────────────────────────────────────────────
//  Mobile bottom bar -- native phone pattern instead of a shrunk rail.
// ─────────────────────────────────────────────────────────

class _MobileBottomBar extends StatelessWidget {
  final List<_NavItem> items;
  final Set<String> primaryModuleIds;
  final int selected;
  final ValueChanged<int> onSelect;
  final VoidCallback onMore;
  const _MobileBottomBar({
    required this.items,
    required this.primaryModuleIds,
    required this.selected,
    required this.onSelect,
    required this.onMore,
  });

  @override
  Widget build(BuildContext context) {
    // Only modules both entitled (present in `items`) and marked primary get
    // a tab -- if a subscription drops a "primary" module, it just quietly
    // falls back to living behind More instead of leaving a gap.
    final primaryEntries = [
      for (int i = 0; i < items.length; i++)
        if (primaryModuleIds.contains(items[i].moduleId)) i,
    ];
    final onMoreScreen = !primaryEntries.contains(selected);
    return Container(
      decoration: BoxDecoration(
        color: AppTheme.railBg,
        border: Border(top: BorderSide(color: AppTheme.railLine)),
      ),
      child: SafeArea(
        top: false,
        child: SizedBox(
          height: 58,
          child: Row(children: [
            for (final i in primaryEntries)
              _BottomBarTile(
                icon: items[i].icon,
                label: items[i].label,
                active: selected == i,
                onTap: () => onSelect(i),
              ),
            _BottomBarTile(
              icon: LucideIcons.moreHorizontal,
              label: 'More',
              active: onMoreScreen,
              onTap: onMore,
            ),
          ]),
        ),
      ),
    );
  }
}

class _BottomBarTile extends StatelessWidget {
  final IconData icon;
  final String label;
  final bool active;
  final VoidCallback onTap;
  const _BottomBarTile({required this.icon, required this.label, required this.active, required this.onTap});

  @override
  Widget build(BuildContext context) {
    final color = active ? Colors.white : AppTheme.railInkSoft;
    return Expanded(
      child: InkWell(
        onTap: onTap,
        child: Column(
          mainAxisAlignment: MainAxisAlignment.center,
          children: [
            AnimatedContainer(
              duration: const Duration(milliseconds: 180),
              padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 4),
              decoration: BoxDecoration(
                color: active ? AppTheme.accent.withOpacity(0.3) : Colors.transparent,
                borderRadius: BorderRadius.circular(16),
              ),
              child: Icon(icon, size: 21, color: active ? Colors.white : AppTheme.railInkSoft),
            ),
            const SizedBox(height: 2),
            Text(label, maxLines: 1, overflow: TextOverflow.ellipsis,
                style: TextStyle(
                  fontSize: 10.5,
                  fontWeight: active ? FontWeight.w600 : FontWeight.w500,
                  color: color,
                  letterSpacing: -0.1,
                )),
          ],
        ),
      ),
    );
  }
}
