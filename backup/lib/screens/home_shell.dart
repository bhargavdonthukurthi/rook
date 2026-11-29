import 'package:flutter/material.dart';
import 'package:lucide_icons_flutter/lucide_icons.dart';
import '../main.dart' show auth;
import '../services/database.dart';
import '../services/session.dart';
import '../theme/app_theme.dart';
import '../theme/tokens.dart';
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

/// Sidebar grouping. Purely presentational -- sections never affect module
/// ids, entitlement filtering, or which screen an index points to.
enum _NavSection {
  overview(''),
  work('Work'),
  billing('Billing'),
  workforce('Workforce'),
  documents('Documents'),
  organization('Organization');

  final String label;
  const _NavSection(this.label);
}

/// One entry in the app's module registry -- the pricing/packaging unit for
/// the SaaS pivot. Adding a module later is appending one entry here; nothing
/// else about HomeShell needs to change shape.
class _NavItem {
  final String moduleId;
  final String label;
  final IconData icon;
  final Widget screen;
  final _NavSection section;
  const _NavItem(this.moduleId, this.label, this.icon, this.screen, this.section);
}

class HomeShell extends StatefulWidget {
  const HomeShell({super.key});
  @override
  State<HomeShell> createState() => _HomeShellState();
}

class _HomeShellState extends State<HomeShell> {
  int _index = 0;

  /// Explicit user choice for the desktop sidebar. `null` means "automatic":
  /// collapsed below [AppShell.autoCollapseBelow], expanded above it.
  bool? _sidebarCollapsedOverride;

  /// The full module registry. `moduleId` must match the backend's
  /// CURRENT_MODULE_IDS (backend/app/migrations.py) so entitlement filtering
  /// lines up -- keep the two in sync when adding a module.
  /// Ordered by sidebar section so grouped rendering stays contiguous.
  static final _allItems = <_NavItem>[
    const _NavItem('dashboard', 'Dashboard', LucideIcons.layoutDashboard, DashboardScreen(), _NavSection.overview),
    const _NavItem('projects', 'Projects', LucideIcons.folderKanban, ProjectsScreen(), _NavSection.work),
    const _NavItem('clients', 'Clients', LucideIcons.building2, ClientsScreen(), _NavSection.work),
    const _NavItem('quotes', 'Quotes', LucideIcons.fileSpreadsheet, QuoteListScreen(), _NavSection.billing),
    const _NavItem('invoices', 'Invoices', LucideIcons.receipt, InvoiceListScreen(), _NavSection.billing),
    const _NavItem('payments', 'Payments Received', LucideIcons.wallet, PaymentsScreen(), _NavSection.billing),
    const _NavItem('employees', 'Employees', LucideIcons.contact, EmployeesScreen(), _NavSection.workforce),
    const _NavItem('timesheets', 'Timesheets', LucideIcons.clock, TimesheetsScreen(), _NavSection.workforce),
    const _NavItem('payroll', 'Payroll', LucideIcons.banknote, PayrollScreen(), _NavSection.workforce),
    const _NavItem('letters', 'Letters', LucideIcons.fileText, LettersScreen(), _NavSection.documents),
    const _NavItem('doc_stamper', 'Doc Stamper', LucideIcons.stamp, DocStamperScreen(), _NavSection.documents),
    const _NavItem('team', 'Team & Accounts', LucideIcons.users, TeamScreen(), _NavSection.organization),
  ];

  /// Entitled module ids for the active org. Defaults to "everything" so the
  /// nav doesn't flash empty before the real list loads -- matches the
  /// migration's own backfill default for existing orgs.
  List<String> _enabledModuleIds = _allItems.map((i) => i.moduleId).toList();

  /// Visible nav items, recomputed only when entitlements change rather than
  /// on every build.
  late List<_NavItem> _items = _filterItems(_enabledModuleIds);

  static List<_NavItem> _filterItems(List<String> enabled) => _allItems.where((i) {
        if (i.moduleId == 'timesheets') {
          return enabled.contains('timesheets') ||
              enabled.contains('employees') ||
              enabled.contains('projects');
        }
        if (i.moduleId == 'payroll') {
          return enabled.contains('payroll') || enabled.contains('employees');
        }
        return enabled.contains(i.moduleId);
      }).toList();

  int? _lastOrgId;
  final Set<String> _loadedModuleIds = {'dashboard'};

