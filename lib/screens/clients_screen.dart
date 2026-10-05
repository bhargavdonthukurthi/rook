import 'package:flutter/material.dart';
import 'package:intl/intl.dart';
import 'package:pdf/pdf.dart';
import 'package:printing/printing.dart';
import '../main.dart' show auth;
import '../models/models.dart';
import '../services/database.dart';
import '../services/formatters.dart';
import '../services/pdf_service.dart';
import '../services/session.dart';
import '../theme/app_theme.dart';
import '../theme/tokens.dart';
import '../widgets/common.dart';
import '../widgets/mobile/entity_list_tile.dart';
import 'invoice_form_screen.dart';
import 'quote_detail_screen.dart';

class ClientsScreen extends StatefulWidget {
  const ClientsScreen({super.key});
  @override
  State<ClientsScreen> createState() => _ClientsScreenState();
}

class _ClientsScreenState extends State<ClientsScreen> {
  Future<List<Client>>? _future;
  String _search = '';

  @override
  void initState() {
    super.initState();
    _reload();
  }

  void _reload() => setState(() {
        _future = Database.listClients();
      });

  @override
  Widget build(BuildContext context) {
    return ModulePage(
      title: 'Clients',
      subtitle: 'Manage your client profiles, contact points, and activity.',
      mobileBody: _buildMobileClients(context),
      floatingActionButton: FloatingActionButton.extended(
        onPressed: _addClient,
        backgroundColor: AppTheme.accent,
        foregroundColor: Colors.white,
        icon: const Icon(Icons.add_rounded, size: 20),
        label: const Text('Add Client', style: TextStyle(fontWeight: FontWeight.bold)),
      ),
      actions: [
        SizedBox(
          width: 240,
          child: TextField(
            decoration: InputDecoration(
              hintText: 'Search by name, contact, email…',
              prefixIcon: const Icon(Icons.search_rounded, size: 18),
              isDense: true,
              contentPadding: const EdgeInsets.symmetric(vertical: 10, horizontal: 12),
              border: OutlineInputBorder(
                borderRadius: BorderRadius.circular(10),
                borderSide: BorderSide(color: AppTheme.border),
              ),
              enabledBorder: OutlineInputBorder(
                borderRadius: BorderRadius.circular(10),
                borderSide: BorderSide(color: AppTheme.border),
              ),
            ),
            onChanged: (v) => setState(() => _search = v.toLowerCase()),
          ),
        ),
        const SizedBox(width: 12),
        ElevatedButton.icon(
          onPressed: _addClient,
          icon: const Icon(Icons.add_rounded, size: 18),
          label: const Text('Add Client'),
        ),
      ],
      body: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          // ── Grid content ──
          FutureBuilder<List<Client>>(
            future: _future,
            builder: (_, snap) {
              if (snap.connectionState != ConnectionState.done) {
                return const Padding(
                  padding: EdgeInsets.all(80),
                  child: Center(child: CircularProgressIndicator()),
                );
              }
              if (snap.hasError) return _errorState(snap.error.toString());
              final all = snap.data ?? [];
              final items = _search.isEmpty
                  ? all
                  : all.where((c) {
                      return c.displayName.toLowerCase().contains(_search) ||
                          c.name.toLowerCase().contains(_search) ||
                          c.contactName.toLowerCase().contains(_search) ||
                          c.email.toLowerCase().contains(_search) ||
                          c.industry.toLowerCase().contains(_search);
                    }).toList();

              if (all.isEmpty) return _emptyState();
              if (items.isEmpty) return _noResultsState();

              return LayoutBuilder(builder: (context, constraints) {
                final width = constraints.maxWidth;
                final cols = width >= 1100 ? 3 : width >= 700 ? 2 : 1;

                if (cols == 1) {
                  return Column(
                    children: [
                      for (int i = 0; i < items.length; i++) ...[
                        _ClientCard(
                          client: items[i],
                          canDelete: auth.isAdmin,
                          onView: () => _viewClient(items[i]),
                          onDelete: () => _deleteClient(items[i]),
                          intrinsicHeight: true,
                        ),
                        if (i < items.length - 1) const SizedBox(height: 12),
                      ],
                    ],
                  );
                }

                return GridView.builder(
                  shrinkWrap: true,
                  physics: const NeverScrollableScrollPhysics(),
                  itemCount: items.length,
                  gridDelegate: SliverGridDelegateWithFixedCrossAxisCount(
                    crossAxisCount: cols,
                    crossAxisSpacing: 18,
                    mainAxisSpacing: 18,
                    childAspectRatio: cols >= 3 ? 1.42 : 1.32,
                  ),
                  itemBuilder: (context, index) {
                    final client = items[index];
                    return _ClientCard(
                      client: client,
                      canDelete: auth.isAdmin,
                      onView: () => _viewClient(client),
                      onDelete: () => _deleteClient(client),
                    );
                  },
                );
              });
            },
          ),
        ],
      ),
    );
  }

  Widget _buildMobileClients(BuildContext context) {
    return FutureBuilder<List<Client>>(
      future: _future,
      builder: (context, snap) {
        if (snap.connectionState != ConnectionState.done) {
          return const Center(child: CircularProgressIndicator());
        }
        if (snap.hasError) return _errorState(snap.error.toString());

        final all = snap.data ?? [];
        final items = _search.isEmpty
            ? all
            : all.where((c) {
                return c.displayName.toLowerCase().contains(_search) ||
                    c.name.toLowerCase().contains(_search) ||
                    c.contactName.toLowerCase().contains(_search) ||
                    c.email.toLowerCase().contains(_search) ||
                    c.industry.toLowerCase().contains(_search);
              }).toList();

        return RefreshIndicator(
          onRefresh: () async => _reload(),
          color: AppTheme.accent,
          child: Column(
            children: [
              // Sticky Search Header
              Container(
                color: AppTheme.surface,
                padding: const EdgeInsets.symmetric(horizontal: AppSpace.lg, vertical: AppSpace.sm),
                child: TextField(
                  decoration: InputDecoration(
                    hintText: 'Search by name, contact, email…',
                    prefixIcon: const Icon(Icons.search, size: 18),
                    suffixIcon: _search.isNotEmpty
                        ? IconButton(
                            icon: const Icon(Icons.clear, size: 18),
                            onPressed: () => setState(() => _search = ''),
                          )
                        : null,
                    isDense: true,
                    contentPadding: const EdgeInsets.symmetric(vertical: 10, horizontal: 12),
                    border: OutlineInputBorder(
                      borderRadius: BorderRadius.circular(10),
                      borderSide: BorderSide(color: AppTheme.border),
                    ),
                    enabledBorder: OutlineInputBorder(
                      borderRadius: BorderRadius.circular(10),
                      borderSide: BorderSide(color: AppTheme.border),
                    ),
                  ),
                  onChanged: (v) => setState(() => _search = v.toLowerCase()),
                ),
              ),
              const Divider(height: 1),

              // Summary Count Strip
              Container(
                padding: const EdgeInsets.symmetric(horizontal: AppSpace.lg, vertical: AppSpace.sm),
                color: AppTheme.subtle,
                child: Row(
                  mainAxisAlignment: MainAxisAlignment.spaceBetween,
                  children: [
                    Text(
                      'TOTAL CLIENTS',
                      style: TextStyle(
                        fontSize: 10.5,
                        fontWeight: FontWeight.w700,
                        letterSpacing: 0.8,
                        color: AppTheme.muted,
                      ),
                    ),
                    Text(
                      '${items.length} ${items.length == 1 ? 'Client' : 'Clients'}',
                      style: const TextStyle(fontSize: 12, fontWeight: FontWeight.w700),
                    ),
                  ],
                ),
              ),
              const Divider(height: 1),

              // Feed
              Expanded(
                child: all.isEmpty
                    ? _emptyState()
                    : items.isEmpty
                        ? _noResultsState()
                        : ListView.separated(
                            padding: const EdgeInsets.only(bottom: AppMobile.scrollBottomClearanceWithFab),
                            itemCount: items.length,
                            separatorBuilder: (_, __) => entityListDivider(),
                            itemBuilder: (context, index) {
                              final client = items[index];
                              final display = client.displayName;
                              final initials = display.isNotEmpty
                                  ? (display.trim().split(' ').length > 1
                                      ? '${display.trim().split(' ')[0][0]}${display.trim().split(' ')[1][0]}'.toUpperCase()
                                      : display.substring(0, display.length >= 2 ? 2 : 1).toUpperCase())
                                  : 'CL';

                              return EntityListTile(
                                avatarText: initials,
                                title: client.displayName,
                                subtitle: client.hasCustomDisplayName
                                    ? '${client.name} • ${client.contactName.isNotEmpty ? client.contactName : (client.phone.isNotEmpty ? client.phone : client.email)}'
                                    : (client.contactName.isNotEmpty
                                        ? '${client.contactName} • ${client.phone.isNotEmpty ? client.phone : client.email}'
                                        : (client.phone.isNotEmpty ? client.phone : client.email)),
                                trailing: const Icon(Icons.chevron_right_rounded, size: 20, color: Colors.grey),
                                onTap: () => _viewClient(client),
                              );
                            },
                          ),
              ),
            ],
          ),
        );
      },
    );
  }

  // ── Empty / Error States ──────────────────────────────────────────────────

  Widget _emptyState() => Padding(
        padding: const EdgeInsets.all(64),
        child: Column(mainAxisSize: MainAxisSize.min, children: [
          Icon(Icons.corporate_fare_rounded, size: 48, color: AppTheme.muted),
          const SizedBox(height: 16),
          Text('No clients yet', style: Theme.of(context).textTheme.titleMedium),
          const SizedBox(height: 6),
          Text('Configure your first client record to start issuing quotes and invoices.',
              style: Theme.of(context).textTheme.bodySmall),
        ]),
      );

  Widget _noResultsState() => Padding(
        padding: const EdgeInsets.all(60),
        child: Column(mainAxisSize: MainAxisSize.min, children: [
          Icon(Icons.search_off_rounded, size: 40, color: AppTheme.muted),
          const SizedBox(height: 12),
          Text('No clients match "$_search"',
              style: Theme.of(context).textTheme.titleMedium),
        ]),
      );

  Widget _errorState(String msg) => Padding(
        padding: const EdgeInsets.all(40),
        child: Column(mainAxisSize: MainAxisSize.min, children: [
          Icon(Icons.cloud_off_rounded, size: 40, color: AppTheme.muted),
          const SizedBox(height: 12),
          Text('Couldn\'t load clients',
              style: Theme.of(context).textTheme.titleMedium),
          const SizedBox(height: 4),
          Text(msg,
              textAlign: TextAlign.center,
              style: Theme.of(context).textTheme.bodySmall),
          const SizedBox(height: 16),
          OutlinedButton(onPressed: _reload, child: const Text('Retry')),
        ]),
      );

  // ── Actions ───────────────────────────────────────────────────────────────

  Future<void> _addClient() async {
    final saved = await showResponsiveDialog<Client>(
        context, (_) => const _ClientDialog());
    if (saved != null) {
      try {
        await Database.createClient(saved);
        _reload();
      } catch (e) {
        if (mounted) showSnack(context, 'Error: $e');
      }
    }
  }

  Future<void> _viewClient(Client c) async {
    final action = await showResponsiveDialog<String>(
      context,
      (_) => _ClientOverviewDialog(client: c, canEdit: Session.canEdit),
    );
    if (action == 'edit') {
      await _editClient(c);
    } else if (action == 'invoice') {
      await _newInvoiceFor(c);
    }
  }

  /// A new invoice with this client already chosen.
  Future<void> _newInvoiceFor(Client c) async {
    await Navigator.push<bool>(
      context,
      MaterialPageRoute(builder: (_) => InvoiceFormScreen(initialClient: c), fullscreenDialog: true),
    );
  }

  Future<void> _editClient(Client c) async {
    final saved = await showResponsiveDialog<Client>(
        context, (_) => _ClientDialog(existing: c));
    if (saved != null) {
      try {
        await Database.updateClient(saved);
        _reload();
      } catch (e) {
        if (mounted) showSnack(context, 'Error: $e');
      }
    }
  }

  Future<void> _deleteClient(Client c) async {
    if (!auth.isAdmin) {
      showSnack(context, 'Only admins can delete clients.');
      return;
    }
    final ok = await showDialog<bool>(
      context: context,
      builder: (_) => AlertDialog(
        title: const Text('Delete client?'),
        content: Text('"${c.name}" will be permanently removed.'),
        actions: [
          TextButton(
              onPressed: () => Navigator.pop(context, false),
              child: const Text('Cancel')),
          ElevatedButton(
            style: ElevatedButton.styleFrom(backgroundColor: Colors.red),
            onPressed: () => Navigator.pop(context, true),
            child: const Text('Delete'),
          ),
        ],
      ),
    );
    if (ok == true && c.id != null) {
      try {
        await Database.deleteClient(c.id!);
        _reload();
      } catch (e) {
        if (mounted) showSnack(context, 'Error: $e');
      }
    }
  }
}

