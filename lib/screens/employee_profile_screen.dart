import 'package:flutter/material.dart';
import 'package:intl/intl.dart';
import 'package:lucide_icons_flutter/lucide_icons.dart';
import 'package:url_launcher/url_launcher.dart';
import '../models/models.dart';
import '../services/database.dart';
import '../services/formatters.dart';
import '../services/session.dart';
import '../theme/app_theme.dart';
import '../theme/tokens.dart';
import '../utils/money.dart';
import '../widgets/common.dart';
import 'employee_financials_widgets.dart';
import 'timesheets_screen.dart';

class EmployeeProfileScreen extends StatefulWidget {
  final int employeeId;
  final Employee? initialEmployee;

  const EmployeeProfileScreen({
    super.key,
    required this.employeeId,
    this.initialEmployee,
  });

  @override
  State<EmployeeProfileScreen> createState() => _EmployeeProfileScreenState();
}

class _EmployeeProfileScreenState extends State<EmployeeProfileScreen>
    with SingleTickerProviderStateMixin {
  late TabController _tabController;
  Employee? _employee;
  bool _loading = true;
  String? _error;

  List<EmployeeAssignment> _assignments = [];
  bool _loadingAssignments = false;

  List<EmployeeDocument> _documents = [];
  bool _loadingDocuments = false;

  List<Employee> _allEmployees = [];

  final DateFormat _dateFormat = DateFormat('MMM d, yyyy');

  @override
  void initState() {
    super.initState();
    _tabController = TabController(length: 5, vsync: this);
    _employee = widget.initialEmployee;
    _loadAll();
  }

  @override
  void dispose() {
    _tabController.dispose();
    super.dispose();
  }

  Future<void> _loadAll() async {
    setState(() {
      _loading = _employee == null;
      _error = null;
    });
    try {
      final emp = await Database.getEmployee(widget.employeeId);
      final all = await Database.listEmployees();
      if (mounted) {
        setState(() {
          _employee = emp;
          _allEmployees = all;
          _loading = false;
        });
        _loadAssignments();
        _loadDocuments();
      }
    } catch (e) {
      if (mounted) {
        setState(() {
          _error = e.toString();
          _loading = false;
        });
      }
    }
  }

  Future<void> _loadAssignments() async {
    setState(() => _loadingAssignments = true);
    try {
      final list = await Database.listEmployeeAssignments(widget.employeeId);
      if (mounted) setState(() => _assignments = list);
    } catch (_) {}
    if (mounted) setState(() => _loadingAssignments = false);
  }

  Future<void> _loadDocuments() async {
    setState(() => _loadingDocuments = true);
    try {
      final list = await Database.listEmployeeDocuments(widget.employeeId);
      if (mounted) setState(() => _documents = list);
    } catch (_) {}
    if (mounted) setState(() => _loadingDocuments = false);
  }

  Future<void> _terminateEmployee() async {
    final emp = _employee;
    if (emp == null) return;

    final potentialManagers = _allEmployees
        .where((e) => e.id != emp.id && !e.isTerminated && !e.isArchived)
        .toList();

    final result = await showDialog<Map<String, dynamic>>(
      context: context,
      builder: (ctx) => TerminationDialog(
        employee: emp,
        availableManagers: potentialManagers,
      ),
    );

    if (result != null && mounted) {
      try {
        await Database.terminateEmployee(
          emp.id!,
          leavingDate: result['leaving_date'] as String,
          terminationReason: (result['termination_reason'] ?? '') as String,
          reassignReportsToManagerId: result['reassign_reports_to_manager_id'] as int?,
          notes: (result['notes'] ?? '') as String,
        );
        showSnack(context, '${emp.displayName} has been marked as Terminated.');
        _loadAll();
      } catch (e) {
        showSnack(context, 'Error terminating employee: $e');
      }
    }
  }

  Future<void> _archiveEmployee() async {
    final emp = _employee;
    if (emp == null) return;
    try {
      await Database.archiveEmployee(emp.id!);
      showSnack(context, '${emp.displayName} archived.');
      _loadAll();
    } catch (e) {
      showSnack(context, 'Error archiving: $e');
    }
  }

  Future<void> _restoreEmployee() async {
    final emp = _employee;
    if (emp == null) return;
    try {
      await Database.restoreEmployee(emp.id!);
      showSnack(context, '${emp.displayName} restored to Active.');
      _loadAll();
    } catch (e) {
      showSnack(context, 'Error restoring: $e');
    }
  }

  Future<void> _addDocument() async {
    final emp = _employee;
    if (emp == null) return;

    final result = await showDialog<Map<String, dynamic>>(
      context: context,
      builder: (ctx) => _AddDocumentDialog(employeeId: emp.id!),
    );

    if (result != null && mounted) {
      try {
        await Database.saveEmployeeDocument(emp.id!, result);
        showSnack(context, 'Document registered successfully.');
        _loadDocuments();
      } catch (e) {
        showSnack(context, 'Error saving document: $e');
      }
    }
  }

  Future<void> _deleteDocument(EmployeeDocument doc) async {
    final confirm = await showDialog<bool>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: const Text('Delete Document'),
        content: Text('Are you sure you want to remove "${doc.title}"?'),
        actions: [
          TextButton(
            onPressed: () => Navigator.pop(ctx, false),
            child: const Text('Cancel'),
          ),
          ElevatedButton(
            style: ElevatedButton.styleFrom(backgroundColor: Colors.red),
            onPressed: () => Navigator.pop(ctx, true),
            child: const Text('Delete'),
          ),
        ],
      ),
    );

    if (confirm == true && doc.id != null && mounted) {
      try {
        await Database.deleteEmployeeDocument(widget.employeeId, doc.id!);
        showSnack(context, 'Document removed.');
        _loadDocuments();
      } catch (e) {
        showSnack(context, 'Error deleting document: $e');
      }
    }
  }

  @override
  Widget build(BuildContext context) {
    if (_loading && _employee == null) {
      return Scaffold(
        appBar: AppBar(title: const Text('Employee Profile')),
        body: const Center(child: CircularProgressIndicator()),
      );
    }

    if (_error != null && _employee == null) {
      return Scaffold(
        appBar: AppBar(title: const Text('Employee Profile')),
        body: Center(
          child: Column(
            mainAxisSize: MainAxisSize.min,
            children: [
              Icon(LucideIcons.alertTriangle, size: 40, color: Colors.amber.shade700),
              const SizedBox(height: 12),
              Text('Failed to load profile', style: AppTextStyles.h3(AppTheme.text)),
              const SizedBox(height: 6),
              Text(_error!, style: TextStyle(color: AppTheme.muted)),
              const SizedBox(height: 16),
              ElevatedButton(onPressed: _loadAll, child: const Text('Retry')),
            ],
          ),
        ),
      );
    }

    final emp = _employee!;

    return Scaffold(
      backgroundColor: AppTheme.bg,
      appBar: AppBar(
        backgroundColor: AppTheme.surface,
        surfaceTintColor: Colors.transparent,
        elevation: 0,
        leading: IconButton(
          icon: const Icon(LucideIcons.arrowLeft, size: 18),
          tooltip: 'Back to Employees',
          onPressed: () => Navigator.pop(context),
        ),
        title: Row(
          children: [
            Text(
              emp.displayName,
              style: AppTextStyles.h3(AppTheme.text),
            ),
            const SizedBox(width: 10),
            if (emp.employeeCode.isNotEmpty)
              Container(
                padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 3),
                decoration: BoxDecoration(
                  color: AppTheme.subtle,
                  borderRadius: BorderRadius.circular(AppRadius.xs),
                  border: Border.all(color: AppTheme.border),
                ),
                child: Text(
                  emp.employeeCode,
                  style: TextStyle(
                    fontSize: 11,
                    fontWeight: FontWeight.w700,
                    color: AppTheme.muted,
                  ),
                ),
              ),
          ],
        ),
        actions: [
          OutlinedButton.icon(
            onPressed: () {
              Navigator.of(context).push(
                MaterialPageRoute(
                  builder: (ctx) => TimesheetsScreen(initialEmployeeId: emp.id),
                ),
              );
            },
            icon: const Icon(LucideIcons.clock, size: 15),
            label: const Text('Timesheets'),
          ),
          const SizedBox(width: 8),
          OutlinedButton.icon(
            onPressed: () {
              showDialog(
                context: context,
                builder: (_) => EmployeeFinancialsHub(
                  employee: emp,
                  currencySymbol: emp.currency.isNotEmpty ? emp.currency : Session.currency,
                ),
              );
            },
            icon: const Icon(LucideIcons.wallet, size: 15),
            label: const Text('Financials'),
          ),
          const SizedBox(width: 8),
          PopupMenuButton<String>(
            icon: const Icon(LucideIcons.ellipsisVertical, size: 18),
            tooltip: 'Actions',
            onSelected: (val) {
              if (val == 'terminate') _terminateEmployee();
              if (val == 'archive') _archiveEmployee();
              if (val == 'restore') _restoreEmployee();
              if (val == 'document') _addDocument();
            },
            itemBuilder: (ctx) => [
              const PopupMenuItem(
                value: 'document',
                child: Row(
                  children: [
                    Icon(LucideIcons.filePlus, size: 16),
                    SizedBox(width: 10),
                    Text('Add Document'),
                  ],
                ),
              ),
              if (emp.isActive)
                const PopupMenuItem(
                  value: 'terminate',
                  child: Row(
                    children: [
                      Icon(LucideIcons.userMinus, size: 16, color: Colors.orange),
                      SizedBox(width: 10),
                      Text('Terminate Employment'),
                    ],
                  ),
                ),
              if (emp.isTerminated)
                const PopupMenuItem(
                  value: 'archive',
                  child: Row(
                    children: [
                      Icon(LucideIcons.archive, size: 16),
                      SizedBox(width: 10),
                      Text('Archive Record'),
                    ],
                  ),
                ),
              if (emp.isArchived)
                const PopupMenuItem(
                  value: 'restore',
                  child: Row(
                    children: [
                      Icon(LucideIcons.refreshCw, size: 16),
                      SizedBox(width: 10),
                      Text('Restore to Active'),
                    ],
                  ),
                ),
            ],
          ),
          const SizedBox(width: 16),
        ],
      ),
      body: Column(
        children: [
          // Profile Hero Banner
          _ProfileHeroHeader(employee: emp, dateFormat: _dateFormat),

          // Profile Navigation Tabs
          Container(
            decoration: BoxDecoration(
              color: AppTheme.surface,
              border: Border(bottom: BorderSide(color: AppTheme.border)),
            ),
            child: TabBar(
              controller: _tabController,
              isScrollable: true,
              tabAlignment: TabAlignment.start,
              labelColor: AppTheme.accent,
              unselectedLabelColor: AppTheme.muted,
              indicatorColor: AppTheme.accent,
              indicatorWeight: 2,
              tabs: [
                const Tab(text: 'Overview'),
                Tab(
                  child: Row(
                    mainAxisSize: MainAxisSize.min,
                    children: [
                      const Text('Employment & History'),
                      if (_assignments.isNotEmpty) ...[
                        const SizedBox(width: 6),
                        _CountBadge(count: _assignments.length),
                      ],
                    ],
                  ),
                ),
                const Tab(text: 'Compensation'),
                Tab(
                  child: Row(
                    mainAxisSize: MainAxisSize.min,
                    children: [
                      const Text('Documents & Compliance'),
                      if (_documents.isNotEmpty) ...[
                        const SizedBox(width: 6),
                        _CountBadge(
                          count: _documents.length,
                          hasAlert: _documents.any((d) => d.isExpired || d.isExpiringSoon),
                        ),
                      ],
                    ],
                  ),
                ),
                const Tab(text: 'Activity & Financials'),
              ],
            ),
          ),

          // Tab Content
          Expanded(
            child: TabBarView(
              controller: _tabController,
              children: [
                _OverviewTab(
                  employee: emp,
                  allEmployees: _allEmployees,
                  dateFormat: _dateFormat,
                  onRefresh: _loadAll,
                ),
                _AssignmentsTab(
                  assignments: _assignments,
                  loading: _loadingAssignments,
                  dateFormat: _dateFormat,
                ),
                _CompensationTab(employee: emp),
                _DocumentsTab(
                  documents: _documents,
                  loading: _loadingDocuments,
                  dateFormat: _dateFormat,
                  onAddDocument: _addDocument,
                  onDeleteDocument: _deleteDocument,
                ),
                _FinancialsTab(employee: emp),
              ],
            ),
          ),
        ],
      ),
    );
  }
}