  @override
  void initState() {
    super.initState();
    if (_index < _items.length) {
      _loadedModuleIds.add(_items[_index].moduleId);
    } else {
      _loadedModuleIds.add('dashboard');
    }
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
      _loadedModuleIds.clear();
      _loadedModuleIds.add('dashboard');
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
        _items = _filterItems(modules);
        if (_index >= _items.length) _index = 0;
        if (_index < _items.length) {
          _loadedModuleIds.add(_items[_index].moduleId);
        }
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

  void _select(int i) {
    if (i >= 0 && i < _items.length) {
      _loadedModuleIds.add(_items[i].moduleId);
    }
    setState(() => _index = i);
  }

  /// Navigate by module id instead of a raw index -- safe against the nav
  /// list being filtered by entitlements, unlike a hardcoded position.
  void _selectModule(String moduleId) {
    final i = _items.indexWhere((item) => item.moduleId == moduleId);
    if (i != -1) _select(i);
  }

  Future<void> _openMore() async {
    final items = _items;
    final primary = _mobilePrimaryIds.toSet();
    final chosen = await showModalBottomSheet<int>(
      context: context,
      showDragHandle: true,
      isScrollControlled: true,
      backgroundColor: AppTheme.surface,
      builder: (context) => SafeArea(
        child: ConstrainedBox(
          constraints: BoxConstraints(maxHeight: MediaQuery.sizeOf(context).height * 0.75),
          child: ListView(
            shrinkWrap: true,
            padding: const EdgeInsets.only(bottom: AppSpace.md),
            children: [
              for (int i = 0; i < items.length; i++)
                if (!primary.contains(items[i].moduleId)) ...[
                  if (_startsSection(items, i, skip: primary))
                    _SectionLabel(items[i].section.label, padding: const EdgeInsets.fromLTRB(20, 12, 20, 4)),
                  ListTile(
                    minTileHeight: AppMobile.minTouchTarget,
                    leading: Icon(items[i].icon, size: AppIconSize.xl, color: i == _index ? AppTheme.accent : AppTheme.muted),
                    title: Text(items[i].label,
                        style: TextStyle(
                          fontSize: 14,
                          fontWeight: i == _index ? FontWeight.w600 : FontWeight.w500,
                          color: i == _index ? AppTheme.accent : AppTheme.text,
                        )),
                    selected: i == _index,
                    onTap: () => Navigator.pop(context, i),
                  ),
                ],
            ],
          ),
        ),
      ),
    );
    if (chosen != null) _select(chosen);
  }

  /// Whether item [i] is the first visible item of its section.
  static bool _startsSection(List<_NavItem> items, int i, {Set<String> skip = const {}}) {
    final section = items[i].section;
    if (section.label.isEmpty) return false;
    for (int j = i - 1; j >= 0; j--) {
      if (skip.contains(items[j].moduleId)) continue;
      return items[j].section != section;
    }
    return true;
  }

  @override
  Widget build(BuildContext context) {
    final wide = MediaQuery.sizeOf(context).width >= 900;
    return HomeShellController(
      index: _index,
      onSelect: _select,
      selectModule: _selectModule,
      child: wide ? _buildWide() : _buildNarrow(),
    );
  }

  Widget _buildScreen(_NavItem item) {
    if (item.moduleId == 'timesheets') {
      return TimesheetsScreen(onBack: () => _select(0));
    }
    return item.screen;
  }

  Widget _buildWide() {
    final items = _items;
    final index = _index < items.length ? _index : 0;
    final width = MediaQuery.sizeOf(context).width;
    final collapsed = _sidebarCollapsedOverride ?? (width < AppShell.autoCollapseBelow);
    return Scaffold(
      body: Row(children: [
        _Sidebar(
          items: items,
          selected: index,
          collapsed: collapsed,
          onSelect: _select,
          onToggleCollapsed: () => setState(() => _sidebarCollapsedOverride = !collapsed),
        ),
        Expanded(
          child: Column(children: [
            const _GlobalTopBar(),
            Expanded(
              child: KeyedSubtree(
                key: ValueKey(Session.orgId),
                child: IndexedStack(
                  index: index,
                  children: [
                    for (final item in items)
                      _loadedModuleIds.contains(item.moduleId)
                          ? _buildScreen(item)
                          : const SizedBox.shrink(),
                  ],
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
        surfaceTintColor: Colors.transparent,
        elevation: 0,
        scrolledUnderElevation: 0,
        titleSpacing: AppSpace.lg,
        toolbarHeight: AppShell.topBarHeight,
        shape: Border(bottom: BorderSide(color: AppTheme.border)),
        title: Text(items[index].label,
            style: TextStyle(color: AppTheme.text, fontWeight: FontWeight.w700, fontSize: 16, letterSpacing: -0.2)),
        actions: const [Padding(padding: EdgeInsets.only(right: AppSpace.lg), child: _AvatarMenuButton())],
      ),
      body: KeyedSubtree(
        key: ValueKey(Session.orgId),
        child: IndexedStack(
          index: index,
          children: [
            for (final item in items)
              _loadedModuleIds.contains(item.moduleId)
                  ? _buildScreen(item)
                  : const SizedBox.shrink(),
          ],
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
//  Desktop sidebar -- workspace context + grouped navigation.
//  Neutral surface that follows light/dark mode; the org accent is used
//  only for the active item so it reads as "you are here", not decoration.
// ─────────────────────────────────────────────────────────

class _Sidebar extends StatelessWidget {
  final List<_NavItem> items;
  final int selected;
  final bool collapsed;
  final ValueChanged<int> onSelect;
  final VoidCallback onToggleCollapsed;

  const _Sidebar({
    required this.items,
    required this.selected,
    required this.collapsed,
    required this.onSelect,
    required this.onToggleCollapsed,
  });

  @override
  Widget build(BuildContext context) {
    final width = collapsed ? AppShell.sidebarCollapsedWidth : AppShell.sidebarWidth;
    return Semantics(
      container: true,
      label: 'Main navigation',
      child: AnimatedContainer(
        duration: AppShell.motion,
        curve: Curves.easeOutCubic,
        width: width,
        decoration: BoxDecoration(
          color: AppTheme.railBg,
          border: Border(right: BorderSide(color: AppTheme.border)),
        ),
        child: ClipRect(
          child: OverflowBox(
            // Lay out at the target width immediately so labels never wrap
            // or overflow mid-animation; the container clips the rest.
            alignment: Alignment.centerLeft,
            minWidth: width,
            maxWidth: width,
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                _WorkspaceHeader(collapsed: collapsed),
                Expanded(
                  child: FocusTraversalGroup(
                    child: ListView(
                      padding: const EdgeInsets.fromLTRB(AppSpace.sm, AppSpace.xs, AppSpace.sm, AppSpace.md),
                      children: [
                        for (int i = 0; i < items.length; i++) ...[
                          if (_HomeShellState._startsSection(items, i))
                            collapsed
                                ? Padding(
                                    padding: const EdgeInsets.symmetric(vertical: AppSpace.sm, horizontal: AppSpace.md),
                                    child: Divider(height: 1, color: AppTheme.border),
                                  )
                                : _SectionLabel(items[i].section.label),
                          _NavTile(
                            icon: items[i].icon,
                            label: items[i].label,
                            active: selected == i,
                            collapsed: collapsed,
                            onTap: () => onSelect(i),
                          ),
                        ],
                      ],
                    ),
                  ),
                ),
                Divider(height: 1, color: AppTheme.border),
                Padding(
                  padding: const EdgeInsets.all(AppSpace.sm),
                  child: Column(
                    children: [
                      _NavTile(
                        icon: LucideIcons.settings,
                        label: 'Settings',
                        active: false,
                        collapsed: collapsed,
                        onTap: () => Navigator.push(
                          context,
                          MaterialPageRoute(builder: (_) => const SettingsScreen()),
                        ),
                      ),
                      _NavTile(
                        icon: collapsed ? LucideIcons.panelLeftOpen : LucideIcons.panelLeftClose,
                        label: collapsed ? 'Expand sidebar' : 'Collapse sidebar',
                        active: false,
                        collapsed: collapsed,
                        onTap: onToggleCollapsed,
                      ),
                    ],
                  ),
                ),
              ],
            ),
          ),
        ),
      ),
    );
  }
}

class _SectionLabel extends StatelessWidget {
  final String label;
  final EdgeInsets padding;
  const _SectionLabel(this.label, {this.padding = const EdgeInsets.fromLTRB(12, 16, 12, 6)});

  @override
  Widget build(BuildContext context) {
    return Padding(
      padding: padding,
      child: Semantics(
        header: true,
        child: Text(
          label,
          maxLines: 1,
          overflow: TextOverflow.ellipsis,
          style: TextStyle(fontSize: 11.5, fontWeight: FontWeight.w600, color: AppTheme.muted, letterSpacing: 0.1),
        ),
      ),
    );
  }
}

/// Brand mark + organization switcher. The org scopes every module in the
/// sidebar, so it lives at the top of the navigation rather than in the
/// global top bar.
class _WorkspaceHeader extends StatefulWidget {
  final bool collapsed;
  const _WorkspaceHeader({required this.collapsed});

  @override
  State<_WorkspaceHeader> createState() => _WorkspaceHeaderState();
}

class _WorkspaceHeaderState extends State<_WorkspaceHeader> {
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

  @override
  Widget build(BuildContext context) {
    final currentOrg = Session.orgs.where((o) => o.id == Session.orgId).firstOrNull;
    final canSwitch = Session.orgs.length > 1;
    final orgName = currentOrg?.name ?? 'Rook';

    final mark = Container(
      width: 28,
      height: 28,
      padding: const EdgeInsets.all(3),
      decoration: BoxDecoration(
        color: AppTheme.surface,
        borderRadius: BorderRadius.circular(AppRadius.control),
        border: Border.all(color: AppTheme.border),
      ),
      child: Image.asset('assets/logo.png', fit: BoxFit.contain),
    );

    final content = SizedBox(
      height: AppShell.topBarHeight,
      child: Padding(
        padding: EdgeInsets.symmetric(horizontal: widget.collapsed ? 0 : AppSpace.md),
        child: Row(
          mainAxisAlignment: widget.collapsed ? MainAxisAlignment.center : MainAxisAlignment.start,
          children: [
            mark,
            if (!widget.collapsed) ...[
              const SizedBox(width: 10),
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  mainAxisAlignment: MainAxisAlignment.center,
                  children: [
                    Text(orgName,
                        maxLines: 1,
                        overflow: TextOverflow.ellipsis,
                        style: TextStyle(fontSize: 14, fontWeight: FontWeight.w700, color: AppTheme.text, letterSpacing: -0.1)),
                    Text('Workspace',
                        maxLines: 1,
                        overflow: TextOverflow.ellipsis,
                        style: TextStyle(fontSize: 12, color: AppTheme.muted)),
                  ],
                ),
              ),
              if (canSwitch) Icon(LucideIcons.chevronsUpDown, size: 16, color: AppTheme.muted),
            ],
          ],
        ),
      ),
    );

    return DecoratedBox(
      decoration: BoxDecoration(border: Border(bottom: BorderSide(color: AppTheme.border))),
      child: !canSwitch
          ? Semantics(label: 'Organization: $orgName', child: content)
          : PopupMenuButton<int>(
              tooltip: 'Switch organization',
              position: PopupMenuPosition.under,
              onSelected: _selectOrg,
              itemBuilder: (context) => [
                for (final o in Session.orgs)
                  PopupMenuItem(
                    value: o.id,
                    height: AppControl.md,
                    child: Row(children: [
                      if (o.id == Session.orgId)
                        Icon(LucideIcons.check, size: AppIconSize.md, color: AppTheme.accent)
                      else
                        const SizedBox(width: AppIconSize.md),
                      const SizedBox(width: AppSpace.sm),
                      Flexible(child: Text(o.name, overflow: TextOverflow.ellipsis)),
                    ]),
                  ),
              ],
              child: content,
            ),
    );
  }
}

class _NavTile extends StatefulWidget {
  final IconData icon;
  final String label;
  final bool active;
  final bool collapsed;
  final VoidCallback onTap;

  const _NavTile({
    required this.icon,
    required this.label,
    required this.active,
    required this.collapsed,
    required this.onTap,
  });

  @override
  State<_NavTile> createState() => _NavTileState();
}

class _NavTileState extends State<_NavTile> {
  bool _hovered = false;
  bool _focused = false;

  @override
  Widget build(BuildContext context) {
    final accent = AppTheme.accent;
    final active = widget.active;
    final fg = active ? accent : (_hovered ? AppTheme.text : AppTheme.muted);
    final labelColor = active ? accent : AppTheme.text;
    final bg = active
        ? accent.withValues(alpha: themeNotifier.isDark ? 0.16 : 0.08)
        : (_hovered ? AppTheme.hover : Colors.transparent);

    Widget tile = Semantics(
      button: true,
      selected: active,
      label: widget.label,
      excludeSemantics: true,
      child: InkWell(
        onTap: widget.onTap,
        onHover: (h) => setState(() => _hovered = h),
        onFocusChange: (f) => setState(() => _focused = f),
        borderRadius: BorderRadius.circular(AppRadius.control),
        hoverColor: Colors.transparent,
        focusColor: Colors.transparent,
        child: Container(
          height: AppControl.md,
          padding: EdgeInsets.symmetric(horizontal: widget.collapsed ? 0 : 10),
          decoration: BoxDecoration(
            color: bg,
            borderRadius: BorderRadius.circular(AppRadius.control),
            border: _focused ? Border.all(color: accent, width: 2) : null,
          ),
          child: Row(
            mainAxisAlignment: widget.collapsed ? MainAxisAlignment.center : MainAxisAlignment.start,
            children: [
              Icon(widget.icon, size: 18, color: fg),
              if (!widget.collapsed) ...[
                const SizedBox(width: 12),
                Expanded(
                  child: Text(
                    widget.label,
                    maxLines: 1,
                    overflow: TextOverflow.ellipsis,
                    style: TextStyle(
                      fontSize: 13.5,
                      fontWeight: active ? FontWeight.w600 : FontWeight.w500,
                      color: labelColor,
                      letterSpacing: -0.1,
                    ),
                  ),
                ),
              ],
            ],
          ),
        ),
      ),
    );

    if (widget.collapsed) {
      tile = Tooltip(message: widget.label, preferBelow: false, child: tile);
    }
    return Padding(padding: const EdgeInsets.symmetric(vertical: 1), child: tile);
  }
}

// ─────────────────────────────────────────────────────────
//  Desktop top bar -- global utilities only (search, quick-create,
//  notifications, account). Page-level actions live in each page header,
//  so the only filled accent button on screen belongs to the page.
// ─────────────────────────────────────────────────────────

class _GlobalTopBar extends StatelessWidget {
  const _GlobalTopBar();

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
    return Container(
      height: AppShell.topBarHeight,
      padding: const EdgeInsets.symmetric(horizontal: AppShell.gutter),
      decoration: BoxDecoration(
        color: AppTheme.surface,
        border: Border(bottom: BorderSide(color: AppTheme.border)),
      ),
      child: Row(children: [
        Expanded(
          child: Align(
            alignment: Alignment.centerLeft,
            child: ConstrainedBox(
              constraints: const BoxConstraints(maxWidth: 280),
              child: _SearchTrigger(onTap: () => showSnack(context, 'Global search is coming soon')),
            ),
          ),
        ),
        const SizedBox(width: AppSpace.lg),
        MenuAnchor(
          alignmentOffset: const Offset(0, 4),
          menuChildren: [
            _createItem(context, 'invoice', 'New invoice', LucideIcons.receipt),
            _createItem(context, 'quote', 'New quote', LucideIcons.fileSpreadsheet),
            _createItem(context, 'employee', 'Add employee', LucideIcons.contact),
            _createItem(context, 'letter', 'Generate letter', LucideIcons.fileText),
          ],
          builder: (context, controller, _) => ElevatedButton.icon(
            onPressed: () => controller.isOpen ? controller.close() : controller.open(),
            icon: const Icon(LucideIcons.plus, size: AppIconSize.md),
            label: const Text('New'),
            style: ElevatedButton.styleFrom(
              backgroundColor: AppTheme.accent,
              foregroundColor: Colors.white,
              elevation: 0,
              padding: const EdgeInsets.symmetric(horizontal: 16),
            ),
          ),
        ),
        const SizedBox(width: AppSpace.sm),
        IconButton(
          tooltip: 'Notifications',
          onPressed: () => showSnack(context, 'No new notifications'),
          icon: const Icon(LucideIcons.bell, size: 20),
        ),
        const SizedBox(width: AppSpace.sm),
        const _AvatarMenuButton(),
      ]),
    );
  }

  Widget _createItem(BuildContext context, String value, String label, IconData icon) {
    return MenuItemButton(
      leadingIcon: Icon(icon, size: AppIconSize.md, color: AppTheme.muted),
      style: MenuItemButton.styleFrom(minimumSize: const Size(200, AppControl.md)),
      onPressed: () => _createFrom(value, context),
      child: Text(label, style: TextStyle(fontSize: 13, color: AppTheme.text)),
    );
  }
}

class _SearchTrigger extends StatelessWidget {
  final VoidCallback onTap;
  const _SearchTrigger({required this.onTap});

  @override
  Widget build(BuildContext context) {
    return Semantics(
      button: true,
      label: 'Search',
      excludeSemantics: true,
      child: Material(
        color: AppTheme.subtle,
        shape: RoundedRectangleBorder(
          borderRadius: BorderRadius.circular(AppRadius.control),
          side: BorderSide(color: AppTheme.border),
        ),
        child: InkWell(
          onTap: onTap,
          borderRadius: BorderRadius.circular(AppRadius.control),
          child: SizedBox(
            height: AppControl.md,
            child: Padding(
              padding: const EdgeInsets.symmetric(horizontal: AppSpace.md),
              child: Row(children: [
                Icon(LucideIcons.search, size: AppIconSize.md, color: AppTheme.muted),
                const SizedBox(width: AppSpace.sm),
                Expanded(
                  child: Text('Search clients, invoices, quotes…',
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                      style: TextStyle(fontSize: 13, color: AppTheme.muted)),
                ),
              ]),
            ),
          ),
        ),
      ),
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
      position: PopupMenuPosition.under,
      itemBuilder: (context) => [
        PopupMenuItem(
          enabled: false,
          child: Text(name, style: TextStyle(fontWeight: FontWeight.w600, color: AppTheme.text)),
        ),
        if (user?.email.isNotEmpty == true)
          PopupMenuItem(enabled: false, child: Text(user!.email, style: TextStyle(color: AppTheme.muted, fontSize: 12))),
        const PopupMenuDivider(),
        PopupMenuItem(
          value: 'settings',
          child: Row(children: [
            Icon(LucideIcons.settings, size: AppIconSize.md, color: AppTheme.muted),
            const SizedBox(width: 10),
            const Text('Settings'),
          ]),
        ),
        PopupMenuItem(
          value: 'theme',
          child: Row(children: [
            Icon(themeNotifier.isDark ? LucideIcons.sun : LucideIcons.moon, size: AppIconSize.md, color: AppTheme.muted),
            const SizedBox(width: 10),
            Text(themeNotifier.isDark ? 'Switch to light mode' : 'Switch to dark mode'),
          ]),
        ),
        PopupMenuItem(
          value: 'signOut',
          child: Row(children: [
            Icon(LucideIcons.logOut, size: AppIconSize.md, color: AppTheme.muted),
            const SizedBox(width: 10),
            const Text('Sign out'),
          ]),
        ),
      ],
      onSelected: (value) {
        if (value == 'settings') {
          Navigator.push(context, MaterialPageRoute(builder: (_) => const SettingsScreen()));
        }
        if (value == 'theme') themeNotifier.toggle();
        if (value == 'signOut') _confirmSignOut();
      },
      child: CircleAvatar(
        radius: 15,
        backgroundColor: AppTheme.subtle,
        child: Text(initial, style: TextStyle(fontSize: 12, fontWeight: FontWeight.w700, color: AppTheme.text)),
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
        color: AppTheme.surface,
        border: Border(top: BorderSide(color: AppTheme.border)),
      ),
      child: SafeArea(
        top: false,
        child: SizedBox(
          height: AppMobile.bottomNavHeight,
          child: Row(children: [
            for (final i in primaryEntries)
              _BottomBarTile(
                icon: items[i].icon,
                label: items[i].label,
                active: selected == i,
                onTap: () => onSelect(i),
              ),
            _BottomBarTile(
              icon: LucideIcons.ellipsis,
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
    final color = active ? AppTheme.accent : AppTheme.muted;
    return Expanded(
      child: Semantics(
        button: true,
        selected: active,
        label: label,
        excludeSemantics: true,
        child: InkWell(
          onTap: onTap,
          child: Column(
            mainAxisAlignment: MainAxisAlignment.center,
            children: [
              AnimatedContainer(
                duration: AppShell.motion,
                padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 4),
                decoration: BoxDecoration(
                  color: active ? AppTheme.accent.withValues(alpha: 0.10) : Colors.transparent,
                  borderRadius: BorderRadius.circular(AppRadius.pill),
                ),
                child: Icon(icon, size: AppIconSize.xl, color: color),
              ),
              const SizedBox(height: 2),
              Text(label,
                  maxLines: 1,
                  overflow: TextOverflow.ellipsis,
                  style: TextStyle(
                    fontSize: 11,
                    fontWeight: active ? FontWeight.w600 : FontWeight.w500,
                    color: color,
                  )),
            ],
          ),
        ),
      ),
    );
  }
}
