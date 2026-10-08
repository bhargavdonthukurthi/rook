import 'package:flutter/material.dart';
import 'dart:ui';
import 'package:intl/intl.dart';
import '../models/models.dart';
import '../services/database.dart';
import '../services/formatters.dart';
import '../services/session.dart';
import '../main.dart' show auth;
import '../theme/app_theme.dart';
import '../theme/tokens.dart';
import '../widgets/common.dart';
import '../widgets/mobile/entity_list_tile.dart';
import '../widgets/mobile/app_card.dart';
import '../widgets/mobile/status_chip.dart';
import 'invoice_form_screen.dart';
import 'invoice_detail_screen.dart';
import 'quote_detail_screen.dart';
import 'timesheets_screen.dart';
import 'contract_billing_widgets.dart';

class ProjectsScreen extends StatefulWidget {
  const ProjectsScreen({super.key});

  @override
  State<ProjectsScreen> createState() => _ProjectsScreenState();
}

class _ProjectsScreenState extends State<ProjectsScreen> {
  Future<List<Project>>? _futureProjects;
  List<Client> _clients = [];
  Project? _activeProject;
  Organization? _org;
  String _search = '';
  int _viewMode = 0; // 0: cards, 1: table, 2: portfolio

  @override
  void initState() {
    super.initState();
    _reload();
  }

  void _reload() {
    setState(() {
      _futureProjects = Database.listProjects();
    });
    _loadClients();
    _loadOrg();
    if (_activeProject != null) {
      _reloadActiveProject();
    }
  }

  Future<void> _loadOrg() async {
    try {
      final org = await Database.getOrganization();
      if (mounted) {
        setState(() => _org = org);
      }
    } catch (_) {}
  }

  String get _currency => _org?.currency ?? '₹';

  Future<void> _loadClients() async {
    try {
      final list = await Database.listClients();
      setState(() {
        _clients = list;
      });
    } catch (_) {}
  }

  Future<void> _reloadActiveProject() async {
    if (_activeProject?.id == null) return;
    try {
      final updated = await Database.getProject(_activeProject!.id!);
      if (updated != null) {
        setState(() {
          _activeProject = updated;
        });
      }
    } catch (_) {}
  }

  String _getClientName(int? id) {
    if (id == null) return 'No Client';
    final match = _clients.where((c) => c.id == id);
    return match.isNotEmpty ? match.first.displayName : 'Unknown Client';
  }

  @override
  Widget build(BuildContext context) {
    if (_activeProject != null) {
      return _buildDetailView();
    }
    return _buildListView();
  }

  // ─────────────────────────────────────────────────────────
  //  List View
  // ─────────────────────────────────────────────────────────

  Widget _buildListView() {
    return ModulePage(
      title: 'Projects',
      subtitle: 'Track client contracts, delivery milestones, and costs.',
      mobileBody: _buildMobileProjects(context),
      floatingActionButton: FloatingActionButton.extended(
        onPressed: _addProject,
        backgroundColor: AppTheme.accent,
        foregroundColor: Colors.white,
        icon: const Icon(Icons.add_rounded, size: 20),
        label: const Text('New Project', style: TextStyle(fontWeight: FontWeight.bold)),
      ),
      actions: [
        SizedBox(
          width: 240,
          child: TextField(
            decoration: InputDecoration(
              hintText: 'Search by project or client…',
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
          onPressed: _addProject,
          icon: const Icon(Icons.add_rounded, size: 18),
          label: const Text('New Project'),
        ),
      ],
      body: FutureBuilder<List<Project>>(
        future: _futureProjects,
        builder: (context, snap) {
          if (snap.connectionState != ConnectionState.done) {
            return const Padding(
              padding: EdgeInsets.all(80),
              child: Center(child: CircularProgressIndicator()),
            );
          }
          if (snap.hasError) return _errorState(snap.error.toString());
          final all = snap.data ?? [];
          final list = _search.isEmpty
              ? all
              : all.where((p) =>
                  p.name.toLowerCase().contains(_search) ||
                  _getClientName(p.clientId).toLowerCase().contains(_search)).toList();

          if (all.isEmpty) return _emptyState();
          if (list.isEmpty) {
            return Padding(
              padding: const EdgeInsets.all(60),
              child: Center(
                child: Text('No projects match "$_search"',
                    style: Theme.of(context).textTheme.titleMedium),
              ),
            );
          }

          return Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              // Sub-header with summary and view mode toggle
              Padding(
                padding: const EdgeInsets.only(bottom: 16),
                child: Row(
                  mainAxisAlignment: MainAxisAlignment.spaceBetween,
                  children: [
                    Text(
                      '${list.length} ${list.length == 1 ? 'CONTRACT / PROJECT' : 'CONTRACTS / PROJECTS'}',
                      style: TextStyle(
                        fontSize: 11,
                        fontWeight: FontWeight.w700,
                        letterSpacing: 0.8,
                        color: AppTheme.muted,
                      ),
                    ),
                    Container(
                      decoration: BoxDecoration(
                        color: AppTheme.surface,
                        borderRadius: BorderRadius.circular(8),
                        border: Border.all(color: AppTheme.border),
                      ),
                      child: Row(
                        mainAxisSize: MainAxisSize.min,
                        children: [
                          _viewModeButton(
                            icon: Icons.grid_view_rounded,
                            tooltip: 'Health Cards View',
                            selected: _viewMode == 0,
                            onTap: () => setState(() => _viewMode = 0),
                          ),
                          Container(width: 1, height: 16, color: AppTheme.border),
                          _viewModeButton(
                            icon: Icons.table_rows_rounded,
                            tooltip: 'Data Table View (High Density)',
                            selected: _viewMode == 1,
                            onTap: () => setState(() => _viewMode = 1),
                          ),
                          Container(width: 1, height: 16, color: AppTheme.border),
                          _viewModeButton(
                            icon: Icons.insights_rounded,
                            tooltip: 'Portfolio Profitability & Job Costing',
                            selected: _viewMode == 2,
                            onTap: () => setState(() => _viewMode = 2),
                          ),
                        ],
                      ),
                    ),
                  ],
                ),
              ),

              if (_viewMode == 2)
                _PortfolioProfitabilitySection(
                  currencySymbol: _currency,
                  onSelectProjectId: (pid) {
                    final match = all.where((p) => p.id == pid);
                    if (match.isNotEmpty) {
                      setState(() => _activeProject = match.first);
                    }
                  },
                )
              else if (_viewMode == 1)
                _ProjectTableView(
                  projects: list,
                  clientLookup: _getClientName,
                  currencySymbol: _currency,
                  onSelect: (p) => setState(() => _activeProject = p),
                  onEdit: _editProject,
                  onDelete: _deleteProject,
                )
              else
                Container(
                  decoration: BoxDecoration(
                    color: AppTheme.surface,
                    borderRadius: BorderRadius.circular(AppRadius.card),
                    border: Border.all(color: AppTheme.border),
                    boxShadow: AppShadows.subtle(themeNotifier.isDark),
                  ),
                  child: ListView.separated(
                    shrinkWrap: true,
                    physics: const NeverScrollableScrollPhysics(),
                    itemCount: list.length,
                    separatorBuilder: (_, __) => entityListDivider(),
                    itemBuilder: (context, i) {
                      final p = list[i];
                      return _ProjectListRow(
                        project: p,
                        clientName: _getClientName(p.clientId),
                        currencySymbol: _currency,
                        onTap: () {
                          setState(() {
                            _activeProject = p;
                          });
                        },
                        onDelete: () => _deleteProject(p),
                      );
                    },
                  ),
                ),
            ],
          );
        },
      ),
    );
  }