// ─────────────────────────────────────────────────────────────
// Profile Hero Header
// ─────────────────────────────────────────────────────────────

class _ProfileHeroHeader extends StatelessWidget {
  final Employee employee;
  final DateFormat dateFormat;

  const _ProfileHeroHeader({
    required this.employee,
    required this.dateFormat,
  });

  @override
  Widget build(BuildContext context) {
    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 24, vertical: 20),
      decoration: BoxDecoration(
        color: AppTheme.surface,
        border: Border(bottom: BorderSide(color: AppTheme.border)),
      ),
      child: Row(
        crossAxisAlignment: CrossAxisAlignment.center,
        children: [
          // Initials Avatar
          CircleAvatar(
            radius: 32,
            backgroundColor: AppTheme.accent.withValues(alpha: 0.12),
            child: Text(
              employee.initials,
              style: TextStyle(
                fontSize: 22,
                fontWeight: FontWeight.w700,
                color: AppTheme.accent,
              ),
            ),
          ),
          const SizedBox(width: 18),

          // Main Info
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Row(
                  children: [
                    Flexible(
                      child: Text(
                        employee.displayName,
                        style: AppTextStyles.h2(AppTheme.text),
                        overflow: TextOverflow.ellipsis,
                      ),
                    ),
                    const SizedBox(width: 10),
                    _StatusPill(status: employee.status),
                    const SizedBox(width: 8),
                    _WorkerTypePill(
                      workerType: employee.workerType,
                      contractorType: employee.contractorType,
                    ),
                  ],
                ),
                const SizedBox(height: 4),
                Row(
                  children: [
                    if (employee.role.isNotEmpty) ...[
                      Text(
                        employee.role,
                        style: TextStyle(
                          fontSize: 13.5,
                          fontWeight: FontWeight.w600,
                          color: AppTheme.text,
                        ),
                      ),
                    ],
                    if (employee.role.isNotEmpty && employee.department.isNotEmpty) ...[
                      const SizedBox(width: 8),
                      Text('•', style: TextStyle(color: AppTheme.muted)),
                      const SizedBox(width: 8),
                    ],
                    if (employee.department.isNotEmpty) ...[
                      Container(
                        padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 2),
                        decoration: BoxDecoration(
                          color: AppTheme.subtle,
                          borderRadius: BorderRadius.circular(4),
                        ),
                        child: Text(
                          employee.department,
                          style: TextStyle(fontSize: 11.5, color: AppTheme.muted),
                        ),
                      ),
                    ],
                    if (employee.managerName.isNotEmpty) ...[
                      const SizedBox(width: 12),
                      Icon(LucideIcons.userCheck, size: 14, color: AppTheme.muted),
                      const SizedBox(width: 4),
                      Text(
                        'Reports to ${employee.managerName}',
                        style: TextStyle(fontSize: 12, color: AppTheme.muted),
                      ),
                    ],
                  ],
                ),
              ],
            ),
          ),

          // Key Highlights
          Row(
            children: [
              _HeroStat(
                label: 'WORKFORCE ID',
                value: employee.employeeCode.isNotEmpty ? employee.employeeCode : '—',
              ),
              const SizedBox(width: 24),
              _HeroStat(
                label: 'JOINED',
                value: dateFormat.format(employee.joiningDate),
              ),
              if (employee.directReportsCount > 0) ...[
                const SizedBox(width: 24),
                _HeroStat(
                  label: 'DIRECT REPORTS',
                  value: '${employee.directReportsCount} members',
                  color: AppTheme.accent,
                ),
              ],
            ],
          ),
        ],
      ),
    );
  }
}

class _HeroStat extends StatelessWidget {
  final String label;
  final String value;
  final Color? color;

  const _HeroStat({required this.label, required this.value, this.color});

  @override
  Widget build(BuildContext context) {
    return Column(
      crossAxisAlignment: CrossAxisAlignment.end,
      children: [
        Text(label, style: AppTextStyles.overline(AppTheme.muted)),
        const SizedBox(height: 2),
        Text(
          value,
          style: TextStyle(
            fontSize: 13,
            fontWeight: FontWeight.w700,
            color: color ?? AppTheme.text,
            fontFeatures: const [FontFeature.tabularFigures()],
          ),
        ),
      ],
    );
  }
}

// ─────────────────────────────────────────────────────────────
// Overview Tab
// ─────────────────────────────────────────────────────────────

class _OverviewTab extends StatelessWidget {
  final Employee employee;
  final List<Employee> allEmployees;
  final DateFormat dateFormat;
  final VoidCallback onRefresh;

  const _OverviewTab({
    required this.employee,
    required this.allEmployees,
    required this.dateFormat,
    required this.onRefresh,
  });