// ─────────────────────────────────────────────────────────
//  Client card tile
// ─────────────────────────────────────────────────────────

class _ClientCard extends StatelessWidget {
  final Client client;
  final bool canDelete;
  final VoidCallback onView;
  final VoidCallback onDelete;
  /// True when this card sizes itself to its content instead of filling a
  /// fixed-aspect-ratio grid cell (the single-column phone layout).
  final bool intrinsicHeight;

  const _ClientCard({
    required this.client,
    required this.canDelete,
    required this.onView,
    required this.onDelete,
    this.intrinsicHeight = false,
  });

  @override
  Widget build(BuildContext context) {
    final display = client.displayName;
    final letter = display.trim().isNotEmpty ? display.trim()[0].toUpperCase() : 'C';

    return Container(
      padding: const EdgeInsets.all(AppSpace.lg),
      decoration: BoxDecoration(
        color: AppTheme.surface,
        borderRadius: BorderRadius.circular(AppRadius.panel),
        border: Border.all(color: AppTheme.border),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Row(
            children: [
              Container(
                width: 42,
                height: 42,
                decoration: BoxDecoration(
                  color: AppTheme.subtle,
                  borderRadius: BorderRadius.circular(AppRadius.control),
                ),
                child: Center(
                  child: Text(
                    letter,
                    style: TextStyle(
                      fontWeight: FontWeight.w700,
                      fontSize: 16,
                      color: AppTheme.accent,
                    ),
                  ),
                ),
              ),
              const SizedBox(width: 14),
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  mainAxisAlignment: MainAxisAlignment.center,
                  children: [
                    Text(
                      client.displayName,
                      style: const TextStyle(fontWeight: FontWeight.w700, fontSize: 15),
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                    ),
                    const SizedBox(height: 2),
                    Text(
                      client.hasCustomDisplayName
                          ? '${client.name} • ${client.industry.isNotEmpty ? client.industry : "No Industry"}'
                          : (client.industry.isNotEmpty ? client.industry : 'No Industry Specified'),
                      style: TextStyle(color: AppTheme.muted, fontSize: 12),
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                    ),
                  ],
                ),
              ),
              const SizedBox(width: 8),
              _StatusChip(client.status),
            ],
          ),
          const SizedBox(height: AppSpace.md),
          const Divider(height: 1),
          const SizedBox(height: AppSpace.md),
          _infoRows(),
          const SizedBox(height: AppSpace.sm),
          const Divider(height: 1),
          const SizedBox(height: AppSpace.xs),
          Row(
            mainAxisAlignment: MainAxisAlignment.spaceBetween,
            children: [
              TextButton(
                style: TextButton.styleFrom(
                  padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 8),
                  minimumSize: Size.zero,
                  tapTargetSize: MaterialTapTargetSize.shrinkWrap,
                ),
                onPressed: onView,
                child: const Text('View profile', style: TextStyle(fontSize: 12.5)),
              ),
              if (canDelete)
                PopupMenuButton<String>(
                  icon: Icon(Icons.more_vert, size: 18, color: AppTheme.muted),
                  padding: EdgeInsets.zero,
                  constraints: const BoxConstraints(),
                  tooltip: 'Actions',
                  itemBuilder: (ctx) => [
                    const PopupMenuItem(
                      value: 'delete',
                      child: Row(
                        children: [
                          Icon(Icons.delete_outline, size: 16, color: Colors.red),
                          SizedBox(width: 8),
                          Text('Delete client', style: TextStyle(fontSize: 12.5, color: Colors.red)),
                        ],
                      ),
                    ),
                  ],
                  onSelected: (action) {
                    if (action == 'delete') onDelete();
                  },
                ),
            ],
          ),
        ],
      ),
    );
  }

  Widget _infoRows() {
    final rows = [
      _infoRow(Icons.person_outline, client.contactName.isNotEmpty ? client.contactName : '—'),
      _infoRow(Icons.mail_outline, client.email.isNotEmpty ? client.email : '—'),
      _infoRow(Icons.phone_outlined, client.phone.isNotEmpty ? client.phone : '—'),
    ];
    if (!intrinsicHeight) {
      return Expanded(
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          mainAxisAlignment: MainAxisAlignment.spaceEvenly,
          children: rows,
        ),
      );
    }
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        for (int i = 0; i < rows.length; i++) ...[
          rows[i],
          if (i < rows.length - 1) const SizedBox(height: 10),
        ],
      ],
    );
  }

  Widget _infoRow(IconData icon, String val) {
    return Row(
      children: [
        Icon(icon, size: 15, color: AppTheme.muted),
        const SizedBox(width: 10),
        Expanded(
          child: Text(
            val,
            style: const TextStyle(fontSize: 13, fontWeight: FontWeight.w500),
            maxLines: 1,
            overflow: TextOverflow.ellipsis,
          ),
        ),
      ],
    );
  }
}

