import 'package:flutter/material.dart';
import '../main.dart' show auth;
import '../models/models.dart';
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
import 'payments_screen.dart';
import 'projects_screen.dart';
import 'team_screen.dart';

class HomeShellController extends InheritedWidget {
  final int index;
  final ValueChanged<int> onSelect;

  const HomeShellController({
    super.key,
    required this.index,
    required this.onSelect,
    required super.child,
  });

  static HomeShellController? of(BuildContext context) =>
      context.dependOnInheritedWidgetOfExactType<HomeShellController>();

  @override
  bool updateShouldNotify(HomeShellController oldWidget) =>
      index != oldWidget.index;
}

class _NavItem {
  final String label;
  final IconData icon;
  final Widget screen;
  const _NavItem(this.label, this.icon, this.screen);
}

class HomeShell extends StatefulWidget {
  const HomeShell({super.key});
  @override
  State<HomeShell> createState() => _HomeShellState();
}

class _HomeShellState extends State<HomeShell> {
  int _index = 0;
  static final _items = <_NavItem>[
    const _NavItem('Dashboard', Icons.dashboard_outlined, DashboardScreen()),
    const _NavItem('Projects', Icons.assignment_outlined, ProjectsScreen()),
    const _NavItem('Clients', Icons.handshake_outlined, ClientsScreen()),
    const _NavItem('Quotes', Icons.request_quote_outlined, QuoteListScreen()),
    const _NavItem('Invoices', Icons.receipt_long_outlined, InvoiceListScreen()),
    const _NavItem('Payments', Icons.payments_outlined, PaymentsScreen()),
    const _NavItem('Employees', Icons.people_alt_outlined, EmployeesScreen()),
    const _NavItem('Team & Accounts', Icons.manage_accounts_outlined, TeamScreen()),
    const _NavItem('Letters', Icons.description_outlined, LettersScreen()),
    const _NavItem('Doc Stamper', Icons.approval_outlined, DocStamperScreen()),
  ];

  /// Bottom-tab indices on mobile: Dashboard, Invoices, Clients, Projects.
  /// Everything else lives behind "More" -- picked as the presumed
  /// highest-frequency screens; swap freely once real usage is known.
  static const _mobilePrimary = [0, 4, 2, 1];

  void _select(int i) => setState(() => _index = i);