  @override
  Widget build(BuildContext context) {
    final directReports = allEmployees.where((e) => e.managerId == employee.id).toList();

    return SingleChildScrollView(
      padding: const EdgeInsets.all(24),
      child: Column(
        children: [
          Row(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              // Left Column: Personal & Contact Details
              Expanded(
                flex: 3,
                child: Column(
                  children: [
                    SectionCard(
                      title: 'Personal & Contact Information',
                      icon: LucideIcons.user,
                      child: Column(
                        children: [
                          _DetailRow(label: 'Full Name', value: employee.name),
                          if (employee.preferredName.isNotEmpty)
                            _DetailRow(label: 'Preferred Name', value: employee.preferredName),
                          _DetailRow(
                            label: 'Work Email',
                            value: employee.email.isNotEmpty ? employee.email : '—',
                            isEmail: employee.email.isNotEmpty,
                          ),
                          if (employee.personalEmail.isNotEmpty)
                            _DetailRow(label: 'Personal Email', value: employee.personalEmail),
                          _DetailRow(
                            label: 'Phone Number',
                            value: employee.phone.isNotEmpty ? employee.phone : '—',
                          ),
                          if (employee.alternatePhone.isNotEmpty)
                            _DetailRow(label: 'Alternate Phone', value: employee.alternatePhone),
                          _DetailRow(
                            label: 'Work Location',
                            value: employee.workLocation.isNotEmpty ? employee.workLocation : '—',
                          ),
                          if (employee.address.isNotEmpty)
                            _DetailRow(label: 'Address', value: employee.address),
                          if (employee.nationality.isNotEmpty)
                            _DetailRow(label: 'Nationality', value: employee.nationality),
                          if (employee.dateOfBirth != null)
                            _DetailRow(label: 'Date of Birth', value: dateFormat.format(employee.dateOfBirth!)),
                        ],
                      ),
                    ),
                    const SizedBox(height: 16),
                    SectionCard(
                      title: 'Emergency Contact & Banking',
                      icon: LucideIcons.shieldAlert,
                      child: Column(
                        children: [
                          _DetailRow(
                            label: 'Contact Name',
                            value: employee.emergencyContactName.isNotEmpty ? employee.emergencyContactName : '—',
                          ),
                          _DetailRow(
                            label: 'Contact Phone',
                            value: employee.emergencyContactPhone.isNotEmpty ? employee.emergencyContactPhone : '—',
                          ),
                          _DetailRow(
                            label: 'Relationship',
                            value: employee.emergencyContactRelation.isNotEmpty ? employee.emergencyContactRelation : '—',
                          ),
                          const Divider(height: 24),
                          _DetailRow(
                            label: 'Bank Name',
                            value: employee.bankName.isNotEmpty ? employee.bankName : '—',
                          ),
                          _DetailRow(
                            label: 'Account Number',
                            value: employee.accountNumber.isNotEmpty ? employee.accountNumber : '—',
                          ),
                          if (employee.ifscCode.isNotEmpty)
                            _DetailRow(label: 'IFSC Code', value: employee.ifscCode),
                          if (employee.upiId.isNotEmpty)
                            _DetailRow(label: 'UPI ID', value: employee.upiId),
                        ],
                      ),
                    ),
                  ],
                ),
              ),
              const SizedBox(width: 20),

              // Right Column: Reporting Hierarchy & Direct Reports
              Expanded(
                flex: 2,
                child: Column(
                  children: [
                    SectionCard(
                      title: 'Reporting Hierarchy',
                      icon: LucideIcons.network,
                      child: Column(
                        crossAxisAlignment: CrossAxisAlignment.stretch,
                        children: [
                          Text(
                            'REPORTS TO',
                            style: AppTextStyles.overline(AppTheme.muted),
                          ),
                          const SizedBox(height: 8),
                          if (employee.managerId != null && employee.managerName.isNotEmpty)
                            Container(
                              padding: const EdgeInsets.all(12),
                              decoration: BoxDecoration(
                                color: AppTheme.subtle,
                                borderRadius: BorderRadius.circular(AppRadius.sm),
                                border: Border.all(color: AppTheme.border),
                              ),
                              child: Row(
                                children: [
                                  CircleAvatar(
                                    radius: 18,
                                    backgroundColor: AppTheme.accent.withValues(alpha: 0.12),
                                    child: Text(
                                      employee.managerName[0].toUpperCase(),
                                      style: TextStyle(
                                        fontSize: 14,
                                        fontWeight: FontWeight.w700,
                                        color: AppTheme.accent,
                                      ),
                                    ),
                                  ),
                                  const SizedBox(width: 12),
                                  Expanded(
                                    child: Column(
                                      crossAxisAlignment: CrossAxisAlignment.start,
                                      children: [
                                        Text(
                                          employee.managerName,
                                          style: const TextStyle(fontWeight: FontWeight.w700),
                                        ),
                                        Text(
                                          'Reporting Manager',
                                          style: TextStyle(fontSize: 11.5, color: AppTheme.muted),
                                        ),
                                      ],
                                    ),
                                  ),
                                ],
                              ),
                            )
                          else
                            Container(
                              padding: const EdgeInsets.all(12),
                              decoration: BoxDecoration(
                                color: AppTheme.subtle.withValues(alpha: 0.5),
                                borderRadius: BorderRadius.circular(AppRadius.sm),
                              ),
                              child: Text(
                                'No reporting manager assigned (top level).',
                                style: TextStyle(fontSize: 12.5, color: AppTheme.muted),
                              ),
                            ),
                          const SizedBox(height: 20),
                          Text(
                            'DIRECT REPORTS (${directReports.length})',
                            style: AppTextStyles.overline(AppTheme.muted),
                          ),
                          const SizedBox(height: 8),
                          if (directReports.isEmpty)
                            Padding(
                              padding: const EdgeInsets.symmetric(vertical: 8),
                              child: Text(
                                'No team members reporting directly to this employee.',
                                style: TextStyle(fontSize: 12.5, color: AppTheme.muted),
                              ),
                            )
                          else
                            ListView.separated(
                              shrinkWrap: true,
                              physics: const NeverScrollableScrollPhysics(),
                              itemCount: directReports.length,
                              separatorBuilder: (_, __) => const SizedBox(height: 8),
                              itemBuilder: (ctx, idx) {
                                final rep = directReports[idx];
                                return Container(
                                  padding: const EdgeInsets.all(10),
                                  decoration: BoxDecoration(
                                    color: AppTheme.subtle,
                                    borderRadius: BorderRadius.circular(AppRadius.sm),
                                    border: Border.all(color: AppTheme.border),
                                  ),
                                  child: Row(
                                    children: [
                                      CircleAvatar(
                                        radius: 14,
                                        backgroundColor: AppTheme.accent.withValues(alpha: 0.1),
                                        child: Text(
                                          rep.initials,
                                          style: TextStyle(
                                            fontSize: 10.5,
                                            fontWeight: FontWeight.w700,
                                            color: AppTheme.accent,
                                          ),
                                        ),
                                      ),
                                      const SizedBox(width: 10),
                                      Expanded(
                                        child: Column(
                                          crossAxisAlignment: CrossAxisAlignment.start,
                                          children: [
                                            Text(
                                              rep.displayName,
                                              style: const TextStyle(
                                                fontSize: 12.5,
                                                fontWeight: FontWeight.w600,
                                              ),
                                            ),
                                            if (rep.role.isNotEmpty)
                                              Text(
                                                rep.role,
                                                style: TextStyle(
                                                  fontSize: 11,
                                                  color: AppTheme.muted,
                                                ),
                                              ),
                                          ],
                                        ),
                                      ),
                                    ],
                                  ),
                                );
                              },
                            ),
                        ],
                      ),
                    ),
                  ],
                ),
              ),
            ],
          ),
        ],
      ),
    );
  }
}

class _DetailRow extends StatelessWidget {
  final String label;
  final String value;
  final bool isEmail;

  const _DetailRow({
    required this.label,
    required this.value,
    this.isEmail = false,
  });

  @override
  Widget build(BuildContext context) {
    return Padding(
      padding: const EdgeInsets.symmetric(vertical: 6),
      child: Row(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          SizedBox(
            width: 140,
            child: Text(
              label,
              style: TextStyle(
                fontSize: 12.5,
                color: AppTheme.muted,
                fontWeight: FontWeight.w500,
              ),
            ),
          ),
          Expanded(
            child: Text(
              value,
              style: TextStyle(
                fontSize: 13,
                fontWeight: FontWeight.w600,
                color: isEmail ? AppTheme.accent : AppTheme.text,
              ),
            ),
          ),
        ],
      ),
    );
  }
}

// ─────────────────────────────────────────────────────────────
// Employment & Assignments History Tab
// ─────────────────────────────────────────────────────────────

class _AssignmentsTab extends StatelessWidget {
  final List<EmployeeAssignment> assignments;
  final bool loading;
  final DateFormat dateFormat;

  const _AssignmentsTab({
    required this.assignments,
    required this.loading,
    required this.dateFormat,
  });