// ─────────────────────────────────────────────────────────
//  Read-only overview dialog
// ─────────────────────────────────────────────────────────

class _ClientOverviewDialog extends StatefulWidget {
  final Client client;
  final bool canEdit;
  const _ClientOverviewDialog({required this.client, required this.canEdit});

  @override
  State<_ClientOverviewDialog> createState() => _ClientOverviewDialogState();
}

class _ClientOverviewDialogState extends State<_ClientOverviewDialog> {
  List<Project> _projects = [];
  List<Document> _invoices = [];
  List<Document> _quotes = [];
  Organization? _org;
  bool _loading = true;

  @override
  void initState() {
    super.initState();
    _loadData();
  }

  Future<void> _loadData() async {
    if (widget.client.id == null) return;
    try {
      // Each section is loaded only if its module is on, and independently: a switched-off module leaves its section
      // empty instead of blanking the whole overview.
      final enabled = (await Database.getEnabledModules().catchError((_) => <String>['projects', 'quotes', 'invoices'])).toSet();
      final id = widget.client.id!;
      final projs = await Database.optionalModuleList(enabled.contains('projects'), () => Database.listProjectsForClient(id));
      final quotes = await Database.optionalModuleList(enabled.contains('quotes'), () => Database.listDocumentsForClient(id, invoices: false));
      final invoices = await Database.optionalModuleList(enabled.contains('invoices'), () => Database.listDocumentsForClient(id, quotes: false));
      final org = await Database.getOrganization();
      if (!mounted) return;
      setState(() {
        _projects = projs;
        _quotes = quotes;
        _invoices = invoices;
        _org = org;
        _loading = false;
      });
    } catch (e) {
      if (mounted) setState(() => _loading = false);
    }
  }