  Widget _buildMobileProjects(BuildContext context) {
    return FutureBuilder<List<Project>>(
      future: _futureProjects,
      builder: (context, snap) {
        if (snap.connectionState != ConnectionState.done) {
          return const Center(child: CircularProgressIndicator());
        }
        if (snap.hasError) return _errorState(snap.error.toString());

        final all = snap.data ?? [];
        final list = _search.isEmpty
            ? all
            : all.where((p) =>
                p.name.toLowerCase().contains(_search) ||
                _getClientName(p.clientId).toLowerCase().contains(_search)).toList();

        final fmt = NumberFormat.currency(symbol: _currency, decimalDigits: 0);

        return RefreshIndicator(
          onRefresh: () async => _reload(),
          color: AppTheme.accent,
          child: Column(
            children: [
              // Search bar
              Container(
                color: AppTheme.surface,
                padding: const EdgeInsets.symmetric(horizontal: AppSpace.lg, vertical: AppSpace.sm),
                child: TextField(
                  decoration: InputDecoration(
                    hintText: 'Search projects or clients…',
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
                      'TOTAL PROJECTS',
                      style: TextStyle(
                        fontSize: 10.5,
                        fontWeight: FontWeight.w700,
                        letterSpacing: 0.8,
                        color: AppTheme.muted,
                      ),
                    ),
                    Text(
                      '${list.length} ${list.length == 1 ? 'Project' : 'Projects'}',
                      style: const TextStyle(fontSize: 12, fontWeight: FontWeight.w700),
                    ),
                  ],
                ),
              ),
              const Divider(height: 1),

              // Project Cards Feed
              Expanded(
                child: all.isEmpty
                    ? _emptyState()
                    : list.isEmpty
                        ? Padding(
                            padding: const EdgeInsets.all(40),
                            child: Center(
                              child: Text('No projects match "$_search"',
                                  style: Theme.of(context).textTheme.titleMedium),
                            ),
                          )
                        : ListView.separated(
                            padding: const EdgeInsets.fromLTRB(AppSpace.lg, AppSpace.md, AppSpace.lg, AppMobile.scrollBottomClearanceWithFab),
                            itemCount: list.length,
                            separatorBuilder: (_, __) => const SizedBox(height: 12),
                            itemBuilder: (context, i) {
                              final p = list[i];
                              final clientName = _getClientName(p.clientId);
                              final isCompleted = p.status.toLowerCase() == 'completed';
                              final isPaused = p.status.toLowerCase() == 'paused';
                              final tone = isCompleted
                                  ? AppTone.success
                                  : isPaused
                                      ? AppTone.warning
                                      : AppTone.info;

                              return AppCard(
                                onTap: () => setState(() => _activeProject = p),
                                padding: const EdgeInsets.all(AppSpace.md),
                                child: Column(
                                  crossAxisAlignment: CrossAxisAlignment.start,
                                  children: [
                                    Row(
                                      mainAxisAlignment: MainAxisAlignment.spaceBetween,
                                      children: [
                                        Expanded(
                                          child: Text(
                                            p.name,
                                            style: const TextStyle(
                                              fontSize: 15,
                                              fontWeight: FontWeight.w700,
                                            ),
                                            maxLines: 1,
                                            overflow: TextOverflow.ellipsis,
                                          ),
                                        ),
                                        AppStatusChip(
                                          label: p.status.toUpperCase(),
                                          tone: tone,
                                        ),
                                      ],
                                    ),
                                    const SizedBox(height: 4),
                                    Text(
                                      clientName,
                                      style: TextStyle(
                                        fontSize: 12.5,
                                        color: AppTheme.muted,
                                        fontWeight: FontWeight.w500,
                                      ),
                                    ),
                                    const SizedBox(height: 12),
                                    Row(
                                      mainAxisAlignment: MainAxisAlignment.spaceBetween,
                                      children: [
                                        Column(
                                          crossAxisAlignment: CrossAxisAlignment.start,
                                          children: [
                                            Text('Contract Value',
                                                style: TextStyle(fontSize: 11, color: AppTheme.muted)),
                                            const SizedBox(height: 2),
                                            Text(
                                              fmt.format(p.contractValue),
                                              style: const TextStyle(fontSize: 13.5, fontWeight: FontWeight.w700),
                                            ),
                                          ],
                                        ),
                                        if (p.endDate != null)
                                          Column(
                                            crossAxisAlignment: CrossAxisAlignment.end,
                                            children: [
                                              Text('Target End',
                                                  style: TextStyle(fontSize: 11, color: AppTheme.muted)),
                                              const SizedBox(height: 2),
                                              Text(
                                                DateFormat('MMM d, yyyy').format(p.endDate!),
                                                style: const TextStyle(fontSize: 12, fontWeight: FontWeight.w600),
                                              ),
                                            ],
                                          )
                                        else
                                          Column(
                                            crossAxisAlignment: CrossAxisAlignment.end,
                                            children: [
                                              Text('Started',
                                                  style: TextStyle(fontSize: 11, color: AppTheme.muted)),
                                              const SizedBox(height: 2),
                                              Text(
                                                DateFormat('MMM yyyy').format(p.startDate),
                                                style: const TextStyle(fontSize: 12, fontWeight: FontWeight.w600),
                                              ),
                                            ],
                                          ),
                                      ],
                                    ),
                                  ],
                                ),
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

  Widget _viewModeButton({
    required IconData icon,
    required String tooltip,
    required bool selected,
    required VoidCallback onTap,
  }) {
    return Tooltip(
      message: tooltip,
      child: InkWell(
        onTap: onTap,
        borderRadius: BorderRadius.circular(6),
        child: Container(
          padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 6),
          color: selected ? AppTheme.subtle : Colors.transparent,
          child: Icon(
            icon,
            size: 16,
            color: selected ? AppTheme.accent : AppTheme.muted,
          ),
        ),
      ),
    );
  }

  // ─────────────────────────────────────────────────────────
  //  Detail View
  // ─────────────────────────────────────────────────────────

  Widget _buildDetailView() {
    final p = _activeProject!;
    final clientName = _getClientName(p.clientId);

    return DefaultTabController(
      length: 6,
      child: Scaffold(
        backgroundColor: AppTheme.bg,
        appBar: AppBar(
          backgroundColor: AppTheme.surface,
          elevation: 0,
          leading: IconButton(
            icon: Icon(Icons.arrow_back, color: AppTheme.text),
            onPressed: () {
              setState(() {
                _activeProject = null;
              });
              _reload();
            },
          ),
          title: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            mainAxisSize: MainAxisSize.min,
            children: [
              Text(p.name, style: TextStyle(fontSize: 16, fontWeight: FontWeight.bold, color: AppTheme.text)),
              Text(clientName, style: TextStyle(fontSize: 12, color: AppTheme.muted)),
            ],
          ),
          actions: [
            IconButton(
              icon: const Icon(Icons.access_time_rounded),
              tooltip: 'Project Timesheets',
              onPressed: () {
                Navigator.of(context).push(
                  MaterialPageRoute(
                    builder: (_) => TimesheetsScreen(initialProjectId: p.id),
                  ),
                );
              },
            ),
            IconButton(
              icon: const Icon(Icons.edit_rounded),
              onPressed: () => _editProject(p),
            ),
          ],
          // `isScrollable` lets each tab keep its full label instead of the
          // old fixed Row header, which had no overflow handling at all and
          // clipped as soon as the 3 long labels didn't fit a phone width.
          bottom: TabBar(
            isScrollable: true,
            labelColor: AppTheme.accent,
            unselectedLabelColor: AppTheme.muted,
            indicatorColor: AppTheme.accent,
            tabs: [
              _tab(Icons.analytics_rounded, 'Job Costing & Profitability'),
              _tab(Icons.assignment_rounded, 'Contracts & SOV'),
              _tab(Icons.flag_rounded, 'Milestones & Invoicing'),
              _tab(Icons.payments_rounded, 'Expenses & Costs'),
              _tab(Icons.lock_clock_rounded, 'Retention Ledger'),
              _tab(Icons.description_outlined, 'Documents & Billing'),
            ],
          ),
        ),
        body: Column(
          children: [
            Padding(
              padding: const EdgeInsets.all(24),
              child: _ProjectSummaryCard(projectId: p.id!, contractValue: p.contractValue, currencySymbol: _currency),
            ),
            Expanded(
              child: TabBarView(
                children: [
                  _ProjectProfitabilityTab(
                    project: p,
                    currencySymbol: _currency,
                  ),
                  ContractBillingTab(
                    project: p,
                    currencySymbol: _currency,
                    onRefresh: () => setState(() {}),
                  ),
                  _buildMilestonesTab(),
                  _buildExpensesTab(),
                  _buildRetentionTab(),
                  _buildDocumentsTab(),
                ],
              ),
            ),
          ],
        ),
      ),
    );
  }

  Widget _tab(IconData icon, String label) => Tab(
        child: Row(mainAxisSize: MainAxisSize.min, children: [
          Icon(icon, size: 18),
          const SizedBox(width: 8),
          Text(label),
        ]),
      );

  // ─────────────────────────────────────────────────────────
  //  Tab View: Milestones
  // ─────────────────────────────────────────────────────────

  Widget _buildMilestonesTab() {
    final pId = _activeProject!.id!;
    return FutureBuilder<List<ProjectMilestone>>(
      future: Database.listMilestones(pId),
      builder: (context, snap) {
        final list = snap.data ?? [];
        return SingleChildScrollView(
          padding: const EdgeInsets.fromLTRB(24, 20, 24, 24),
          child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Row(
              mainAxisAlignment: MainAxisAlignment.spaceBetween,
              children: [
                Text('Milestones', style: TextStyle(fontSize: 16, fontWeight: FontWeight.bold, color: AppTheme.text)),
                ElevatedButton.icon(
                  onPressed: () => _addMilestone(pId),
                  icon: const Icon(Icons.add, size: 16),
                  label: const Text('Add Milestone'),
                ),
              ],
            ),
            const SizedBox(height: 12),
            if (list.isEmpty)
              _emptyTabState('No milestones configured.', 'Click "Add Milestone" to break down your project delivery.')
            else
              ListView.separated(
                shrinkWrap: true,
                physics: const NeverScrollableScrollPhysics(),
                itemCount: list.length,
                separatorBuilder: (_, __) => const SizedBox(height: 12),
                itemBuilder: (context, idx) {
                  final m = list[idx];
                  return _MilestoneTile(
                    milestone: m,
                    currencySymbol: _currency,
                    onStatusChange: (status) async {
                      m.status = status;
                      await Database.saveMilestone(m);
                      setState(() {});
                    },
                    onInvoice: () => _generateMilestoneInvoice(m),
                    onViewInvoice: () => setState(() {}),
                    onDelete: () async {
                      await Database.deleteMilestone(m.id!);
                      setState(() {});
                    },
                  );
                },
              ),
          ],
          ),
        );
      },
    );
  }

  // ─────────────────────────────────────────────────────────
  //  Tab View: Expenses
  // ─────────────────────────────────────────────────────────

  Widget _buildExpensesTab() {
    final pId = _activeProject!.id!;
    return FutureBuilder<List<ProjectExpense>>(
      future: Database.listExpenses(pId),
      builder: (context, snap) {
        final list = snap.data ?? [];
        return SingleChildScrollView(
          padding: const EdgeInsets.fromLTRB(24, 20, 24, 24),
          child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Row(
              mainAxisAlignment: MainAxisAlignment.spaceBetween,
              children: [
                Text('Expenses Log', style: TextStyle(fontSize: 16, fontWeight: FontWeight.bold, color: AppTheme.text)),
                Row(
                  children: [
                    OutlinedButton.icon(
                      onPressed: () {
                        Navigator.of(context).push(
                          MaterialPageRoute(
                            builder: (_) => TimesheetsScreen(initialProjectId: pId),
                          ),
                        );
                      },
                      icon: const Icon(Icons.access_time_rounded, size: 16),
                      label: const Text('Timesheets'),
                    ),
                    const SizedBox(width: 8),
                    ElevatedButton.icon(
                      onPressed: () => _addExpense(pId),
                      icon: const Icon(Icons.add, size: 16),
                      label: const Text('Log Expense'),
                    ),
                  ],
                ),
              ],
            ),
            const SizedBox(height: 12),
            if (list.isEmpty)
              _emptyTabState('No costs logged yet.', 'Log project labor, equipment, and material outflows.')
            else
              Card(
                color: AppTheme.surface,
                shape: RoundedRectangleBorder(
                  side: BorderSide(color: AppTheme.border),
                  borderRadius: BorderRadius.circular(12),
                ),
                child: ListView.separated(
                  shrinkWrap: true,
                  physics: const NeverScrollableScrollPhysics(),
                  itemCount: list.length,
                  separatorBuilder: (_, __) => Divider(height: 1, color: AppTheme.border),
                  itemBuilder: (context, idx) {
                    final e = list[idx];
                    final df = DateFormat('yyyy-MM-dd');
                    return ListTile(
                      title: Text(e.description, style: TextStyle(fontWeight: FontWeight.bold, color: AppTheme.text)),
                      subtitle: Text('${e.type} · ${df.format(e.dateLogged)}', style: TextStyle(color: AppTheme.muted)),
                      trailing: Row(
                        mainAxisSize: MainAxisSize.min,
                        children: [
                          Text('$_currency${e.amount.toStringAsFixed(2)}', style: TextStyle(fontWeight: FontWeight.bold, color: AppTheme.text)),
                          const SizedBox(width: 8),
                          IconButton(
                            icon: const Icon(Icons.delete_outline, size: 18, color: Colors.red),
                            onPressed: () async {
                              await Database.deleteExpense(e.id!);
                              setState(() {});
                            },
                          ),
                        ],
                      ),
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

  // ─────────────────────────────────────────────────────────
  //  Tab View: Retention Ledger
  // ─────────────────────────────────────────────────────────

  Widget _buildRetentionTab() {
    final pId = _activeProject!.id!;
    return FutureBuilder<List<Document>>(
      future: Database.optionalModuleList(true, () => Database.listDocuments('invoice')),
      builder: (context, snap) {
        final all = snap.data ?? [];
        final list = all.where((d) => d.projectId == pId && d.retentionPercent > 0 && (d.status == DocumentStatus.paidRetention || d.status == DocumentStatus.paid)).toList();

        return SingleChildScrollView(
          padding: const EdgeInsets.fromLTRB(24, 20, 24, 24),
          child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Text('Retention Breakdown', style: TextStyle(fontSize: 16, fontWeight: FontWeight.bold, color: AppTheme.text)),
            const SizedBox(height: 12),
            if (list.isEmpty)
              _emptyTabState('No retention invoices generated.', 'Invoices with retention deductions will appear here automatically.')
            else
              ListView.separated(
                shrinkWrap: true,
                physics: const NeverScrollableScrollPhysics(),
                itemCount: list.length,
                separatorBuilder: (_, __) => const SizedBox(height: 12),
                itemBuilder: (context, idx) {
                  final d = list[idx];
                  final df = DateFormat('yyyy-MM-dd');
                  final matured = d.retentionReleaseDate != null && d.retentionReleaseDate!.isBefore(DateTime.now());

                  return Card(
                    color: AppTheme.surface,
                    shape: RoundedRectangleBorder(
                      side: BorderSide(color: AppTheme.border),
                      borderRadius: BorderRadius.circular(12),
                    ),
                    child: Padding(
                      padding: const EdgeInsets.all(16),
                      child: Row(
                        children: [
                          Expanded(
                            child: Column(
                              crossAxisAlignment: CrossAxisAlignment.start,
                              children: [
                                Text('Invoice #${d.reference}', style: TextStyle(fontWeight: FontWeight.bold, color: AppTheme.text)),
                                const SizedBox(height: 4),
                                Text(
                                  'Release Date: ${d.retentionReleaseDate != null ? df.format(d.retentionReleaseDate!) : 'Not scheduled'}',
                                  style: TextStyle(color: AppTheme.muted, fontSize: 12),
                                ),
                              ],
                            ),
                          ),
                          Column(
                            crossAxisAlignment: CrossAxisAlignment.end,
                            children: [
                              Text('$_currency${d.retentionAmount.toStringAsFixed(2)}', style: TextStyle(fontWeight: FontWeight.bold, color: AppTheme.text)),
                              const SizedBox(height: 4),
                              Row(
                                children: [
                                  Container(
                                    padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 4),
                                    decoration: BoxDecoration(
                                      color: d.retentionStatus == 'released'
                                          ? AppTheme.successSoft
                                          : (matured ? AppTheme.dangerSoft : AppTheme.warningSoft),
                                      borderRadius: BorderRadius.circular(12),
                                    ),
                                    child: Text(
                                      d.retentionStatus.toUpperCase(),
                                      style: TextStyle(
                                        fontSize: 10,
                                        fontWeight: FontWeight.bold,
                                        color: d.retentionStatus == 'released'
                                            ? AppTheme.success
                                            : (matured ? AppTheme.danger : AppTheme.warning),
                                      ),
                                    ),
                                  ),
                                  if (d.retentionStatus == 'held' && matured) ...[
                                    const SizedBox(width: 8),
                                    TextButton.icon(
                                      onPressed: () => _claimRetentionRelease(d),
                                      icon: const Icon(Icons.assignment_return_outlined, size: 14),
                                      label: const Text('Claim Release', style: TextStyle(fontSize: 11)),
                                    ),
                                  ],
                                ],
                              ),
                            ],
                          ),
                        ],
                      ),
                    ),
                  );
                },
              ),
          ],
          ),
        );
      },
    );
  }

  Widget _buildDocumentsTab() {
    final pId = _activeProject!.id!;
    final df = DateFormat.yMMMd();

    return FutureBuilder<List<Document>>(
      future: () async {
        // Either module may be switched off; list whichever is available.
        final invoices = await Database.optionalModuleList(true, () => Database.listDocuments('invoice'));
        final quotes = await Database.optionalModuleList(true, () => Database.listDocuments('quote'));
        return [...invoices, ...quotes].where((d) => d.projectId == pId).toList();
      }(),
      builder: (context, snap) {
        if (snap.connectionState == ConnectionState.waiting) {
          return const Center(child: CircularProgressIndicator());
        }
        final list = snap.data ?? [];
        if (list.isEmpty) {
          return _emptyTabState(
            'No documents linked yet.',
            'Create quotes and invoices and associate them with this project profile to track billing history.',
          );
        }

        final quotes = list.where((d) => d.kind == 'quote').toList();
        final invoices = list.where((d) => d.kind == 'invoice').toList();
        final totalInvoiced = invoices.fold(0.0, (s, d) => s + d.total);
        final totalRetentionHeld = invoices.fold(0.0, (s, d) => s + (d.retentionStatus == 'held' ? d.retentionAmount : 0.0));
        final totalOutstanding = invoices.fold(0.0, (s, d) => s + d.balanceDue);

        return SingleChildScrollView(
          padding: const EdgeInsets.fromLTRB(24, 20, 24, 24),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              LayoutBuilder(
                builder: (context, constraints) {
                  final isWide = constraints.maxWidth >= 600;
                  final summaryCards = [
                    _DocSummaryPill(
                      label: 'Total Invoiced',
                      amount: totalInvoiced,
                      currency: _currency,
                      color: AppTheme.primary,
                      icon: Icons.receipt_long_outlined,
                    ),
                    _DocSummaryPill(
                      label: 'Retention Held',
                      amount: totalRetentionHeld,
                      currency: _currency,
                      color: const Color(0xFF8B5CF6),
                      icon: Icons.lock_clock_outlined,
                    ),
                    _DocSummaryPill(
                      label: 'Outstanding Due',
                      amount: totalOutstanding,
                      currency: _currency,
                      color: totalOutstanding > 0 ? AppTheme.danger : AppTheme.success,
                      icon: Icons.pending_actions_outlined,
                    ),
                  ];

                  return isWide
                      ? Row(
                          children: [
                            for (int i = 0; i < summaryCards.length; i++) ...[
                              if (i > 0) const SizedBox(width: 12),
                              Expanded(child: summaryCards[i]),
                            ],
                          ],
                        )
                      : Column(
                          children: [
                            for (int i = 0; i < summaryCards.length; i++) ...[
                              if (i > 0) const SizedBox(height: 10),
                              summaryCards[i],
                            ],
                          ],
                        );
                },
              ),
              const SizedBox(height: 20),
              Row(
                mainAxisAlignment: MainAxisAlignment.spaceBetween,
                children: [
                  Text(
                    'Documents (${list.length})',
                    style: TextStyle(fontSize: 15, fontWeight: FontWeight.bold, color: AppTheme.text),
                  ),
                  Text(
                    '${invoices.length} Invoices · ${quotes.length} Quotes',
                    style: TextStyle(fontSize: 12, color: AppTheme.muted),
                  ),
                ],
              ),
              const SizedBox(height: 12),
              ListView.separated(
                shrinkWrap: true,
                physics: const NeverScrollableScrollPhysics(),
                itemCount: list.length,
                separatorBuilder: (_, __) => const SizedBox(height: 10),
                itemBuilder: (context, idx) {
                  final doc = list[idx];
                  final isInvoice = doc.kind == 'invoice';
                  final currency = doc.currency.isNotEmpty ? doc.currency : _currency;
                  return InkWell(
                    borderRadius: BorderRadius.circular(10),
                    onTap: () async {
                      if (isInvoice) {
                        await Navigator.push(
                          context,
                          MaterialPageRoute(builder: (_) => InvoiceDetailScreen(doc: doc)),
                        );
                      } else {
                        await Navigator.push(
                          context,
                          MaterialPageRoute(builder: (_) => QuoteDetailScreen(doc: doc)),
                        );
                      }
                      setState(() {});
                    },
                    child: Container(
                      padding: const EdgeInsets.all(14),
                      decoration: BoxDecoration(
                        color: AppTheme.surface,
                        borderRadius: BorderRadius.circular(10),
                        border: Border.all(color: AppTheme.border),
                      ),
                      child: Row(
                        children: [
                          Container(
                            width: 38,
                            height: 38,
                            decoration: BoxDecoration(
                              color: isInvoice
                                  ? AppTheme.primary.withValues(alpha: 0.1)
                                  : const Color(0xFFF59E0B).withValues(alpha: 0.1),
                              borderRadius: BorderRadius.circular(8),
                            ),
                            child: Icon(
                              isInvoice ? Icons.receipt_long_outlined : Icons.request_quote_outlined,
                              color: isInvoice ? AppTheme.primary : const Color(0xFFD97706),
                              size: 19,
                            ),
                          ),
                          const SizedBox(width: 12),
                          Expanded(
                            child: Column(
                              crossAxisAlignment: CrossAxisAlignment.start,
                              children: [
                                Row(
                                  children: [
                                    Text(
                                      doc.reference.isNotEmpty ? doc.reference : (isInvoice ? 'Invoice' : 'Quote'),
                                      style: const TextStyle(fontWeight: FontWeight.w700, fontSize: 13.5),
                                    ),
                                    const SizedBox(width: 8),
                                    StatusBadge(status: doc.status),
                                  ],
                                ),
                                const SizedBox(height: 3),
                                Text(
                                  '${isInvoice ? "Invoice" : "Quotation"} · ${df.format(doc.issueDate)}',
                                  style: TextStyle(fontSize: 11.5, color: AppTheme.muted),
                                ),
                              ],
                            ),
                          ),
                          Column(
                            crossAxisAlignment: CrossAxisAlignment.end,
                            children: [
                              Text(
                                Formatters.currency(doc.total, currency: currency),
                                style: const TextStyle(fontWeight: FontWeight.w700, fontSize: 13.5),
                              ),
                              if (doc.retentionPercent > 0)
                                Text(
                                  'Retention: ${Formatters.currency(doc.retentionAmount, currency: currency)}',
                                  style: TextStyle(
                                    fontSize: 11,
                                    color: const Color(0xFF8B5CF6),
                                    fontWeight: FontWeight.w500,
                                  ),
                                ),
                            ],
                          ),
                          const SizedBox(width: 6),
                          Icon(Icons.chevron_right, size: 18, color: AppTheme.muted),
                        ],
                      ),
                    ),
                  );
                },
              ),
            ],
          ),
        );
      },
    );
  }

  // ─────────────────────────────────────────────────────────
  //  Operations Methods
  // ─────────────────────────────────────────────────────────

  Future<void> _addProject() async {
    final p = await showDialog<Project>(context: context, builder: (_) => _ProjectDialog(clients: _clients, currencySymbol: _currency));
    if (p != null) {
      await Database.saveProject(p);
      _reload();
    }
  }

  Future<void> _editProject(Project p) async {
    final updated = await showDialog<Project>(context: context, builder: (_) => _ProjectDialog(clients: _clients, existing: p, currencySymbol: _currency));
    if (updated != null) {
      await Database.saveProject(updated);
      setState(() {
        _activeProject = updated;
      });
      _reload();
    }
  }

  Future<void> _deleteProject(Project p) async {
    final ok = await showDialog<bool>(
      context: context,
      builder: (_) => AlertDialog(
        title: const Text('Delete project?'),
        content: Text('"${p.name}" and all associated milestones/expenses will be deleted.'),
        actions: [
          TextButton(onPressed: () => Navigator.pop(context, false), child: const Text('Cancel')),
          ElevatedButton(
            style: ElevatedButton.styleFrom(backgroundColor: Colors.red),
            onPressed: () => Navigator.pop(context, true),
            child: const Text('Delete'),
          ),
        ],
      ),
    );
    if (ok == true && p.id != null) {
      await Database.deleteProject(p.id!);
      _reload();
    }
  }

  Future<void> _addMilestone(int projectId) async {
    final m = await showDialog<ProjectMilestone>(context: context, builder: (_) => _MilestoneDialog(projectId: projectId, contractValue: _activeProject!.contractValue, currencySymbol: _currency));
    if (m != null) {
      await Database.saveMilestone(m);
      setState(() {});
    }
  }

  Future<void> _addExpense(int projectId) async {
    final e = await showDialog<ProjectExpense>(context: context, builder: (_) => _ExpenseDialog(projectId: projectId, currencySymbol: _currency));
    if (e != null) {
      await Database.saveExpense(e);
      setState(() {});
    }
  }

  Future<void> _generateMilestoneInvoice(ProjectMilestone m) async {
    final p = _activeProject!;
    final client = _clients.where((c) => c.id == p.clientId).firstOrNull;

    final draft = Document(
      orgId: Session.requireOrgId(),
      clientId: p.clientId,
      projectId: p.id,
      kind: 'invoice',
      reference: '', // the server numbers the invoice from the organization's prefix and counter
      clientName: client?.name ?? '',
      clientEmail: client?.email ?? '',
      clientAddress: client?.address ?? '',
      metaJson: {
        if (client != null) 'client_display_name': client.displayName,
      },
      project: p.name,
      notes: 'Billing for milestone: ${m.title}',
      items: [
        LineItem(
          description: '${m.title} (${m.billingPercentage.toStringAsFixed(1)}% of total contract value)',
          quantity: 1,
          unitPrice: m.amount,
        ),
      ],
      retentionPercent: 10, // subcontractor default
      retentionAmount: m.amount * 0.10,
      retentionReleaseDate: DateTime.now().add(const Duration(days: 365)),
      retentionStatus: 'held',
      status: DocumentStatus.draft,
    );

    final saved = await Navigator.push<bool>(
      context,
      MaterialPageRoute(builder: (_) => InvoiceFormScreen(doc: draft)),
    );

    if (saved == true) {
      int? invoiceId = draft.id;
      if (invoiceId == null) {
        final invoices = await Database.listDocuments('invoice');
        final matched = invoices.where((inv) => inv.projectId == p.id && inv.reference == draft.reference);
        if (matched.isNotEmpty) invoiceId = matched.first.id;
      }
      if (invoiceId != null) {
        m.status = 'Invoiced';
        m.invoiceId = invoiceId;
        await Database.saveMilestone(m);
      }
      setState(() {});
    }
  }

  Future<void> _claimRetentionRelease(Document originalInv) async {
    final claimDoc = Document(
      orgId: Session.requireOrgId(),
      clientId: originalInv.clientId,
      projectId: originalInv.projectId,
      kind: 'invoice',
      reference: 'RET-${originalInv.reference}',
      clientName: originalInv.clientName,
      clientEmail: originalInv.clientEmail,
      clientAddress: originalInv.clientAddress,
      metaJson: Map.from(originalInv.metaJson),
      project: originalInv.project,
      notes: 'Claim for release of retention money withheld under Invoice #${originalInv.reference}',
      items: [
        LineItem(
          description: 'Release of Retention Money for Invoice #${originalInv.reference}',
          quantity: 1,
          unitPrice: originalInv.retentionAmount,
        ),
      ],
      retentionPercent: 0, // No retention on the retention release invoice!
      retentionAmount: 0,
      status: DocumentStatus.draft,
    );

    final saved = await Navigator.push<bool>(
      context,
      MaterialPageRoute(builder: (_) => InvoiceFormScreen(doc: claimDoc)),
    );

    if (saved == true) {
      originalInv.retentionStatus = 'released';
      await Database.updateDocument(originalInv);
      setState(() {});
    }
  }

  // ─────────────────────────────────────────────────────────
  //  UI Helper components
  // ─────────────────────────────────────────────────────────

  Widget _emptyState() {
    return Padding(
      padding: const EdgeInsets.all(80),
      child: Column(
        children: [
          Icon(Icons.assignment_outlined, size: 48, color: AppTheme.muted),
          const SizedBox(height: 16),
          Text('No projects set up', style: TextStyle(fontWeight: FontWeight.bold, fontSize: 16, color: AppTheme.text)),
          const SizedBox(height: 6),
          Text('Click "New Project" to register your first subcontracting agreement.', style: TextStyle(color: AppTheme.muted)),
        ],
      ),
    );
  }

  Widget _errorState(String err) {
    return Padding(
      padding: const EdgeInsets.all(40),
      child: Center(
        child: Text('Error loading projects: $err', style: const TextStyle(color: Colors.red)),
      ),
    );
  }

  Widget _emptyTabState(String title, String subtitle) {
    return Padding(
      padding: const EdgeInsets.all(40),
      child: Center(
        child: Column(
          children: [
            Text(title, style: TextStyle(fontWeight: FontWeight.bold, color: AppTheme.text)),
            const SizedBox(height: 4),
            Text(subtitle, style: TextStyle(color: AppTheme.muted, fontSize: 12), textAlign: TextAlign.center),
          ],
        ),
      ),
    );
  }
}

// ─────────────────────────────────────────────────────────
//  Project Health Card (Elevated visual card)
// ─────────────────────────────────────────────────────────

class _ProjectCard extends StatefulWidget {
  final Project project;
  final String clientName;
  final VoidCallback onTap;
  final VoidCallback onDelete;
  final String currencySymbol;

  const _ProjectCard({
    required this.project,
    required this.clientName,
    required this.onTap,
    required this.onDelete,
    required this.currencySymbol,
  });

  @override
  State<_ProjectCard> createState() => _ProjectCardState();
}

class _ProjectCardState extends State<_ProjectCard> {
  bool _hovered = false;

  @override
  Widget build(BuildContext context) {
    final p = widget.project;
    final numFmt = NumberFormat.currency(symbol: widget.currencySymbol, decimalDigits: 0);
    final dateFmt = DateFormat('MMM d, yyyy');

    final isCompleted = p.status.toLowerCase() == 'completed';
    final isPaused = p.status.toLowerCase() == 'paused';
    final statusColor = isCompleted
        ? const Color(0xFF2563EB)
        : isPaused
            ? const Color(0xFFD97706)
            : const Color(0xFF16A34A);
    final statusBg = isCompleted
        ? const Color(0xFFEFF6FF)
        : isPaused
            ? const Color(0xFFFEF3C7)
            : const Color(0xFFDCFCE7);

    // Remaining days calculation
    String? deadlineText;
    Color? deadlineColor;
    if (p.endDate != null) {
      final days = p.endDate!.difference(DateTime.now()).inDays;
      if (isCompleted) {
        deadlineText = 'Ended ${dateFmt.format(p.endDate!)}';
      } else if (days < 0) {
        deadlineText = 'Overdue by ${-days}d';
        deadlineColor = Colors.red.shade700;
      } else if (days == 0) {
        deadlineText = 'Due Today';
        deadlineColor = Colors.orange.shade800;
      } else if (days <= 14) {
        deadlineText = 'Due in ${days}d';
        deadlineColor = Colors.amber.shade900;
      } else {
        deadlineText = 'Target: ${dateFmt.format(p.endDate!)}';
      }
    }

    return MouseRegion(
      onEnter: (_) => setState(() => _hovered = true),
      onExit: (_) => setState(() => _hovered = false),
      child: AnimatedContainer(
        duration: const Duration(milliseconds: 150),
        decoration: BoxDecoration(
          color: AppTheme.surface,
          borderRadius: BorderRadius.circular(12),
          border: Border.all(
            color: _hovered ? AppTheme.accent.withValues(alpha: 0.5) : AppTheme.border,
            width: _hovered ? 1.4 : 1.0,
          ),
          boxShadow: _hovered
              ? [BoxShadow(color: Colors.black.withValues(alpha: 0.04), blurRadius: 8, offset: const Offset(0, 3))]
              : null,
        ),
        child: InkWell(
          onTap: widget.onTap,
          borderRadius: BorderRadius.circular(12),
          child: Padding(
            padding: const EdgeInsets.all(18),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                // Top Header: Project Name + Status chip + Delete icon
                Row(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Expanded(
                      child: Column(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [
                          Text(
                            p.name,
                            style: TextStyle(
                              fontWeight: FontWeight.w700,
                              fontSize: 15.5,
                              color: AppTheme.text,
                            ),
                            maxLines: 1,
                            overflow: TextOverflow.ellipsis,
                          ),
                          const SizedBox(height: 2),
                          Row(
                            children: [
                              Icon(Icons.business_rounded, size: 13, color: AppTheme.muted),
                              const SizedBox(width: 4),
                              Expanded(
                                child: Text(
                                  widget.clientName,
                                  style: TextStyle(
                                    color: AppTheme.muted,
                                    fontSize: 12,
                                    fontWeight: FontWeight.w500,
                                  ),
                                  maxLines: 1,
                                  overflow: TextOverflow.ellipsis,
                                ),
                              ),
                            ],
                          ),
                        ],
                      ),
                    ),
                    const SizedBox(width: 8),
                    Container(
                      padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 3.5),
                      decoration: BoxDecoration(
                        color: statusBg,
                        borderRadius: BorderRadius.circular(12),
                      ),
                      child: Text(
                        p.status.toUpperCase(),
                        style: TextStyle(
                          fontSize: 10,
                          fontWeight: FontWeight.w700,
                          letterSpacing: 0.4,
                          color: statusColor,
                        ),
                      ),
                    ),
                    const SizedBox(width: 4),
                    IconButton(
                      padding: EdgeInsets.zero,
                      constraints: const BoxConstraints(minWidth: 26, minHeight: 26),
                      icon: Icon(Icons.delete_outline, color: AppTheme.muted, size: 16),
                      onPressed: widget.onDelete,
                      tooltip: 'Delete Project',
                    ),
                  ],
                ),

                if (p.tagline.isNotEmpty) ...[
                  const SizedBox(height: 8),
                  Text(
                    p.tagline,
                    style: TextStyle(fontSize: 12, color: AppTheme.muted),
                    maxLines: 1,
                    overflow: TextOverflow.ellipsis,
                  ),
                ],

                // Metadata Badges (PO Number, Priority)
                if (p.poNumber.isNotEmpty || (p.priority.isNotEmpty && p.priority != 'Medium')) ...[
                  const SizedBox(height: 8),
                  Wrap(
                    spacing: 6,
                    runSpacing: 4,
                    children: [
                      if (p.poNumber.isNotEmpty)
                        Container(
                          padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 2),
                          decoration: BoxDecoration(
                            color: AppTheme.subtle,
                            borderRadius: BorderRadius.circular(4),
                            border: Border.all(color: AppTheme.border),
                          ),
                          child: Text(
                            'PO: ${p.poNumber}',
                            style: TextStyle(fontSize: 10, fontWeight: FontWeight.w600, color: AppTheme.text),
                          ),
                        ),
                      if (p.priority.isNotEmpty && p.priority != 'Medium')
                        Container(
                          padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 2),
                          decoration: BoxDecoration(
                            color: p.priority == 'Urgent' || p.priority == 'High'
                                ? Colors.red.shade50
                                : AppTheme.subtle,
                            borderRadius: BorderRadius.circular(4),
                            border: Border.all(
                              color: p.priority == 'Urgent' || p.priority == 'High'
                                  ? Colors.red.shade200
                                  : AppTheme.border,
                            ),
                          ),
                          child: Text(
                            '${p.priority} Priority',
                            style: TextStyle(
                              fontSize: 10,
                              fontWeight: FontWeight.w600,
                              color: p.priority == 'Urgent' || p.priority == 'High'
                                  ? Colors.red.shade700
                                  : AppTheme.muted,
                            ),
                          ),
                        ),
                    ],
                  ),
                ],

                const Spacer(),

                // Financial metrics + deadline
                Container(
                  padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 10),
                  decoration: BoxDecoration(
                    color: AppTheme.subtle,
                    borderRadius: BorderRadius.circular(8),
                  ),
                  child: Row(
                    mainAxisAlignment: MainAxisAlignment.spaceBetween,
                    children: [
                      Column(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [
                          Text('Contract Value', style: TextStyle(color: AppTheme.muted, fontSize: 10.5, fontWeight: FontWeight.w500)),
                          const SizedBox(height: 2),
                          Text(
                            numFmt.format(p.contractValue),
                            style: TextStyle(
                              fontWeight: FontWeight.w700,
                              fontSize: 14,
                              color: AppTheme.text,
                            ),
                          ),
                        ],
                      ),
                      if (deadlineText != null)
                        Column(
                          crossAxisAlignment: CrossAxisAlignment.end,
                          children: [
                            Text('Timeline', style: TextStyle(color: AppTheme.muted, fontSize: 10.5, fontWeight: FontWeight.w500)),
                            const SizedBox(height: 2),
                            Text(
                              deadlineText,
                              style: TextStyle(
                                fontSize: 11.5,
                                fontWeight: FontWeight.w600,
                                color: deadlineColor ?? AppTheme.text,
                              ),
                            ),
                          ],
                        )
                      else
                        Column(
                          crossAxisAlignment: CrossAxisAlignment.end,
                          children: [
                            Text('Started', style: TextStyle(color: AppTheme.muted, fontSize: 10.5, fontWeight: FontWeight.w500)),
                            const SizedBox(height: 2),
                            Text(
                              dateFmt.format(p.startDate),
                              style: TextStyle(fontSize: 11.5, fontWeight: FontWeight.w500, color: AppTheme.muted),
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
    );
  }
}

// ─────────────────────────────────────────────────────────
//  Project Data Table (High Density)
// ─────────────────────────────────────────────────────────

class _ProjectTableView extends StatelessWidget {
  final List<Project> projects;
  final String Function(int?) clientLookup;
  final String currencySymbol;
  final ValueChanged<Project> onSelect;
  final ValueChanged<Project> onEdit;
  final ValueChanged<Project> onDelete;

  const _ProjectTableView({
    required this.projects,
    required this.clientLookup,
    required this.currencySymbol,
    required this.onSelect,
    required this.onEdit,
    required this.onDelete,
  });

  @override
  Widget build(BuildContext context) {
    final numFmt = NumberFormat.currency(symbol: currencySymbol, decimalDigits: 0);
    final dateFmt = DateFormat('MMM d, yyyy');

    return SectionCard(
      padding: EdgeInsets.zero,
      child: Column(
        children: [
          Container(
            padding: const EdgeInsets.symmetric(horizontal: 20, vertical: 12),
            decoration: BoxDecoration(
              color: AppTheme.subtle,
              borderRadius: const BorderRadius.vertical(top: Radius.circular(12)),
              border: Border(bottom: BorderSide(color: AppTheme.border)),
            ),
            child: const Row(
              children: [
                Expanded(flex: 3, child: _ProjectColHeader('PROJECT & CLIENT')),
                Expanded(flex: 2, child: _ProjectColHeader('STATUS')),
                Expanded(flex: 2, child: _ProjectColHeader('TIMELINE')),
                Expanded(flex: 2, child: _ProjectColHeader('CONTRACT VALUE')),
                SizedBox(width: 80, child: _ProjectColHeader('ACTIONS', align: TextAlign.right)),
              ],
            ),
          ),
          for (int i = 0; i < projects.length; i++) ...[
            _ProjectTableRow(
              project: projects[i],
              clientName: clientLookup(projects[i].clientId),
              currencyFormat: numFmt,
              dateFormat: dateFmt,
              onSelect: () => onSelect(projects[i]),
              onEdit: () => onEdit(projects[i]),
              onDelete: () => onDelete(projects[i]),
            ),
            if (i < projects.length - 1) const Divider(height: 1),
          ],
        ],
      ),
    );
  }
}

class _ProjectTableRow extends StatefulWidget {
  final Project project;
  final String clientName;
  final NumberFormat currencyFormat;
  final DateFormat dateFormat;
  final VoidCallback onSelect;
  final VoidCallback onEdit;
  final VoidCallback onDelete;

  const _ProjectTableRow({
    required this.project,
    required this.clientName,
    required this.currencyFormat,
    required this.dateFormat,
    required this.onSelect,
    required this.onEdit,
    required this.onDelete,
  });

  @override
  State<_ProjectTableRow> createState() => _ProjectTableRowState();
}

class _ProjectTableRowState extends State<_ProjectTableRow> {
  bool _hovered = false;

  @override
  Widget build(BuildContext context) {
    final p = widget.project;
    final isCompleted = p.status.toLowerCase() == 'completed';
    final isPaused = p.status.toLowerCase() == 'paused';
    final statusColor = isCompleted
        ? const Color(0xFF2563EB)
        : isPaused
            ? const Color(0xFFD97706)
            : const Color(0xFF16A34A);
    final statusBg = isCompleted
        ? const Color(0xFFEFF6FF)
        : isPaused
            ? const Color(0xFFFEF3C7)
            : const Color(0xFFDCFCE7);

    return MouseRegion(
      onEnter: (_) => setState(() => _hovered = true),
      onExit: (_) => setState(() => _hovered = false),
      child: InkWell(
        onTap: widget.onSelect,
        child: Container(
          color: _hovered ? AppTheme.subtle.withValues(alpha: 0.5) : Colors.transparent,
          padding: const EdgeInsets.symmetric(horizontal: 20, vertical: 14),
          child: Row(
            children: [
              // Project & Client
              Expanded(
                flex: 3,
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Row(
                      children: [
                        Flexible(
                          child: Text(
                            p.name,
                            style: TextStyle(
                              fontSize: 13.5,
                              fontWeight: FontWeight.w600,
                              color: AppTheme.text,
                            ),
                            maxLines: 1,
                            overflow: TextOverflow.ellipsis,
                          ),
                        ),
                        if (p.poNumber.isNotEmpty) ...[
                          const SizedBox(width: 6),
                          Container(
                            padding: const EdgeInsets.symmetric(horizontal: 5, vertical: 1),
                            decoration: BoxDecoration(
                              color: AppTheme.subtle,
                              borderRadius: BorderRadius.circular(4),
                              border: Border.all(color: AppTheme.border),
                            ),
                            child: Text(
                              'PO: ${p.poNumber}',
                              style: TextStyle(fontSize: 9.5, fontWeight: FontWeight.w600, color: AppTheme.text),
                            ),
                          ),
                        ],
                      ],
                    ),
                    const SizedBox(height: 2),
                    Text(
                      widget.clientName,
                      style: TextStyle(fontSize: 12, color: AppTheme.muted),
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                    ),
                  ],
                ),
              ),

              // Status
              Expanded(
                flex: 2,
                child: Align(
                  alignment: Alignment.centerLeft,
                  child: Container(
                    padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 3.5),
                    decoration: BoxDecoration(
                      color: statusBg,
                      borderRadius: BorderRadius.circular(12),
                    ),
                    child: Text(
                      p.status.toUpperCase(),
                      style: TextStyle(
                        fontSize: 10,
                        fontWeight: FontWeight.w700,
                        letterSpacing: 0.4,
                        color: statusColor,
                      ),
                    ),
                  ),
                ),
              ),

              // Timeline
              Expanded(
                flex: 2,
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text(
                      widget.dateFormat.format(p.startDate),
                      style: TextStyle(fontSize: 12, color: AppTheme.text),
                    ),
                    if (p.endDate != null)
                      Text(
                        'Target: ${widget.dateFormat.format(p.endDate!)}',
                        style: TextStyle(fontSize: 11, color: AppTheme.muted),
                      ),
                  ],
                ),
              ),

              // Contract Value
              Expanded(
                flex: 2,
                child: Text(
                  widget.currencyFormat.format(p.contractValue),
                  style: TextStyle(
                    fontSize: 13.5,
                    fontWeight: FontWeight.w600,
                    color: AppTheme.text,
                  ),
                ),
              ),

              // Actions
              SizedBox(
                width: 80,
                child: Row(
                  mainAxisAlignment: MainAxisAlignment.end,
                  children: [
                    IconButton(
                      icon: const Icon(Icons.arrow_forward_rounded, size: 17),
                      color: AppTheme.accent,
                      tooltip: 'Open Workspace',
                      padding: EdgeInsets.zero,
                      constraints: const BoxConstraints(minWidth: 26, minHeight: 26),
                      onPressed: widget.onSelect,
                    ),
                    IconButton(
                      icon: const Icon(Icons.edit_outlined, size: 17),
                      color: AppTheme.muted,
                      tooltip: 'Edit Project',
                      padding: EdgeInsets.zero,
                      constraints: const BoxConstraints(minWidth: 26, minHeight: 26),
                      onPressed: widget.onEdit,
                    ),
                    IconButton(
                      icon: const Icon(Icons.delete_outline, size: 17),
                      color: Colors.red.shade400,
                      tooltip: 'Delete',
                      padding: EdgeInsets.zero,
                      constraints: const BoxConstraints(minWidth: 26, minHeight: 26),
                      onPressed: widget.onDelete,
                    ),
                  ],
                ),
              ),
            ],
          ),
        ),
      ),
    );
  }
}

class _ProjectColHeader extends StatelessWidget {
  final String title;
  final TextAlign align;
  const _ProjectColHeader(this.title, {this.align = TextAlign.left});

  @override
  Widget build(BuildContext context) {
    return Text(
      title,
      textAlign: align,
      style: TextStyle(
        fontSize: 10.5,
        fontWeight: FontWeight.w700,
        letterSpacing: 0.6,
        color: AppTheme.muted,
      ),
    );
  }
}

// ─────────────────────────────────────────────────────────
//  Project Summary Stats Header Card
// ─────────────────────────────────────────────────────────

class _ProjectSummaryCard extends StatelessWidget {
  final int projectId;
  final double contractValue;
  final String currencySymbol;

  const _ProjectSummaryCard({required this.projectId, required this.contractValue, required this.currencySymbol});

  @override
  Widget build(BuildContext context) {
    return FutureBuilder<ProjectProfitability>(
      future: Database.getProjectProfitability(projectId),
      builder: (context, snap) {
        final p = snap.data;
        final revenue = p?.revenue ?? 0.0;
        final cost = p?.cost ?? 0.0;
        final profit = p?.profit ?? 0.0;
        final margin = p?.grossMarginPercent ?? 0.0;
        final burn = p?.costBurnRatePercent ?? 0.0;
        final cash = p?.cashCollected ?? 0.0;
        final revisedScope = (p != null && p.revisedContractValue > 0) ? p.revisedContractValue : contractValue;

        final stats = [
          _stat('Contract Scope', '$currencySymbol${revisedScope.toStringAsFixed(2)}', Icons.folder_open_rounded,
              subtitle: p != null && p.revisedContractValue != contractValue ? 'Incl. Variations' : 'Budget'),
          _stat('Invoiced Revenue', '$currencySymbol${revenue.toStringAsFixed(2)}', Icons.receipt_long_rounded,
              subtitle: '${p?.invoicedProgressPercent.toStringAsFixed(1) ?? "0"}% Billed'),
          _stat('Total Logged Cost', '$currencySymbol${cost.toStringAsFixed(2)}', Icons.trending_up_rounded,
              subtitle: 'Burn: ${burn.toStringAsFixed(1)}%',
              color: p?.isOverBudget == true ? Colors.red : null),
          _stat('Gross Margin', '$currencySymbol${profit.toStringAsFixed(2)}', Icons.savings_rounded,
              subtitle: '${margin.toStringAsFixed(1)}% Margin',
              color: profit >= 0 && margin >= 10 ? Colors.green : (margin < 10 && margin >= 0 ? Colors.amber[700] : Colors.red)),
          _stat('Cash Realized', '$currencySymbol${cash.toStringAsFixed(2)}', Icons.payments_rounded,
              subtitle: '${p?.cashRealizationPercent.toStringAsFixed(0) ?? "0"}% Collected'),
        ];

        return Card(
          color: AppTheme.surface,
          shape: RoundedRectangleBorder(
            side: BorderSide(color: AppTheme.border),
            borderRadius: BorderRadius.circular(12),
          ),
          child: Padding(
            padding: const EdgeInsets.symmetric(horizontal: 20, vertical: 16),
            child: LayoutBuilder(builder: (context, constraints) {
              if (constraints.maxWidth >= AppMobile.compactMax) {
                return Row(children: [
                  Expanded(child: stats[0]),
                  _divider(),
                  Expanded(child: stats[1]),
                  _divider(),
                  Expanded(child: stats[2]),
                  _divider(),
                  Expanded(child: stats[3]),
                  _divider(),
                  Expanded(child: stats[4]),
                ]);
              }
              return GridView.count(
                shrinkWrap: true,
                physics: const NeverScrollableScrollPhysics(),
                crossAxisCount: 2,
                crossAxisSpacing: 16,
                mainAxisSpacing: 16,
                childAspectRatio: 2.3,
                children: stats,
              );
            }),
          ),
        );
      },
    );
  }

  Widget _divider() => Container(height: 40, width: 1, color: AppTheme.border);

  Widget _stat(String title, String val, IconData icon, {Color? color, String? subtitle}) {
    return Row(
      children: [
        CircleAvatar(
          backgroundColor: AppTheme.subtle,
          radius: 18,
          child: Icon(icon, size: 18, color: color ?? AppTheme.muted),
        ),
        const SizedBox(width: 12),
        Expanded(
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            mainAxisSize: MainAxisSize.min,
            children: [
              Text(title, style: TextStyle(color: AppTheme.muted, fontSize: 11)),
              const SizedBox(height: 2),
              Text(
                val,
                style: TextStyle(
                  fontWeight: FontWeight.bold,
                  fontSize: 14,
                  color: color ?? AppTheme.text,
                  fontFeatures: const [FontFeature.tabularFigures()],
                ),
                maxLines: 1,
                overflow: TextOverflow.ellipsis,
              ),
              if (subtitle != null) ...[
                const SizedBox(height: 1),
                Text(
                  subtitle,
                  style: TextStyle(fontSize: 10.5, color: color ?? AppTheme.muted),
                  maxLines: 1,
                  overflow: TextOverflow.ellipsis,
                ),
              ],
            ],
          ),
        ),
      ],
    );
  }
}

// ─────────────────────────────────────────────────────────
//  Milestone Visual Tile
// ─────────────────────────────────────────────────────────

class _MilestoneTile extends StatelessWidget {
  final ProjectMilestone milestone;
  final ValueChanged<String> onStatusChange;
  final VoidCallback onInvoice;
  final VoidCallback onViewInvoice;
  final VoidCallback onDelete;
  final String currencySymbol;

  const _MilestoneTile({
    required this.milestone,
    required this.onStatusChange,
    required this.onInvoice,
    required this.onViewInvoice,
    required this.onDelete,
    required this.currencySymbol,
  });

  @override
  Widget build(BuildContext context) {
    return Card(
      color: AppTheme.surface,
      shape: RoundedRectangleBorder(
        side: BorderSide(color: AppTheme.border),
        borderRadius: BorderRadius.circular(12),
      ),
      child: Padding(
        padding: const EdgeInsets.all(16),
        child: Row(
          children: [
            Expanded(
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text(milestone.title, style: TextStyle(fontWeight: FontWeight.bold, fontSize: 14.5, color: AppTheme.text)),
                  const SizedBox(height: 4),
                  Text(
                    '${milestone.billingPercentage.toStringAsFixed(1)}% of Contract · Amount: $currencySymbol${milestone.amount.toStringAsFixed(2)}',
                    style: TextStyle(color: AppTheme.muted, fontSize: 12),
                  ),
                ],
              ),
            ),
            Column(
              crossAxisAlignment: CrossAxisAlignment.end,
              children: [
                Row(
                  children: [
                    InkWell(
                      onTap: milestone.status == 'Invoiced' && milestone.invoiceId != null
                          ? () async {
                              final doc = await Database.getDocument(milestone.invoiceId!);
                              if (doc != null && context.mounted) {
                                await Navigator.push(
                                  context,
                                  MaterialPageRoute(builder: (_) => InvoiceDetailScreen(doc: doc)),
                                );
                                onViewInvoice();
                              }
                            }
                          : null,
                      borderRadius: BorderRadius.circular(12),
                      child: Container(
                        padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 4),
                        decoration: BoxDecoration(
                          color: milestone.status == 'Invoiced'
                              ? AppTheme.subtle
                              : (milestone.status == 'Approved' ? AppTheme.successSoft : AppTheme.accentSoft),
                          borderRadius: BorderRadius.circular(12),
                        ),
                        child: Row(
                          mainAxisSize: MainAxisSize.min,
                          children: [
                            Text(
                              milestone.status,
                              style: TextStyle(
                                fontSize: 10,
                                fontWeight: FontWeight.bold,
                                color: milestone.status == 'Invoiced'
                                    ? AppTheme.muted
                                    : (milestone.status == 'Approved' ? AppTheme.success : AppTheme.accent),
                              ),
                            ),
                            if (milestone.status == 'Invoiced' && milestone.invoiceId != null) ...[
                              const SizedBox(width: 4),
                              Icon(Icons.open_in_new, size: 10, color: AppTheme.muted),
                            ],
                          ],
                        ),
                      ),
                    ),
                    const SizedBox(width: 8),
                    IconButton(
                      padding: EdgeInsets.zero,
                      constraints: const BoxConstraints(),
                      icon: const Icon(Icons.delete_outline, size: 18, color: Colors.red),
                      onPressed: onDelete,
                    ),
                  ],
                ),
                const SizedBox(height: 8),
                if (milestone.status == 'Pending')
                  OutlinedButton(
                    onPressed: () => onStatusChange('Approved'),
                    child: const Text('Approve Completion', style: TextStyle(fontSize: 11)),
                  )
                else if (milestone.status == 'Approved')
                  ElevatedButton(
                    onPressed: onInvoice,
                    child: const Text('Generate Invoice', style: TextStyle(fontSize: 11)),
                  ),
              ],
            ),
          ],
        ),
      ),
    );
  }
}

// ─────────────────────────────────────────────────────────
//  Add Project Dialog
// ─────────────────────────────────────────────────────────

class _ProjectDialog extends StatefulWidget {
  final List<Client> clients;
  final Project? existing;
  final String currencySymbol;
  const _ProjectDialog({required this.clients, this.existing, required this.currencySymbol});

  @override
  State<_ProjectDialog> createState() => _ProjectDialogState();
}

class _ProjectDialogState extends State<_ProjectDialog> {
  final _formKey = GlobalKey<FormState>();
  late final TextEditingController _name;
  late final TextEditingController _tagline;
  late final TextEditingController _val;
  late final TextEditingController _poNumber;
  Client? _selectedClient;
  String _status = 'Active';
  String _priority = 'Medium';
  DateTime _startDate = DateTime.now();
  DateTime? _endDate;

  @override
  void initState() {
    super.initState();
    final e = widget.existing;
    _name = TextEditingController(text: e?.name ?? '');
    _tagline = TextEditingController(text: e?.tagline ?? '');
    _val = TextEditingController(text: e?.contractValue == 0 ? '' : e?.contractValue.toString() ?? '');
    _poNumber = TextEditingController(text: e?.poNumber ?? '');
    _endDate = e?.endDate;
    _priority = (e?.priority.isNotEmpty ?? false) ? e!.priority : 'Medium';
    if (e != null && e.clientId != null) {
      final match = widget.clients.where((c) => c.id == e.clientId);
      if (match.isNotEmpty) _selectedClient = match.first;
      _status = e.status;
      _startDate = e.startDate;
    }
  }

  @override
  void dispose() {
    _name.dispose();
    _tagline.dispose();
    _val.dispose();
    _poNumber.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    return AlertDialog(
      title: Text(widget.existing == null ? 'Create Project' : 'Edit Project'),
      content: ConstrainedBox(
        constraints: const BoxConstraints(maxWidth: 480),
        child: Form(
          key: _formKey,
          child: SingleChildScrollView(
            child: Column(
              mainAxisSize: MainAxisSize.min,
              children: [
                TField(
                  label: 'Project Name *',
                  controller: _name,
                  validator: (v) => v == null || v.isEmpty ? 'Required' : null,
                ),
                const SizedBox(height: 12),
                TField(
                  label: 'Short Description / Scope *',
                  controller: _tagline,
                  validator: (v) => v == null || v.isEmpty ? 'Required' : null,
                ),
                const SizedBox(height: 12),
                DropdownButtonFormField<Client?>(
                  initialValue: _selectedClient,
                  decoration: const InputDecoration(labelText: 'Client Profile *'),
                  items: widget.clients
                      .map((c) => DropdownMenuItem(
                            value: c,
                            child: Text(
                              c.hasCustomDisplayName
                                  ? '${c.displayName} (${c.name})'
                                  : c.displayName,
                              overflow: TextOverflow.ellipsis,
                            ),
                          ))
                      .toList(),
                  validator: (v) => v == null ? 'Required' : null,
                  onChanged: (v) => setState(() => _selectedClient = v),
                ),
                const SizedBox(height: 12),
                TField(
                  label: 'Contract Value (${widget.currencySymbol}) *',
                  controller: _val,
                  keyboard: TextInputType.number,
                  validator: (v) => v == null || double.tryParse(v) == null ? 'Invalid Number' : null,
                ),
                const SizedBox(height: 12),
                Row(
                  children: [
                    Expanded(
                      child: DropdownButtonFormField<String>(
                        initialValue: _status,
                        decoration: const InputDecoration(labelText: 'Status'),
                        items: ['Active', 'Completed', 'Paused']
                            .map((s) => DropdownMenuItem(value: s, child: Text(s)))
                            .toList(),
                        onChanged: (v) => setState(() => _status = v ?? 'Active'),
                      ),
                    ),
                    const SizedBox(width: 12),
                    Expanded(
                      child: DropdownButtonFormField<String>(
                        initialValue: _priority,
                        decoration: const InputDecoration(labelText: 'Priority'),
                        items: ['Low', 'Medium', 'High', 'Urgent']
                            .map((p) => DropdownMenuItem(value: p, child: Text(p)))
                            .toList(),
                        onChanged: (v) => setState(() => _priority = v ?? 'Medium'),
                      ),
                    ),
                  ],
                ),
                const SizedBox(height: 12),
                TField(
                  label: 'Client PO / Contract Ref # (Optional)',
                  controller: _poNumber,
                  hint: 'e.g. PO-2024-88',
                ),
                const SizedBox(height: 12),
                Row(
                  children: [
                    Expanded(
                      child: DateField(
                        label: 'Start Date',
                        value: _startDate,
                        onChanged: (d) => setState(() => _startDate = d),
                      ),
                    ),
                    const SizedBox(width: 12),
                    Expanded(
                      child: DateField(
                        label: 'Target End Date',
                        value: _endDate ?? _startDate.add(const Duration(days: 90)),
                        onChanged: (d) => setState(() => _endDate = d),
                      ),
                    ),
                  ],
                ),
              ],
            ),
          ),
        ),
      ),
      actions: [
        TextButton(onPressed: () => Navigator.pop(context), child: const Text('Cancel')),
        ElevatedButton(
          onPressed: () {
            if (_formKey.currentState!.validate()) {
              Navigator.pop(
                context,
                Project(
                  id: widget.existing?.id,
                  orgId: widget.existing?.orgId ?? 0,
                  clientId: _selectedClient?.id,
                  name: _name.text.trim(),
                  tagline: _tagline.text.trim(),
                  contractValue: double.parse(_val.text.trim()),
                  status: _status,
                  startDate: _startDate,
                  endDate: _endDate,
                  metaJson: {
                    ...?widget.existing?.metaJson,
                    'priority': _priority,
                    'po_number': _poNumber.text.trim(),
                  },
                ),
              );
            }
          },
          child: const Text('Save'),
        ),
      ],
    );
  }
}

// ─────────────────────────────────────────────────────────
//  Add Milestone Dialog
// ─────────────────────────────────────────────────────────

class _MilestoneDialog extends StatefulWidget {
  final int projectId;
  final double contractValue;
  final String currencySymbol;
  const _MilestoneDialog({required this.projectId, required this.contractValue, required this.currencySymbol});

  @override
  State<_MilestoneDialog> createState() => _MilestoneDialogState();
}

class _MilestoneDialogState extends State<_MilestoneDialog> {
  final _formKey = GlobalKey<FormState>();
  final _title = TextEditingController();
  final _percent = TextEditingController();

  @override
  void dispose() {
    _title.dispose();
    _percent.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    return AlertDialog(
      title: const Text('Add Milestone'),
      content: ConstrainedBox(
        constraints: const BoxConstraints(maxWidth: 380),
        child: Form(
          key: _formKey,
          child: Column(
            mainAxisSize: MainAxisSize.min,
            children: [
              TField(
                label: 'Milestone Title *',
                controller: _title,
                validator: (v) => v == null || v.isEmpty ? 'Required' : null,
              ),
              const SizedBox(height: 12),
              TField(
                label: 'Billing Percentage (%) *',
                controller: _percent,
                keyboard: TextInputType.number,
                validator: (v) {
                  final parsed = double.tryParse(v ?? '');
                  if (parsed == null || parsed <= 0 || parsed > 100) {
                    return 'Must be between 0 and 100';
                  }
                  return null;
                },
              ),
            ],
          ),
        ),
      ),
      actions: [
        TextButton(onPressed: () => Navigator.pop(context), child: const Text('Cancel')),
        ElevatedButton(
          onPressed: () {
            if (_formKey.currentState!.validate()) {
              final pct = double.parse(_percent.text.trim());
              final amt = widget.contractValue * (pct / 100);
              Navigator.pop(
                context,
                ProjectMilestone(
                  projectId: widget.projectId,
                  title: _title.text.trim(),
                  billingPercentage: pct,
                  amount: amt,
                  status: 'Pending',
                ),
              );
            }
          },
          child: const Text('Create'),
        ),
      ],
    );
  }
}

// ─────────────────────────────────────────────────────────
//  Add Expense Dialog
// ─────────────────────────────────────────────────────────

class _ExpenseDialog extends StatefulWidget {
  final int projectId;
  final String currencySymbol;
  const _ExpenseDialog({required this.projectId, required this.currencySymbol});

  @override
  State<_ExpenseDialog> createState() => _ExpenseDialogState();
}

class _ExpenseDialogState extends State<_ExpenseDialog> {
  final _formKey = GlobalKey<FormState>();
  final _desc = TextEditingController();
  final _amt = TextEditingController();
  String _type = 'Labor';
  DateTime _date = DateTime.now();

  @override
  void dispose() {
    _desc.dispose();
    _amt.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    return AlertDialog(
      title: const Text('Log Project Expense'),
      content: ConstrainedBox(
        constraints: const BoxConstraints(maxWidth: 380),
        child: Form(
          key: _formKey,
          child: Column(
            mainAxisSize: MainAxisSize.min,
            children: [
              DropdownButtonFormField<String>(
                initialValue: _type,
                decoration: const InputDecoration(labelText: 'Expense Category'),
                items: ['Labor', 'Materials', 'Equipment', 'Subcontractor', 'Other']
                    .map((t) => DropdownMenuItem(value: t, child: Text(t)))
                    .toList(),
                onChanged: (v) => setState(() => _type = v ?? 'Labor'),
              ),
              const SizedBox(height: 12),
              TField(
                label: 'Description *',
                controller: _desc,
                validator: (v) => v == null || v.isEmpty ? 'Required' : null,
              ),
              const SizedBox(height: 12),
              TField(
                label: 'Amount (${widget.currencySymbol}) *',
                controller: _amt,
                keyboard: TextInputType.number,
                validator: (v) => v == null || double.tryParse(v) == null ? 'Invalid Number' : null,
              ),
              const SizedBox(height: 12),
              DateField(
                label: 'Expense Date',
                value: _date,
                onChanged: (d) => setState(() => _date = d),
              ),
            ],
          ),
        ),
      ),
      actions: [
        TextButton(onPressed: () => Navigator.pop(context), child: const Text('Cancel')),
        ElevatedButton(
          onPressed: () {
            if (_formKey.currentState!.validate()) {
              Navigator.pop(
                context,
                ProjectExpense(
                  projectId: widget.projectId,
                  type: _type,
                  description: _desc.text.trim(),
                  amount: double.parse(_amt.text.trim()),
                  dateLogged: _date,
                ),
              );
            }
          },
          child: const Text('Log'),
        ),
      ],
    );
  }
}

class _DocSummaryPill extends StatelessWidget {
  final String label;
  final double amount;
  final String currency;
  final Color color;
  final IconData icon;

  const _DocSummaryPill({
    required this.label,
    required this.amount,
    required this.currency,
    required this.color,
    required this.icon,
  });

  @override
  Widget build(BuildContext context) {
    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 12),
      decoration: BoxDecoration(
        color: AppTheme.surface,
        borderRadius: BorderRadius.circular(10),
        border: Border.all(color: AppTheme.border),
      ),
      child: Row(
        children: [
          Container(
            padding: const EdgeInsets.all(8),
            decoration: BoxDecoration(
              color: color.withValues(alpha: 0.1),
              borderRadius: BorderRadius.circular(8),
            ),
            child: Icon(icon, size: 18, color: color),
          ),
          const SizedBox(width: 12),
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(label, style: TextStyle(fontSize: 11, color: AppTheme.muted, fontWeight: FontWeight.w500)),
                const SizedBox(height: 2),
                Text(
                  Formatters.currency(amount, currency: currency),
                  style: TextStyle(fontSize: 14, fontWeight: FontWeight.w700, color: AppTheme.text),
                ),
              ],
            ),
          ),
        ],
      ),
    );
  }
}