  @override
  Widget build(BuildContext context) {
    if (loading) return const Center(child: CircularProgressIndicator());

    if (assignments.isEmpty) {
      return Center(
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            Icon(LucideIcons.history, size: 36, color: AppTheme.muted),
            const SizedBox(height: 12),
            Text('No assignment history found', style: AppTextStyles.h3(AppTheme.text)),
            const SizedBox(height: 4),
            Text(
              'Changes to reporting manager, department, or job title will be recorded here.',
              style: TextStyle(color: AppTheme.muted),
            ),
          ],
        ),
      );
    }

    return SingleChildScrollView(
      padding: const EdgeInsets.all(24),
      child: SectionCard(
        title: 'Effective-Dated Employment History',
        subtitle: 'Audited log of role assignments, department transfers, and manager reporting lines.',
        icon: LucideIcons.gitCommit,
        child: ListView.separated(
          shrinkWrap: true,
          physics: const NeverScrollableScrollPhysics(),
          itemCount: assignments.length,
          separatorBuilder: (_, __) => const Divider(height: 24),
          itemBuilder: (ctx, idx) {
            final a = assignments[idx];
            final fromStr = a.effectiveFrom != null ? dateFormat.format(a.effectiveFrom!) : '—';
            final toStr = a.effectiveTo != null ? dateFormat.format(a.effectiveTo!) : 'Present';
            final isCurrent = a.effectiveTo == null;

            return Row(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                // Timeline marker
                Column(
                  children: [
                    Container(
                      width: 12,
                      height: 12,
                      decoration: BoxDecoration(
                        color: isCurrent ? AppTheme.accent : AppTheme.muted.withValues(alpha: 0.3),
                        shape: BoxShape.circle,
                        border: Border.all(
                          color: isCurrent ? AppTheme.surface : AppTheme.border,
                          width: 2,
                        ),
                      ),
                    ),
                  ],
                ),
                const SizedBox(width: 16),

                // Details
                Expanded(
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Row(
                        children: [
                          Text(
                            a.jobTitle.isNotEmpty ? a.jobTitle : 'Role Unassigned',
                            style: const TextStyle(fontWeight: FontWeight.w700, fontSize: 14),
                          ),
                          const SizedBox(width: 8),
                          if (isCurrent)
                            Container(
                              padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 2),
                              decoration: BoxDecoration(
                                color: Colors.green.withValues(alpha: 0.12),
                                borderRadius: BorderRadius.circular(4),
                              ),
                              child: const Text(
                                'CURRENT',
                                style: TextStyle(
                                  fontSize: 10,
                                  fontWeight: FontWeight.w800,
                                  color: Colors.green,
                                ),
                              ),
                            ),
                          const Spacer(),
                          Text(
                            '$fromStr — $toStr',
                            style: TextStyle(
                              fontSize: 12,
                              color: AppTheme.muted,
                              fontFeatures: const [FontFeature.tabularFigures()],
                            ),
                          ),
                        ],
                      ),
                      const SizedBox(height: 4),
                      Row(
                        children: [
                          if (a.department.isNotEmpty) ...[
                            Icon(LucideIcons.building, size: 12, color: AppTheme.muted),
                            const SizedBox(width: 4),
                            Text(a.department, style: TextStyle(fontSize: 12, color: AppTheme.muted)),
                            const SizedBox(width: 12),
                          ],
                          if (a.managerName.isNotEmpty) ...[
                            Icon(LucideIcons.userCheck, size: 12, color: AppTheme.muted),
                            const SizedBox(width: 4),
                            Text('Manager: ${a.managerName}', style: TextStyle(fontSize: 12, color: AppTheme.muted)),
                            const SizedBox(width: 12),
                          ],
                          if (a.location.isNotEmpty) ...[
                            Icon(LucideIcons.mapPin, size: 12, color: AppTheme.muted),
                            const SizedBox(width: 4),
                            Text(a.location, style: TextStyle(fontSize: 12, color: AppTheme.muted)),
                          ],
                        ],
                      ),
                      if (a.notes.isNotEmpty) ...[
                        const SizedBox(height: 4),
                        Text(
                          a.notes,
                          style: TextStyle(fontSize: 11.5, fontStyle: FontStyle.italic, color: AppTheme.muted),
                        ),
                      ],
                    ],
                  ),
                ),
              ],
            );
          },
        ),
      ),
    );
  }
}

// ─────────────────────────────────────────────────────────────
// Compensation Tab
// ─────────────────────────────────────────────────────────────

class _CompensationTab extends StatelessWidget {
  final Employee employee;

  const _CompensationTab({required this.employee});

  @override
  Widget build(BuildContext context) {
    final currency = Session.currency;
    return SingleChildScrollView(
      padding: const EdgeInsets.all(24),
      child: Column(
        children: [
          SectionCard(
            title: 'Current Active Compensation',
            subtitle: 'Active base salary and recurring allowances configured for this worker.',
            icon: LucideIcons.banknote,
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Row(
                  children: [
                    Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        Text(employee.payCardHeader, style: AppTextStyles.overline(AppTheme.muted)),
                        const SizedBox(height: 4),
                        Text(
                          employee.salary > 0
                              ? '$currency ${NumberFormat('#,##0.00').format(employee.salary)} ${employee.ratePeriodLabel}'
                              : 'No base rate configured',
                          style: TextStyle(
                            fontSize: 20,
                            fontWeight: FontWeight.w800,
                            color: AppTheme.text,
                            fontFeatures: const [FontFeature.tabularFigures()],
                          ),
                        ),
                      ],
                    ),
                    const Spacer(),
                    Container(
                      padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 4),
                      decoration: BoxDecoration(
                        color: AppTheme.subtle,
                        borderRadius: BorderRadius.circular(6),
                        border: Border.all(color: AppTheme.border),
                      ),
                      child: Row(
                        children: [
                          Icon(LucideIcons.shieldCheck, size: 14, color: AppTheme.accent),
                          const SizedBox(width: 6),
                          Text(
                            employee.workerType == 'contractor' ? 'Contractor Billing' : 'Payroll Eligible',
                            style: TextStyle(fontSize: 12, fontWeight: FontWeight.w600, color: AppTheme.text),
                          ),
                        ],
                      ),
                    ),
                  ],
                ),
              ],
            ),
          ),
        ],
      ),
    );
  }
}

// ─────────────────────────────────────────────────────────────
// Documents & Compliance Tab
// ─────────────────────────────────────────────────────────────

class _DocumentsTab extends StatefulWidget {
  final List<EmployeeDocument> documents;
  final bool loading;
  final DateFormat dateFormat;
  final VoidCallback onAddDocument;
  final Function(EmployeeDocument) onDeleteDocument;

  const _DocumentsTab({
    required this.documents,
    required this.loading,
    required this.dateFormat,
    required this.onAddDocument,
    required this.onDeleteDocument,
  });

  @override
  State<_DocumentsTab> createState() => _DocumentsTabState();
}

class _DocumentsTabState extends State<_DocumentsTab> {
  final TextEditingController _searchCtrl = TextEditingController();
  String _selectedType = 'ALL';

  static const List<String> _typeFilters = [
    'ALL',
    'PASSPORT',
    'VISA',
    'NATIONAL_ID',
    'CONTRACT',
    'CERTIFICATE',
    'ATTACHMENT',
    'OTHER',
  ];