  double _getProjectBilled(int? projectId) {
    if (projectId == null) return 0;
    return _invoices
        .where((inv) => inv.projectId == projectId)
        .fold(0.0, (sum, inv) => sum + inv.total);
  }

  double _getProjectOutstanding(int? projectId) {
    if (projectId == null) return 0;
    return _invoices
        .where((inv) => inv.projectId == projectId)
        .fold(0.0, (sum, inv) => sum + inv.balanceDue);
  }

  @override
  Widget build(BuildContext context) {
    final currencyFmt = NumberFormat.currency(symbol: _org?.currency ?? '₹', decimalDigits: 2);
    
    // Calculate Client-Wide Totals
    double totalContracted = _projects.fold(0.0, (sum, p) => sum + p.contractValue);
    double totalBilled = _invoices.fold(0.0, (sum, inv) => sum + inv.total);
    double totalRetentionHeld = _invoices
        .where((inv) => inv.status == DocumentStatus.paidRetention && inv.retentionStatus == 'held')
        .fold(0.0, (sum, inv) => sum + inv.retentionAmount);
    double totalOutstanding = _invoices.fold(0.0, (sum, inv) => sum + inv.balanceDue);

    return DefaultTabController(
      length: 4,
      child: ResponsiveDialogShell(
        title: Row(
          children: [
            Container(
              width: 44,
              height: 44,
              decoration: BoxDecoration(
                color: AppTheme.subtle,
                borderRadius: BorderRadius.circular(10),
              ),
              child: Icon(Icons.business_outlined, size: 22, color: AppTheme.accent),
            ),
            const SizedBox(width: 14),
            Expanded(
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                mainAxisSize: MainAxisSize.min,
                children: [
                  Text(widget.client.displayName,
                      style: Theme.of(context).textTheme.titleMedium,
                      overflow: TextOverflow.ellipsis),
                  if (widget.client.hasCustomDisplayName) ...[
                    const SizedBox(height: 2),
                    Text(widget.client.name,
                        style: TextStyle(color: AppTheme.muted, fontSize: 12),
                        overflow: TextOverflow.ellipsis),
                  ],
                  const SizedBox(height: 4),
                  _StatusChip(widget.client.status),
                ],
              ),
            ),
          ],
        ),
        tabBar: TabBar(
          labelColor: AppTheme.accent,
          unselectedLabelColor: AppTheme.muted,
          indicatorColor: AppTheme.accent,
          tabs: const [
            Tab(text: 'Profile'),
            Tab(text: 'Projects'),
            Tab(text: 'Quotations'),
            Tab(text: 'Statement'),
          ],
        ),
        scrollableBody: false,
        body: TabBarView(
          children: [
            // Tab 1: Profile details
            _buildProfileTab(),

            // Tab 2: Projects listing
            _loading
                ? const Center(child: CircularProgressIndicator())
                : _buildProjectsTab(currencyFmt),

            // Tab 3: Quotations listing
            _loading
                ? const Center(child: CircularProgressIndicator())
                : _buildQuotesTab(currencyFmt),

            // Tab 4: Statement and rollups
            _loading
                ? const Center(child: CircularProgressIndicator())
                : _buildStatementTab(
                    currencyFmt,
                    totalContracted,
                    totalBilled,
                    totalRetentionHeld,
                    totalOutstanding,
                  ),
          ],
        ),
        footer: Row(
          mainAxisAlignment: MainAxisAlignment.end,
          children: [
            OutlinedButton(
              onPressed: () => Navigator.pop(context),
              child: const Text('Close'),
            ),
            if (widget.canEdit) ...[
              const SizedBox(width: 12),
              OutlinedButton.icon(
                onPressed: () => Navigator.pop(context, 'invoice'),
                icon: const Icon(Icons.receipt_long_outlined, size: 16),
                label: const Text('New invoice'),
              ),
              const SizedBox(width: 12),
              ElevatedButton.icon(
                onPressed: () => Navigator.pop(context, 'edit'),
                icon: const Icon(Icons.edit_outlined, size: 16),
                label: const Text('Edit Details'),
              ),
            ],
          ],
        ),
      ),
    );
  }

  Widget _buildProfileTab() {
    return SingleChildScrollView(
      padding: const EdgeInsets.all(24),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          _section('Company Info'),
          if (widget.client.hasCustomDisplayName)
            _detailRow('Display Name', widget.client.displayName),
          _detailRow('Legal Name', widget.client.name),
          if (widget.client.salutation.isNotEmpty)
            _detailRow('Salutation', widget.client.salutation),
          _detailRow('Industry', widget.client.industry),
          _detailRow('Website', widget.client.website),
          _detailRow('Address', widget.client.address),
          const SizedBox(height: 16),
          _section('Primary Contact'),
          _detailRow('Contact Person', widget.client.contactName),
          _detailRow('Email', widget.client.email),
          _detailRow('Phone', widget.client.phone),
          if (widget.client.notes.trim().isNotEmpty) ...[
            const SizedBox(height: 16),
            _section('Notes'),
            Container(
              padding: const EdgeInsets.all(12),
              decoration: BoxDecoration(
                color: AppTheme.subtle,
                borderRadius: BorderRadius.circular(8),
              ),
              child: Text(
                widget.client.notes,
                style: const TextStyle(fontSize: 13, height: 1.4),
              ),
            ),
          ],
        ],
      ),
    );
  }

  Widget _buildProjectsTab(NumberFormat numFmt) {
    if (_projects.isEmpty) {
      return Center(
        child: Padding(
          padding: const EdgeInsets.all(40),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            children: [
              Icon(Icons.assignment_late_outlined, size: 36, color: AppTheme.muted),
              const SizedBox(height: 12),
              Text(
                'No projects linked to this client yet.',
                style: TextStyle(fontSize: 13, color: AppTheme.muted, fontStyle: FontStyle.italic),
              ),
            ],
          ),
        ),
      );
    }

    return ListView.builder(
      padding: const EdgeInsets.all(20),
      itemCount: _projects.length,
      itemBuilder: (context, index) {
        final p = _projects[index];
        final billed = _getProjectBilled(p.id);
        final outstanding = _getProjectOutstanding(p.id);
        final ratio = p.contractValue > 0 ? (billed / p.contractValue).clamp(0.0, 1.0) : 0.0;

        return Card(
          margin: const EdgeInsets.only(bottom: 12),
          elevation: 0,
          shape: RoundedRectangleBorder(
            borderRadius: BorderRadius.circular(8),
            side: BorderSide(color: AppTheme.border),
          ),
          child: Padding(
            padding: const EdgeInsets.all(16),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                Row(
                  mainAxisAlignment: MainAxisAlignment.spaceBetween,
                  children: [
                    Expanded(
                      child: Text(
                        p.name,
                        style: const TextStyle(fontWeight: FontWeight.bold, fontSize: 14),
                        overflow: TextOverflow.ellipsis,
                      ),
                    ),
                    Container(
                      padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 2),
                      decoration: BoxDecoration(
                        color: p.status == 'Active' ? const Color(0xFFECFDF5) : const Color(0xFFF3F4F6),
                        borderRadius: BorderRadius.circular(4),
                      ),
                      child: Text(
                        p.status.toUpperCase(),
                        style: TextStyle(
                          fontSize: 10,
                          fontWeight: FontWeight.bold,
                          color: p.status == 'Active' ? const Color(0xFF065F46) : const Color(0xFF6B7280),
                        ),
                      ),
                    ),
                  ],
                ),
                const SizedBox(height: 12),
                Row(
                  mainAxisAlignment: MainAxisAlignment.spaceBetween,
                  children: [
                    _columnVal('Contract Value', numFmt.format(p.contractValue)),
                    _columnVal('Gross Billed', numFmt.format(billed)),
                    _columnVal('Outstanding Due', numFmt.format(outstanding), isRed: outstanding > 0),
                  ],
                ),
                const SizedBox(height: 12),
                ClipRRect(
                  borderRadius: BorderRadius.circular(4),
                  child: LinearProgressIndicator(
                    value: ratio,
                    minHeight: 6,
                    backgroundColor: AppTheme.subtle,
                    color: Colors.green,
                  ),
                ),
                const SizedBox(height: 4),
                Text(
                  'Billed Completion: ${(ratio * 100).toStringAsFixed(0)}%',
                  style: TextStyle(fontSize: 11, color: AppTheme.muted, fontWeight: FontWeight.w500),
                ),
              ],
            ),
          ),
        );
      },
    );
  }

  Widget _buildQuotesTab(NumberFormat numFmt) {
    if (_quotes.isEmpty) {
      return Center(
        child: Padding(
          padding: const EdgeInsets.all(40),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            children: [
              Icon(Icons.request_quote_outlined, size: 36, color: AppTheme.muted),
              const SizedBox(height: 12),
              Text(
                'No quotations created for this client yet.',
                style: TextStyle(fontSize: 13, color: AppTheme.muted, fontStyle: FontStyle.italic),
              ),
            ],
          ),
        ),
      );
    }

    final df = DateFormat.yMMMd();

    return ListView.builder(
      padding: const EdgeInsets.all(20),
      itemCount: _quotes.length,
      itemBuilder: (context, index) {
        final q = _quotes[index];
        final currency = q.currency.isNotEmpty ? q.currency : (_org?.currency ?? '₹');

        return Card(
          margin: const EdgeInsets.only(bottom: 12),
          elevation: 0,
          shape: RoundedRectangleBorder(
            borderRadius: BorderRadius.circular(8),
            side: BorderSide(color: AppTheme.border),
          ),
          child: InkWell(
            borderRadius: BorderRadius.circular(8),
            onTap: () async {
              await Navigator.push(
                context,
                MaterialPageRoute(builder: (_) => QuoteDetailScreen(doc: q)),
              );
              _loadData();
            },
            child: Padding(
              padding: const EdgeInsets.all(16),
              child: Row(
                children: [
                  Container(
                    width: 38,
                    height: 38,
                    decoration: BoxDecoration(
                      color: const Color(0xFFF59E0B).withValues(alpha: 0.1),
                      borderRadius: BorderRadius.circular(8),
                    ),
                    child: const Icon(
                      Icons.request_quote_outlined,
                      color: Color(0xFFD97706),
                      size: 20,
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
                              q.reference.isNotEmpty ? q.reference : 'Quotation',
                              style: const TextStyle(fontWeight: FontWeight.bold, fontSize: 14),
                            ),
                            const SizedBox(width: 8),
                            StatusBadge(status: q.status),
                          ],
                        ),
                        const SizedBox(height: 4),
                        Text(
                          '${q.project.isNotEmpty ? "${q.project} · " : ""}${df.format(q.issueDate)}',
                          style: TextStyle(fontSize: 12, color: AppTheme.muted),
                        ),
                      ],
                    ),
                  ),
                  Column(
                    crossAxisAlignment: CrossAxisAlignment.end,
                    children: [
                      Text(
                        Formatters.currency(q.total, currency: currency),
                        style: const TextStyle(fontWeight: FontWeight.bold, fontSize: 14),
                      ),
                      if (q.retentionPercent > 0)
                        Text(
                          'Retention: ${Formatters.currency(q.retentionAmount, currency: currency)}',
                          style: const TextStyle(fontSize: 11, color: Color(0xFF8B5CF6), fontWeight: FontWeight.w500),
                        ),
                    ],
                  ),
                  const SizedBox(width: 6),
                  Icon(Icons.chevron_right, size: 18, color: AppTheme.muted),
                ],
              ),
            ),
          ),
        );
      },
    );
  }

  Widget _buildStatementTab(
    NumberFormat numFmt,
    double totalContract,
    double totalBilled,
    double totalRetention,
    double totalOutstanding,
  ) {
    return SingleChildScrollView(
      padding: const EdgeInsets.all(24),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          _section('Statement of Account Summaries'),
          const SizedBox(height: 8),
          
          // ── Tiles ──
          Row(
            children: [
              Expanded(child: _metricCard('Total Contracted', numFmt.format(totalContract), const Color(0xFFEFF6FF), const Color(0xFF1E40AF))),
              const SizedBox(width: 12),
              Expanded(child: _metricCard('Total Billed', numFmt.format(totalBilled), const Color(0xFFF3F4F6), const Color(0xFF1F2937))),
            ],
          ),
          const SizedBox(height: 12),
          Row(
            children: [
              Expanded(child: _metricCard('Retention Held', numFmt.format(totalRetention), const Color(0xFFFFFBEB), const Color(0xFF92400E))),
              const SizedBox(width: 12),
              Expanded(child: _metricCard('Net Outstanding Due', numFmt.format(totalOutstanding), const Color(0xFFFEF2F2), const Color(0xFF991B1B))),
            ],
          ),
          const SizedBox(height: 28),
          
          ElevatedButton.icon(
            style: ElevatedButton.styleFrom(
              padding: const EdgeInsets.symmetric(vertical: 14),
              backgroundColor: AppTheme.accent,
              foregroundColor: Colors.white,
              shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(8)),
            ),
            onPressed: () => _openStatementPreview(),
            icon: const Icon(Icons.analytics_outlined, size: 20),
            label: const Text(
              'View Statement of Account PDF',
              style: TextStyle(fontWeight: FontWeight.bold, fontSize: 13.5),
            ),
          ),
          const SizedBox(height: 16),
          Text(
            'Generates a professional subcontractor Statement of Account listing all subcontracts (projects), progressed billings, retention values held, and detailed invoice reconciliation tables.',
            style: TextStyle(fontSize: 11, color: AppTheme.muted, height: 1.4),
            textAlign: TextAlign.center,
          ),
        ],
      ),
    );
  }

  Widget _metricCard(String label, String value, Color bg, Color text) {
    return Container(
      padding: const EdgeInsets.all(16),
      decoration: BoxDecoration(
        color: bg,
        borderRadius: BorderRadius.circular(8),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Text(label.toUpperCase(), style: TextStyle(fontSize: 9, fontWeight: FontWeight.bold, color: text.withValues(alpha: 0.8), letterSpacing: 0.3)),
          const SizedBox(height: 6),
          Text(value, style: TextStyle(fontSize: 14.5, fontWeight: FontWeight.bold, color: text)),
        ],
      ),
    );
  }

  Widget _columnVal(String label, String value, {bool isRed = false}) {
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Text(label, style: TextStyle(fontSize: 10, color: AppTheme.muted, fontWeight: FontWeight.w500)),
        const SizedBox(height: 2),
        Text(
          value,
          style: TextStyle(
            fontSize: 12.5,
            fontWeight: FontWeight.bold,
            color: isRed ? Colors.red : AppTheme.text,
          ),
        ),
      ],
    );
  }

  Future<void> _openStatementPreview() async {
    final org = await Database.getOrganization() ?? Organization();
    
    if (!mounted) return;
    Navigator.push(
      context,
      MaterialPageRoute(
        builder: (context) => Scaffold(
          appBar: AppBar(
            title: const Text('Statement of Account'),
            backgroundColor: Colors.white,
            foregroundColor: AppTheme.text,
            elevation: 0,
          ),
          body: PdfPreview(
            build: (format) => PdfService.clientStatement(
              org: org,
              client: widget.client,
              projects: _projects,
              invoices: _invoices,
            ),
            allowPrinting: true,
            allowSharing: true,
            canChangePageFormat: false,
            canChangeOrientation: false,
            initialPageFormat: PdfPageFormat.a4,
            maxPageWidth: 1050,
            useActions: false,
            scrollViewDecoration: BoxDecoration(
              color: themeNotifier.isDark ? const Color(0xFF0F172A) : const Color(0xFFE2E8F0),
            ),
            pdfPreviewPageDecoration: BoxDecoration(
              color: Colors.white,
              borderRadius: BorderRadius.circular(4),
              boxShadow: [
                BoxShadow(
                  color: Colors.black.withValues(alpha: 0.12),
                  blurRadius: 16,
                  offset: const Offset(0, 8),
                ),
              ],
            ),
          ),
        ),
      ),
    );
  }

  Widget _section(String title) => Padding(
        padding: const EdgeInsets.only(bottom: 10),
        child: Text(
          title.toUpperCase(),
          style: TextStyle(
            fontSize: 11,
            fontWeight: FontWeight.w700,
            letterSpacing: 0.8,
            color: AppTheme.muted,
          ),
        ),
      );

  Widget _detailRow(String label, String value) {
    final v = value.trim().isEmpty ? '—' : value;
    return Padding(
      padding: const EdgeInsets.only(bottom: 10),
      child: Row(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          SizedBox(
            width: 130,
            child: Text(label,
                style: TextStyle(
                    fontSize: 12,
                    color: AppTheme.muted,
                    fontWeight: FontWeight.w500)),
          ),
          Expanded(
            child: Text(v,
                style: TextStyle(
                  fontSize: 13,
                  color: value.trim().isEmpty ? AppTheme.muted : AppTheme.text,
                )),
          ),
        ],
      ),
    );
  }
}