// ─────────────────────────────────────────────────────────
//  Job Costing & Financial Profitability Tab
// ─────────────────────────────────────────────────────────

class _ProjectProfitabilityTab extends StatefulWidget {
  final Project project;
  final String currencySymbol;

  const _ProjectProfitabilityTab({
    required this.project,
    required this.currencySymbol,
  });

  @override
  State<_ProjectProfitabilityTab> createState() => _ProjectProfitabilityTabState();
}

class _ProjectProfitabilityTabState extends State<_ProjectProfitabilityTab> {
  late Future<ProjectProfitability> _future;

  @override
  void initState() {
    super.initState();
    _reload();
  }

  void _reload() {
    setState(() {
      _future = Database.getProjectProfitability(widget.project.id!);
    });
  }

  @override
  Widget build(BuildContext context) {
    return FutureBuilder<ProjectProfitability>(
      future: _future,
      builder: (context, snapshot) {
        if (snapshot.connectionState == ConnectionState.waiting) {
          return const Center(child: CircularProgressIndicator());
        }
        if (snapshot.hasError) {
          return Center(
            child: Padding(
              padding: const EdgeInsets.all(32),
              child: Column(
                mainAxisSize: MainAxisSize.min,
                children: [
                  Icon(Icons.error_outline_rounded, size: 48, color: Colors.red[400]),
                  const SizedBox(height: 16),
                  Text('Failed to load profitability metrics',
                      style: TextStyle(fontWeight: FontWeight.bold, fontSize: 16, color: AppTheme.text)),
                  const SizedBox(height: 8),
                  Text(snapshot.error.toString(),
                      style: TextStyle(color: AppTheme.muted, fontSize: 13), textAlign: TextAlign.center),
                  const SizedBox(height: 16),
                  FilledButton.icon(
                    onPressed: _reload,
                    icon: const Icon(Icons.refresh_rounded, size: 16),
                    label: const Text('Retry'),
                  ),
                ],
              ),
            ),
          );
        }

        final p = snapshot.data!;
        final cs = widget.currencySymbol;

        return RefreshIndicator(
          onRefresh: () async => _reload(),
          child: SingleChildScrollView(
            physics: const AlwaysScrollableScrollPhysics(),
            padding: const EdgeInsets.all(24),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                _buildHealthAlertBanner(p, cs),
                const SizedBox(height: 20),
                _buildExecutiveKpiGrid(p, cs),
                const SizedBox(height: 24),
                _buildCostCompositionSection(p, cs),
                const SizedBox(height: 24),
                _buildProgressGaugesSection(p, cs),
                const SizedBox(height: 24),
                LayoutBuilder(
                  builder: (context, constraints) {
                    final isDesktop = constraints.maxWidth >= 850;
                    if (isDesktop) {
                      return Row(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [
                          Expanded(child: _buildLaborDeepDiveCard(p, cs)),
                          const SizedBox(width: 20),
                          Expanded(child: _buildCashAndUnbilledCard(p, cs)),
                        ],
                      );
                    }
                    return Column(
                      children: [
                        _buildLaborDeepDiveCard(p, cs),
                        const SizedBox(height: 20),
                        _buildCashAndUnbilledCard(p, cs),
                      ],
                    );
                  },
                ),
              ],
            ),
          ),
        );
      },
    );
  }

  Widget _buildHealthAlertBanner(ProjectProfitability p, String cs) {
    if (p.isOverBudget) {
      final overrun = p.cost - p.revisedContractValue;
      return Container(
        padding: const EdgeInsets.all(16),
        decoration: BoxDecoration(
          color: Colors.red.withValues(alpha: 0.08),
          borderRadius: BorderRadius.circular(10),
          border: Border.all(color: Colors.red.withValues(alpha: 0.4)),
        ),
        child: Row(
          children: [
            Container(
              padding: const EdgeInsets.all(10),
              decoration: BoxDecoration(
                color: Colors.red.withValues(alpha: 0.15),
                borderRadius: BorderRadius.circular(8),
              ),
              child: const Icon(Icons.warning_amber_rounded, color: Colors.red, size: 24),
            ),
            const SizedBox(width: 16),
            Expanded(
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  const Text(
                    'Budget Overrun Detected',
                    style: TextStyle(fontWeight: FontWeight.bold, fontSize: 14, color: Colors.red),
                  ),
                  const SizedBox(height: 4),
                  Text(
                    'Total logged costs ($cs${p.cost.toStringAsFixed(2)}) exceed the revised contract value of $cs${p.revisedContractValue.toStringAsFixed(2)} by $cs${overrun.toStringAsFixed(2)}. Budget burn is at ${p.costBurnRatePercent.toStringAsFixed(1)}%.',
                    style: TextStyle(fontSize: 12.5, color: AppTheme.text),
                  ),
                ],
              ),
            ),
          ],
        ),
      );
    }

    if (p.isAtRisk) {
      return Container(
        padding: const EdgeInsets.all(16),
        decoration: BoxDecoration(
          color: Colors.amber.withValues(alpha: 0.08),
          borderRadius: BorderRadius.circular(10),
          border: Border.all(color: Colors.amber.withValues(alpha: 0.4)),
        ),
        child: Row(
          children: [
            Container(
              padding: const EdgeInsets.all(10),
              decoration: BoxDecoration(
                color: Colors.amber.withValues(alpha: 0.15),
                borderRadius: BorderRadius.circular(8),
              ),
              child: Icon(Icons.trending_down_rounded, color: Colors.amber[800], size: 24),
            ),
            const SizedBox(width: 16),
            Expanded(
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text(
                    'Financial Profitability Risk Alert',
                    style: TextStyle(fontWeight: FontWeight.bold, fontSize: 14, color: Colors.amber[900]),
                  ),
                  const SizedBox(height: 4),
                  Text(
                    'Gross profit margin is currently ${p.grossMarginPercent.toStringAsFixed(1)}% (under 10% threshold) or budget burn (${p.costBurnRatePercent.toStringAsFixed(1)}%) is outpacing invoicing progress (${p.invoicedProgressPercent.toStringAsFixed(1)}%). Review labor and procurement.',
                    style: TextStyle(fontSize: 12.5, color: AppTheme.text),
                  ),
                ],
              ),
            ),
          ],
        ),
      );
    }

    return Container(
      padding: const EdgeInsets.all(14),
      decoration: BoxDecoration(
        color: Colors.green.withValues(alpha: 0.06),
        borderRadius: BorderRadius.circular(10),
        border: Border.all(color: Colors.green.withValues(alpha: 0.3)),
      ),
      child: Row(
        children: [
          Container(
            padding: const EdgeInsets.all(8),
            decoration: BoxDecoration(
              color: Colors.green.withValues(alpha: 0.12),
              borderRadius: BorderRadius.circular(8),
            ),
            child: const Icon(Icons.check_circle_outline_rounded, color: Colors.green, size: 20),
          ),
          const SizedBox(width: 14),
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                const Text(
                  'Financial Health: Strong & Within Budget',
                  style: TextStyle(fontWeight: FontWeight.bold, fontSize: 13, color: Colors.green),
                ),
                const SizedBox(height: 2),
                Text(
                  'Job costs are tracking within contracted scope. Invoiced gross margin is ${p.grossMarginPercent.toStringAsFixed(1)}% with ${p.costBurnRatePercent.toStringAsFixed(1)}% of budget burned.',
                  style: TextStyle(fontSize: 12, color: AppTheme.muted),
                ),
              ],
            ),
          ),
        ],
      ),
    );
  }

  Widget _buildExecutiveKpiGrid(ProjectProfitability p, String cs) {
    return LayoutBuilder(
      builder: (context, constraints) {
        final crossAxisCount = constraints.maxWidth >= 1000 ? 6 : (constraints.maxWidth >= 650 ? 3 : 2);
        return GridView.count(
          shrinkWrap: true,
          physics: const NeverScrollableScrollPhysics(),
          crossAxisCount: crossAxisCount,
          crossAxisSpacing: 12,
          mainAxisSpacing: 12,
          childAspectRatio: 1.8,
          children: [
            _kpiCard(
              'Revised Scope',
              '$cs${p.revisedContractValue.toStringAsFixed(2)}',
              subtitle: p.revisedContractValue != p.contractValue ? 'Orig: $cs${p.contractValue.toStringAsFixed(0)}' : 'Contract Value',
              icon: Icons.assignment_outlined,
              accentColor: AppTheme.accent,
            ),
            _kpiCard(
              'Invoiced Revenue',
              '$cs${p.revenue.toStringAsFixed(2)}',
              subtitle: '${p.invoicedProgressPercent.toStringAsFixed(1)}% Billed',
              icon: Icons.receipt_long_rounded,
              accentColor: Colors.blue[600]!,
            ),
            _kpiCard(
              'Total Logged Cost',
              '$cs${p.cost.toStringAsFixed(2)}',
              subtitle: '${p.costBurnRatePercent.toStringAsFixed(1)}% Budget Burn',
              icon: Icons.account_balance_wallet_outlined,
              accentColor: p.isOverBudget ? Colors.red : Colors.orange[700]!,
            ),
            _kpiCard(
              'Invoiced Gross Margin',
              '$cs${p.profit.toStringAsFixed(2)}',
              subtitle: '${p.grossMarginPercent.toStringAsFixed(1)}% Margin',
              icon: Icons.savings_outlined,
              accentColor: p.profit >= 0 && p.grossMarginPercent >= 10 ? Colors.green : Colors.red,
            ),
            _kpiCard(
              'Projected (EAC)',
              '$cs${p.projectedProfit.toStringAsFixed(2)}',
              subtitle: '${p.projectedMarginPercent.toStringAsFixed(1)}% Margin',
              icon: Icons.trending_up_rounded,
              accentColor: p.projectedProfit >= 0 ? Colors.teal : Colors.red,
            ),
            _kpiCard(
              'Cash Collected',
              '$cs${p.cashCollected.toStringAsFixed(2)}',
              subtitle: '${p.cashRealizationPercent.toStringAsFixed(0)}% Realized',
              icon: Icons.paid_outlined,
              accentColor: Colors.indigo,
            ),
          ],
        );
      },
    );
  }

  Widget _kpiCard(String title, String val, {required String subtitle, required IconData icon, required Color accentColor}) {
    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 12),
      decoration: BoxDecoration(
        color: AppTheme.surface,
        borderRadius: BorderRadius.circular(10),
        border: Border.all(color: AppTheme.border),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        mainAxisAlignment: MainAxisAlignment.center,
        children: [
          Row(
            children: [
              Icon(icon, size: 16, color: accentColor),
              const SizedBox(width: 6),
              Expanded(
                child: Text(
                  title,
                  style: TextStyle(fontSize: 11, color: AppTheme.muted, fontWeight: FontWeight.w500),
                  maxLines: 1,
                  overflow: TextOverflow.ellipsis,
                ),
              ),
            ],
          ),
          const SizedBox(height: 6),
          Text(
            val,
            style: TextStyle(
              fontSize: 15,
              fontWeight: FontWeight.bold,
              color: AppTheme.text,
              fontFeatures: const [FontFeature.tabularFigures()],
            ),
            maxLines: 1,
            overflow: TextOverflow.ellipsis,
          ),
          const SizedBox(height: 2),
          Text(
            subtitle,
            style: TextStyle(fontSize: 10.5, color: AppTheme.muted),
            maxLines: 1,
            overflow: TextOverflow.ellipsis,
          ),
        ],
      ),
    );
  }

  Widget _buildCostCompositionSection(ProjectProfitability p, String cs) {
    final cb = p.costBreakdown;
    final total = p.cost > 0 ? p.cost : 1.0;

    final laborShare = (cb.labor / total).clamp(0.0, 1.0);
    final materialShare = (cb.materials / total).clamp(0.0, 1.0);
    final equipmentShare = (cb.equipment / total).clamp(0.0, 1.0);
    final subconShare = (cb.subcontractor / total).clamp(0.0, 1.0);
    final travelReimbShare = ((cb.travel + cb.reimbursements) / total).clamp(0.0, 1.0);
    final overheadOtherShare = ((cb.overhead + cb.other) / total).clamp(0.0, 1.0);

    return Container(
      padding: const EdgeInsets.all(20),
      decoration: BoxDecoration(
        color: AppTheme.surface,
        borderRadius: BorderRadius.circular(12),
        border: Border.all(color: AppTheme.border),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Row(
            children: [
              Icon(Icons.pie_chart_outline_rounded, size: 20, color: AppTheme.accent),
              const SizedBox(width: 8),
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text('Cost Breakdown & Composition',
                        style: TextStyle(fontWeight: FontWeight.bold, fontSize: 15, color: AppTheme.text)),
                    Text('Multi-source aggregation across timesheets, direct expenses, and employee claims',
                        style: TextStyle(fontSize: 11.5, color: AppTheme.muted)),
                  ],
                ),
              ),
              Text(
                'Total: $cs${p.cost.toStringAsFixed(2)}',
                style: TextStyle(
                  fontWeight: FontWeight.bold,
                  fontSize: 14,
                  color: AppTheme.text,
                  fontFeatures: const [FontFeature.tabularFigures()],
                ),
              ),
            ],
          ),
          const SizedBox(height: 16),
          // Stacked Segmented Bar
          ClipRRect(
            borderRadius: BorderRadius.circular(6),
            child: SizedBox(
              height: 12,
              child: Row(
                children: [
                  if (laborShare > 0)
                    Expanded(flex: (laborShare * 1000).toInt(), child: Container(color: Colors.blue[600])),
                  if (materialShare > 0)
                    Expanded(flex: (materialShare * 1000).toInt(), child: Container(color: Colors.amber[700])),
                  if (equipmentShare > 0)
                    Expanded(flex: (equipmentShare * 1000).toInt(), child: Container(color: Colors.teal[600])),
                  if (subconShare > 0)
                    Expanded(flex: (subconShare * 1000).toInt(), child: Container(color: Colors.purple[600])),
                  if (travelReimbShare > 0)
                    Expanded(flex: (travelReimbShare * 1000).toInt(), child: Container(color: Colors.green[600])),
                  if (overheadOtherShare > 0)
                    Expanded(flex: (overheadOtherShare * 1000).toInt(), child: Container(color: Colors.grey[500])),
                  if (p.cost == 0)
                    Expanded(child: Container(color: AppTheme.border)),
                ],
              ),
            ),
          ),
          const SizedBox(height: 18),
          // Category Items Grid
          LayoutBuilder(builder: (context, constraints) {
            final cols = constraints.maxWidth >= 750 ? 3 : 2;
            return GridView.count(
              shrinkWrap: true,
              physics: const NeverScrollableScrollPhysics(),
              crossAxisCount: cols,
              crossAxisSpacing: 14,
              mainAxisSpacing: 12,
              childAspectRatio: 3.2,
              children: [
                _costCategoryTile(
                  'Labor & Timesheets',
                  cb.labor,
                  cs,
                  Colors.blue[600]!,
                  detail: 'Timesheets: $cs${cb.timesheetLabor.toStringAsFixed(0)} + Direct: $cs${cb.directLaborExpense.toStringAsFixed(0)}',
                ),
                _costCategoryTile(
                  'Materials & Supplies',
                  cb.materials,
                  cs,
                  Colors.amber[700]!,
                ),
                _costCategoryTile(
                  'Equipment & Machinery',
                  cb.equipment,
                  cs,
                  Colors.teal[600]!,
                ),
                _costCategoryTile(
                  'Subcontractors',
                  cb.subcontractor,
                  cs,
                  Colors.purple[600]!,
                ),
                _costCategoryTile(
                  'Travel & Claims',
                  cb.travel + cb.reimbursements,
                  cs,
                  Colors.green[600]!,
                  detail: 'Reimbursements: $cs${cb.reimbursements.toStringAsFixed(0)}',
                ),
                _costCategoryTile(
                  'Overhead & Operations',
                  cb.overhead + cb.other,
                  cs,
                  Colors.grey[600]!,
                ),
              ],
            );
          }),
        ],
      ),
    );
  }

  Widget _costCategoryTile(String title, double amount, String cs, Color dotColor, {String? detail}) {
    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 8),
      decoration: BoxDecoration(
        color: AppTheme.bg,
        borderRadius: BorderRadius.circular(8),
        border: Border.all(color: AppTheme.border),
      ),
      child: Row(
        children: [
          Container(
            width: 10,
            height: 10,
            decoration: BoxDecoration(color: dotColor, shape: BoxShape.circle),
          ),
          const SizedBox(width: 10),
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              mainAxisAlignment: MainAxisAlignment.center,
              children: [
                Text(title, style: TextStyle(fontSize: 11, color: AppTheme.muted), maxLines: 1, overflow: TextOverflow.ellipsis),
                const SizedBox(height: 1),
                Text(
                  '$cs${amount.toStringAsFixed(2)}',
                  style: TextStyle(
                    fontWeight: FontWeight.bold,
                    fontSize: 13,
                    color: AppTheme.text,
                    fontFeatures: const [FontFeature.tabularFigures()],
                  ),
                  maxLines: 1,
                  overflow: TextOverflow.ellipsis,
                ),
                if (detail != null) ...[
                  const SizedBox(height: 1),
                  Text(detail, style: TextStyle(fontSize: 9.5, color: AppTheme.muted), maxLines: 1, overflow: TextOverflow.ellipsis),
                ],
              ],
            ),
          ),
        ],
      ),
    );
  }

  Widget _buildProgressGaugesSection(ProjectProfitability p, String cs) {
    return Container(
      padding: const EdgeInsets.all(20),
      decoration: BoxDecoration(
        color: AppTheme.surface,
        borderRadius: BorderRadius.circular(12),
        border: Border.all(color: AppTheme.border),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Row(
            children: [
              Icon(Icons.speed_rounded, size: 20, color: AppTheme.accent),
              const SizedBox(width: 8),
              Text('Financial Velocity & Budget Burn',
                  style: TextStyle(fontWeight: FontWeight.bold, fontSize: 15, color: AppTheme.text)),
            ],
          ),
          const SizedBox(height: 16),
          _gaugeBar(
            'Invoiced Scope Progress',
            p.invoicedProgressPercent,
            '$cs${p.revenue.toStringAsFixed(2)} of $cs${p.revisedContractValue.toStringAsFixed(2)}',
            Colors.blue[600]!,
          ),
          const SizedBox(height: 14),
          _gaugeBar(
            'Cost Budget Burn Rate',
            p.costBurnRatePercent,
            '$cs${p.cost.toStringAsFixed(2)} of $cs${p.revisedContractValue.toStringAsFixed(2)}',
            p.isOverBudget ? Colors.red : (p.costBurnRatePercent > 90 ? Colors.amber[800]! : Colors.orange[700]!),
          ),
          const SizedBox(height: 14),
          _gaugeBar(
            'Cash Realization Rate',
            p.cashRealizationPercent,
            '$cs${p.cashCollected.toStringAsFixed(2)} of $cs${p.revenue.toStringAsFixed(2)} billed',
            Colors.green[600]!,
          ),
        ],
      ),
    );
  }

  Widget _gaugeBar(String label, double percent, String details, Color barColor) {
    final clamped = (percent / 100.0).clamp(0.0, 1.0);
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Row(
          mainAxisAlignment: MainAxisAlignment.spaceBetween,
          children: [
            Text(label, style: TextStyle(fontSize: 12, fontWeight: FontWeight.w600, color: AppTheme.text)),
            Text(
              '${percent.toStringAsFixed(1)}% ($details)',
              style: TextStyle(
                fontSize: 11.5,
                color: AppTheme.muted,
                fontFeatures: const [FontFeature.tabularFigures()],
              ),
            ),
          ],
        ),
        const SizedBox(height: 6),
        ClipRRect(
          borderRadius: BorderRadius.circular(4),
          child: LinearProgressIndicator(
            value: clamped,
            minHeight: 8,
            backgroundColor: AppTheme.border,
            valueColor: AlwaysStoppedAnimation<Color>(barColor),
          ),
        ),
      ],
    );
  }

  Widget _buildLaborDeepDiveCard(ProjectProfitability p, String cs) {
    return Container(
      padding: const EdgeInsets.all(20),
      decoration: BoxDecoration(
        color: AppTheme.surface,
        borderRadius: BorderRadius.circular(12),
        border: Border.all(color: AppTheme.border),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Row(
            children: [
              Icon(Icons.people_outline_rounded, size: 20, color: Colors.blue[600]),
              const SizedBox(width: 8),
              Expanded(
                child: Text('Labor & Timesheet Metrics',
                    style: TextStyle(fontWeight: FontWeight.bold, fontSize: 15, color: AppTheme.text)),
              ),
              OutlinedButton.icon(
                onPressed: () {
                  Navigator.of(context).push(
                    MaterialPageRoute(
                      builder: (_) => TimesheetsScreen(initialProjectId: p.projectId),
                    ),
                  );
                },
                icon: const Icon(Icons.open_in_new_rounded, size: 14),
                label: const Text('Timesheets', style: TextStyle(fontSize: 11)),
                style: OutlinedButton.styleFrom(
                  padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 6),
                  minimumSize: Size.zero,
                  tapTargetSize: MaterialTapTargetSize.shrinkWrap,
                ),
              ),
            ],
          ),
          const SizedBox(height: 16),
          _detailRow('Total Logged Hours', '${p.laborHours.totalHours.toStringAsFixed(1)} hrs'),
          _detailRow('Regular Hours', '${p.laborHours.regularHours.toStringAsFixed(1)} hrs'),
          _detailRow('Overtime Hours', '${p.laborHours.overtimeHours.toStringAsFixed(1)} hrs'),
          _detailRow('Approved Timesheets', '${p.timesheetsCount} entries'),
          const Divider(height: 20),
          _detailRow('Timesheet Labor Cost', '$cs${p.costBreakdown.timesheetLabor.toStringAsFixed(2)}'),
          _detailRow('Direct Expense Labor', '$cs${p.costBreakdown.directLaborExpense.toStringAsFixed(2)}'),
          _detailRow('Total Labor Cost', '$cs${p.costBreakdown.labor.toStringAsFixed(2)}', isBold: true),
        ],
      ),
    );
  }

  Widget _buildCashAndUnbilledCard(ProjectProfitability p, String cs) {
    return Container(
      padding: const EdgeInsets.all(20),
      decoration: BoxDecoration(
        color: AppTheme.surface,
        borderRadius: BorderRadius.circular(12),
        border: Border.all(color: AppTheme.border),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Row(
            children: [
              Icon(Icons.account_balance_outlined, size: 20, color: Colors.indigo[600]),
              const SizedBox(width: 8),
              Text('Receivables, Retention & Commitments',
                  style: TextStyle(fontWeight: FontWeight.bold, fontSize: 15, color: AppTheme.text)),
            ],
          ),
          const SizedBox(height: 16),
          _detailRow('Invoiced Revenue', '$cs${p.revenue.toStringAsFixed(2)}'),
          _detailRow('Cash Collected', '$cs${p.cashCollected.toStringAsFixed(2)}'),
          _detailRow('Outstanding Receivable', '$cs${p.outstandingReceivable.toStringAsFixed(2)}', color: Colors.orange[800]),
          _detailRow('Contract Retention Held', '$cs${p.retentionHeld.toStringAsFixed(2)}', color: Colors.amber[900]),
          const Divider(height: 20),
          _detailRow('Unbilled WIP (Timesheets/Milestones)', '$cs${p.unbilledWork.toStringAsFixed(2)}'),
          _detailRow('Subcontractor Commitments', '$cs${p.subcontractorCommitments.toStringAsFixed(2)}'),
          _detailRow('Expense Claims Logged', '${p.reimbursementsCount} claims ($cs${p.costBreakdown.reimbursements.toStringAsFixed(2)})'),
        ],
      ),
    );
  }

  Widget _detailRow(String title, String val, {bool isBold = false, Color? color}) {
    return Padding(
      padding: const EdgeInsets.symmetric(vertical: 4),
      child: Row(
        mainAxisAlignment: MainAxisAlignment.spaceBetween,
        children: [
          Text(title, style: TextStyle(fontSize: 12.5, color: AppTheme.muted)),
          Text(
            val,
            style: TextStyle(
              fontSize: 12.5,
              fontWeight: isBold ? FontWeight.bold : FontWeight.w600,
              color: color ?? AppTheme.text,
              fontFeatures: const [FontFeature.tabularFigures()],
            ),
          ),
        ],
      ),
    );
  }
}