  @override
  void dispose() {
    _searchCtrl.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    if (widget.loading) return const Center(child: CircularProgressIndicator());

    final query = _searchCtrl.text.trim().toLowerCase();
    final filtered = widget.documents.where((d) {
      if (_selectedType != 'ALL') {
        final docType = d.documentType.toUpperCase();
        if (_selectedType == 'OTHER') {
          final standard = {'PASSPORT', 'VISA', 'NATIONAL_ID', 'CONTRACT', 'CERTIFICATE', 'ATTACHMENT'};
          if (standard.contains(docType)) return false;
        } else if (docType != _selectedType) {
          return false;
        }
      }
      if (query.isNotEmpty) {
        final inTitle = d.title.toLowerCase().contains(query);
        final inNum = d.documentNumberMasked.toLowerCase().contains(query);
        final inType = d.documentType.toLowerCase().contains(query);
        final inNotes = d.notes.toLowerCase().contains(query);
        if (!inTitle && !inNum && !inType && !inNotes) return false;
      }
      return true;
    }).toList();

    return SingleChildScrollView(
      padding: const EdgeInsets.all(24),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Row(
            children: [
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text('Worker Identity & Compliance Documents', style: AppTextStyles.h3(AppTheme.text)),
                    const SizedBox(height: 2),
                    Text(
                      'Unified store for compliance records, attachments, and government credentials.',
                      style: TextStyle(fontSize: 12.5, color: AppTheme.muted),
                    ),
                  ],
                ),
              ),
              const SizedBox(width: 12),
              ElevatedButton.icon(
                onPressed: widget.onAddDocument,
                icon: const Icon(LucideIcons.filePlus, size: 16),
                label: const Text('Add Document'),
              ),
            ],
          ),
          const SizedBox(height: 16),

          // Search & Filter Bar
          Container(
            padding: const EdgeInsets.all(12),
            decoration: BoxDecoration(
              color: AppTheme.surface,
              borderRadius: BorderRadius.circular(AppRadius.card),
              border: Border.all(color: AppTheme.border),
            ),
            child: Column(
              children: [
                TextField(
                  controller: _searchCtrl,
                  onChanged: (_) => setState(() {}),
                  decoration: InputDecoration(
                    hintText: 'Search documents by title, number, or notes...',
                    prefixIcon: Icon(LucideIcons.search, size: 16, color: AppTheme.muted),
                    suffixIcon: _searchCtrl.text.isNotEmpty
                        ? IconButton(
                            icon: const Icon(LucideIcons.x, size: 14),
                            onPressed: () {
                              _searchCtrl.clear();
                              setState(() {});
                            },
                          )
                        : null,
                    isDense: true,
                    contentPadding: const EdgeInsets.symmetric(horizontal: 12, vertical: 10),
                    border: OutlineInputBorder(
                      borderRadius: BorderRadius.circular(AppRadius.sm),
                      borderSide: BorderSide(color: AppTheme.border),
                    ),
                    enabledBorder: OutlineInputBorder(
                      borderRadius: BorderRadius.circular(AppRadius.sm),
                      borderSide: BorderSide(color: AppTheme.border),
                    ),
                  ),
                ),
                const SizedBox(height: 10),
                SingleChildScrollView(
                  scrollDirection: Axis.horizontal,
                  child: Row(
                    children: _typeFilters.map((type) {
                      final isSelected = _selectedType == type;
                      final count = type == 'ALL'
                          ? widget.documents.length
                          : type == 'OTHER'
                              ? widget.documents.where((d) => !{'PASSPORT', 'VISA', 'NATIONAL_ID', 'CONTRACT', 'CERTIFICATE', 'ATTACHMENT'}.contains(d.documentType.toUpperCase())).length
                              : widget.documents.where((d) => d.documentType.toUpperCase() == type).length;
                      return Padding(
                        padding: const EdgeInsets.only(right: 6),
                        child: FilterChip(
                          label: Text('$type ($count)'),
                          selected: isSelected,
                          onSelected: (_) => setState(() => _selectedType = type),
                          selectedColor: AppTheme.accent.withValues(alpha: 0.15),
                          checkmarkColor: AppTheme.accent,
                          labelStyle: TextStyle(
                            fontSize: 11.5,
                            fontWeight: isSelected ? FontWeight.w700 : FontWeight.w500,
                            color: isSelected ? AppTheme.accent : AppTheme.text,
                          ),
                          padding: const EdgeInsets.symmetric(horizontal: 4, vertical: 2),
                        ),
                      );
                    }).toList(),
                  ),
                ),
              ],
            ),
          ),
          const SizedBox(height: 16),

          if (widget.documents.isEmpty)
            SectionCard(
              child: Padding(
                padding: const EdgeInsets.symmetric(vertical: 36),
                child: Center(
                  child: Column(
                    children: [
                      Icon(LucideIcons.fileText, size: 40, color: AppTheme.muted),
                      const SizedBox(height: 12),
                      Text('No documents uploaded yet', style: AppTextStyles.h3(AppTheme.text)),
                      const SizedBox(height: 4),
                      Text(
                        'Upload passports, visas, employment contracts, certificates, and attachments.',
                        style: TextStyle(color: AppTheme.muted, fontSize: 13),
                      ),
                    ],
                  ),
                ),
              ),
            )
          else if (filtered.isEmpty)
            SectionCard(
              child: Padding(
                padding: const EdgeInsets.symmetric(vertical: 32),
                child: Center(
                  child: Column(
                    children: [
                      Icon(LucideIcons.searchX, size: 36, color: AppTheme.muted),
                      const SizedBox(height: 12),
                      Text('No matching documents found', style: AppTextStyles.h3(AppTheme.text)),
                      const SizedBox(height: 4),
                      Text(
                        'Try clearing the search query or changing the category filter.',
                        style: TextStyle(color: AppTheme.muted, fontSize: 13),
                      ),
                    ],
                  ),
                ),
              ),
            )
          else
            ListView.separated(
              shrinkWrap: true,
              physics: const NeverScrollableScrollPhysics(),
              itemCount: filtered.length,
              separatorBuilder: (_, __) => const SizedBox(height: 10),
              itemBuilder: (ctx, idx) {
                final d = filtered[idx];
                final expiryStr = d.expiryDate != null ? widget.dateFormat.format(d.expiryDate!) : 'No Expiry';
                final hasFile = d.fileUrl.isNotEmpty;

                return Container(
                  padding: const EdgeInsets.all(16),
                  decoration: BoxDecoration(
                    color: AppTheme.surface,
                    borderRadius: BorderRadius.circular(AppRadius.card),
                    border: Border.all(color: AppTheme.border),
                  ),
                  child: Row(
                    children: [
                      Container(
                        padding: const EdgeInsets.all(10),
                        decoration: BoxDecoration(
                          color: AppTheme.subtle,
                          borderRadius: BorderRadius.circular(AppRadius.sm),
                        ),
                        child: Icon(_docIcon(d.documentType), size: 20, color: AppTheme.accent),
                      ),
                      const SizedBox(width: 16),
                      Expanded(
                        child: Column(
                          crossAxisAlignment: CrossAxisAlignment.start,
                          children: [
                            Row(
                              children: [
                                Flexible(
                                  child: Text(
                                    d.title,
                                    style: const TextStyle(fontWeight: FontWeight.w700, fontSize: 14),
                                    overflow: TextOverflow.ellipsis,
                                  ),
                                ),
                                const SizedBox(width: 8),
                                Container(
                                  padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 2),
                                  decoration: BoxDecoration(
                                    color: AppTheme.subtle,
                                    borderRadius: BorderRadius.circular(4),
                                  ),
                                  child: Text(
                                    d.documentType,
                                    style: TextStyle(fontSize: 10.5, fontWeight: FontWeight.w600, color: AppTheme.muted),
                                  ),
                                ),
                              ],
                            ),
                            const SizedBox(height: 4),
                            Wrap(
                              spacing: 12,
                              runSpacing: 4,
                              children: [
                                if (d.documentNumberMasked.isNotEmpty)
                                  Text(
                                    'Number: ${d.documentNumberMasked}',
                                    style: TextStyle(
                                      fontSize: 12,
                                      color: AppTheme.muted,
                                      fontFeatures: const [FontFeature.tabularFigures()],
                                    ),
                                  ),
                                Text(
                                  'Expires: $expiryStr',
                                  style: TextStyle(fontSize: 12, color: AppTheme.muted),
                                ),
                                if (d.notes.isNotEmpty)
                                  Text(
                                    'Notes: ${d.notes}',
                                    style: TextStyle(fontSize: 12, color: AppTheme.muted, fontStyle: FontStyle.italic),
                                    maxLines: 1,
                                    overflow: TextOverflow.ellipsis,
                                  ),
                              ],
                            ),
                          ],
                        ),
                      ),
                      _DocumentExpiryPill(doc: d),
                      const SizedBox(width: 8),
                      if (hasFile) ...[
                        IconButton(
                          icon: const Icon(LucideIcons.externalLink, size: 16),
                          tooltip: 'Open / View File',
                          onPressed: () async {
                            final uri = Uri.tryParse(d.fileUrl);
                            if (uri != null) {
                              try {
                                await launchUrl(uri, mode: LaunchMode.externalApplication);
                              } catch (_) {}
                            }
                          },
                        ),
                        const SizedBox(width: 4),
                      ],
                      IconButton(
                        icon: const Icon(LucideIcons.trash2, size: 16, color: Colors.red),
                        tooltip: 'Delete Document',
                        onPressed: () => widget.onDeleteDocument(d),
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

  IconData _docIcon(String type) {
    switch (type.toUpperCase()) {
      case 'PASSPORT':
        return LucideIcons.plane;
      case 'VISA':
        return LucideIcons.stamp;
      case 'NATIONAL_ID':
        return LucideIcons.creditCard;
      case 'CONTRACT':
        return LucideIcons.fileCheck;
      case 'CERTIFICATE':
        return LucideIcons.award;
      case 'ATTACHMENT':
        return LucideIcons.paperclip;
      default:
        return LucideIcons.fileText;
    }
  }
}

class _DocumentExpiryPill extends StatelessWidget {
  final EmployeeDocument doc;

  const _DocumentExpiryPill({required this.doc});

  @override
  Widget build(BuildContext context) {
    Color bg;
    Color fg;
    String text;

    if (doc.isExpired) {
      bg = Colors.red.withValues(alpha: 0.12);
      fg = Colors.red.shade700;
      text = 'EXPIRED';
    } else if (doc.isExpiringSoon) {
      bg = Colors.amber.withValues(alpha: 0.15);
      fg = Colors.amber.shade800;
      text = doc.daysRemaining != null ? 'EXPIRING IN ${doc.daysRemaining}D' : 'EXPIRING SOON';
    } else {
      bg = Colors.green.withValues(alpha: 0.12);
      fg = Colors.green.shade700;
      text = 'VALID';
    }

    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 4),
      decoration: BoxDecoration(
        color: bg,
        borderRadius: BorderRadius.circular(AppRadius.pill),
      ),
      child: Text(
        text,
        style: TextStyle(
          fontSize: 10.5,
          fontWeight: FontWeight.w800,
          color: fg,
        ),
      ),
    );
  }
}

// ─────────────────────────────────────────────────────────────
// Financials & Activity Tab
// ─────────────────────────────────────────────────────────────

class _FinancialsTab extends StatefulWidget {
  final Employee employee;

  const _FinancialsTab({required this.employee});

  @override
  State<_FinancialsTab> createState() => _FinancialsTabState();
}

class _FinancialsTabState extends State<_FinancialsTab> {
  bool _loading = true;
  String? _error;
  EmployeeFinancialSummary? _summary;
  List<EmployeeLedgerEntry> _recentLedger = [];

  String get _currency {
    if (widget.employee.currency.isNotEmpty) return widget.employee.currency;
    if (widget.employee.activeCompensation?.currency != null &&
        widget.employee.activeCompensation!.currency.isNotEmpty) {
      return widget.employee.activeCompensation!.currency;
    }
    return Session.currency.isNotEmpty ? Session.currency : 'USD';
  }

  @override
  void initState() {
    super.initState();
    _loadFinancials();
  }

  Future<void> _loadFinancials() async {
    if (widget.employee.id == null) {
      if (mounted) setState(() => _loading = false);
      return;
    }
    setState(() {
      _loading = true;
      _error = null;
    });

    try {
      final empId = widget.employee.id!;
      final results = await Future.wait([
        Database.getEmployeeFinancialSummary(empId),
        Database.listEmployeeLedger(empId),
      ]);
      if (mounted) {
        final ledger = results[1] as List<EmployeeLedgerEntry>;
        setState(() {
          _summary = results[0] as EmployeeFinancialSummary;
          _recentLedger = ledger.take(5).toList();
          _loading = false;
        });
      }
    } catch (e) {
      if (mounted) {
        setState(() {
          _error = e.toString();
          _loading = false;
        });
      }
    }
  }

  Future<void> _openFinancialHub() async {
    await showDialog(
      context: context,
      builder: (_) => EmployeeFinancialsHub(
        employee: widget.employee,
        currencySymbol: _currency,
      ),
    );
    if (mounted) {
      _loadFinancials();
    }
  }

  @override
  Widget build(BuildContext context) {
    final s = _summary ?? EmployeeFinancialSummary(employeeId: widget.employee.id ?? 0);

    return SingleChildScrollView(
      padding: const EdgeInsets.all(24),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          // Header Row with Hub Action
          Row(
            children: [
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text('Employee Financial Snapshot', style: AppTextStyles.h3(AppTheme.text)),
                    const SizedBox(height: 2),
                    Text(
                      'Real-time overview of advances, company loans, pending claims, and audit ledger.',
                      style: TextStyle(fontSize: 12.5, color: AppTheme.muted),
                    ),
                  ],
                ),
              ),
              const SizedBox(width: 12),
              ElevatedButton.icon(
                onPressed: _openFinancialHub,
                icon: const Icon(LucideIcons.externalLink, size: 16),
                label: const Text('Open Full Financial Hub'),
              ),
            ],
          ),
          const SizedBox(height: 20),

          if (_loading) ...[
            const LinearProgressIndicator(),
            const SizedBox(height: 16),
          ],

          if (_error != null) ...[
            Container(
              padding: const EdgeInsets.all(12),
              margin: const EdgeInsets.only(bottom: 16),
              decoration: BoxDecoration(
                color: AppTheme.danger.withValues(alpha: 0.1),
                borderRadius: BorderRadius.circular(AppRadius.card),
                border: Border.all(color: AppTheme.danger.withValues(alpha: 0.3)),
              ),
              child: Row(
                children: [
                  Icon(LucideIcons.alertCircle, size: 16, color: AppTheme.danger),
                  const SizedBox(width: 8),
                  Expanded(
                    child: Text(
                      'Could not sync latest ledger totals ($_error). Cached totals shown below.',
                      style: TextStyle(fontSize: 12, color: AppTheme.danger),
                    ),
                  ),
                  TextButton(
                    onPressed: _loadFinancials,
                    child: const Text('Retry'),
                  ),
                ],
              ),
            ),
          ],

          // 4 KPI Cards
          LayoutBuilder(
            builder: (context, constraints) {
              final isWide = constraints.maxWidth > 850;
              final cards = [
                _metricCard(
                  title: 'Outstanding Advances',
                  value: Formatters.currency(s.totalAdvanceBalance(_currency), currency: _currency),
                  subtitle: '${s.activeAdvancesCount} active advance(s)',
                  icon: LucideIcons.banknote,
                  color: AppTheme.primary,
                ),
                _metricCard(
                  title: 'Active Loans',
                  value: Formatters.currency(s.totalLoanBalance(_currency), currency: _currency),
                  subtitle: '${s.activeLoansCount} active loan(s)',
                  icon: LucideIcons.landmark,
                  color: const Color(0xFF6366F1),
                ),
                _metricCard(
                  title: 'Pending Reimbursements',
                  value: Formatters.currency(s.totalPendingReimbursement(_currency), currency: _currency),
                  subtitle: '${s.pendingReimbursementsCount} claim(s) pending/approved',
                  icon: LucideIcons.receipt,
                  color: AppTheme.warning,
                ),
                _metricCard(
                  title: s.netReceivableMinor >= 0 ? 'Net Debt Receivable' : 'Net Company Payable',
                  value: Formatters.currency(
                    fromMinor(s.netReceivableMinor.abs(), exponentForCurrency(_currency)),
                    currency: _currency,
                  ),
                  subtitle: s.netReceivableMinor > 0
                      ? 'Employee owes company'
                      : s.netReceivableMinor < 0
                          ? 'Company owes employee'
                          : 'Zero balance (Settled)',
                  icon: LucideIcons.scale,
                  color: s.netReceivableMinor > 0
                      ? AppTheme.warning
                      : s.netReceivableMinor < 0
                          ? AppTheme.info
                          : AppTheme.success,
                ),
              ];

              if (isWide) {
                return Row(
                  children: cards
                      .map((c) => Expanded(
                            child: Padding(
                              padding: const EdgeInsets.symmetric(horizontal: 6),
                              child: c,
                            ),
                          ))
                      .toList(),
                );
              } else {
                return Wrap(
                  spacing: 12,
                  runSpacing: 12,
                  children: cards.map((c) => SizedBox(width: (constraints.maxWidth - 12) / 2, child: c)).toList(),
                );
              }
            },
          ),
          const SizedBox(height: 24),

          // Recent Activity Preview Section
          SectionCard(
            title: 'Recent Financial Ledger Activity',
            subtitle: 'Last 5 chronological transactions posted to the employee financial ledger.',
            icon: LucideIcons.history,
            child: _recentLedger.isEmpty
                ? Padding(
                    padding: const EdgeInsets.symmetric(vertical: 28),
                    child: Center(
                      child: Column(
                        children: [
                          Icon(LucideIcons.fileClock, size: 32, color: AppTheme.muted),
                          const SizedBox(height: 8),
                          Text('No transactions recorded in the financial ledger yet.',
                              style: TextStyle(color: AppTheme.muted, fontSize: 13)),
                        ],
                      ),
                    ),
                  )
                : Column(
                    children: [
                      // Header Row
                      Container(
                        padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 8),
                        decoration: BoxDecoration(
                          color: AppTheme.subtle,
                          borderRadius: const BorderRadius.vertical(top: Radius.circular(6)),
                          border: Border(bottom: BorderSide(color: AppTheme.border)),
                        ),
                        child: Row(
                          children: [
                            SizedBox(
                              width: 90,
                              child: Text('Date', style: TextStyle(fontSize: 11, fontWeight: FontWeight.w700, color: AppTheme.muted)),
                            ),
                            SizedBox(
                              width: 140,
                              child: Text('Event Type', style: TextStyle(fontSize: 11, fontWeight: FontWeight.w700, color: AppTheme.muted)),
                            ),
                            Expanded(
                              child: Text('Description', style: TextStyle(fontSize: 11, fontWeight: FontWeight.w700, color: AppTheme.muted)),
                            ),
                            SizedBox(
                              width: 110,
                              child: Center(
                                child: Text('Direction', style: TextStyle(fontSize: 11, fontWeight: FontWeight.w700, color: AppTheme.muted)),
                              ),
                            ),
                            SizedBox(
                              width: 110,
                              child: Text('Amount', textAlign: TextAlign.right, style: TextStyle(fontSize: 11, fontWeight: FontWeight.w700, color: AppTheme.muted)),
                            ),
                            SizedBox(
                              width: 110,
                              child: Text('Running Balance', textAlign: TextAlign.right, style: TextStyle(fontSize: 11, fontWeight: FontWeight.w700, color: AppTheme.muted)),
                            ),
                          ],
                        ),
                      ),
                      // Rows
                      ListView.separated(
                        shrinkWrap: true,
                        physics: const NeverScrollableScrollPhysics(),
                        itemCount: _recentLedger.length,
                        separatorBuilder: (_, __) => Divider(height: 1, color: AppTheme.border),
                        itemBuilder: (context, idx) {
                          final e = _recentLedger[idx];
                          final isDebit = e.direction == 'DEBIT';
                          final isPayout = e.direction == 'PAYOUT';
                          final entryCurr = e.currency.isNotEmpty ? e.currency : _currency;

                          return Padding(
                            padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 10),
                            child: Row(
                              children: [
                                SizedBox(
                                  width: 90,
                                  child: Text(e.entryDate, style: TextStyle(fontSize: 12, color: AppTheme.muted)),
                                ),
                                SizedBox(
                                  width: 140,
                                  child: Text(
                                    e.entryType.replaceAll('_', ' '),
                                    style: const TextStyle(fontSize: 11.5, fontWeight: FontWeight.w600),
                                  ),
                                ),
                                Expanded(
                                  child: Text(
                                    e.description,
                                    style: TextStyle(fontSize: 12.5, color: AppTheme.text),
                                    maxLines: 1,
                                    overflow: TextOverflow.ellipsis,
                                  ),
                                ),
                                SizedBox(
                                  width: 110,
                                  child: Center(
                                    child: Container(
                                      padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 2),
                                      decoration: BoxDecoration(
                                        color: isPayout
                                            ? AppTheme.primary.withValues(alpha: 0.12)
                                            : isDebit
                                                ? AppTheme.warning.withValues(alpha: 0.12)
                                                : AppTheme.success.withValues(alpha: 0.12),
                                        borderRadius: BorderRadius.circular(4),
                                      ),
                                      child: Text(
                                        isPayout
                                            ? 'SALARY PAYOUT'
                                            : isDebit
                                                ? 'DISBURSEMENT (+)'
                                                : 'REPAYMENT (-)',
                                        style: TextStyle(
                                          fontSize: 9.5,
                                          fontWeight: FontWeight.w700,
                                          color: isPayout
                                              ? AppTheme.primary
                                              : isDebit
                                                  ? AppTheme.warning
                                                  : AppTheme.success,
                                        ),
                                      ),
                                    ),
                                  ),
                                ),
                                SizedBox(
                                  width: 110,
                                  child: Text(
                                    Formatters.currency(e.amount, currency: entryCurr),
                                    textAlign: TextAlign.right,
                                    style: TextStyle(
                                      fontSize: 12.5,
                                      fontWeight: FontWeight.w700,
                                      color: isPayout ? AppTheme.primary : (isDebit ? AppTheme.warning : AppTheme.success),
                                      fontFeatures: const [FontFeature.tabularFigures()],
                                    ),
                                  ),
                                ),
                                SizedBox(
                                  width: 110,
                                  child: Text(
                                    Formatters.currency(e.balanceAfter, currency: entryCurr),
                                    textAlign: TextAlign.right,
                                    style: TextStyle(
                                      fontSize: 12.5,
                                      fontWeight: FontWeight.w600,
                                      color: AppTheme.text,
                                      fontFeatures: const [FontFeature.tabularFigures()],
                                    ),
                                  ),
                                ),
                              ],
                            ),
                          );
                        },
                      ),
                    ],
                  ),
          ),
        ],
      ),
    );
  }

  Widget _metricCard({
    required String title,
    required String value,
    required String subtitle,
    required IconData icon,
    required Color color,
  }) {
    return Container(
      padding: const EdgeInsets.all(16),
      decoration: BoxDecoration(
        color: AppTheme.surface,
        borderRadius: BorderRadius.circular(AppRadius.card),
        border: Border.all(color: AppTheme.border),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Row(
            children: [
              Expanded(
                child: Text(
                  title,
                  style: TextStyle(
                    fontSize: 12,
                    fontWeight: FontWeight.w600,
                    color: AppTheme.muted,
                  ),
                  maxLines: 1,
                  overflow: TextOverflow.ellipsis,
                ),
              ),
              const SizedBox(width: 8),
              Container(
                padding: const EdgeInsets.all(6),
                decoration: BoxDecoration(
                  color: color.withValues(alpha: 0.12),
                  borderRadius: BorderRadius.circular(AppRadius.sm),
                ),
                child: Icon(icon, size: 16, color: color),
              ),
            ],
          ),
          const SizedBox(height: 8),
          Text(
            value,
            style: TextStyle(
              fontSize: 18,
              fontWeight: FontWeight.w800,
              color: AppTheme.text,
              fontFeatures: const [FontFeature.tabularFigures()],
            ),
            maxLines: 1,
            overflow: TextOverflow.ellipsis,
          ),
          const SizedBox(height: 4),
          Text(
            subtitle,
            style: TextStyle(
              fontSize: 11,
              color: AppTheme.muted,
            ),
            maxLines: 1,
            overflow: TextOverflow.ellipsis,
          ),
        ],
      ),
    );
  }
}

