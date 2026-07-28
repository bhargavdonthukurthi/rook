import 'package:flutter/material.dart';
import '../main.dart' show auth;
import '../theme/app_theme.dart';
import 'clients_screen.dart';
import 'dashboard_screen.dart';
import 'doc_stamper_screen.dart';
import 'employees_screen.dart';
import 'invoice_list_screen.dart';
import 'letters_screen.dart';
import 'quote_list_screen.dart';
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


  @override
  Widget build(BuildContext context) {
    final wide = MediaQuery.of(context).size.width >= 900;
    return HomeShellController(
      index: _index,
      onSelect: (i) => setState(() => _index = i),
      child: Scaffold(
        body: Row(children: [
          _Sidebar(
            items: _items, selected: _index, extended: wide,
            onSelect: (i) => setState(() => _index = i),
          ),
          const VerticalDivider(width: 1),
          Expanded(child: _items[_index].screen),
        ]),
      ),
    );
  }
}

class _Sidebar extends StatelessWidget {
  final List<_NavItem> items;
  final int selected;
  final bool extended;
  final ValueChanged<int> onSelect;
  const _Sidebar({required this.items, required this.selected,
      required this.extended, required this.onSelect});

  @override
  Widget build(BuildContext context) {
    return Container(
      width: extended ? 240 : 80,
      color: Colors.white,
      padding: const EdgeInsets.symmetric(vertical: 20),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Padding(
            padding: EdgeInsets.symmetric(horizontal: extended ? 20 : 16),
            child: Row(children: [
              Container(
                width: 32, height: 32,
                decoration: BoxDecoration(
                  color: AppTheme.accent, borderRadius: BorderRadius.circular(6),
                ),
                child: const Center(
                  child: Text('B', style: TextStyle(color: Colors.white, fontWeight: FontWeight.w700, fontSize: 16)),
                ),
              ),
              if (extended) ...[
                const SizedBox(width: 10),
                Text('Business Suite',
                    style: TextStyle(fontWeight: FontWeight.w700, fontSize: 15, color: AppTheme.text)),
              ],
            ]),
          ),
          const SizedBox(height: 28),
          for (int i = 0; i < items.length; i++)
            _NavTile(
              item: items[i], active: selected == i, extended: extended,
              onTap: () => onSelect(i),
            ),
          const Spacer(),
          const Divider(height: 1, indent: 20, endIndent: 20),
          _UserTile(extended: extended),
        ],
      ),
    );
  }
}

class _NavTile extends StatelessWidget {
  final _NavItem item;
  final bool active;
  final bool extended;
  final VoidCallback onTap;
  const _NavTile({required this.item, required this.active, required this.extended, required this.onTap});

  @override
  Widget build(BuildContext context) {
    return Padding(
      padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 2),
      child: Material(color: Colors.transparent,
        child: InkWell(
          borderRadius: BorderRadius.circular(8),
          onTap: onTap,
          child: Container(
            padding: EdgeInsets.symmetric(horizontal: extended ? 14 : 22, vertical: 10),
            decoration: BoxDecoration(
              color: active ? AppTheme.subtle : Colors.transparent,
              borderRadius: BorderRadius.circular(8),
            ),
            child: Row(children: [
              Icon(item.icon, size: 20, color: active ? AppTheme.accent : AppTheme.muted),
              if (extended) ...[
                const SizedBox(width: 12),
                Expanded(
                  child: Text(item.label,
                      style: TextStyle(
                        fontSize: 13.5,
                        fontWeight: active ? FontWeight.w600 : FontWeight.w500,
                        color: active ? AppTheme.text : AppTheme.muted,
                      )),
                ),
              ],
            ]),
          ),
        ),
      ),
    );
  }
}

class _UserTile extends StatefulWidget {
  final bool extended;
  const _UserTile({required this.extended});
  @override
  State<_UserTile> createState() => _UserTileState();
}

class _UserTileState extends State<_UserTile> {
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

  Future<void> _signOut() async {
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
    final email = user?.email ?? '';
    final photoUrl = user?.photoUrl;
    return Padding(
      padding: const EdgeInsets.all(12),
      child: Material(color: Colors.transparent,
        child: Padding(
          padding: EdgeInsets.symmetric(horizontal: widget.extended ? 6 : 16, vertical: 10),
          child: Row(children: [
            Expanded(
              child: InkWell(
                borderRadius: BorderRadius.circular(8),
                onTap: _signOut,
                child: Row(children: [
                  CircleAvatar(
                    radius: 14,
                    backgroundColor: AppTheme.subtle,
                    backgroundImage: photoUrl != null ? NetworkImage(photoUrl) : null,
                    child: photoUrl == null
                        ? Text(
                            (name.isNotEmpty ? name[0] : '?').toUpperCase(),
                            style: TextStyle(fontSize: 11, fontWeight: FontWeight.w700, color: AppTheme.text),
                          )
                        : null,
                  ),
                  if (widget.extended) ...[
                    const SizedBox(width: 8),
                    Expanded(
                      child: Column(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [
                          Text(name, maxLines: 1, overflow: TextOverflow.ellipsis,
                              style: TextStyle(fontSize: 12.5, fontWeight: FontWeight.w600, color: AppTheme.text)),
                          if (email.isNotEmpty)
                            Text(email, maxLines: 1, overflow: TextOverflow.ellipsis,
                                style: TextStyle(fontSize: 10.5, color: AppTheme.muted)),
                        ],
                      ),
                    ),
                  ],
                ]),
              ),
            ),
            if (widget.extended) ...[
              IconButton(
                padding: EdgeInsets.zero,
                constraints: const BoxConstraints(),
                icon: Icon(
                  themeNotifier.isDark ? Icons.light_mode_outlined : Icons.dark_mode_outlined,
                  size: 15,
                  color: AppTheme.muted,
                ),
                onPressed: () {
                  themeNotifier.toggle();
                },
              ),
              const SizedBox(width: 8),
              IconButton(
                padding: EdgeInsets.zero,
                constraints: const BoxConstraints(),
                icon: Icon(Icons.logout, size: 15, color: AppTheme.muted),
                onPressed: _signOut,
              ),
            ],
          ]),
        ),
      ),
    );
  }
}
