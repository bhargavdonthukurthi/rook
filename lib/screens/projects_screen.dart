import 'package:flutter/material.dart';
import 'package:intl/intl.dart';
import '../models/models.dart';
import '../services/database.dart';
import '../services/session.dart';
import '../theme/app_theme.dart';
import '../widgets/common.dart';
import 'invoice_form_screen.dart';
import 'invoice_detail_screen.dart';

class ProjectsScreen extends StatefulWidget {
  const ProjectsScreen({super.key});

  @override
  State<ProjectsScreen> createState() => _ProjectsScreenState();
}

class _ProjectsScreenState extends State<ProjectsScreen> {
  Future<List<Project>>? _futureProjects;
  List<Client> _clients = [];
  Project? _activeProject;
  int _activeTab = 0; // 0: Milestones, 1: Expenses, 2: Retention
  Organization? _org;
  String _search = '';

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
    return match.isNotEmpty ? match.first.name : 'Unknown Client';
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
      actions: [
        SizedBox(
          width: 240,
          child: TextField(
            decoration: InputDecoration(
              hintText: 'Search by project or client…',
              prefixIcon: const Icon(Icons.search, size: 18),
              isDense: true,
              contentPadding: const EdgeInsets.symmetric(vertical: 10, horizontal: 12),
              border: OutlineInputBorder(
                borderRadius: BorderRadius.circular(8),
                borderSide: BorderSide(color: AppTheme.border),
              ),
              enabledBorder: OutlineInputBorder(
                borderRadius: BorderRadius.circular(8),
                borderSide: BorderSide(color: AppTheme.border),
              ),
            ),
            onChanged: (v) => setState(() => _search = v.toLowerCase()),
          ),
        ),
        const SizedBox(width: 12),
        ElevatedButton.icon(
          onPressed: _addProject,
          icon: const Icon(Icons.add, size: 18),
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

          return GridView.builder(
            shrinkWrap: true,
            physics: const NeverScrollableScrollPhysics(),
            gridDelegate: const SliverGridDelegateWithMaxCrossAxisExtent(
              maxCrossAxisExtent: 400,
              crossAxisSpacing: 18,
              mainAxisSpacing: 18,
              mainAxisExtent: 220,
            ),
            itemCount: list.length,
            itemBuilder: (context, idx) {
              final p = list[idx];
              return _ProjectCard(
                project: p,
                clientName: _getClientName(p.clientId),
                currencySymbol: _currency,
                onTap: () {
                  setState(() {
                    _activeProject = p;
                    _activeTab = 0;
                  });
                },
                onDelete: () => _deleteProject(p),
              );
            },
          );
        },
      ),
    );
  }

  // ─────────────────────────────────────────────────────────
  //  Detail View
  // ─────────────────────────────────────────────────────────

  Widget _buildDetailView() {
    final p = _activeProject!;
    final clientName = _getClientName(p.clientId);

    return Scaffold(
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
          children: [
            Text(p.name, style: TextStyle(fontSize: 16, fontWeight: FontWeight.bold, color: AppTheme.text)),
            Text(clientName, style: TextStyle(fontSize: 12, color: AppTheme.muted)),
          ],
        ),
        actions: [
          IconButton(
            icon: const Icon(Icons.edit_outlined),
            onPressed: () => _editProject(p),
          ),
        ],
      ),
      body: SingleChildScrollView(
        padding: const EdgeInsets.all(24),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            // Financial Status Bar Card
            _ProjectSummaryCard(projectId: p.id!, contractValue: p.contractValue, currencySymbol: _currency),
            const SizedBox(height: 24),

            // Tab bar
            Container(
              decoration: BoxDecoration(
                border: Border(bottom: BorderSide(color: AppTheme.border)),
              ),
              child: Row(
                children: [
                  _tabHeader(0, 'Milestones & Invoicing', Icons.flag_outlined),
                  _tabHeader(1, 'Expenses & Costs', Icons.payments_outlined),
                  _tabHeader(2, 'Retention Ledger', Icons.history_toggle_off_outlined),
                ],
              ),
            ),
            const SizedBox(height: 20),

            // Tab Contents
            if (_activeTab == 0) _buildMilestonesTab(),
            if (_activeTab == 1) _buildExpensesTab(),
            if (_activeTab == 2) _buildRetentionTab(),
          ],
        ),
      ),
    );
  }

  Widget _tabHeader(int index, String label, IconData icon) {
    final active = _activeTab == index;
    return InkWell(
      onTap: () => setState(() => _activeTab = index),
      child: Container(
        padding: const EdgeInsets.symmetric(horizontal: 20, vertical: 12),
        decoration: BoxDecoration(
          border: Border(
            bottom: BorderSide(
              color: active ? AppTheme.accent : Colors.transparent,
              width: 2,
            ),
          ),
        ),
        child: Row(
          children: [
            Icon(icon, size: 18, color: active ? AppTheme.accent : AppTheme.muted),
            const SizedBox(width: 8),
            Text(
              label,
              style: TextStyle(
                fontWeight: active ? FontWeight.bold : FontWeight.normal,
                color: active ? AppTheme.text : AppTheme.muted,
              ),
            ),
          ],
        ),
      ),
    );
  }

  // ─────────────────────────────────────────────────────────
  //  Tab View: Milestones
  // ─────────────────────────────────────────────────────────

  Widget _buildMilestonesTab() {
    final pId = _activeProject!.id!;
    return FutureBuilder<List<ProjectMilestone>>(
      future: Database.listMilestones(pId),
      builder: (context, snap) {
        final list = snap.data ?? [];
        return Column(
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
        return Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Row(
              mainAxisAlignment: MainAxisAlignment.spaceBetween,
              children: [
                Text('Expenses Log', style: TextStyle(fontSize: 16, fontWeight: FontWeight.bold, color: AppTheme.text)),
                ElevatedButton.icon(
                  onPressed: () => _addExpense(pId),
                  icon: const Icon(Icons.add, size: 16),
                  label: const Text('Log Expense'),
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
      future: Database.listDocuments('invoice'),
      builder: (context, snap) {
        final all = snap.data ?? [];
        final list = all.where((d) => d.projectId == pId && d.retentionPercent > 0 && (d.status == DocumentStatus.paidRetention || d.status == DocumentStatus.paid)).toList();

        return Column(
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
      reference: 'INV-${m.id ?? 0}-${DateTime.now().millisecondsSinceEpoch % 1000}',
      clientName: client?.name ?? '',
      clientEmail: client?.email ?? '',
      clientAddress: client?.address ?? '',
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
      // Find the generated invoice by reference
      final invoices = await Database.listDocuments('invoice');
      final matched = invoices.where((inv) => inv.projectId == p.id && inv.notes.contains(m.title));
      if (matched.isNotEmpty) {
        m.status = 'Invoiced';
        m.invoiceId = matched.first.id;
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
//  Project Visual Card
// ─────────────────────────────────────────────────────────

class _ProjectCard extends StatelessWidget {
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
  Widget build(BuildContext context) {
    return Card(
      color: AppTheme.surface,
      shape: RoundedRectangleBorder(
        side: BorderSide(color: AppTheme.border),
        borderRadius: BorderRadius.circular(12),
      ),
      child: InkWell(
        onTap: onTap,
        borderRadius: BorderRadius.circular(12),
        child: Padding(
          padding: const EdgeInsets.all(20),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Row(
                mainAxisAlignment: MainAxisAlignment.spaceBetween,
                children: [
                  Expanded(
                    child: Text(
                      project.name,
                      style: TextStyle(fontWeight: FontWeight.bold, fontSize: 15, color: AppTheme.text),
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                    ),
                  ),
                  IconButton(
                    padding: EdgeInsets.zero,
                    constraints: const BoxConstraints(),
                    icon: const Icon(Icons.delete_outline, color: Colors.red, size: 18),
                    onPressed: onDelete,
                  ),
                ],
              ),
              const SizedBox(height: 4),
              Text(
                clientName,
                style: TextStyle(color: AppTheme.muted, fontSize: 12),
              ),
              const Spacer(),
              Row(
                mainAxisAlignment: MainAxisAlignment.spaceBetween,
                children: [
                  Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Text('Contract Value', style: TextStyle(color: AppTheme.muted, fontSize: 11)),
                      Text('$currencySymbol${project.contractValue.toStringAsFixed(2)}', style: TextStyle(fontWeight: FontWeight.bold, fontSize: 14, color: AppTheme.text)),
                    ],
                  ),
                  Container(
                    padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 4),
                    decoration: BoxDecoration(
                      color: project.status == 'Active' ? AppTheme.successSoft : AppTheme.subtle,
                      borderRadius: BorderRadius.circular(12),
                    ),
                    child: Text(
                      project.status,
                      style: TextStyle(
                        fontSize: 10,
                        fontWeight: FontWeight.bold,
                        color: project.status == 'Active' ? AppTheme.success : AppTheme.muted,
                      ),
                    ),
                  ),
                ],
              ),
            ],
          ),
        ),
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
    return FutureBuilder<Map<String, double>>(
      future: Database.getProjectProfitability(projectId),
      builder: (context, snap) {
        final data = snap.data ?? {'revenue': 0.0, 'cost': 0.0, 'profit': 0.0};
        final revenue = data['revenue'] ?? 0.0;
        final cost = data['cost'] ?? 0.0;
        final profit = data['profit'] ?? 0.0;

        return Card(
          color: AppTheme.surface,
          shape: RoundedRectangleBorder(
            side: BorderSide(color: AppTheme.border),
            borderRadius: BorderRadius.circular(12),
          ),
          child: Padding(
            padding: const EdgeInsets.all(20),
            child: Row(
              children: [
                _stat('Contract Value', '$currencySymbol${contractValue.toStringAsFixed(2)}', Icons.assignment_outlined),
                _divider(),
                _stat('Invoiced (Revenue)', '$currencySymbol${revenue.toStringAsFixed(2)}', Icons.receipt_long_outlined),
                _divider(),
                _stat('Logged Cost', '$currencySymbol${cost.toStringAsFixed(2)}', Icons.trending_up_outlined),
                _divider(),
                _stat('Project Margin', '$currencySymbol${profit.toStringAsFixed(2)}', Icons.savings_outlined, color: profit >= 0 ? Colors.green : Colors.red),
              ],
            ),
          ),
        );
      },
    );
  }

  Widget _divider() => Container(height: 40, width: 1, color: AppTheme.border);

  Widget _stat(String title, String val, IconData icon, {Color? color}) {
    return Expanded(
      child: Row(
        children: [
          CircleAvatar(
            backgroundColor: AppTheme.subtle,
            radius: 18,
            child: Icon(icon, size: 18, color: AppTheme.muted),
          ),
          const SizedBox(width: 12),
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(title, style: TextStyle(color: AppTheme.muted, fontSize: 11)),
                const SizedBox(height: 2),
                Text(
                  val,
                  style: TextStyle(
                    fontWeight: FontWeight.bold,
                    fontSize: 14.5,
                    color: color ?? AppTheme.text,
                  ),
                  maxLines: 1,
                  overflow: TextOverflow.ellipsis,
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
  Client? _selectedClient;
  String _status = 'Active';
  DateTime _startDate = DateTime.now();

  @override
  void initState() {
    super.initState();
    final e = widget.existing;
    _name = TextEditingController(text: e?.name ?? '');
    _tagline = TextEditingController(text: e?.tagline ?? '');
    _val = TextEditingController(text: e?.contractValue == 0 ? '' : e?.contractValue.toString() ?? '');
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
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    return AlertDialog(
      title: Text(widget.existing == null ? 'Create Project' : 'Edit Project'),
      content: SizedBox(
        width: 450,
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
                      .map((c) => DropdownMenuItem(value: c, child: Text(c.name)))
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
                DropdownButtonFormField<String>(
                  initialValue: _status,
                  decoration: const InputDecoration(labelText: 'Status'),
                  items: ['Active', 'Completed', 'Paused']
                      .map((s) => DropdownMenuItem(value: s, child: Text(s)))
                      .toList(),
                  onChanged: (v) => setState(() => _status = v ?? 'Active'),
                ),
                const SizedBox(height: 12),
                DateField(
                  label: 'Start Date',
                  value: _startDate,
                  onChanged: (d) => setState(() => _startDate = d),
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
      content: SizedBox(
        width: 380,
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
      content: SizedBox(
        width: 380,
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