// ─────────────────────────────────────────────────────────────
// Reusable Pills & Badges
// ─────────────────────────────────────────────────────────────

class _StatusPill extends StatelessWidget {
  final String status;

  const _StatusPill({required this.status});

  @override
  Widget build(BuildContext context) {
    Color bg;
    Color fg;

    switch (status.toLowerCase()) {
      case 'active':
        bg = Colors.green.withValues(alpha: 0.12);
        fg = Colors.green.shade700;
        break;
      case 'terminated':
        bg = Colors.red.withValues(alpha: 0.12);
        fg = Colors.red.shade700;
        break;
      case 'archived':
        bg = Colors.grey.withValues(alpha: 0.2);
        fg = Colors.grey.shade700;
        break;
      case 'notice':
        bg = Colors.amber.withValues(alpha: 0.15);
        fg = Colors.amber.shade800;
        break;
      default:
        bg = AppTheme.subtle;
        fg = AppTheme.text;
    }

    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 3),
      decoration: BoxDecoration(
        color: bg,
        borderRadius: BorderRadius.circular(AppRadius.pill),
      ),
      child: Text(
        status.toUpperCase(),
        style: TextStyle(
          fontSize: 10,
          fontWeight: FontWeight.w800,
          color: fg,
        ),
      ),
    );
  }
}