  Future<void> _openMore() async {
    final chosen = await showModalBottomSheet<int>(
      context: context,
      showDragHandle: true,
      backgroundColor: AppTheme.surface,
      builder: (context) => SafeArea(
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            for (int i = 0; i < _items.length; i++)
              if (!_mobilePrimary.contains(i))
                ListTile(
                  leading: Icon(_items[i].icon, color: AppTheme.text),
                  title: Text(_items[i].label, style: TextStyle(color: AppTheme.text)),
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
      child: wide ? _buildWide() : _buildNarrow(),
    );
  }

  Widget _buildWide() {
    return Scaffold(
      body: Row(children: [
        _Rail(items: _items, selected: _index, onSelect: _select),
        Expanded(
          child: Column(children: [
            const _GlobalAppBar(),
            Expanded(child: _items[_index].screen),
          ]),
        ),
      ]),
    );
  }

  Widget _buildNarrow() {
    return Scaffold(
      appBar: AppBar(
        backgroundColor: AppTheme.surface,
        elevation: 0,
        titleSpacing: 20,
        title: Text(_items[_index].label,
            style: TextStyle(color: AppTheme.text, fontWeight: FontWeight.w700, fontSize: 17)),
        actions: const [Padding(padding: EdgeInsets.only(right: 16), child: _AvatarMenuButton())],
      ),
      body: _items[_index].screen,
      bottomNavigationBar: _MobileBottomBar(
        items: _items,
        primaryIndices: _mobilePrimary,
        selected: _index,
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
      width: 220,
      color: AppTheme.railBg,
      padding: const EdgeInsets.symmetric(vertical: 18, horizontal: 12),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Padding(
            padding: const EdgeInsets.fromLTRB(10, 4, 10, 22),
            child: Row(children: [
              Container(
                width: 28, height: 28,
                decoration: BoxDecoration(color: AppTheme.accent, borderRadius: BorderRadius.circular(8)),
                child: const Center(
                  child: Text('R', style: TextStyle(color: Colors.white, fontWeight: FontWeight.w700, fontSize: 13)),
                ),
              ),
              const SizedBox(width: 10),
              Text('Rook', style: TextStyle(fontWeight: FontWeight.w600, fontSize: 13.5, color: AppTheme.railInk)),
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
      padding: const EdgeInsets.symmetric(vertical: 1),
      child: Material(
        color: Colors.transparent,
        child: InkWell(
          borderRadius: BorderRadius.circular(7),
          onTap: onTap,
          child: Container(
            padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 9),
            decoration: BoxDecoration(
              color: active ? AppTheme.accent : Colors.transparent,
              borderRadius: BorderRadius.circular(7),
            ),
            child: Row(children: [
              Icon(item.icon, size: 18, color: active ? Colors.white : AppTheme.railInkSoft),
              const SizedBox(width: 11),
              Expanded(
                child: Text(item.label,
                    maxLines: 1,
                    overflow: TextOverflow.ellipsis,
                    style: TextStyle(
                      fontSize: 13,
                      fontWeight: active ? FontWeight.w600 : FontWeight.w500,
                      color: active ? Colors.white : AppTheme.railInkSoft,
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

  Future<void> _openSettings() async {
    try {
      final org = await Database.getOrganization();
      if (!mounted) return;
      final result = await showDialog<Organization>(
        context: context,
        builder: (_) => OrgEditDialog(existing: org),
      );
      if (result == null) return;
      await Database.saveOrganization(result);
      if (!mounted) return;
      showSnack(context, 'Organization details updated');
    } catch (e) {
      if (mounted) showSnack(context, 'Error: $e');
    }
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
        HomeShellController.of(context)?.onSelect(6);
        break;
      case 'letter':
        HomeShellController.of(context)?.onSelect(8);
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
          borderRadius: BorderRadius.circular(8),
          onTap: () => showSnack(context, 'Global search is coming soon'),
          child: Container(
            width: 300,
            padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 9),
            decoration: BoxDecoration(
              color: AppTheme.subtle,
              borderRadius: BorderRadius.circular(8),
              border: Border.all(color: AppTheme.border),
            ),
            child: Row(children: [
              Icon(Icons.search, size: 16, color: AppTheme.muted),
              const SizedBox(width: 8),
              Expanded(
                child: Text('Search clients, invoices, quotes…',
                    maxLines: 1, overflow: TextOverflow.ellipsis,
                    style: TextStyle(fontSize: 12.5, color: AppTheme.muted)),
              ),
              Container(
                padding: const EdgeInsets.symmetric(horizontal: 5, vertical: 1),
                decoration: BoxDecoration(border: Border.all(color: AppTheme.border), borderRadius: BorderRadius.circular(4)),
                child: Text('/', style: TextStyle(fontSize: 10.5, color: AppTheme.muted)),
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
                    if (o.id == Session.orgId) const Icon(Icons.check, size: 16) else const SizedBox(width: 16),
                    const SizedBox(width: 8),
                    Text(o.name),
                  ]),
                ),
            ],
            child: Container(
              padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 8),
              decoration: BoxDecoration(
                border: Border.all(color: AppTheme.border),
                borderRadius: BorderRadius.circular(8),
              ),
              constraints: const BoxConstraints(maxWidth: 220),
              child: Row(mainAxisSize: MainAxisSize.min, children: [
                Icon(Icons.circle, size: 8, color: AppTheme.success),
                const SizedBox(width: 8),
                Flexible(
                  child: Text(currentOrg.name,
                      maxLines: 1, overflow: TextOverflow.ellipsis,
                      style: TextStyle(fontSize: 12.5, fontWeight: FontWeight.w600, color: AppTheme.text)),
                ),
                if (Session.orgs.length > 1) ...[
                  const SizedBox(width: 6),
                  Icon(Icons.expand_more, size: 16, color: AppTheme.muted),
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
            decoration: BoxDecoration(color: AppTheme.accent, borderRadius: BorderRadius.circular(8)),
            child: const Row(mainAxisSize: MainAxisSize.min, children: [
              Icon(Icons.add, size: 16, color: Colors.white),
              SizedBox(width: 6),
              Text('Create', style: TextStyle(color: Colors.white, fontWeight: FontWeight.w700, fontSize: 12.5)),
            ]),
          ),
        ),
        const SizedBox(width: 8),
        IconButton(
          tooltip: 'Notifications',
          onPressed: () => showSnack(context, 'No new notifications'),
          icon: Icon(Icons.notifications_outlined, color: AppTheme.muted),
        ),
        IconButton(
          tooltip: 'Organization settings',
          onPressed: _openSettings,
          icon: Icon(Icons.settings_outlined, color: AppTheme.muted),
        ),
        const SizedBox(width: 4),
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
            Icon(themeNotifier.isDark ? Icons.light_mode_outlined : Icons.dark_mode_outlined, size: 18),
            const SizedBox(width: 10),
            Text(themeNotifier.isDark ? 'Switch to light mode' : 'Switch to dark mode'),
          ]),
        ),
        const PopupMenuItem(
          value: 'signOut',
          child: Row(children: [
            Icon(Icons.logout, size: 18),
            SizedBox(width: 10),
            Text('Sign out'),
          ]),
        ),
      ],
      onSelected: (value) {
        if (value == 'theme') themeNotifier.toggle();
        if (value == 'signOut') _confirmSignOut();
      },
      child: CircleAvatar(
        radius: 16,
        backgroundColor: AppTheme.accentSoft,
        child: Text(initial, style: TextStyle(fontSize: 12, fontWeight: FontWeight.w700, color: AppTheme.accent)),
      ),
    );
  }
}

// ─────────────────────────────────────────────────────────
//  Mobile bottom bar -- native phone pattern instead of a shrunk rail.
// ─────────────────────────────────────────────────────────

class _MobileBottomBar extends StatelessWidget {
  final List<_NavItem> items;
  final List<int> primaryIndices;
  final int selected;
  final ValueChanged<int> onSelect;
  final VoidCallback onMore;
  const _MobileBottomBar({
    required this.items,
    required this.primaryIndices,
    required this.selected,
    required this.onSelect,
    required this.onMore,
  });

  @override
  Widget build(BuildContext context) {
    final onMoreScreen = !primaryIndices.contains(selected);
    return Container(
      height: 62,
      decoration: BoxDecoration(
        color: AppTheme.railBg,
        border: Border(top: BorderSide(color: AppTheme.railLine)),
      ),
      child: SafeArea(
        top: false,
        child: Row(children: [
          for (final i in primaryIndices)
            _BottomBarTile(
              icon: items[i].icon,
              label: items[i].label,
              active: selected == i,
              onTap: () => onSelect(i),
            ),
          _BottomBarTile(
            icon: Icons.more_horiz,
            label: 'More',
            active: onMoreScreen,
            onTap: onMore,
          ),
        ]),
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
            Icon(icon, size: 21, color: color),
            const SizedBox(height: 3),
            Text(label, maxLines: 1, overflow: TextOverflow.ellipsis,
                style: TextStyle(fontSize: 10, fontWeight: FontWeight.w600, color: color)),
          ],
        ),
      ),
    );
  }
}