// ─────────────────────────────────────────────────────────
//  Status chip
// ─────────────────────────────────────────────────────────

class _StatusChip extends StatelessWidget {
  final String status;
  const _StatusChip(this.status);
  @override
  Widget build(BuildContext context) {
    final active = status == 'Active';
    return Align(
      alignment: Alignment.centerLeft,
      child: Container(
        padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 4),
        decoration: BoxDecoration(
          color: active ? AppTheme.successSoft : AppTheme.subtle,
          borderRadius: BorderRadius.circular(12),
          border: Border.all(color: active ? AppTheme.success.withValues(alpha: 0.4) : AppTheme.border),
        ),
        child: Text(
          status,
          style: TextStyle(
            fontSize: 11,
            fontWeight: FontWeight.w600,
            color: active ? AppTheme.success : AppTheme.muted,
          ),
        ),
      ),
    );
  }
}

// ─────────────────────────────────────────────────────────
//  Add / Edit dialog
// ─────────────────────────────────────────────────────────

class _ClientDialog extends StatefulWidget {
  final Client? existing;
  const _ClientDialog({this.existing});
  @override
  State<_ClientDialog> createState() => _ClientDialogState();
}

class _ClientDialogState extends State<_ClientDialog> {
  late final Client _c;

  late final TextEditingController _name;
  late final TextEditingController _displayName;
  late final TextEditingController _contactName;
  late final TextEditingController _salutation;
  late final TextEditingController _email;
  late final TextEditingController _phone;
  late final TextEditingController _address;
  late final TextEditingController _industry;
  late final TextEditingController _website;
  late final TextEditingController _notes;