class _WorkerTypePill extends StatelessWidget {
  final String workerType;
  final String contractorType;

  const _WorkerTypePill({required this.workerType, required this.contractorType});

  @override
  Widget build(BuildContext context) {
    final isContractor = workerType.toLowerCase() == 'contractor' || workerType.toLowerCase() == 'subcontractor';
    final label = isContractor
        ? (contractorType.isNotEmpty ? contractorType.toUpperCase() : 'CONTRACTOR')
        : 'DIRECT STAFF';

    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 7, vertical: 2.5),
      decoration: BoxDecoration(
        color: AppTheme.subtle,
        borderRadius: BorderRadius.circular(4),
        border: Border.all(color: AppTheme.border),
      ),
      child: Text(
        label,
        style: TextStyle(
          fontSize: 10,
          fontWeight: FontWeight.w700,
          color: AppTheme.muted,
        ),
      ),
    );
  }
}

class _CountBadge extends StatelessWidget {
  final int count;
  final bool hasAlert;

  const _CountBadge({required this.count, this.hasAlert = false});

  @override
  Widget build(BuildContext context) {
    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 1.5),
      decoration: BoxDecoration(
        color: hasAlert ? Colors.amber.withValues(alpha: 0.2) : AppTheme.subtle,
        borderRadius: BorderRadius.circular(AppRadius.pill),
      ),
      child: Text(
        '$count',
        style: TextStyle(
          fontSize: 10.5,
          fontWeight: FontWeight.w700,
          color: hasAlert ? Colors.amber.shade800 : AppTheme.muted,
        ),
      ),
    );
  }
}

// ─────────────────────────────────────────────────────────────
// Termination Dialog with Direct Reports Reassignment
// ─────────────────────────────────────────────────────────────