// ─────────────────────────────────────────────────────────
//  Organization-Wide Portfolio Profitability Section
// ─────────────────────────────────────────────────────────

class _PortfolioProfitabilitySection extends StatefulWidget {
  final String currencySymbol;
  final ValueChanged<int> onSelectProjectId;

  const _PortfolioProfitabilitySection({
    required this.currencySymbol,
    required this.onSelectProjectId,
  });

  @override
  State<_PortfolioProfitabilitySection> createState() => _PortfolioProfitabilitySectionState();
}

class _PortfolioProfitabilitySectionState extends State<_PortfolioProfitabilitySection> {
  late Future<PortfolioProfitabilitySummary> _future;

  @override
  void initState() {
    super.initState();
    _reload();
  }

  void _reload() {
    setState(() {
      _future = Database.getPortfolioProfitability();
    });
  }

  @override
  Widget build(BuildContext context) {
    return FutureBuilder<PortfolioProfitabilitySummary>(
      future: _future,
      builder: (context, snapshot) {
        if (snapshot.connectionState == ConnectionState.waiting) {
          return const Padding(
            padding: EdgeInsets.all(60),
            child: Center(child: CircularProgressIndicator()),
          );
        }
        if (snapshot.hasError) {
          return Center(
            child: Padding(
              padding: const EdgeInsets.all(32),
              child: Column(
                children: [
                  Icon(Icons.error_outline_rounded, size: 40, color: Colors.red[400]),
                  const SizedBox(height: 12),
                  Text('Failed to load portfolio profitability',
                      style: TextStyle(fontWeight: FontWeight.bold, color: AppTheme.text)),
                  const SizedBox(height: 12),
                  FilledButton(onPressed: _reload, child: const Text('Retry')),
                ],
              ),
            ),
          );
        }

        final summary = snapshot.data!;
        final cs = widget.currencySymbol;

        return Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            // Top Portfolio Metric Cards
            LayoutBuilder(builder: (context, constraints) {
              final cols = constraints.maxWidth >= 950 ? 5 : (constraints.maxWidth >= 600 ? 3 : 2);
              return GridView.count(
                shrinkWrap: true,
                physics: const NeverScrollableScrollPhysics(),
                crossAxisCount: cols,
                crossAxisSpacing: 14,
                mainAxisSpacing: 14,
                childAspectRatio: 2.0,
                children: [
                  _summaryKpi('Portfolio Scope', '$cs${summary.portfolioRevisedContractValue.toStringAsFixed(2)}',
                      'Across ${summary.totalProjects} Projects', Icons.business_center_outlined, AppTheme.accent),
                  _summaryKpi('Billed Revenue', '$cs${summary.portfolioRevenue.toStringAsFixed(2)}',
                      'Cash: $cs${summary.portfolioCashCollected.toStringAsFixed(2)}', Icons.receipt_long_rounded, Colors.blue[600]!),
                  _summaryKpi('Total Job Costs', '$cs${summary.portfolioCost.toStringAsFixed(2)}',
                      'Burn: ${summary.portfolioBurnRatePercent.toStringAsFixed(1)}%', Icons.payments_outlined, Colors.orange[700]!),
                  _summaryKpi('Portfolio Profit', '$cs${summary.portfolioProfit.toStringAsFixed(2)}',
                      '${summary.portfolioMarginPercent.toStringAsFixed(1)}% Gross Margin', Icons.savings_outlined,
                      summary.portfolioProfit >= 0 ? Colors.green : Colors.red),
                  _summaryKpi('Health Status', '${summary.atRiskProjectsCount} At-Risk',
                      '${summary.overBudgetProjectsCount} Over Budget', Icons.health_and_safety_outlined,
                      summary.overBudgetProjectsCount > 0 ? Colors.red : (summary.atRiskProjectsCount > 0 ? Colors.amber[800]! : Colors.green)),
                ],
              );
            }),
            const SizedBox(height: 24),
            // Portfolio Table
            Container(
              decoration: BoxDecoration(
                color: AppTheme.surface,
                borderRadius: BorderRadius.circular(12),
                border: Border.all(color: AppTheme.border),
              ),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.stretch,
                children: [
                  Padding(
                    padding: const EdgeInsets.symmetric(horizontal: 20, vertical: 16),
                    child: Row(
                      mainAxisAlignment: MainAxisAlignment.spaceBetween,
                      children: [
                        Column(
                          crossAxisAlignment: CrossAxisAlignment.start,
                          children: [
                            Text('Project Financial Health & Job Costing Ledger',
                                style: TextStyle(fontWeight: FontWeight.bold, fontSize: 15, color: AppTheme.text)),
                            Text('Click any project row to inspect its full job cost breakdown and timesheets',
                                style: TextStyle(fontSize: 12, color: AppTheme.muted)),
                          ],
                        ),
                        IconButton(
                          icon: const Icon(Icons.refresh_rounded, size: 18),
                          onPressed: _reload,
                          tooltip: 'Refresh Ledger',
                        ),
                      ],
                    ),
                  ),
                  const Divider(height: 1),
                  SingleChildScrollView(
                    scrollDirection: Axis.horizontal,
                    child: DataTable(
                      headingRowColor: WidgetStateProperty.all(AppTheme.bg),
                      headingTextStyle: TextStyle(fontWeight: FontWeight.w600, fontSize: 12, color: AppTheme.muted),
                      dataTextStyle: TextStyle(fontSize: 13, color: AppTheme.text),
                      columns: const [
                        DataColumn(label: Text('Project')),
                        DataColumn(label: Text('Status')),
                        DataColumn(label: Text('Contract Scope'), numeric: true),
                        DataColumn(label: Text('Invoiced Revenue'), numeric: true),
                        DataColumn(label: Text('Total Cost'), numeric: true),
                        DataColumn(label: Text('Gross Margin'), numeric: true),
                        DataColumn(label: Text('Cost Burn Rate')),
                        DataColumn(label: Text('Health')),
                      ],
                      rows: summary.projects.map((p) {
                        return DataRow(
                          onSelectChanged: (_) => widget.onSelectProjectId(p.id),
                          cells: [
                            DataCell(
                              Row(
                                children: [
                                  Icon(Icons.folder_outlined, size: 16, color: AppTheme.muted),
                                  const SizedBox(width: 8),
                                  Text(p.name, style: const TextStyle(fontWeight: FontWeight.w600)),
                                ],
                              ),
                            ),
                            DataCell(_buildStatusChip(p.status)),
                            DataCell(Text(
                              '$cs${p.revisedContractValue.toStringAsFixed(2)}',
                              style: const TextStyle(fontFeatures: [FontFeature.tabularFigures()]),
                            )),
                            DataCell(Text(
                              '$cs${p.revenue.toStringAsFixed(2)}',
                              style: const TextStyle(fontFeatures: [FontFeature.tabularFigures()]),
                            )),
                            DataCell(Text(
                              '$cs${p.cost.toStringAsFixed(2)}',
                              style: const TextStyle(fontFeatures: [FontFeature.tabularFigures()]),
                            )),
                            DataCell(
                              Text(
                                '$cs${p.profit.toStringAsFixed(2)} (${p.grossMarginPercent.toStringAsFixed(1)}%)',
                                style: TextStyle(
                                  fontWeight: FontWeight.bold,
                                  color: p.profit >= 0 && p.grossMarginPercent >= 10 ? Colors.green : Colors.red,
                                  fontFeatures: const [FontFeature.tabularFigures()],
                                ),
                              ),
                            ),
                            DataCell(
                              SizedBox(
                                width: 100,
                                child: Column(
                                  mainAxisAlignment: MainAxisAlignment.center,
                                  crossAxisAlignment: CrossAxisAlignment.start,
                                  children: [
                                    Text('${p.costBurnRatePercent.toStringAsFixed(1)}%',
                                        style: TextStyle(fontSize: 11, color: AppTheme.muted)),
                                    const SizedBox(height: 2),
                                    ClipRRect(
                                      borderRadius: BorderRadius.circular(2),
                                      child: LinearProgressIndicator(
                                        value: (p.costBurnRatePercent / 100.0).clamp(0.0, 1.0),
                                        minHeight: 4,
                                        backgroundColor: AppTheme.border,
                                        valueColor: AlwaysStoppedAnimation<Color>(
                                          p.isOverBudget ? Colors.red : (p.costBurnRatePercent > 90 ? Colors.amber[800]! : Colors.green),
                                        ),
                                      ),
                                    ),
                                  ],
                                ),
                              ),
                            ),
                            DataCell(
                              _healthBadge(p),
                            ),
                          ],
                        );
                      }).toList(),
                    ),
                  ),
                ],
              ),
            ),
          ],
        );
      },
    );
  }

  Widget _healthBadge(PortfolioProjectProfitability p) {
    if (p.isOverBudget) {
      return Container(
        padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 3),
        decoration: BoxDecoration(
          color: Colors.red.withValues(alpha: 0.1),
          borderRadius: BorderRadius.circular(4),
          border: Border.all(color: Colors.red.withValues(alpha: 0.4)),
        ),
        child: const Text('OVER BUDGET', style: TextStyle(fontSize: 10, fontWeight: FontWeight.bold, color: Colors.red)),
      );
    }
    if (p.isAtRisk) {
      return Container(
        padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 3),
        decoration: BoxDecoration(
          color: Colors.amber.withValues(alpha: 0.1),
          borderRadius: BorderRadius.circular(4),
          border: Border.all(color: Colors.amber.withValues(alpha: 0.4)),
        ),
        child: Text('AT RISK', style: TextStyle(fontSize: 10, fontWeight: FontWeight.bold, color: Colors.amber[900])),
      );
    }
    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 3),
      decoration: BoxDecoration(
        color: Colors.green.withValues(alpha: 0.1),
        borderRadius: BorderRadius.circular(4),
        border: Border.all(color: Colors.green.withValues(alpha: 0.4)),
      ),
      child: const Text('HEALTHY', style: TextStyle(fontSize: 10, fontWeight: FontWeight.bold, color: Colors.green)),
    );
  }

  Widget _buildStatusChip(String status) {
    final s = status.toLowerCase();
    final isCompleted = s == 'completed';
    final isPaused = s == 'paused';
    final statusColor = isCompleted
        ? const Color(0xFF2563EB)
        : isPaused
            ? const Color(0xFFD97706)
            : const Color(0xFF16A34A);
    final statusBg = isCompleted
        ? const Color(0xFFEFF6FF)
        : isPaused
            ? const Color(0xFFFEF3C7)
            : const Color(0xFFDCFCE7);

    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 3.5),
      decoration: BoxDecoration(
        color: statusBg,
        borderRadius: BorderRadius.circular(12),
      ),
      child: Text(
        status.toUpperCase(),
        style: TextStyle(
          fontSize: 10,
          fontWeight: FontWeight.w700,
          letterSpacing: 0.4,
          color: statusColor,
        ),
      ),
    );
  }

  Widget _summaryKpi(String label, String value, String sub, IconData icon, Color color) {
    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 12),
      decoration: BoxDecoration(
        color: AppTheme.surface,
        borderRadius: BorderRadius.circular(10),
        border: Border.all(color: AppTheme.border),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        mainAxisAlignment: MainAxisAlignment.center,
        children: [
          Row(
            children: [
              Icon(icon, size: 16, color: color),
              const SizedBox(width: 6),
              Expanded(
                child: Text(
                  label,
                  style: TextStyle(fontSize: 11, color: AppTheme.muted, fontWeight: FontWeight.w500),
                  maxLines: 1,
                  overflow: TextOverflow.ellipsis,
                ),
              ),
            ],
          ),
          const SizedBox(height: 6),
          Text(
            value,
            style: TextStyle(
              fontSize: 15,
              fontWeight: FontWeight.bold,
              color: AppTheme.text,
              fontFeatures: const [FontFeature.tabularFigures()],
            ),
            maxLines: 1,
            overflow: TextOverflow.ellipsis,
          ),
          const SizedBox(height: 2),
          Text(
            sub,
            style: TextStyle(fontSize: 10.5, color: AppTheme.muted),
            maxLines: 1,
            overflow: TextOverflow.ellipsis,
          ),
        ],
      ),
    );
  }
}