  @override
  void initState() {
    super.initState();
    _c = widget.existing ?? Client();
    _name = TextEditingController(text: _c.name);
    _displayName = TextEditingController(text: (_c.metaJson['display_name'] as String?) ?? '');
    _contactName = TextEditingController(text: _c.contactName);
    _salutation = TextEditingController(text: _c.salutation);
    _email = TextEditingController(text: _c.email);
    _phone = TextEditingController(text: _c.phone);
    _address = TextEditingController(text: _c.address);
    _industry = TextEditingController(text: _c.industry);
    _website = TextEditingController(text: _c.website);
    _notes = TextEditingController(text: _c.notes);
  }

  @override
  void dispose() {
    for (final c in [
      _name, _displayName, _contactName, _salutation, _email, _phone,
      _address, _industry, _website, _notes,
    ]) {
      c.dispose();
    }
    super.dispose();
  }

  void _save() {
    if (_c.name.trim().isEmpty) {
      showSnack(context, 'Client name is required.');
      return;
    }
    _c.displayName = _displayName.text.trim();
    _c.salutation = _salutation.text.trim();
    Navigator.pop(context, _c);
  }

  @override
  Widget build(BuildContext context) {
    final isEdit = widget.existing != null;
    return ResponsiveDialogShell(
      title: Text(
        isEdit ? 'Edit client' : 'Add client',
        style: Theme.of(context).textTheme.titleMedium,
      ),
      footer: Row(
        mainAxisAlignment: MainAxisAlignment.end,
        children: [
          OutlinedButton(
            onPressed: () => Navigator.pop(context),
            child: const Text('Cancel'),
          ),
          const SizedBox(width: 12),
          ElevatedButton(
            onPressed: _save,
            child: Text(isEdit ? 'Save changes' : 'Add client'),
          ),
        ],
      ),
      body: Column(
                  crossAxisAlignment: CrossAxisAlignment.stretch,
                  children: [
                    _section('Company info'),
                    TField(
                      label: 'Client / legal company name *',
                      controller: _name,
                      hint: 'Full legal name (used in official PDFs & contracts)',
                      onChanged: (v) => _c.name = v,
                    ),
                    const SizedBox(height: 12),
                    TField(
                      label: 'Display name / Short name (optional)',
                      controller: _displayName,
                      hint: 'e.g. Aramco (short name for UI, projects, and tables)',
                      onChanged: (v) => _c.displayName = v,
                    ),
                    const SizedBox(height: 12),
                    Row(children: [
                      Expanded(
                        child: TField(
                          label: 'Industry',
                          controller: _industry,
                          hint: 'e.g. Technology, Retail',
                          onChanged: (v) => _c.industry = v,
                        ),
                      ),
                      const SizedBox(width: 12),
                      Expanded(
                        child: TField(
                          label: 'Website',
                          controller: _website,
                          hint: 'https://example.com',
                          keyboard: TextInputType.url,
                          onChanged: (v) => _c.website = v,
                        ),
                      ),
                    ]),
                    const SizedBox(height: 12),
                    TField(
                      label: 'Address',
                      controller: _address,
                      lines: 2,
                      onChanged: (v) => _c.address = v,
                    ),
                    const SizedBox(height: 20),

                    _section('Primary contact'),
                    TField(
                      label: 'Contact person',
                      controller: _contactName,
                      hint: 'Full name of your main point of contact',
                      onChanged: (v) => _c.contactName = v,
                    ),
                    const SizedBox(height: 12),
                    TField(
                      label: 'Salutation / Designation (for Quotes & Invoices)',
                      controller: _salutation,
                      hint: 'e.g. The Manager, Managing Director, Attn: Project Head',
                      onChanged: (v) => _c.salutation = v,
                    ),
                    const SizedBox(height: 12),
                    Row(children: [
                      Expanded(
                        child: TField(
                          label: 'Email',
                          controller: _email,
                          keyboard: TextInputType.emailAddress,
                          onChanged: (v) => _c.email = v,
                        ),
                      ),
                      const SizedBox(width: 12),
                      Expanded(
                        child: TField(
                          label: 'Phone',
                          controller: _phone,
                          keyboard: TextInputType.phone,
                          onChanged: (v) => _c.phone = v,
                        ),
                      ),
                    ]),
                    const SizedBox(height: 20),

                    _section('Additional'),
                    Labeled(
                      label: 'Status',
                      child: DropdownButtonFormField<String>(
                        initialValue: _c.status,
                        items: const [
                          DropdownMenuItem(
                              value: 'Active', child: Text('Active')),
                          DropdownMenuItem(
                              value: 'Inactive', child: Text('Inactive')),
                        ],
                        onChanged: (v) =>
                            setState(() => _c.status = v ?? 'Active'),
                      ),
                    ),
                    const SizedBox(height: 12),
                    TField(
                      label: 'Notes',
                      controller: _notes,
                      lines: 3,
                      hint: 'Internal notes about this client…',
                      onChanged: (v) => _c.notes = v,
                    ),
                  ],
      ),
    );
  }

  Widget _section(String title) => Padding(
        padding: const EdgeInsets.only(bottom: 12),
        child: Text(
          title.toUpperCase(),
          style: TextStyle(
            fontSize: 11,
            fontWeight: FontWeight.w700,
            letterSpacing: 0.8,
            color: AppTheme.muted,
          ),
        ),
      );
}