class TerminationDialog extends StatefulWidget {
  final Employee employee;
  final List<Employee> availableManagers;

  const TerminationDialog({
    super.key,
    required this.employee,
    required this.availableManagers,
  });

  @override
  State<TerminationDialog> createState() => _TerminationDialogState();
}

class _TerminationDialogState extends State<TerminationDialog> {
  final _reasonController = TextEditingController();
  final _notesController = TextEditingController();
  DateTime _leavingDate = DateTime.now();
  int? _reassignToManagerId;

  @override
  void dispose() {
    _reasonController.dispose();
    _notesController.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final reportsCount = widget.employee.directReportsCount;

    return AlertDialog(
      title: Row(
        children: [
          Icon(LucideIcons.userMinus, size: 20, color: Colors.orange.shade700),
          const SizedBox(width: 10),
          const Text('Terminate Employment'),
        ],
      ),
      content: SizedBox(
        width: 480,
        child: SingleChildScrollView(
          child: Column(
            mainAxisSize: MainAxisSize.min,
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              Text(
                'Mark ${widget.employee.displayName} as Terminated. Their record will remain available for payroll and compliance records.',
                style: TextStyle(fontSize: 13, color: AppTheme.muted),
              ),
              const SizedBox(height: 16),

              // Direct Reports Warning & Reassignment
              if (reportsCount > 0) ...[
                Container(
                  padding: const EdgeInsets.all(12),
                  decoration: BoxDecoration(
                    color: Colors.amber.withValues(alpha: 0.12),
                    borderRadius: BorderRadius.circular(AppRadius.sm),
                    border: Border.all(color: Colors.amber.shade300),
                  ),
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Row(
                        children: [
                          Icon(LucideIcons.alertCircle, size: 16, color: Colors.amber.shade800),
                          const SizedBox(width: 8),
                          Text(
                            'This employee manages $reportsCount direct ${reportsCount == 1 ? 'report' : 'reports'}.',
                            style: TextStyle(
                              fontSize: 12.5,
                              fontWeight: FontWeight.w700,
                              color: Colors.amber.shade900,
                            ),
                          ),
                        ],
                      ),
                      const SizedBox(height: 8),
                      Text(
                        'Reassign reports to a new manager:',
                        style: TextStyle(fontSize: 12, color: Colors.amber.shade900),
                      ),
                      const SizedBox(height: 6),
                      DropdownButtonFormField<int>(
                        value: _reassignToManagerId,
                        decoration: const InputDecoration(
                          isDense: true,
                          contentPadding: EdgeInsets.symmetric(horizontal: 10, vertical: 8),
                          hintText: 'Select New Manager',
                        ),
                        items: [
                          const DropdownMenuItem<int>(
                            value: null,
                            child: Text('Leave Unassigned (Top Level)'),
                          ),
                          ...widget.availableManagers.map(
                            (m) => DropdownMenuItem<int>(
                              value: m.id,
                              child: Text('${m.displayName} (${m.role})'),
                            ),
                          ),
                        ],
                        onChanged: (val) => setState(() => _reassignToManagerId = val),
                      ),
                    ],
                  ),
                ),
                const SizedBox(height: 16),
              ],

              // Leaving Date
              ListTile(
                contentPadding: EdgeInsets.zero,
                title: const Text('Leaving Date', style: TextStyle(fontSize: 13, fontWeight: FontWeight.w600)),
                subtitle: Text(DateFormat('yyyy-MM-dd').format(_leavingDate)),
                trailing: const Icon(LucideIcons.calendar, size: 18),
                onTap: () async {
                  final picked = await showDatePicker(
                    context: context,
                    initialDate: _leavingDate,
                    firstDate: DateTime(2000),
                    lastDate: DateTime(2100),
                  );
                  if (picked != null) setState(() => _leavingDate = picked);
                },
              ),
              const SizedBox(height: 8),

              // Termination Reason
              TextField(
                controller: _reasonController,
                decoration: const InputDecoration(
                  labelText: 'Termination Reason',
                  hintText: 'e.g. Resignation, Project Completion, End of Contract',
                ),
              ),
              const SizedBox(height: 12),

              // Handover Notes
              TextField(
                controller: _notesController,
                maxLines: 2,
                decoration: const InputDecoration(
                  labelText: 'Handover Notes',
                  hintText: 'Optional notes regarding handover or clearance',
                ),
              ),
            ],
          ),
        ),
      ),
      actions: [
        TextButton(
          onPressed: () => Navigator.pop(context),
          child: const Text('Cancel'),
        ),
        ElevatedButton(
          style: ElevatedButton.styleFrom(backgroundColor: Colors.orange.shade700),
          onPressed: () {
            Navigator.pop(context, {
              'leaving_date': DateFormat('yyyy-MM-dd').format(_leavingDate),
              'termination_reason': _reasonController.text.trim(),
              'reassign_reports_to_manager_id': _reassignToManagerId,
              'notes': _notesController.text.trim(),
            });
          },
          child: const Text('Confirm Termination'),
        ),
      ],
    );
  }
}

// ─────────────────────────────────────────────────────────────
// Add Document Dialog
// ─────────────────────────────────────────────────────────────

class _AddDocumentDialog extends StatefulWidget {
  final int employeeId;

  const _AddDocumentDialog({required this.employeeId});

  @override
  State<_AddDocumentDialog> createState() => _AddDocumentDialogState();
}

class _AddDocumentDialogState extends State<_AddDocumentDialog> {
  final _titleController = TextEditingController();
  final _numberController = TextEditingController();
  final _notesController = TextEditingController();
  String _docType = 'PASSPORT';
  DateTime? _expiryDate;

  final List<String> _types = [
    'PASSPORT',
    'VISA',
    'NATIONAL_ID',
    'CONTRACT',
    'CERTIFICATE',
    'OTHER',
  ];

  @override
  void dispose() {
    _titleController.dispose();
    _numberController.dispose();
    _notesController.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    return AlertDialog(
      title: const Text('Add Compliance Document'),
      content: SizedBox(
        width: 440,
        child: SingleChildScrollView(
          child: Column(
            mainAxisSize: MainAxisSize.min,
            children: [
              DropdownButtonFormField<String>(
                value: _docType,
                decoration: const InputDecoration(labelText: 'Document Type'),
                items: _types.map((t) => DropdownMenuItem(value: t, child: Text(t))).toList(),
                onChanged: (v) {
                  if (v != null) {
                    setState(() {
                      _docType = v;
                      if (_titleController.text.isEmpty) {
                        _titleController.text = v[0] + v.substring(1).toLowerCase();
                      }
                    });
                  }
                },
              ),
              const SizedBox(height: 12),
              TextField(
                controller: _titleController,
                decoration: const InputDecoration(
                  labelText: 'Title / Description',
                  hintText: 'e.g. Passport Copy, Residence Visa',
                ),
              ),
              const SizedBox(height: 12),
              TextField(
                controller: _numberController,
                decoration: const InputDecoration(
                  labelText: 'Document Number',
                  hintText: 'Masked automatically upon save',
                ),
              ),
              const SizedBox(height: 12),
              ListTile(
                contentPadding: EdgeInsets.zero,
                title: const Text('Expiry Date', style: TextStyle(fontSize: 13, fontWeight: FontWeight.w600)),
                subtitle: Text(_expiryDate != null ? DateFormat('yyyy-MM-dd').format(_expiryDate!) : 'No Expiry Set'),
                trailing: Row(
                  mainAxisSize: MainAxisSize.min,
                  children: [
                    if (_expiryDate != null)
                      IconButton(
                        icon: const Icon(LucideIcons.x, size: 16),
                        onPressed: () => setState(() => _expiryDate = null),
                      ),
                    const Icon(LucideIcons.calendar, size: 18),
                  ],
                ),
                onTap: () async {
                  final picked = await showDatePicker(
                    context: context,
                    initialDate: _expiryDate ?? DateTime.now().add(const Duration(days: 365)),
                    firstDate: DateTime(2000),
                    lastDate: DateTime(2100),
                  );
                  if (picked != null) setState(() => _expiryDate = picked);
                },
              ),
            ],
          ),
        ),
      ),
      actions: [
        TextButton(
          onPressed: () => Navigator.pop(context),
          child: const Text('Cancel'),
        ),
        ElevatedButton(
          onPressed: () {
            if (_titleController.text.trim().isEmpty) {
              showSnack(context, 'Title is required');
              return;
            }
            Navigator.pop(context, {
              'document_type': _docType,
              'title': _titleController.text.trim(),
              'document_number': _numberController.text.trim(),
              if (_expiryDate != null) 'expiry_date': DateFormat('yyyy-MM-dd').format(_expiryDate!),
            });
          },
          child: const Text('Save Document'),
        ),
      ],
    );
  }
}