class _ProjectListRow extends StatefulWidget {
  final Project project;
  final String clientName;
  final VoidCallback onTap;
  final VoidCallback onDelete;
  final String currencySymbol;

  const _ProjectListRow({
    required this.project,
    required this.clientName,
    required this.onTap,
    required this.onDelete,
    required this.currencySymbol,
  });

  @override
  State<_ProjectListRow> createState() => _ProjectListRowState();
}

class _ProjectListRowState extends State<_ProjectListRow> {
  bool _hovered = false;

  @override
  Widget build(BuildContext context) {
    final p = widget.project;
    final numFmt = NumberFormat.currency(symbol: widget.currencySymbol, decimalDigits: 0);
    final dateFmt = DateFormat('MMM d, yyyy');

    final isCompleted = p.status.toLowerCase() == 'completed';
    final isPaused = p.status.toLowerCase() == 'paused';
    final statusColor = isCompleted
        ? const Color(0xFF2563EB)
        : isPaused
            ? const Color(0xFFD97706)
            : const Color(0xFF16A34A);
    final statusBg = isCompleted
        ? const Color(0xFFEFF6FF)
        : isPaused
            ? const Color(0xFFFEF3C7)
            : const Color(0xFFDCFCE7);

    String? deadlineText;
    Color? deadlineColor;
    if (p.endDate != null) {
      final days = p.endDate!.difference(DateTime.now()).inDays;
      if (isCompleted) {
        deadlineText = 'Ended ${dateFmt.format(p.endDate!)}';
      } else if (days < 0) {
        deadlineText = 'Overdue by ${-days}d';
        deadlineColor = Colors.red.shade700;
      } else if (days == 0) {
        deadlineText = 'Due Today';
        deadlineColor = Colors.orange.shade800;
      } else if (days <= 14) {
        deadlineText = 'Due in ${days}d';
        deadlineColor = Colors.amber.shade900;
      } else {
        deadlineText = 'Target: ${dateFmt.format(p.endDate!)}';
      }
    }

    return MouseRegion(
      onEnter: (_) => setState(() => _hovered = true),
      onExit: (_) => setState(() => _hovered = false),
      child: InkWell(
        onTap: widget.onTap,
        child: Container(
          color: _hovered ? AppTheme.hover : Colors.transparent,
          padding: const EdgeInsets.symmetric(horizontal: AppSpace.xl, vertical: AppSpace.lg),
          child: Row(
            children: [
              // Avatar & Name
              Expanded(
                flex: 3,
                child: Row(
                  children: [
                    Container(
                      width: 44,
                      height: 44,
                      decoration: BoxDecoration(
                        color: Theme.of(context).colorScheme.primaryContainer,
                        shape: BoxShape.circle,
                      ),
                      alignment: Alignment.center,
                      child: Text(
                        p.name.isNotEmpty ? p.name.substring(0, 1).toUpperCase() : 'P',
                        style: TextStyle(
                          fontWeight: FontWeight.w700,
                          fontSize: 14,
                          color: Theme.of(context).colorScheme.primary,
                        ),
                      ),
                    ),
                    const SizedBox(width: 16),
                    Expanded(
                      child: Column(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [
                          Text(
                            p.name,
                            style: const TextStyle(fontWeight: FontWeight.w600, fontSize: 15),
                            maxLines: 1,
                            overflow: TextOverflow.ellipsis,
                          ),
                          const SizedBox(height: 2),
                          Text(
                            widget.clientName,
                            style: TextStyle(color: AppTheme.muted, fontSize: 12.5),
                            maxLines: 1,
                            overflow: TextOverflow.ellipsis,
                          ),
                        ],
                      ),
                    ),
                  ],
                ),
              ),
              const SizedBox(width: 16),
              // Contract Value
              Expanded(
                flex: 2,
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text(
                      'CONTRACT VALUE',
                      style: TextStyle(fontSize: 10, fontWeight: FontWeight.w700, color: AppTheme.muted, letterSpacing: 0.5),
                    ),
                    const SizedBox(height: 4),
                    Text(
                      numFmt.format(p.contractValue),
                      style: const TextStyle(fontSize: 14, fontWeight: FontWeight.bold),
                    ),
                  ],
                ),
              ),
              const SizedBox(width: 16),
              // Deadline
              Expanded(
                flex: 2,
                child: deadlineText != null
                    ? Column(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [
                          Row(
                            children: [
                              Icon(Icons.calendar_today_outlined, size: 12, color: deadlineColor ?? AppTheme.muted),
                              const SizedBox(width: 4),
                              Text(
                                deadlineText,
                                style: TextStyle(
                                  fontSize: 12,
                                  fontWeight: FontWeight.w500,
                                  color: deadlineColor ?? AppTheme.text,
                                ),
                              ),
                            ],
                          ),
                        ],
                      )
                    : const SizedBox.shrink(),
              ),
              const SizedBox(width: 16),
              // Status
              Expanded(
                flex: 1,
                child: Align(
                  alignment: Alignment.centerLeft,
                  child: Container(
                    padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 3),
                    decoration: BoxDecoration(
                      color: statusBg,
                      borderRadius: BorderRadius.circular(4),
                    ),
                    child: Text(
                      p.status.toUpperCase(),
                      style: TextStyle(fontSize: 10, fontWeight: FontWeight.bold, color: statusColor),
                    ),
                  ),
                ),
              ),
              // Actions
              SizedBox(
                width: 50,
                child: Align(
                  alignment: Alignment.centerRight,
                  child: PopupMenuButton<String>(
                    icon: Icon(Icons.more_vert, size: 20, color: AppTheme.muted),
                    padding: EdgeInsets.zero,
                    constraints: const BoxConstraints(),
                    tooltip: 'Actions',
                    itemBuilder: (ctx) => [
                      if (auth.isAdmin)
                        const PopupMenuItem(
                          value: 'delete',
                          child: Row(
                            children: [
                              Icon(Icons.delete_outline, size: 16, color: Colors.red),
                              SizedBox(width: 8),
                              Text('Delete Project', style: TextStyle(fontSize: 12.5, color: Colors.red)),
                            ],
                          ),
                        ),
                    ],
                    onSelected: (action) {
                      if (action == 'delete') widget.onDelete();
                    },
                  ),
                ),
              ),
            ],
          ),
        ),
      ),
    );
  }
}
