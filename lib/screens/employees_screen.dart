import 'dart:typed_data';
import 'package:file_picker/file_picker.dart';
import 'package:flutter/material.dart';
import 'package:intl/intl.dart';
import 'package:shimmer/shimmer.dart';
import 'package:lucide_icons_flutter/lucide_icons.dart';
import '../main.dart' show auth;
import '../models/models.dart';
import '../services/database.dart';
import '../services/pdf_saver.dart';
import '../theme/app_theme.dart';
import '../theme/tokens.dart';
import '../widgets/common.dart';
import '../services/session.dart';
import '../services/formatters.dart';
import 'timesheets_screen.dart';
import 'employee_financials_widgets.dart';
import 'payroll_screen.dart';
import 'employee_profile_screen.dart';

class EmployeesScreen extends StatefulWidget {
  const EmployeesScreen({super.key});
  @override
  State<EmployeesScreen> createState() => _EmployeesScreenState();
}

class _EmployeesScreenState extends State<EmployeesScreen> {
  Future<List<Employee>>? _future;
  final TextEditingController _searchController = TextEditingController();
  String _search = '';
  String _selectedDept = 'All';
  String _selectedStatus = 'All';
  String _selectedWorkerType = 'All';
  bool _isTableView = true;
  Organization? _org;

  @override
  void initState() {
    super.initState();
    _reload();
    _loadOrg();
  }

  @override
  void dispose() {
    _searchController.dispose();
    super.dispose();
  }

  void _reload() => setState(() { _future = Database.listEmployees(); });

  Future<void> _loadOrg() async {
    try {
      final o = await Database.getOrganization();
      if (mounted) setState(() => _org = o);
    } catch (_) {}
  }

  void _resetFilters() {
    setState(() {
      _search = '';
      _searchController.clear();
      _selectedDept = 'All';
      _selectedStatus = 'All';
      _selectedWorkerType = 'All';
    });
  }

  @override
  Widget build(BuildContext context) {
    return ModulePage(
      title: 'Employees',
      subtitle: 'Manage your team members, roles, departments, and records.',
      actions: [
        OutlinedButton.icon(
          onPressed: () {
            Navigator.of(context).push(
              MaterialPageRoute(builder: (ctx) => const PayrollScreen()),
            );
          },
          icon: const Icon(LucideIcons.banknote, size: 16),
          label: const Text('Payroll & Payslips'),
        ),
        const SizedBox(width: 8),
        ElevatedButton.icon(
          onPressed: _addEmployee,
          icon: const Icon(Icons.add_rounded, size: 18),
          label: const Text('Add Employee'),
        ),
      ],
      body: FutureBuilder<List<Employee>>(
        future: _future,
        builder: (context, snap) {
          if (snap.connectionState != ConnectionState.done) {
            return const _EmployeeShimmerLoading();
          }
          if (snap.hasError) return _errorState(snap.error.toString());
          final all = snap.data ?? [];

          // Compute executive KPI stats
          final totalCount = all.length;
          final activeCount = all.where((e) => e.status == 'Active').length;
          final directStaffCount = all.where((e) => !e.isContractor).length;
          final activeDirectCount = all.where((e) => !e.isContractor && e.status == 'Active').length;
          final contractorCount = all.where((e) => e.isContractor).length;
          final activeContractorCount = all.where((e) => e.isContractor && e.status == 'Active').length;

          final primaryCurrency = _org?.currency.isNotEmpty == true ? _org!.currency : Session.currency;
          final Map<String, double> salaryByCurrency = {};
          for (final e in all.where((e) => e.status == 'Active' && e.salary > 0)) {
            final curr = e.currency.isNotEmpty ? e.currency : primaryCurrency;
            salaryByCurrency[curr] = (salaryByCurrency[curr] ?? 0.0) + e.salary;
          }

          // Extract departments dynamically
          final depts = ['All', ...all.map((e) => e.department).where((d) => d.isNotEmpty).toSet()];

          // Apply filters
          final items = all.where((e) {
            final matchSearch = _search.isEmpty ||
                e.name.toLowerCase().contains(_search) ||
                e.role.toLowerCase().contains(_search) ||
                e.department.toLowerCase().contains(_search) ||
                e.email.toLowerCase().contains(_search);

            final matchDept = _selectedDept == 'All' || e.department == _selectedDept;
            final matchStatus = _selectedStatus == 'All' || e.status == _selectedStatus;
            final matchWorkerType = _selectedWorkerType == 'All' ||
                (_selectedWorkerType == 'employee' || _selectedWorkerType == 'Staff'
                    ? !e.isContractor
                    : e.isContractor);

            return matchSearch && matchDept && matchStatus && matchWorkerType;
          }).toList();

          final hasActiveFilters = _search.isNotEmpty ||
              _selectedDept != 'All' ||
              _selectedStatus != 'All' ||
              _selectedWorkerType != 'All';

          return Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              // ── 1. Executive Workforce KPI Strip ──
              _EmployeeKpiStrip(
                totalCount: totalCount,
                activeCount: activeCount,
                directStaffCount: directStaffCount,
                activeDirectCount: activeDirectCount,
                contractorCount: contractorCount,
                activeContractorCount: activeContractorCount,
                salaryByCurrency: salaryByCurrency,
                primaryCurrency: primaryCurrency,
              ),
              const SizedBox(height: 16),

              // ── 2. Unified Filter & Command Bar ──
              _EmployeeFilterToolbar(
                searchController: _searchController,
                search: _search,
                onSearchChanged: (v) => setState(() => _search = v.trim().toLowerCase()),
                selectedWorkerType: _selectedWorkerType,
                onWorkerTypeChanged: (v) => setState(() => _selectedWorkerType = v),
                totalCount: totalCount,
                directStaffCount: directStaffCount,
                subCount: contractorCount,
                selectedDept: _selectedDept,
                depts: depts,
                onDeptChanged: (v) => setState(() => _selectedDept = v),
                selectedStatus: _selectedStatus,
                onStatusChanged: (v) => setState(() => _selectedStatus = v),
                onReset: _resetFilters,
                hasActiveFilters: hasActiveFilters,
              ),
              const SizedBox(height: 16),

              if (all.isEmpty)
                _emptyState()
              else if (items.isEmpty)
                _noResultsState()
              else ...[
                // ── 3. Subheader: Count & View Switch ──
                Padding(
                  padding: const EdgeInsets.only(bottom: 12),
                  child: Row(
                    mainAxisAlignment: MainAxisAlignment.spaceBetween,
                    children: [
                      Row(
                        children: [
                          Text(
                            '${items.length} ${items.length == 1 ? 'TEAM MEMBER' : 'TEAM MEMBERS'}',
                            style: AppTextStyles.overline(AppTheme.muted),
                          ),
                          if (hasActiveFilters) ...[
                            const SizedBox(width: 8),
                            Container(
                              padding: const EdgeInsets.symmetric(horizontal: 7, vertical: 2),
                              decoration: BoxDecoration(
                                color: AppTheme.subtle,
                                borderRadius: BorderRadius.circular(4),
                                border: Border.all(color: AppTheme.border),
                              ),
                              child: Text(
                                'Filtered from $totalCount',
                                style: TextStyle(
                                  fontSize: 10.5,
                                  fontWeight: FontWeight.w600,
                                  color: AppTheme.muted,
                                ),
                              ),
                            ),
                          ],
                        ],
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
                              icon: LucideIcons.table,
                              tooltip: 'Table View (High Density)',
                              selected: _isTableView,
                              onTap: () => setState(() => _isTableView = true),
                            ),
                            Container(width: 1, height: 16, color: AppTheme.border),
                            _viewModeButton(
                              icon: LucideIcons.layoutGrid,
                              tooltip: 'Directory Card View',
                              selected: !_isTableView,
                              onTap: () => setState(() => _isTableView = false),
                            ),
                          ],
                        ),
                      ),
                    ],
                  ),
                ),

                // ── 4. Main Data Presentation ──
                LayoutBuilder(builder: (context, constraints) {
                  final width = constraints.maxWidth;

                  // High-density data table on desktop/tablets when table mode is selected
                  if (_isTableView && width >= 700) {
                    return _EmployeeTableView(
                      items: items,
                      currencySymbol: primaryCurrency,
                      canDelete: auth.isAdmin,
                      onView: _openProfile,
                      onQuickView: _quickView,
                      onEdit: _editEmployee,
                      onDelete: _deleteEmployee,
                      onTimesheets: _openTimesheets,
                      onFinancials: _openFinancials,
                      onTerminate: _terminateEmployee,
                      onArchive: _archiveEmployee,
                      onRestore: _restoreEmployee,
                    );
                  }

                  // Fallback to responsive card grid
                  final cols = width >= 1100 ? 3 : width >= 700 ? 2 : 1;

                  if (cols == 1) {
                    return Column(
                      children: [
                        for (int i = 0; i < items.length; i++) ...[
                          _EmployeeMobileTile(
                            employee: items[i],
                            currencySymbol: primaryCurrency,
                            canDelete: auth.isAdmin,
                            onView: () => _openProfile(items[i]),
                            onQuickView: () => _quickView(items[i]),
                            onEdit: () => _editEmployee(items[i]),
                            onDelete: () => _deleteEmployee(items[i]),
                            onTimesheets: () => _openTimesheets(items[i]),
                            onFinancials: () => _openFinancials(items[i]),
                            onTerminate: () => _terminateEmployee(items[i]),
                            onArchive: () => _archiveEmployee(items[i]),
                            onRestore: () => _restoreEmployee(items[i]),
                          ),
                          if (i < items.length - 1) const SizedBox(height: 10),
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
                      crossAxisSpacing: 16,
                      mainAxisSpacing: 16,
                      childAspectRatio: cols == 2 ? 1.35 : 1.4,
                    ),
                    itemBuilder: (context, index) {
                      final employee = items[index];
                      return _EmployeeCard(
                        employee: employee,
                        currencySymbol: primaryCurrency,
                        canDelete: auth.isAdmin,
                        onView: () => _openProfile(employee),
                        onQuickView: () => _quickView(employee),
                        onEdit: () => _editEmployee(employee),
                        onDelete: () => _deleteEmployee(employee),
                        onTimesheets: () => _openTimesheets(employee),
                        onFinancials: () => _openFinancials(employee),
                        onTerminate: () => _terminateEmployee(employee),
                        onArchive: () => _archiveEmployee(employee),
                        onRestore: () => _restoreEmployee(employee),
                      );
                    },
                  );
                }),
              ],
            ],
          );
        },
      ),
    );
  }

  Widget _emptyState() => Container(
        padding: const EdgeInsets.symmetric(horizontal: 24, vertical: 48),
        decoration: BoxDecoration(
          color: AppTheme.surface,
          borderRadius: BorderRadius.circular(12),
          border: Border.all(color: AppTheme.border),
        ),
        child: Center(
          child: Column(
            mainAxisSize: MainAxisSize.min,
            children: [
              Container(
                width: 56,
                height: 56,
                decoration: BoxDecoration(
                  color: AppTheme.accent.withValues(alpha: 0.1),
                  borderRadius: BorderRadius.circular(16),
                ),
                alignment: Alignment.center,
                child: Icon(LucideIcons.users, size: 28, color: AppTheme.accent),
              ),
              const SizedBox(height: 16),
              Text(
                'No employees registered yet',
                style: Theme.of(context).textTheme.titleMedium?.copyWith(
                      fontWeight: FontWeight.w700,
                    ),
              ),
              const SizedBox(height: 6),
              ConstrainedBox(
                constraints: const BoxConstraints(maxWidth: 420),
                child: Text(
                  'Build your workforce directory to track compensation, manage site assignments, and streamline payroll runs.',
                  textAlign: TextAlign.center,
                  style: Theme.of(context).textTheme.bodySmall?.copyWith(
                        color: AppTheme.muted,
                        height: 1.4,
                      ),
                ),
              ),
              const SizedBox(height: 20),
              ElevatedButton.icon(
                onPressed: _addEmployee,
                icon: const Icon(Icons.add_rounded, size: 18),
                label: const Text('Add First Employee'),
              ),
            ],
          ),
        ),
      );

  Widget _noResultsState() => Container(
        padding: const EdgeInsets.symmetric(horizontal: 24, vertical: 40),
        decoration: BoxDecoration(
          color: AppTheme.surface,
          borderRadius: BorderRadius.circular(12),
          border: Border.all(color: AppTheme.border),
        ),
        child: Center(
          child: Column(
            mainAxisSize: MainAxisSize.min,
            children: [
              Container(
                width: 48,
                height: 48,
                decoration: BoxDecoration(
                  color: AppTheme.subtle,
                  borderRadius: BorderRadius.circular(12),
                ),
                alignment: Alignment.center,
                child: Icon(LucideIcons.searchX, size: 22, color: AppTheme.muted),
              ),
              const SizedBox(height: 14),
              Text(
                'No employees match your filters',
                style: Theme.of(context).textTheme.titleMedium?.copyWith(
                      fontWeight: FontWeight.w600,
                    ),
              ),
              const SizedBox(height: 6),
              Text(
                'Try adjusting your search keywords, department, or status filters.',
                textAlign: TextAlign.center,
                style: Theme.of(context).textTheme.bodySmall?.copyWith(
                      color: AppTheme.muted,
                    ),
              ),
              const SizedBox(height: 16),
              OutlinedButton.icon(
                onPressed: _resetFilters,
                icon: const Icon(LucideIcons.rotateCcw, size: 14),
                label: const Text('Reset All Filters'),
              ),
            ],
          ),
        ),
      );

  Widget _errorState(String msg) => Container(
        padding: const EdgeInsets.symmetric(horizontal: 24, vertical: 40),
        decoration: BoxDecoration(
          color: AppTheme.surface,
          borderRadius: BorderRadius.circular(12),
          border: Border.all(color: AppTheme.border),
        ),
        child: Center(
          child: Column(
            mainAxisSize: MainAxisSize.min,
            children: [
              Container(
                width: 48,
                height: 48,
                decoration: BoxDecoration(
                  color: AppTheme.dangerSoft,
                  borderRadius: BorderRadius.circular(12),
                ),
                alignment: Alignment.center,
                child: Icon(LucideIcons.alertTriangle, size: 22, color: AppTheme.danger),
              ),
              const SizedBox(height: 14),
              Text(
                'Couldn\'t load employees',
                style: Theme.of(context).textTheme.titleMedium?.copyWith(
                      fontWeight: FontWeight.w600,
                    ),
              ),
              const SizedBox(height: 6),
              Text(
                msg,
                textAlign: TextAlign.center,
                style: Theme.of(context).textTheme.bodySmall?.copyWith(
                      color: AppTheme.muted,
                    ),
              ),
              const SizedBox(height: 16),
              OutlinedButton.icon(
                onPressed: _reload,
                icon: const Icon(LucideIcons.rotateCcw, size: 14),
                label: const Text('Retry'),
              ),
            ],
          ),
        ),
      );

  Future<void> _addEmployee() async {
    final saved = await showResponsiveDialog<Employee>(context, (_) => _EmployeeDialog());
    if (saved != null) {
      try {
        await Database.createEmployee(saved);
        _reload();
      } catch (e) {
        if (mounted) showSnack(context, 'Error: $e');
      }
    }
  }

  void _openTimesheets(Employee e) {
    Navigator.of(context).push(
      MaterialPageRoute(
        builder: (_) => TimesheetsScreen(initialEmployeeId: e.id),
      ),
    );
  }

  void _openProfile(Employee e) {
    if (e.id == null) return;
    Navigator.of(context).push(
      MaterialPageRoute(
        builder: (_) => EmployeeProfileScreen(
          employeeId: e.id!,
          initialEmployee: e,
        ),
      ),
    ).then((_) => _reload());
  }

  Future<void> _quickView(Employee e) async {
    final action = await showResponsiveDialog<String>(
      context,
      (_) => _EmployeeOverviewDialog(
        employee: e,
        canEdit: Session.canEdit,
      ),
    );
    if (action == 'profile') {
      _openProfile(e);
    } else if (action == 'edit') {
      await _editEmployee(e);
    } else if (action == 'timesheets') {
      _openTimesheets(e);
    } else if (action == 'financials') {
      _openFinancials(e);
    }
  }

  void _openFinancials(Employee e) {
    showDialog(
      context: context,
      builder: (_) => EmployeeFinancialsHub(
        employee: e,
        currencySymbol: _org?.currency ?? Session.currency,
      ),
    );
  }

  Future<void> _terminateEmployee(Employee e) async {
    if (e.id == null) return;
    final all = await Database.listEmployees();
    final potentialManagers = all.where((m) => m.id != e.id && m.status == 'Active').toList();
    if (!mounted) return;
    final result = await showDialog<Map<String, dynamic>>(
      context: context,
      builder: (ctx) => TerminationDialog(
        employee: e,
        availableManagers: potentialManagers,
      ),
    );
    if (result != null && mounted) {
      try {
        await Database.terminateEmployee(
          e.id!,
          leavingDate: result['leaving_date'] as String,
          terminationReason: (result['termination_reason'] ?? '') as String,
          reassignReportsToManagerId: result['reassign_to_manager_id'] as int?,
        );
        _reload();
        showSnack(context, '${e.name} has been terminated.');
      } catch (err) {
        showSnack(context, 'Error terminating employee: $err');
      }
    }
  }

  Future<void> _archiveEmployee(Employee e) async {
    if (e.id == null) return;
    final ok = await showDialog<bool>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: Text('Archive ${e.name}?'),
        content: const Text(
          'Archived employees are hidden from active workforce lists and payroll, but their historical records, timesheets, and payslips are safely retained for compliance.',
        ),
        actions: [
          TextButton(onPressed: () => Navigator.pop(ctx, false), child: const Text('Cancel')),
          ElevatedButton(
            onPressed: () => Navigator.pop(ctx, true),
            child: const Text('Archive'),
          ),
        ],
      ),
    );
    if (ok == true && mounted) {
      try {
        await Database.archiveEmployee(e.id!);
        _reload();
        showSnack(context, '${e.name} archived.');
      } catch (err) {
        showSnack(context, 'Error archiving employee: $err');
      }
    }
  }

  Future<void> _restoreEmployee(Employee e) async {
    if (e.id == null) return;
    final ok = await showDialog<bool>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: Text('Restore ${e.name}?'),
        content: const Text('Restore this employee back to Active status?'),
        actions: [
          TextButton(onPressed: () => Navigator.pop(ctx, false), child: const Text('Cancel')),
          ElevatedButton(
            onPressed: () => Navigator.pop(ctx, true),
            child: const Text('Restore'),
          ),
        ],
      ),
    );
    if (ok == true && mounted) {
      try {
        await Database.restoreEmployee(e.id!);
        _reload();
        showSnack(context, '${e.name} restored to Active status.');
      } catch (err) {
        showSnack(context, 'Error restoring employee: $err');
      }
    }
  }

  Future<void> _editEmployee(Employee e) async {
    if (e.piiMasked && Session.canManage && e.id != null) {
      try {
        e = await Database.getEmployeePii(e.id!);
      } catch (err) {
        if (mounted) showSnack(context, 'Could not load personal details: $err');
        return;
      }
    }
    if (!mounted) return;
    final saved = await showResponsiveDialog<Employee>(context, (_) => _EmployeeDialog(existing: e));
    if (saved != null) {
      try {
        await Database.updateEmployee(saved);
        _reload();
      } catch (err) {
        if (mounted) showSnack(context, 'Error: $err');
      }
    }
  }

  Future<void> _deleteEmployee(Employee e) async {
    if (!auth.isAdmin) {
      showSnack(context, 'Only admins can delete employees.');
      return;
    }
    final ok = await showDialog<bool>(
      context: context,
      builder: (_) => AlertDialog(
        title: const Text('Delete employee?'),
        content: Text('${e.name} will be permanently removed. This action cannot be undone.'),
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
    if (ok == true && e.id != null) {
      try {
        await Database.deleteEmployee(e.id!);
        _reload();
        if (mounted) showSnack(context, '${e.name} deleted.');
      } catch (err) {
        if (!mounted) return;
        final errStr = err.toString();
        if (errStr.contains('Cannot delete employee') || errStr.contains('terminate or archive')) {
          showDialog(
            context: context,
            builder: (ctx) => AlertDialog(
              title: const Row(
                children: [
                  Icon(LucideIcons.shieldAlert, color: Colors.orange, size: 22),
                  SizedBox(width: 8),
                  Text('Cannot Delete Employee'),
                ],
              ),
              content: Column(
                mainAxisSize: MainAxisSize.min,
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text(
                    'This employee has connected business history (e.g. payslips, timesheets, advances, or active direct reports).',
                    style: TextStyle(fontSize: 13, color: AppTheme.text),
                  ),
                  const SizedBox(height: 12),
                  Text(
                    'To protect compliance and financial audit integrity, records with history cannot be permanently deleted.',
                    style: TextStyle(fontSize: 12.5, color: AppTheme.muted),
                  ),
                  const SizedBox(height: 12),
                  Text(
                    'Recommended action: Terminate or Archive this employee to safely close employment while preserving history.',
                    style: TextStyle(fontSize: 12.5, fontWeight: FontWeight.w600, color: AppTheme.accent),
                  ),
                ],
              ),
              actions: [
                TextButton(
                  onPressed: () => Navigator.pop(ctx),
                  child: const Text('Dismiss'),
                ),
                OutlinedButton.icon(
                  onPressed: () {
                    Navigator.pop(ctx);
                    _archiveEmployee(e);
                  },
                  icon: const Icon(LucideIcons.archive, size: 14),
                  label: const Text('Archive Record'),
                ),
                ElevatedButton.icon(
                  onPressed: () {
                    Navigator.pop(ctx);
                    _terminateEmployee(e);
                  },
                  icon: const Icon(LucideIcons.userX, size: 14),
                  label: const Text('Terminate Employment'),
                ),
              ],
            ),
          );
        } else {
          showSnack(context, 'Error: $err');
        }
      }
    }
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
        child: AnimatedContainer(
          duration: const Duration(milliseconds: 150),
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
}

// ─────────────────────────────────────────────────────────
//  Executive Workforce KPI Strip
// ─────────────────────────────────────────────────────────

class _EmployeeKpiStrip extends StatelessWidget {
  final int totalCount;
  final int activeCount;
  final int directStaffCount;
  final int activeDirectCount;
  final int contractorCount;
  final int activeContractorCount;
  final Map<String, double> salaryByCurrency;
  final String primaryCurrency;

  const _EmployeeKpiStrip({
    required this.totalCount,
    required this.activeCount,
    required this.directStaffCount,
    required this.activeDirectCount,
    required this.contractorCount,
    required this.activeContractorCount,
    required this.salaryByCurrency,
    required this.primaryCurrency,
  });

  @override
  Widget build(BuildContext context) {
    String payrollDisplay;
    String payrollSubtitle;
    if (salaryByCurrency.isEmpty) {
      payrollDisplay = Formatters.currency(0, currency: primaryCurrency);
      payrollSubtitle = 'Active monthly base salary';
    } else if (salaryByCurrency.length == 1) {
      final entry = salaryByCurrency.entries.first;
      payrollDisplay = Formatters.currency(entry.value, currency: entry.key);
      payrollSubtitle = 'Active monthly base salary';
    } else {
      // Multi-currency safe formatting: never sum mixed currencies
      final sorted = salaryByCurrency.entries.toList()..sort((a, b) => b.value.compareTo(a.value));
      final top = sorted.first;
      payrollDisplay = Formatters.currency(top.value, currency: top.key);
      final others = sorted.skip(1).map((e) => Formatters.currency(e.value, currency: e.key)).join(' + ');
      payrollSubtitle = '+ $others';
    }

    return LayoutBuilder(builder: (context, constraints) {
      final width = constraints.maxWidth;
      final isWide = width >= 900;

      final cards = [
        _KpiCard(
          title: 'TOTAL WORKFORCE',
          value: '$totalCount',
          subtitle: '$activeCount Active · ${totalCount - activeCount} Inactive',
          icon: LucideIcons.users,
          color: AppTheme.accent,
        ),
        _KpiCard(
          title: 'DIRECT STAFF',
          value: '$directStaffCount',
          subtitle: '$activeDirectCount Active on Payroll',
          icon: LucideIcons.userCheck,
          color: AppTheme.info,
        ),
        _KpiCard(
          title: 'CONTRACTORS',
          value: '$contractorCount',
          subtitle: '$activeContractorCount Active on Site / Project',
          icon: LucideIcons.hardHat,
          color: const Color(0xFFD97706),
        ),
        _KpiCard(
          title: 'PAYROLL OBLIGATION',
          value: payrollDisplay,
          subtitle: payrollSubtitle,
          icon: LucideIcons.banknote,
          color: AppTheme.success,
        ),
      ];

      if (isWide) {
        return Row(
          children: [
            for (int i = 0; i < cards.length; i++) ...[
              Expanded(child: cards[i]),
              if (i < cards.length - 1) const SizedBox(width: 12),
            ],
          ],
        );
      }

      return GridView.count(
        shrinkWrap: true,
        physics: const NeverScrollableScrollPhysics(),
        crossAxisCount: width >= 600 ? 2 : 1,
        childAspectRatio: width >= 600 ? 2.3 : 2.7,
        crossAxisSpacing: 12,
        mainAxisSpacing: 12,
        children: cards,
      );
    });
  }
}

class _KpiCard extends StatelessWidget {
  final String title;
  final String value;
  final String subtitle;
  final IconData icon;
  final Color color;

  const _KpiCard({
    required this.title,
    required this.value,
    required this.subtitle,
    required this.icon,
    required this.color,
  });

  @override
  Widget build(BuildContext context) {
    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 14),
      decoration: BoxDecoration(
        color: AppTheme.surface,
        borderRadius: BorderRadius.circular(12),
        border: Border.all(color: AppTheme.border),
        boxShadow: AppShadows.subtle(themeNotifier.isDark),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        mainAxisAlignment: MainAxisAlignment.spaceBetween,
        children: [
          Row(
            mainAxisAlignment: MainAxisAlignment.spaceBetween,
            children: [
              Text(
                title,
                style: TextStyle(
                  fontSize: 10.5,
                  fontWeight: FontWeight.w700,
                  letterSpacing: 0.6,
                  color: AppTheme.muted,
                ),
              ),
              Container(
                width: 28,
                height: 28,
                decoration: BoxDecoration(
                  color: color.withValues(alpha: 0.1),
                  borderRadius: BorderRadius.circular(8),
                ),
                alignment: Alignment.center,
                child: Icon(icon, size: 14, color: color),
              ),
            ],
          ),
          const SizedBox(height: 6),
          Text(
            value,
            style: const TextStyle(
              fontSize: 20,
              fontWeight: FontWeight.w800,
              letterSpacing: -0.5,
              fontFeatures: [FontFeature.tabularFigures()],
            ),
            maxLines: 1,
            overflow: TextOverflow.ellipsis,
          ),
          const SizedBox(height: 4),
          Text(
            subtitle,
            style: TextStyle(
              fontSize: 11.5,
              fontWeight: FontWeight.w500,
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

// ─────────────────────────────────────────────────────────
//  Unified Filter & Command Toolbar
// ─────────────────────────────────────────────────────────

class _EmployeeFilterToolbar extends StatelessWidget {
  final TextEditingController searchController;
  final String search;
  final ValueChanged<String> onSearchChanged;
  final String selectedWorkerType;
  final ValueChanged<String> onWorkerTypeChanged;
  final int totalCount;
  final int directStaffCount;
  final int subCount;
  final String selectedDept;
  final List<String> depts;
  final ValueChanged<String> onDeptChanged;
  final String selectedStatus;
  final ValueChanged<String> onStatusChanged;
  final VoidCallback onReset;
  final bool hasActiveFilters;

  const _EmployeeFilterToolbar({
    required this.searchController,
    required this.search,
    required this.onSearchChanged,
    required this.selectedWorkerType,
    required this.onWorkerTypeChanged,
    required this.totalCount,
    required this.directStaffCount,
    required this.subCount,
    required this.selectedDept,
    required this.depts,
    required this.onDeptChanged,
    required this.selectedStatus,
    required this.onStatusChanged,
    required this.onReset,
    required this.hasActiveFilters,
  });

  @override
  Widget build(BuildContext context) {
    return Container(
      padding: const EdgeInsets.all(12),
      decoration: BoxDecoration(
        color: AppTheme.surface,
        borderRadius: BorderRadius.circular(12),
        border: Border.all(color: AppTheme.border),
        boxShadow: AppShadows.subtle(themeNotifier.isDark),
      ),
      child: LayoutBuilder(builder: (context, constraints) {
        final isDesktop = constraints.maxWidth >= 860;

        final searchWidget = SizedBox(
          width: isDesktop ? 260 : double.infinity,
          height: 38,
          child: TextField(
            controller: searchController,
            onChanged: onSearchChanged,
            style: const TextStyle(fontSize: 12.5),
            decoration: InputDecoration(
              hintText: 'Search name, role, dept, email…',
              hintStyle: TextStyle(fontSize: 12, color: AppTheme.muted),
              prefixIcon: Icon(LucideIcons.search, size: 15, color: AppTheme.muted),
              suffixIcon: search.isNotEmpty
                  ? IconButton(
                      icon: Icon(LucideIcons.x, size: 14, color: AppTheme.muted),
                      padding: EdgeInsets.zero,
                      constraints: const BoxConstraints(minWidth: 28, minHeight: 28),
                      onPressed: () {
                        searchController.clear();
                        onSearchChanged('');
                      },
                    )
                  : null,
              isDense: true,
              contentPadding: const EdgeInsets.symmetric(vertical: 8, horizontal: 10),
              fillColor: AppTheme.subtle,
              filled: true,
              border: OutlineInputBorder(
                borderRadius: BorderRadius.circular(8),
                borderSide: BorderSide(color: AppTheme.border),
              ),
              enabledBorder: OutlineInputBorder(
                borderRadius: BorderRadius.circular(8),
                borderSide: BorderSide(color: AppTheme.border),
              ),
              focusedBorder: OutlineInputBorder(
                borderRadius: BorderRadius.circular(8),
                borderSide: BorderSide(color: AppTheme.accent, width: 1.5),
              ),
            ),
          ),
        );

        final workerPills = SingleChildScrollView(
          scrollDirection: Axis.horizontal,
          child: Row(
            mainAxisSize: MainAxisSize.min,
            children: [
              _workerTypePill(
                label: 'All',
                count: '$totalCount',
                selected: selectedWorkerType == 'All',
                onTap: () => onWorkerTypeChanged('All'),
              ),
              const SizedBox(width: 6),
              _workerTypePill(
                label: 'Staff',
                count: '$directStaffCount',
                selected: selectedWorkerType == 'employee',
                onTap: () => onWorkerTypeChanged('employee'),
              ),
              const SizedBox(width: 6),
              _workerTypePill(
                label: 'Contractors',
                count: '$subCount',
                selected: selectedWorkerType == 'contractor' || selectedWorkerType == 'subcontractor',
                onTap: () => onWorkerTypeChanged('contractor'),
              ),
            ],
          ),
        );

        final deptDropdown = _departmentDropdown(context);
        final statusDropdown = _statusDropdown(context);

        final resetButton = hasActiveFilters
            ? InkWell(
                onTap: onReset,
                borderRadius: BorderRadius.circular(8),
                child: Container(
                  height: 36,
                  padding: const EdgeInsets.symmetric(horizontal: 10),
                  decoration: BoxDecoration(
                    borderRadius: BorderRadius.circular(8),
                    border: Border.all(color: AppTheme.border),
                  ),
                  child: Row(
                    mainAxisSize: MainAxisSize.min,
                    children: [
                      Icon(LucideIcons.rotateCcw, size: 12, color: AppTheme.muted),
                      const SizedBox(width: 5),
                      Text(
                        'Reset',
                        style: TextStyle(
                          fontSize: 12,
                          fontWeight: FontWeight.w500,
                          color: AppTheme.muted,
                        ),
                      ),
                    ],
                  ),
                ),
              )
            : null;

        if (isDesktop) {
          return Row(
            children: [
              searchWidget,
              const SizedBox(width: 12),
              Container(width: 1, height: 24, color: AppTheme.border),
              const SizedBox(width: 12),
              workerPills,
              const SizedBox(width: 10),
              deptDropdown,
              const SizedBox(width: 8),
              statusDropdown,
              if (resetButton != null) ...[
                const SizedBox(width: 8),
                resetButton,
              ],
            ],
          );
        }

        return Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            searchWidget,
            const SizedBox(height: 10),
            Row(
              children: [
                Expanded(child: workerPills),
              ],
            ),
            const SizedBox(height: 10),
            Wrap(
              spacing: 8,
              runSpacing: 8,
              crossAxisAlignment: WrapCrossAlignment.center,
              children: [
                deptDropdown,
                statusDropdown,
                if (resetButton != null) resetButton,
              ],
            ),
          ],
        );
      }),
    );
  }

  Widget _workerTypePill({
    required String label,
    required String count,
    required bool selected,
    required VoidCallback onTap,
  }) {
    return InkWell(
      onTap: onTap,
      borderRadius: BorderRadius.circular(20),
      child: AnimatedContainer(
        duration: const Duration(milliseconds: 150),
        padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 5),
        decoration: BoxDecoration(
          color: selected ? AppTheme.accent : AppTheme.subtle,
          borderRadius: BorderRadius.circular(20),
          border: Border.all(
            color: selected ? AppTheme.accent : AppTheme.border,
            width: 1,
          ),
        ),
        child: Row(
          mainAxisSize: MainAxisSize.min,
          children: [
            Text(
              label,
              style: TextStyle(
                fontSize: 12,
                fontWeight: selected ? FontWeight.w700 : FontWeight.w500,
                color: selected ? Colors.white : AppTheme.text,
              ),
            ),
            const SizedBox(width: 5),
            Container(
              padding: const EdgeInsets.symmetric(horizontal: 5, vertical: 1),
              decoration: BoxDecoration(
                color: selected ? Colors.white.withValues(alpha: 0.25) : AppTheme.border,
                borderRadius: BorderRadius.circular(10),
              ),
              child: Text(
                count,
                style: TextStyle(
                  fontSize: 10,
                  fontWeight: FontWeight.w700,
                  color: selected ? Colors.white : AppTheme.muted,
                  fontFeatures: const [FontFeature.tabularFigures()],
                ),
              ),
            ),
          ],
        ),
      ),
    );
  }

  Widget _departmentDropdown(BuildContext context) {
    final isFiltered = selectedDept != 'All';
    final label = isFiltered ? selectedDept : 'Department';

    return PopupMenuButton<String>(
      onSelected: onDeptChanged,
      tooltip: 'Filter by Department',
      position: PopupMenuPosition.under,
      shape: RoundedRectangleBorder(
        borderRadius: BorderRadius.circular(10),
        side: BorderSide(color: AppTheme.border),
      ),
      color: AppTheme.surface,
      elevation: 4,
      itemBuilder: (context) => [
        for (final dept in depts)
          PopupMenuItem(
            value: dept,
            height: 38,
            child: Row(
              children: [
                Icon(
                  dept == selectedDept ? LucideIcons.check : Icons.circle_outlined,
                  size: 14,
                  color: dept == selectedDept ? AppTheme.accent : Colors.transparent,
                ),
                const SizedBox(width: 8),
                Expanded(
                  child: Text(
                    dept == 'All' ? 'All Departments' : dept,
                    style: TextStyle(
                      fontSize: 12.5,
                      fontWeight: dept == selectedDept ? FontWeight.w600 : FontWeight.w400,
                      color: AppTheme.text,
                    ),
                  ),
                ),
              ],
            ),
          ),
      ],
      child: Container(
        height: 36,
        padding: const EdgeInsets.symmetric(horizontal: 10),
        decoration: BoxDecoration(
          color: isFiltered ? AppTheme.accentSoft.withValues(alpha: 0.25) : AppTheme.subtle,
          borderRadius: BorderRadius.circular(8),
          border: Border.all(
            color: isFiltered ? AppTheme.accent.withValues(alpha: 0.5) : AppTheme.border,
          ),
        ),
        child: Row(
          mainAxisSize: MainAxisSize.min,
          children: [
            Icon(
              LucideIcons.building,
              size: 13,
              color: isFiltered ? AppTheme.accent : AppTheme.muted,
            ),
            const SizedBox(width: 6),
            Text(
              label,
              style: TextStyle(
                fontSize: 12,
                fontWeight: isFiltered ? FontWeight.w600 : FontWeight.w500,
                color: isFiltered ? AppTheme.accent : AppTheme.text,
              ),
            ),
            const SizedBox(width: 5),
            Icon(
              LucideIcons.chevronDown,
              size: 12,
              color: isFiltered ? AppTheme.accent : AppTheme.muted,
            ),
          ],
        ),
      ),
    );
  }

  Widget _statusDropdown(BuildContext context) {
    final isFiltered = selectedStatus != 'All';
    final label = isFiltered ? selectedStatus : 'Status';
    final statuses = ['All', 'Active', 'On leave', 'Terminated'];

    return PopupMenuButton<String>(
      onSelected: onStatusChanged,
      tooltip: 'Filter by Status',
      position: PopupMenuPosition.under,
      shape: RoundedRectangleBorder(
        borderRadius: BorderRadius.circular(10),
        side: BorderSide(color: AppTheme.border),
      ),
      color: AppTheme.surface,
      elevation: 4,
      itemBuilder: (context) => [
        for (final st in statuses)
          PopupMenuItem(
            value: st,
            height: 38,
            child: Row(
              children: [
                Icon(
                  st == selectedStatus ? LucideIcons.check : Icons.circle_outlined,
                  size: 14,
                  color: st == selectedStatus ? AppTheme.accent : Colors.transparent,
                ),
                const SizedBox(width: 8),
                Text(
                  st == 'All' ? 'All Statuses' : st,
                  style: TextStyle(
                    fontSize: 12.5,
                    fontWeight: st == selectedStatus ? FontWeight.w600 : FontWeight.w400,
                    color: AppTheme.text,
                  ),
                ),
              ],
            ),
          ),
      ],
      child: Container(
        height: 36,
        padding: const EdgeInsets.symmetric(horizontal: 10),
        decoration: BoxDecoration(
          color: isFiltered ? AppTheme.accentSoft.withValues(alpha: 0.25) : AppTheme.subtle,
          borderRadius: BorderRadius.circular(8),
          border: Border.all(
            color: isFiltered ? AppTheme.accent.withValues(alpha: 0.5) : AppTheme.border,
          ),
        ),
        child: Row(
          mainAxisSize: MainAxisSize.min,
          children: [
            Icon(
              LucideIcons.activity,
              size: 13,
              color: isFiltered ? AppTheme.accent : AppTheme.muted,
            ),
            const SizedBox(width: 6),
            Text(
              label,
              style: TextStyle(
                fontSize: 12,
                fontWeight: isFiltered ? FontWeight.w600 : FontWeight.w500,
                color: isFiltered ? AppTheme.accent : AppTheme.text,
              ),
            ),
            const SizedBox(width: 5),
            Icon(
              LucideIcons.chevronDown,
              size: 12,
              color: isFiltered ? AppTheme.accent : AppTheme.muted,
            ),
          ],
        ),
      ),
    );
  }
}

// ─────────────────────────────────────────────────────────
//  Shimmer Skeleton Loading State
// ─────────────────────────────────────────────────────────

class _EmployeeShimmerLoading extends StatelessWidget {
  const _EmployeeShimmerLoading();

  @override
  Widget build(BuildContext context) {
    final isDark = Theme.of(context).brightness == Brightness.dark;
    final baseColor = isDark ? const Color(0xFF1E293B) : const Color(0xFFE2E8F0);
    final highlightColor = isDark ? const Color(0xFF334155) : const Color(0xFFF1F5F9);

    return LayoutBuilder(builder: (context, constraints) {
      final isMobile = constraints.maxWidth < 700;

      return Shimmer.fromColors(
        baseColor: baseColor,
        highlightColor: highlightColor,
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            // KPI Skeleton
            if (!isMobile)
              Row(
                children: List.generate(
                  4,
                  (i) => Expanded(
                    child: Container(
                      margin: EdgeInsets.only(right: i < 3 ? 12 : 0),
                      height: 90,
                      decoration: BoxDecoration(
                        color: Colors.white,
                        borderRadius: BorderRadius.circular(12),
                      ),
                    ),
                  ),
                ),
              )
            else
              Container(
                height: 120,
                decoration: BoxDecoration(
                  color: Colors.white,
                  borderRadius: BorderRadius.circular(12),
                ),
              ),
            const SizedBox(height: 16),
            // Toolbar Skeleton
            Container(
              height: 52,
              decoration: BoxDecoration(
                color: Colors.white,
                borderRadius: BorderRadius.circular(12),
              ),
            ),
            const SizedBox(height: 16),
            // Table Skeleton
            Container(
              height: 380,
              decoration: BoxDecoration(
                color: Colors.white,
                borderRadius: BorderRadius.circular(12),
              ),
            ),
          ],
        ),
      );
    });
  }
}

// ─────────────────────────────────────────────────────────
//  Employee Action Overflow Menu (High Taste & Calm UI)
// ─────────────────────────────────────────────────────────

Widget _buildEmployeeActionMenu({
  required BuildContext context,
  required Employee employee,
  required bool canDelete,
  required VoidCallback onViewProfile,
  required VoidCallback onQuickView,
  required VoidCallback onEdit,
  required VoidCallback onTimesheets,
  required VoidCallback? onFinancials,
  required VoidCallback? onTerminate,
  required VoidCallback? onArchive,
  required VoidCallback? onRestore,
  required VoidCallback onDelete,
}) {
  return PopupMenuButton<String>(
    icon: Icon(Icons.more_vert_rounded, size: 18, color: AppTheme.muted),
    padding: EdgeInsets.zero,
    tooltip: 'More actions',
    onSelected: (val) {
      if (val == 'profile') onViewProfile();
      if (val == 'quick_view') onQuickView();
      if (val == 'edit') onEdit();
      if (val == 'timesheets') onTimesheets();
      if (val == 'financials') onFinancials?.call();
      if (val == 'terminate') onTerminate?.call();
      if (val == 'archive') onArchive?.call();
      if (val == 'restore') onRestore?.call();
      if (val == 'delete') onDelete();
    },
    itemBuilder: (context) => [
      const PopupMenuItem(
        value: 'profile',
        child: Row(
          children: [
            Icon(LucideIcons.user, size: 16),
            SizedBox(width: 8),
            Text('View Full Profile', style: TextStyle(fontSize: 13)),
          ],
        ),
      ),
      const PopupMenuItem(
        value: 'quick_view',
        child: Row(
          children: [
            Icon(LucideIcons.eye, size: 16),
            SizedBox(width: 8),
            Text('Quick Overview', style: TextStyle(fontSize: 13)),
          ],
        ),
      ),
      const PopupMenuItem(
        value: 'edit',
        child: Row(
          children: [
            Icon(LucideIcons.pencil, size: 16),
            SizedBox(width: 8),
            Text('Edit Details', style: TextStyle(fontSize: 13)),
          ],
        ),
      ),
      const PopupMenuDivider(),
      const PopupMenuItem(
        value: 'timesheets',
        child: Row(
          children: [
            Icon(LucideIcons.clock, size: 16),
            SizedBox(width: 8),
            Text('Timesheets', style: TextStyle(fontSize: 13)),
          ],
        ),
      ),
      const PopupMenuItem(
        value: 'financials',
        child: Row(
          children: [
            Icon(LucideIcons.wallet, size: 16),
            SizedBox(width: 8),
            Text('Financial Hub', style: TextStyle(fontSize: 13)),
          ],
        ),
      ),
      const PopupMenuDivider(),
      if (!employee.isTerminated)
        const PopupMenuItem(
          value: 'terminate',
          child: Row(
            children: [
              Icon(LucideIcons.userX, size: 16, color: Color(0xFFD97706)),
              SizedBox(width: 8),
              Text('Terminate Employment', style: TextStyle(fontSize: 13, color: Color(0xFFD97706))),
            ],
          ),
        ),
      if (!employee.isArchived)
        const PopupMenuItem(
          value: 'archive',
          child: Row(
            children: [
              Icon(LucideIcons.archive, size: 16),
              SizedBox(width: 8),
              Text('Archive Record', style: TextStyle(fontSize: 13)),
            ],
          ),
        ),
      if (employee.isArchived || employee.isTerminated)
        PopupMenuItem(
          value: 'restore',
          child: Row(
            children: [
              Icon(LucideIcons.rotateCcw, size: 16, color: AppTheme.success),
              const SizedBox(width: 8),
              Text('Restore to Active', style: TextStyle(fontSize: 13, color: AppTheme.success)),
            ],
          ),
        ),
      if (canDelete) ...[
        const PopupMenuDivider(),
        PopupMenuItem(
          value: 'delete',
          child: Row(
            children: [
              Icon(LucideIcons.trash2, size: 16, color: Colors.red.shade400),
              const SizedBox(width: 8),
              Text('Delete Record', style: TextStyle(fontSize: 13, color: Colors.red.shade400)),
            ],
          ),
        ),
      ],
    ],
  );
}

// ─────────────────────────────────────────────────────────
//  Employee Data Table (High Density)
// ─────────────────────────────────────────────────────────

class _EmployeeTableView extends StatelessWidget {
  final List<Employee> items;
  final String currencySymbol;
  final bool canDelete;
  final ValueChanged<Employee> onView;
  final ValueChanged<Employee> onQuickView;
  final ValueChanged<Employee> onEdit;
  final ValueChanged<Employee> onDelete;
  final ValueChanged<Employee> onTimesheets;
  final ValueChanged<Employee> onFinancials;
  final ValueChanged<Employee>? onTerminate;
  final ValueChanged<Employee>? onArchive;
  final ValueChanged<Employee>? onRestore;

  const _EmployeeTableView({
    required this.items,
    required this.currencySymbol,
    required this.canDelete,
    required this.onView,
    required this.onQuickView,
    required this.onEdit,
    required this.onDelete,
    required this.onTimesheets,
    required this.onFinancials,
    this.onTerminate,
    this.onArchive,
    this.onRestore,
  });

  @override
  Widget build(BuildContext context) {
    final numFmt = NumberFormat.currency(symbol: currencySymbol, decimalDigits: 0);
    final dateFmt = DateFormat('MMM d, yyyy');

    return Container(
      decoration: BoxDecoration(
        color: AppTheme.surface,
        borderRadius: BorderRadius.circular(12),
        border: Border.all(color: AppTheme.border),
        boxShadow: AppShadows.subtle(themeNotifier.isDark),
      ),
      child: ClipRRect(
        borderRadius: BorderRadius.circular(12),
        child: Column(
          children: [
            Container(
              padding: const EdgeInsets.symmetric(horizontal: 20, vertical: 12),
              decoration: BoxDecoration(
                color: AppTheme.subtle,
                border: Border(bottom: BorderSide(color: AppTheme.border)),
              ),
              child: const Row(
                children: [
                  Expanded(flex: 3, child: _EmployeeColHeader('MEMBER')),
                  Expanded(flex: 2, child: _EmployeeColHeader('ROLE & DEPT')),
                  Expanded(flex: 2, child: _EmployeeColHeader('CONTACT & COMPLIANCE')),
                  Expanded(flex: 2, child: _EmployeeColHeader('JOINED')),
                  Expanded(flex: 2, child: _EmployeeColHeader('SALARY / RATE')),
                  Expanded(flex: 2, child: _EmployeeColHeader('STATUS')),
                  SizedBox(width: 80, child: _EmployeeColHeader('ACTIONS', align: TextAlign.right)),
                ],
              ),
            ),
            for (int i = 0; i < items.length; i++) ...[
              _EmployeeTableRow(
                employee: items[i],
                currencyFormat: numFmt,
                dateFormat: dateFmt,
                canDelete: canDelete,
                onView: () => onView(items[i]),
                onQuickView: () => onQuickView(items[i]),
                onEdit: () => onEdit(items[i]),
                onDelete: () => onDelete(items[i]),
                onTimesheets: () => onTimesheets(items[i]),
                onFinancials: () => onFinancials(items[i]),
                onTerminate: onTerminate != null ? () => onTerminate!(items[i]) : null,
                onArchive: onArchive != null ? () => onArchive!(items[i]) : null,
                onRestore: onRestore != null ? () => onRestore!(items[i]) : null,
              ),
              if (i < items.length - 1) Divider(height: 1, color: AppTheme.border),
            ],
          ],
        ),
      ),
    );
  }
}

class _EmployeeTableRow extends StatefulWidget {
  final Employee employee;
  final NumberFormat currencyFormat;
  final DateFormat dateFormat;
  final bool canDelete;
  final VoidCallback onView;
  final VoidCallback onQuickView;
  final VoidCallback onEdit;
  final VoidCallback onDelete;
  final VoidCallback onTimesheets;
  final VoidCallback onFinancials;
  final VoidCallback? onTerminate;
  final VoidCallback? onArchive;
  final VoidCallback? onRestore;

  const _EmployeeTableRow({
    required this.employee,
    required this.currencyFormat,
    required this.dateFormat,
    required this.canDelete,
    required this.onView,
    required this.onQuickView,
    required this.onEdit,
    required this.onDelete,
    required this.onTimesheets,
    required this.onFinancials,
    this.onTerminate,
    this.onArchive,
    this.onRestore,
  });

  @override
  State<_EmployeeTableRow> createState() => _EmployeeTableRowState();
}

class _EmployeeTableRowState extends State<_EmployeeTableRow> {
  bool _hovered = false;

  @override
  Widget build(BuildContext context) {
    final e = widget.employee;
    final initials = e.name.trim().isNotEmpty
        ? e.name.trim().split(RegExp(r'\s+')).map((p) => p[0]).join().toUpperCase()
        : 'E';
    final avatarLetter = initials.substring(0, initials.length.clamp(0, 2));

    final statusColor = e.status == 'Active'
        ? AppTheme.success
        : (e.status == 'On leave' ? AppTheme.warning : AppTheme.danger);

    return MouseRegion(
      onEnter: (_) => setState(() => _hovered = true),
      onExit: (_) => setState(() => _hovered = false),
      child: InkWell(
        onTap: widget.onView,
        child: Container(
          color: _hovered ? AppTheme.subtle.withValues(alpha: 0.5) : Colors.transparent,
          padding: const EdgeInsets.symmetric(horizontal: 20, vertical: 12),
          child: Row(
            children: [
              // Member Name, Avatar, Tag & Email
              Expanded(
                flex: 3,
                child: Row(
                  children: [
                    Stack(
                      clipBehavior: Clip.none,
                      children: [
                        Container(
                          width: 38,
                          height: 38,
                          decoration: BoxDecoration(
                            color: AppTheme.accent.withValues(alpha: 0.08),
                            borderRadius: BorderRadius.circular(10),
                            border: Border.all(color: AppTheme.accent.withValues(alpha: 0.2)),
                          ),
                          alignment: Alignment.center,
                          child: Text(
                            avatarLetter,
                            style: TextStyle(
                              fontSize: 13,
                              fontWeight: FontWeight.w700,
                              color: AppTheme.accent,
                            ),
                          ),
                        ),
                        Positioned(
                          right: -1,
                          bottom: -1,
                          child: Container(
                            width: 9,
                            height: 9,
                            decoration: BoxDecoration(
                              color: statusColor,
                              shape: BoxShape.circle,
                              border: Border.all(
                                color: Theme.of(context).cardColor,
                                width: 1.5,
                              ),
                            ),
                          ),
                        ),
                      ],
                    ),
                    const SizedBox(width: 12),
                    Expanded(
                      child: Column(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [
                          Row(
                            children: [
                              Flexible(
                                child: Text(
                                  e.name,
                                  style: TextStyle(
                                    fontSize: 13.5,
                                    fontWeight: FontWeight.w600,
                                    color: AppTheme.text,
                                  ),
                                  maxLines: 1,
                                  overflow: TextOverflow.ellipsis,
                                ),
                              ),
                              if (e.workerType == 'subcontractor') ...[
                                const SizedBox(width: 6),
                                Container(
                                  padding: const EdgeInsets.symmetric(horizontal: 5, vertical: 1.5),
                                  decoration: BoxDecoration(
                                    color: const Color(0xFFFEF3C7),
                                    borderRadius: BorderRadius.circular(4),
                                    border: Border.all(color: const Color(0xFFFDE68A)),
                                  ),
                                  child: const Text(
                                    'SUB',
                                    style: TextStyle(
                                      fontSize: 9.5,
                                      fontWeight: FontWeight.bold,
                                      color: Color(0xFF92400E),
                                    ),
                                  ),
                                ),
                              ],
                              if (e.employeeCode.isNotEmpty) ...[
                                const SizedBox(width: 6),
                                Container(
                                  padding: const EdgeInsets.symmetric(horizontal: 4, vertical: 1),
                                  decoration: BoxDecoration(
                                    color: AppTheme.subtle,
                                    borderRadius: BorderRadius.circular(3),
                                    border: Border.all(color: AppTheme.border),
                                  ),
                                  child: Text(
                                    e.employeeCode,
                                    style: TextStyle(
                                      fontSize: 10,
                                      fontWeight: FontWeight.w600,
                                      color: AppTheme.muted,
                                      fontFeatures: const [FontFeature.tabularFigures()],
                                    ),
                                  ),
                                ),
                              ],
                            ],
                          ),
                          if (e.email.isNotEmpty)
                            Text(
                              e.email,
                              style: TextStyle(
                                fontSize: 11.5,
                                color: AppTheme.muted,
                              ),
                              maxLines: 1,
                              overflow: TextOverflow.ellipsis,
                            ),
                        ],
                      ),
                    ),
                  ],
                ),
              ),

              // Role & Dept
              Expanded(
                flex: 2,
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text(
                      e.role.isNotEmpty ? e.role : 'Team Member',
                      style: TextStyle(
                        fontSize: 13,
                        fontWeight: FontWeight.w500,
                        color: AppTheme.text,
                      ),
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                    ),
                    if (e.department.isNotEmpty) ...[
                      const SizedBox(height: 3),
                      Container(
                        padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 1.5),
                        decoration: BoxDecoration(
                          color: AppTheme.subtle,
                          borderRadius: BorderRadius.circular(4),
                          border: Border.all(color: AppTheme.border),
                        ),
                        child: Text(
                          e.department,
                          style: TextStyle(
                            fontSize: 10.5,
                            fontWeight: FontWeight.w500,
                            color: AppTheme.muted,
                          ),
                        ),
                      ),
                    ],
                  ],
                ),
              ),

              // Contact & Compliance
              Expanded(
                flex: 2,
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text(
                      e.phone.isNotEmpty ? e.phone : '—',
                      style: TextStyle(
                        fontSize: 12.5,
                        color: AppTheme.text,
                        fontFeatures: const [FontFeature.tabularFigures()],
                      ),
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                    ),
                    const SizedBox(height: 2),
                    if (e.hasId)
                      Row(
                        children: [
                          Icon(
                            e.passportExpiringSoon ? LucideIcons.alertCircle : LucideIcons.check,
                            size: 11,
                            color: e.passportExpiringSoon ? AppTheme.danger : AppTheme.success,
                          ),
                          const SizedBox(width: 4),
                          Text(
                            e.passportExpiringSoon ? 'Doc Expiring' : 'Verified ID',
                            style: TextStyle(
                              fontSize: 10.5,
                              color: e.passportExpiringSoon ? AppTheme.danger : AppTheme.muted,
                              fontWeight: FontWeight.w500,
                            ),
                          ),
                        ],
                      )
                    else
                      Text(
                        'No ID on file',
                        style: TextStyle(
                          fontSize: 10.5,
                          color: AppTheme.muted.withValues(alpha: 0.6),
                        ),
                      ),
                  ],
                ),
              ),

              // Joined Date
              Expanded(
                flex: 2,
                child: Text(
                  widget.dateFormat.format(e.joiningDate),
                  style: TextStyle(
                    fontSize: 12.5,
                    color: AppTheme.muted,
                    fontFeatures: const [FontFeature.tabularFigures()],
                  ),
                ),
              ),

              // Salary / Rate
              Expanded(
                flex: 2,
                child: e.salary > 0
                    ? Column(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [
                          Text(
                            widget.currencyFormat.format(e.salary),
                            style: AppTextStyles.tabular(
                              AppTheme.text,
                              fontSize: 13,
                              fontWeight: FontWeight.w700,
                            ),
                          ),
                          Text(
                            '/ month',
                            style: TextStyle(
                              fontSize: 10,
                              color: AppTheme.muted,
                            ),
                          ),
                        ],
                      )
                    : Text(
                        '—',
                        style: TextStyle(fontSize: 13, color: AppTheme.muted),
                      ),
              ),

              // Status
              Expanded(
                flex: 2,
                child: Align(
                  alignment: Alignment.centerLeft,
                  child: _StatusChip(e.status),
                ),
              ),

              // Actions: calm, clean overflow menu
              SizedBox(
                width: 80,
                child: Row(
                  mainAxisAlignment: MainAxisAlignment.end,
                  children: [
                    _ActionIconButton(
                      icon: LucideIcons.user,
                      tooltip: 'View Profile',
                      onTap: widget.onView,
                    ),
                    const SizedBox(width: 4),
                    _buildEmployeeActionMenu(
                      context: context,
                      employee: e,
                      canDelete: widget.canDelete,
                      onViewProfile: widget.onView,
                      onQuickView: widget.onQuickView,
                      onEdit: widget.onEdit,
                      onTimesheets: widget.onTimesheets,
                      onFinancials: widget.onFinancials,
                      onTerminate: widget.onTerminate,
                      onArchive: widget.onArchive,
                      onRestore: widget.onRestore,
                      onDelete: widget.onDelete,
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

class _EmployeeColHeader extends StatelessWidget {
  final String title;
  final TextAlign align;
  const _EmployeeColHeader(this.title, {this.align = TextAlign.left});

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

class _ActionIconButton extends StatelessWidget {
  final IconData icon;
  final String tooltip;
  final VoidCallback onTap;

  const _ActionIconButton({
    required this.icon,
    required this.tooltip,
    required this.onTap,
  });

  @override
  Widget build(BuildContext context) {
    return Tooltip(
      message: tooltip,
      child: InkWell(
        onTap: onTap,
        borderRadius: BorderRadius.circular(6),
        child: Container(
          width: 28,
          height: 28,
          alignment: Alignment.center,
          decoration: BoxDecoration(
            borderRadius: BorderRadius.circular(6),
          ),
          child: Icon(
            icon,
            size: 15,
            color: AppTheme.muted,
          ),
        ),
      ),
    );
  }
}

// ─────────────────────────────────────────────────────────
//  Employee Mobile High-Density Tile
// ─────────────────────────────────────────────────────────

class _EmployeeMobileTile extends StatelessWidget {
  final Employee employee;
  final String currencySymbol;
  final bool canDelete;
  final VoidCallback onView;
  final VoidCallback onQuickView;
  final VoidCallback onEdit;
  final VoidCallback onDelete;
  final VoidCallback onTimesheets;
  final VoidCallback? onFinancials;
  final VoidCallback? onTerminate;
  final VoidCallback? onArchive;
  final VoidCallback? onRestore;

  const _EmployeeMobileTile({
    required this.employee,
    required this.currencySymbol,
    required this.canDelete,
    required this.onView,
    required this.onQuickView,
    required this.onEdit,
    required this.onDelete,
    required this.onTimesheets,
    this.onFinancials,
    this.onTerminate,
    this.onArchive,
    this.onRestore,
  });

  @override
  Widget build(BuildContext context) {
    final initials = employee.name.trim().isNotEmpty
        ? employee.name.trim().split(RegExp(r'\s+')).map((p) => p[0]).join().toUpperCase()
        : 'E';
    final avatarLetter = initials.substring(0, initials.length.clamp(0, 2));

    final statusColor = employee.status == 'Active'
        ? AppTheme.success
        : (employee.status == 'On leave' ? AppTheme.warning : AppTheme.danger);

    return InkWell(
      onTap: onView,
      borderRadius: BorderRadius.circular(10),
      child: Container(
        padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 12),
        decoration: BoxDecoration(
          color: AppTheme.surface,
          borderRadius: BorderRadius.circular(10),
          border: Border.all(color: AppTheme.border),
          boxShadow: AppShadows.subtle(themeNotifier.isDark),
        ),
        child: Row(
          children: [
            Stack(
              clipBehavior: Clip.none,
              children: [
                Container(
                  width: 40,
                  height: 40,
                  decoration: BoxDecoration(
                    color: AppTheme.accent.withValues(alpha: 0.08),
                    borderRadius: BorderRadius.circular(10),
                    border: Border.all(color: AppTheme.accent.withValues(alpha: 0.2)),
                  ),
                  alignment: Alignment.center,
                  child: Text(
                    avatarLetter,
                    style: TextStyle(
                      fontWeight: FontWeight.w700,
                      fontSize: 14,
                      color: AppTheme.accent,
                    ),
                  ),
                ),
                Positioned(
                  right: -1,
                  bottom: -1,
                  child: Container(
                    width: 9,
                    height: 9,
                    decoration: BoxDecoration(
                      color: statusColor,
                      shape: BoxShape.circle,
                      border: Border.all(
                        color: Theme.of(context).cardColor,
                        width: 1.5,
                      ),
                    ),
                  ),
                ),
              ],
            ),
            const SizedBox(width: 12),
            Expanded(
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Row(
                    children: [
                      Flexible(
                        child: Text(
                          employee.name,
                          style: const TextStyle(fontWeight: FontWeight.bold, fontSize: 13.5),
                          maxLines: 1,
                          overflow: TextOverflow.ellipsis,
                        ),
                      ),
                      if (employee.workerType == 'subcontractor') ...[
                        const SizedBox(width: 5),
                        Container(
                          padding: const EdgeInsets.symmetric(horizontal: 5, vertical: 1.5),
                          decoration: BoxDecoration(
                            color: const Color(0xFFFEF3C7),
                            borderRadius: BorderRadius.circular(4),
                            border: Border.all(color: const Color(0xFFFDE68A)),
                          ),
                          child: const Text('SUB', style: TextStyle(fontSize: 9.5, fontWeight: FontWeight.bold, color: Color(0xFF92400E))),
                        ),
                      ],
                      if (employee.hasId) ...[
                        const SizedBox(width: 5),
                        Icon(
                          employee.passportExpiringSoon ? LucideIcons.alertCircle : LucideIcons.check,
                          size: 13,
                          color: employee.passportExpiringSoon ? AppTheme.danger : AppTheme.success,
                        ),
                      ],
                      const SizedBox(width: 8),
                      _StatusChip(employee.status),
                    ],
                  ),
                  const SizedBox(height: 3),
                  Text(
                    '${employee.role.isNotEmpty ? employee.role : "Team Member"}${employee.department.isNotEmpty ? " · ${employee.department}" : ""}',
                    style: TextStyle(color: AppTheme.muted, fontSize: 11.5),
                    maxLines: 1,
                    overflow: TextOverflow.ellipsis,
                  ),
                  if (employee.salary > 0) ...[
                    const SizedBox(height: 3),
                    Text(
                      '${Formatters.currency(employee.salary, currency: currencySymbol)} / mo',
                      style: TextStyle(
                        fontSize: 11.5,
                        fontWeight: FontWeight.w600,
                        color: AppTheme.text,
                        fontFeatures: const [FontFeature.tabularFigures()],
                      ),
                    ),
                  ],
                ],
              ),
            ),
            _buildEmployeeActionMenu(
              context: context,
              employee: employee,
              canDelete: canDelete,
              onViewProfile: onView,
              onQuickView: onQuickView,
              onEdit: onEdit,
              onTimesheets: onTimesheets,
              onFinancials: onFinancials,
              onTerminate: onTerminate,
              onArchive: onArchive,
              onRestore: onRestore,
              onDelete: onDelete,
            ),
          ],
        ),
      ),
    );
  }
}

// ─────────────────────────────────────────────────────────
//  Employee Visual Directory Card
// ─────────────────────────────────────────────────────────

class _EmployeeCard extends StatelessWidget {
  final Employee employee;
  final String currencySymbol;
  final bool canDelete;
  final VoidCallback onView;
  final VoidCallback onQuickView;
  final VoidCallback onEdit;
  final VoidCallback onDelete;
  final VoidCallback onTimesheets;
  final VoidCallback? onFinancials;
  final VoidCallback? onTerminate;
  final VoidCallback? onArchive;
  final VoidCallback? onRestore;

  const _EmployeeCard({
    required this.employee,
    this.currencySymbol = '₹',
    required this.canDelete,
    required this.onView,
    required this.onQuickView,
    required this.onEdit,
    required this.onDelete,
    required this.onTimesheets,
    this.onFinancials,
    this.onTerminate,
    this.onArchive,
    this.onRestore,
  });

  @override
  Widget build(BuildContext context) {
    final initials = employee.name.trim().isNotEmpty
        ? employee.name.trim().split(RegExp(r'\s+')).map((p) => p[0]).join().toUpperCase()
        : 'E';
    final avatarLetter = initials.substring(0, initials.length.clamp(0, 2));

    final statusColor = employee.status == 'Active'
        ? AppTheme.success
        : (employee.status == 'On leave' ? AppTheme.warning : AppTheme.danger);

    return Container(
      padding: const EdgeInsets.all(16),
      decoration: BoxDecoration(
        color: AppTheme.surface,
        borderRadius: BorderRadius.circular(12),
        border: Border.all(color: AppTheme.border),
        boxShadow: AppShadows.subtle(themeNotifier.isDark),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        mainAxisAlignment: MainAxisAlignment.spaceBetween,
        children: [
          // Header: Avatar, Name, Codes, Status
          Row(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Stack(
                clipBehavior: Clip.none,
                children: [
                  Container(
                    width: 42,
                    height: 42,
                    decoration: BoxDecoration(
                      color: AppTheme.accent.withValues(alpha: 0.08),
                      borderRadius: BorderRadius.circular(10),
                      border: Border.all(color: AppTheme.accent.withValues(alpha: 0.2)),
                    ),
                    alignment: Alignment.center,
                    child: Text(
                      avatarLetter,
                      style: TextStyle(
                        fontWeight: FontWeight.w700,
                        fontSize: 14,
                        color: AppTheme.accent,
                      ),
                    ),
                  ),
                  Positioned(
                    right: -1,
                    bottom: -1,
                    child: Container(
                      width: 9,
                      height: 9,
                      decoration: BoxDecoration(
                        color: statusColor,
                        shape: BoxShape.circle,
                        border: Border.all(
                          color: Theme.of(context).cardColor,
                          width: 1.5,
                        ),
                      ),
                    ),
                  ),
                ],
              ),
              const SizedBox(width: 12),
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Row(
                      children: [
                        Flexible(
                          child: Text(
                            employee.name,
                            style: const TextStyle(fontWeight: FontWeight.w700, fontSize: 14),
                            maxLines: 1,
                            overflow: TextOverflow.ellipsis,
                          ),
                        ),
                        if (employee.workerType == 'subcontractor') ...[
                          const SizedBox(width: 5),
                          Container(
                            padding: const EdgeInsets.symmetric(horizontal: 5, vertical: 1.5),
                            decoration: BoxDecoration(
                              color: const Color(0xFFFEF3C7),
                              borderRadius: BorderRadius.circular(4),
                              border: Border.all(color: const Color(0xFFFDE68A)),
                            ),
                            child: const Text('SUB', style: TextStyle(fontSize: 9.5, fontWeight: FontWeight.bold, color: Color(0xFF92400E))),
                          ),
                        ],
                        if (employee.hasId) ...[
                          const SizedBox(width: 5),
                          Tooltip(
                            message: employee.passportExpiringSoon
                                ? 'Document expiring soon'
                                : 'Verified ID on file',
                            child: Icon(
                              employee.passportExpiringSoon ? LucideIcons.alertCircle : LucideIcons.check,
                              size: 13,
                              color: employee.passportExpiringSoon ? AppTheme.danger : AppTheme.success,
                            ),
                          ),
                        ],
                      ],
                    ),
                    const SizedBox(height: 2),
                    Text(
                      '${employee.role.isNotEmpty ? employee.role : "Team Member"}${employee.department.isNotEmpty ? " · ${employee.department}" : ""}',
                      style: TextStyle(color: AppTheme.muted, fontSize: 11.5),
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                    ),
                  ],
                ),
              ),
              const SizedBox(width: 6),
              _StatusChip(employee.status),
            ],
          ),

          const SizedBox(height: 10),
          Divider(height: 1, color: AppTheme.border),
          const SizedBox(height: 10),

          // Metadata rows
          _infoRow(LucideIcons.phone, employee.phone.isNotEmpty ? employee.phone : '—'),
          const SizedBox(height: 4),
          _infoRow(LucideIcons.mail, employee.email.isNotEmpty ? employee.email : '—'),
          const SizedBox(height: 4),
          _infoRow(LucideIcons.calendar, 'Joined: ${DateFormat.yMMMd().format(employee.joiningDate)}'),

          const SizedBox(height: 10),
          // Salary / Rate box
          Container(
            padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 8),
            decoration: BoxDecoration(
              color: AppTheme.subtle,
              borderRadius: BorderRadius.circular(8),
              border: Border.all(color: AppTheme.border),
            ),
            child: Row(
              mainAxisAlignment: MainAxisAlignment.spaceBetween,
              children: [
                Text(
                  'MONTHLY BASE PAY',
                  style: TextStyle(
                    fontSize: 10,
                    fontWeight: FontWeight.w700,
                    letterSpacing: 0.5,
                    color: AppTheme.muted,
                  ),
                ),
                Text(
                  employee.salary > 0
                      ? Formatters.currency(employee.salary, currency: currencySymbol)
                      : '—',
                  style: AppTextStyles.tabular(
                    AppTheme.text,
                    fontSize: 13,
                    fontWeight: FontWeight.w700,
                  ),
                ),
              ],
            ),
          ),

          const SizedBox(height: 10),
          Divider(height: 1, color: AppTheme.border),
          const SizedBox(height: 8),

          // Action footer
          Row(
            mainAxisAlignment: MainAxisAlignment.spaceBetween,
            children: [
              TextButton.icon(
                style: TextButton.styleFrom(
                  padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 6),
                  minimumSize: Size.zero,
                  tapTargetSize: MaterialTapTargetSize.shrinkWrap,
                ),
                onPressed: onView,
                icon: const Icon(LucideIcons.user, size: 14),
                label: const Text('View profile', style: TextStyle(fontSize: 12.5)),
              ),
              Row(
                mainAxisSize: MainAxisSize.min,
                children: [
                  _ActionIconButton(
                    icon: LucideIcons.clock,
                    tooltip: 'Timesheets',
                    onTap: onTimesheets,
                  ),
                  const SizedBox(width: 4),
                  _buildEmployeeActionMenu(
                    context: context,
                    employee: employee,
                    canDelete: canDelete,
                    onViewProfile: onView,
                    onQuickView: onQuickView,
                    onEdit: onEdit,
                    onTimesheets: onTimesheets,
                    onFinancials: onFinancials,
                    onTerminate: onTerminate,
                    onArchive: onArchive,
                    onRestore: onRestore,
                    onDelete: onDelete,
                  ),
                ],
              ),
            ],
          ),
        ],
      ),
    );
  }

  Widget _infoRow(IconData icon, String val) {
    return Row(
      children: [
        Icon(icon, size: 13, color: AppTheme.muted),
        const SizedBox(width: 8),
        Expanded(
          child: Text(
            val,
            style: TextStyle(
              fontSize: 12,
              fontWeight: FontWeight.w500,
              color: AppTheme.text,
              fontFeatures: const [FontFeature.tabularFigures()],
            ),
            maxLines: 1,
            overflow: TextOverflow.ellipsis,
          ),
        ),
      ],
    );
  }
}



// ── Read-only employee overview dialog ───────────────────────────────────────

class _EmployeeOverviewDialog extends StatefulWidget {
  final Employee employee;
  final bool canEdit;
  const _EmployeeOverviewDialog({required this.employee, required this.canEdit});

  @override
  State<_EmployeeOverviewDialog> createState() => _EmployeeOverviewDialogState();
}

class _EmployeeOverviewDialogState extends State<_EmployeeOverviewDialog> {
  Employee? _revealed;
  bool _revealing = false;
  List<Compensation> _compensations = [];
  bool _loadingComp = false;

  Employee get employee => _revealed ?? widget.employee;
  bool get canEdit => widget.canEdit;

  @override
  void initState() {
    super.initState();
    // Lightweight Quick View: do not load heavy documents, ledger, or compensations automatically
  }

  Future<void> _loadCompensations() async {
    setState(() => _loadingComp = true);
    try {
      final list = await Database.listCompensations(widget.employee.id!);
      if (mounted) setState(() => _compensations = list);
    } catch (_) {
    } finally {
      if (mounted) setState(() => _loadingComp = false);
    }
  }

  Future<void> _addRevision() async {
    final res = await showResponsiveDialog<Compensation>(
      context,
      (_) => _CompensationRevisionDialog(employeeId: widget.employee.id!),
    );
    if (res != null) {
      try {
        await Database.saveCompensation(widget.employee.id!, res);
        await _loadCompensations();
        if (mounted) showSnack(context, 'Compensation revision saved.');
      } catch (e) {
        if (mounted) showSnack(context, 'Error saving compensation: $e');
      }
    }
  }

  Future<void> _editRevision(Compensation comp) async {
    final res = await showResponsiveDialog<Compensation>(
      context,
      (_) => _CompensationRevisionDialog(employeeId: widget.employee.id!, existing: comp),
    );
    if (res != null) {
      try {
        await Database.saveCompensation(widget.employee.id!, res);
        await _loadCompensations();
        if (mounted) showSnack(context, 'Compensation revision saved.');
      } catch (e) {
        if (mounted) showSnack(context, 'Error saving compensation: $e');
      }
    }
  }

  Future<void> _reveal() async {
    setState(() => _revealing = true);
    try {
      final full = await Database.getEmployeePii(widget.employee.id!);
      if (mounted) setState(() => _revealed = full);
    } catch (e) {
      if (mounted) showSnack(context, 'Could not load personal details: $e');
    } finally {
      if (mounted) setState(() => _revealing = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final df = DateFormat.yMMMd();
    return ResponsiveDialogShell(
      title: Row(children: [
        Container(
          width: 44, height: 44,
          decoration: BoxDecoration(
            color: AppTheme.subtle,
            borderRadius: BorderRadius.circular(10),
          ),
          child: Icon(
            employee.isContractor ? LucideIcons.hardHat : LucideIcons.user,
            size: 22,
            color: AppTheme.accent,
          ),
        ),
        const SizedBox(width: 14),
        Expanded(
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            mainAxisSize: MainAxisSize.min,
            children: [
              Row(
                children: [
                  Flexible(
                    child: Text(employee.name,
                        style: Theme.of(context).textTheme.titleMedium,
                        overflow: TextOverflow.ellipsis),
                  ),
                  if (employee.employeeCode.isNotEmpty) ...[
                    const SizedBox(width: 8),
                    Text(employee.employeeCode,
                        style: TextStyle(fontSize: 12, fontWeight: FontWeight.w500, color: AppTheme.muted)),
                  ],
                ],
              ),
              const SizedBox(height: 4),
              Row(
                children: [
                  _StatusChip(employee.status),
                  const SizedBox(width: 8),
                  Container(
                    padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 2),
                    decoration: BoxDecoration(
                      color: employee.isContractor ? const Color(0xFFFEF3C7) : AppTheme.subtle,
                      borderRadius: BorderRadius.circular(6),
                      border: Border.all(
                        color: employee.isContractor ? const Color(0xFFFDE68A) : AppTheme.border,
                      ),
                    ),
                    child: Text(
                      employee.isContractor ? 'Contractor' : 'Direct Staff',
                      style: TextStyle(
                        fontSize: 11,
                        fontWeight: FontWeight.w600,
                        color: employee.isContractor ? const Color(0xFF92400E) : AppTheme.muted,
                      ),
                    ),
                  ),
                ],
              ),
            ],
          ),
        ),
      ]),
      footer: Row(
        mainAxisAlignment: MainAxisAlignment.spaceBetween,
        children: [
          ElevatedButton.icon(
            onPressed: () => Navigator.pop(context, 'profile'),
            icon: const Icon(LucideIcons.arrowUpRight, size: 16),
            label: const Text('Open Full Profile'),
            style: ElevatedButton.styleFrom(
              backgroundColor: AppTheme.accent,
              foregroundColor: Colors.white,
            ),
          ),
          Row(
            mainAxisSize: MainAxisSize.min,
            children: [
              OutlinedButton(
                onPressed: () => Navigator.pop(context),
                child: const Text('Close'),
              ),
              const SizedBox(width: 8),
              OutlinedButton.icon(
                onPressed: () => Navigator.pop(context, 'timesheets'),
                icon: const Icon(LucideIcons.clock, size: 15),
                label: const Text('Timesheets'),
              ),
              const SizedBox(width: 8),
              OutlinedButton.icon(
                onPressed: () => Navigator.pop(context, 'financials'),
                icon: const Icon(LucideIcons.wallet, size: 15),
                label: const Text('Financials'),
              ),
              if (canEdit) ...[
                const SizedBox(width: 8),
                OutlinedButton.icon(
                  onPressed: () => Navigator.pop(context, 'edit'),
                  icon: const Icon(LucideIcons.pencil, size: 15),
                  label: const Text('Edit'),
                ),
              ],
            ],
          ),
        ],
      ),
      body: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          _section('Basics'),
          _detailRow('Phone', employee.phone),
          if (employee.alternatePhone.isNotEmpty)
            _detailRow('Alt. Phone', employee.alternatePhone),
          _detailRow('Work Email', employee.email),
          if (employee.personalEmail.isNotEmpty)
            _detailRow('Personal Email', employee.personalEmail),
          _detailRow('Role / position', employee.role),
          _detailRow('Department', employee.department),
          const SizedBox(height: 16),
          _section('Employment'),
          _detailRow('Worker Type', employee.isContractor ? 'Contractor' : 'Direct Staff'),
          if (employee.isContractor && employee.contractorType.isNotEmpty)
            _detailRow('Contractor Type', employee.contractorType.replaceAll('_', ' ').toUpperCase()),
          if (employee.employeeCode.isNotEmpty) _detailRow('Employee Code', employee.employeeCode),
          _detailRow('Employment Type', employee.employmentType),
          if (employee.managerName.isNotEmpty)
            _detailRow('Reporting Manager', employee.managerName),
          if (employee.directReportsCount > 0)
            _detailRow('Direct Reports', '${employee.directReportsCount} team members'),
          if (employee.workLocation.isNotEmpty)
            _detailRow('Work Location', employee.workLocation),
          if (employee.address.isNotEmpty)
            _detailRow('Address', employee.address),
          _detailRow('Salary (Base)',
              employee.piiHidden ? 'Hidden' : (employee.salary == 0 ? 'Not configured' : '${Formatters.currency(employee.salary, currency: employee.currency.isNotEmpty ? employee.currency : Session.currency)} / mo')),
          _detailRow('Joining date', df.format(employee.joiningDate)),
          if (employee.leavingDate != null)
            _detailRow('Leaving date', df.format(employee.leavingDate!)),

          if (Session.canManage) ...[
            const SizedBox(height: 16),
            Row(
              mainAxisAlignment: MainAxisAlignment.spaceBetween,
              children: [
                _section('Compensation & Costing Profile'),
                TextButton.icon(
                  onPressed: _addRevision,
                  icon: const Icon(Icons.add_rounded, size: 16),
                  label: const Text('Add Revision', style: TextStyle(fontSize: 12)),
                ),
              ],
            ),
            if (_loadingComp)
              const Center(child: Padding(padding: EdgeInsets.all(12), child: CircularProgressIndicator(strokeWidth: 2)))
            else if (_compensations.isEmpty)
              Container(
                padding: const EdgeInsets.all(12),
                decoration: BoxDecoration(
                  color: AppTheme.subtle,
                  borderRadius: BorderRadius.circular(8),
                  border: Border.all(color: AppTheme.border),
                ),
                child: Text('No effective-dated compensation records found.',
                    style: TextStyle(fontSize: 12.5, color: AppTheme.muted)),
              )
            else ...[
              _activeCompensationCard(_compensations.first, df),
              if (_compensations.length > 1) ...[
                const SizedBox(height: 8),
                Theme(
                  data: Theme.of(context).copyWith(dividerColor: Colors.transparent),
                  child: ExpansionTile(
                    title: Text('Revision History (${_compensations.length})',
                        style: const TextStyle(fontSize: 12.5, fontWeight: FontWeight.w600)),
                    tilePadding: EdgeInsets.zero,
                    children: [
                      for (final comp in _compensations.skip(1))
                        InkWell(
                          borderRadius: BorderRadius.circular(8),
                          onTap: () => _editRevision(comp),
                          child: Container(
                            margin: const EdgeInsets.only(bottom: 8),
                            padding: const EdgeInsets.all(10),
                            decoration: BoxDecoration(
                              color: AppTheme.subtle,
                              borderRadius: BorderRadius.circular(8),
                              border: Border.all(color: AppTheme.border),
                            ),
                            child: Column(
                              crossAxisAlignment: CrossAxisAlignment.start,
                              children: [
                                Row(
                                  mainAxisAlignment: MainAxisAlignment.spaceBetween,
                                  children: [
                                    Text(
                                      '${comp.currency}${Formatters.formatNumber(comp.rate)} (${comp.payType.replaceAll('_', ' ')})',
                                      style: const TextStyle(fontSize: 12, fontWeight: FontWeight.w600),
                                    ),
                                    Row(
                                      mainAxisSize: MainAxisSize.min,
                                      children: [
                                        Text(
                                          '${df.format(comp.effectiveFrom)} – ${comp.effectiveTo != null ? df.format(comp.effectiveTo!) : 'Present'}',
                                          style: TextStyle(fontSize: 11, color: AppTheme.muted),
                                        ),
                                        const SizedBox(width: 4),
                                        Icon(Icons.edit_outlined, size: 14, color: AppTheme.muted),
                                      ],
                                    ),
                                  ],
                                ),
                                if (comp.notes.isNotEmpty) ...[
                                  const SizedBox(height: 4),
                                  Text(comp.notes, style: TextStyle(fontSize: 11, color: AppTheme.muted)),
                                ],
                              ],
                            ),
                          ),
                        ),
                    ],
                  ),
                ),
              ],
            ],
          ],

          const SizedBox(height: 16),
          Row(
            mainAxisAlignment: MainAxisAlignment.spaceBetween,
            children: [
              _section('Financials & Ledger'),
              TextButton.icon(
                onPressed: () => Navigator.pop(context, 'financials'),
                icon: const Icon(Icons.open_in_new, size: 14),
                label: const Text('Open Financial Hub', style: TextStyle(fontSize: 12)),
              ),
            ],
          ),
          Container(
            padding: const EdgeInsets.all(12),
            decoration: BoxDecoration(
              color: AppTheme.subtle,
              borderRadius: BorderRadius.circular(8),
              border: Border.all(color: AppTheme.border),
            ),
            child: Row(
              children: [
                Icon(Icons.account_balance_wallet_outlined, size: 20, color: AppTheme.accent),
                const SizedBox(width: 10),
                Expanded(
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Text('Employee Advances, Loans, EMIs & Claims',
                          style: TextStyle(fontSize: 12.5, fontWeight: FontWeight.w600, color: AppTheme.text)),
                      const SizedBox(height: 2),
                      Text('Manage out-of-pocket reimbursements, salary advances, and running audit ledger.',
                          style: TextStyle(fontSize: 11, color: AppTheme.muted)),
                    ],
                  ),
                ),
                ElevatedButton(
                  onPressed: () => Navigator.pop(context, 'financials'),
                  style: ElevatedButton.styleFrom(
                    padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 6),
                    textStyle: const TextStyle(fontSize: 11.5),
                  ),
                  child: const Text('View Financials'),
                ),
              ],
            ),
          ),

          const SizedBox(height: 16),
          _section('Identity & documents'),
          _detailRow('Date of birth',
              employee.piiHidden
                  ? 'Hidden'
                  : (employee.dateOfBirth == null ? '' : df.format(employee.dateOfBirth!))),
          _detailRow('Nationality', employee.nationality),
          _detailRow('National ID', employee.nationalId),
          _detailRow('Passport number', employee.passportNumber),
          if (employee.piiMasked && _revealed == null && Session.canManage && widget.employee.id != null)
            Align(
              alignment: Alignment.centerLeft,
              child: TextButton.icon(
                onPressed: _revealing ? null : _reveal,
                icon: const Icon(Icons.visibility_outlined, size: 16),
                label: Text(_revealing ? 'Loading…' : 'Reveal personal details'),
              ),
            ),
          if (employee.piiUnavailable)
            Padding(
              padding: const EdgeInsets.symmetric(vertical: 6),
              child: Text('Personal details cannot be read right now. Ask your administrator to check the encryption key.',
                  style: TextStyle(fontSize: 12, color: AppTheme.warning)),
            ),
          _detailRow('Passport expiry',
              employee.passportExpiry == null
                  ? ''
                  : df.format(employee.passportExpiry!)),
          if (employee.passportExpiringSoon) ...[
            const SizedBox(height: 10),
            Container(
              padding: const EdgeInsets.all(10),
              decoration: BoxDecoration(
                color: const Color(0xFFFEF2F2),
                borderRadius: BorderRadius.circular(8),
                border: Border.all(color: const Color(0xFFFECACA)),
              ),
              child: Row(children: const [
                Icon(Icons.warning_amber_rounded,
                    size: 16, color: Color(0xFFB91C1C)),
                SizedBox(width: 8),
                Expanded(
                  child: Text(
                    'Passport expires within 90 days.',
                    style: TextStyle(fontSize: 12, color: Color(0xFF991B1B)),
                  ),
                ),
              ]),
            ),
          ],
          if (employee.emergencyContactName.isNotEmpty || employee.emergencyContactPhone.isNotEmpty) ...[
            const SizedBox(height: 16),
            _section('Emergency Contact'),
            _detailRow('Contact Name', employee.emergencyContactName),
            if (employee.emergencyContactRelation.isNotEmpty)
              _detailRow('Relation', employee.emergencyContactRelation),
            _detailRow('Phone', employee.emergencyContactPhone),
          ],
          if (employee.bankName.isNotEmpty || employee.accountNumber.isNotEmpty || employee.upiId.isNotEmpty) ...[
            const SizedBox(height: 16),
            _section('Bank & Payout Details'),
            if (employee.bankName.isNotEmpty) _detailRow('Bank Name', employee.bankName),
            if (employee.accountNumber.isNotEmpty) _detailRow('Account #', employee.accountNumber),
            if (employee.ifscCode.isNotEmpty) _detailRow('IFSC / SWIFT', employee.ifscCode),
            if (employee.upiId.isNotEmpty) _detailRow('UPI ID', employee.upiId),
          ],
          if (employee.id != null) ...[
            const SizedBox(height: 16),
            _section('Attachments'),
            _AttachmentsList(
              ownerType: 'employee',
              ownerId: employee.id!,
            ),
          ],
        ],
      ),
    );
  }

  Widget _activeCompensationCard(Compensation comp, DateFormat df) {
    final payTypeTitle = comp.payType.replaceAll('_', ' ').toUpperCase();
    return Container(
      padding: const EdgeInsets.all(14),
      decoration: BoxDecoration(
        color: AppTheme.surface,
        borderRadius: BorderRadius.circular(10),
        border: Border.all(color: AppTheme.border),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Row(
            mainAxisAlignment: MainAxisAlignment.spaceBetween,
            children: [
              Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text(
                    '${comp.currency}${Formatters.formatNumber(comp.rate)}',
                    style: TextStyle(fontSize: 20, fontWeight: FontWeight.bold, color: AppTheme.text),
                  ),
                  Text(payTypeTitle, style: TextStyle(fontSize: 10.5, fontWeight: FontWeight.w600, color: AppTheme.accent)),
                ],
              ),
              Row(
                mainAxisSize: MainAxisSize.min,
                children: [
                  Container(
                    padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 4),
                    decoration: BoxDecoration(
                      color: AppTheme.subtle,
                      borderRadius: BorderRadius.circular(6),
                      border: Border.all(color: AppTheme.border),
                    ),
                    child: Text(
                      '${df.format(comp.effectiveFrom)} – ${comp.effectiveTo != null ? df.format(comp.effectiveTo!) : 'Present'}',
                      style: TextStyle(fontSize: 11, color: AppTheme.muted, fontWeight: FontWeight.w500),
                    ),
                  ),
                  const SizedBox(width: 4),
                  IconButton(
                    icon: const Icon(Icons.edit_outlined, size: 16),
                    color: AppTheme.muted,
                    tooltip: 'Edit Revision',
                    onPressed: () => _editRevision(comp),
                  ),
                ],
              ),
            ],
          ),
          const SizedBox(height: 10),
          Row(
            children: [
              Icon(Icons.more_time_rounded, size: 14, color: AppTheme.muted),
              const SizedBox(width: 6),
              Text(
                'Overtime: ${comp.overtimeMultiplier}x multiplier (${comp.currency}${Formatters.formatNumber(comp.overtimeRate)}/hr)',
                style: TextStyle(fontSize: 11.5, color: AppTheme.muted),
              ),
            ],
          ),
          if (comp.components.isNotEmpty) ...[
            const SizedBox(height: 12),
            const Divider(height: 1),
            const SizedBox(height: 8),
            Text('SALARY BREAKDOWN',
                style: TextStyle(fontSize: 10.5, fontWeight: FontWeight.w700, letterSpacing: 0.5, color: AppTheme.muted)),
            const SizedBox(height: 6),
            for (final c in comp.components) ...[
              Padding(
                padding: const EdgeInsets.symmetric(vertical: 2.5),
                child: Row(
                  mainAxisAlignment: MainAxisAlignment.spaceBetween,
                  children: [
                    Row(
                      children: [
                        Container(
                          padding: const EdgeInsets.symmetric(horizontal: 5, vertical: 1.5),
                          decoration: BoxDecoration(
                            color: c.componentType == 'DEDUCTION'
                                ? const Color(0xFFFEE2E2)
                                : const Color(0xFFDCFCE7),
                            borderRadius: BorderRadius.circular(3),
                          ),
                          child: Text(
                            c.componentType,
                            style: TextStyle(
                              fontSize: 9,
                              fontWeight: FontWeight.bold,
                              color: c.componentType == 'DEDUCTION' ? const Color(0xFF991B1B) : const Color(0xFF166534),
                            ),
                          ),
                        ),
                        const SizedBox(width: 8),
                        Text(c.name, style: TextStyle(fontSize: 12, color: AppTheme.text, fontWeight: FontWeight.w500)),
                      ],
                    ),
                    Text(
                      '${c.componentType == 'DEDUCTION' ? '-' : ''}${comp.currency}${Formatters.formatNumber(c.amount)}',
                      style: TextStyle(
                        fontSize: 12,
                        fontWeight: FontWeight.w600,
                        color: c.componentType == 'DEDUCTION' ? const Color(0xFFDC2626) : AppTheme.text,
                      ),
                    ),
                  ],
                ),
              ),
            ],
          ],
        ],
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
            width: 140,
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

class _StatusChip extends StatelessWidget {
  final String status;
  const _StatusChip(this.status);
  @override
  Widget build(BuildContext context) {
    final Color fg, bg;
    switch (status) {
      case 'Active':
        fg = AppTheme.success;
        bg = AppTheme.successSoft;
        break;
      case 'On leave':
        fg = AppTheme.warning;
        bg = AppTheme.warningSoft;
        break;
      default: // Terminated
        fg = AppTheme.danger;
        bg = AppTheme.dangerSoft;
    }
    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 3.5),
      decoration: BoxDecoration(
        color: bg,
        borderRadius: BorderRadius.circular(12),
        border: Border.all(color: fg.withValues(alpha: 0.35)),
      ),
      child: Row(
        mainAxisSize: MainAxisSize.min,
        children: [
          Container(
            width: 6,
            height: 6,
            decoration: BoxDecoration(color: fg, shape: BoxShape.circle),
          ),
          const SizedBox(width: 5),
          Text(
            status,
            style: TextStyle(
              fontSize: 11.5,
              fontWeight: FontWeight.w600,
              color: fg,
              letterSpacing: 0.2,
            ),
          ),
        ],
      ),
    );
  }
}


class _CompensationRevisionDialog extends StatefulWidget {
  final int employeeId;
  final Compensation? existing;
  const _CompensationRevisionDialog({required this.employeeId, this.existing});

  @override
  State<_CompensationRevisionDialog> createState() => _CompensationRevisionDialogState();
}

class _CompensationRevisionDialogState extends State<_CompensationRevisionDialog> {
  late String _payType = widget.existing?.payType ?? 'monthly_salary';
  late final _rateController = TextEditingController(
      text: widget.existing != null && widget.existing!.rate > 0 ? widget.existing!.rate.toString() : '');
  late final _otMultiplierController = TextEditingController(
      text: (widget.existing?.overtimeMultiplier ?? 1.5).toString());
  late final _stdHoursDayController = TextEditingController(
      text: (widget.existing?.standardHoursPerDay ?? 8.0).toString());
  late final _stdHoursWeekController = TextEditingController(
      text: (widget.existing?.standardHoursPerWeek ?? 40.0).toString());
  int? _payGroupId;
  List<PayGroup> _payGroups = [];

  // LOP Divisor controller
  late final _lopDivisorController = TextEditingController(
      text: widget.existing?.metaJson['lop_divisor']?.toString() ?? 'period_workdays');
  // Daily qualification
  late String _dailyMethod = widget.existing?.metaJson['daily_method']?.toString() ?? 'THRESHOLD';
  late final _dailyFullThController = TextEditingController(
      text: (widget.existing?.metaJson['daily_full_threshold'] ?? 8.0).toString());
  late final _dailyHalfThController = TextEditingController(
      text: (widget.existing?.metaJson['daily_half_threshold'] ?? 4.0).toString());
  // Shift rate
  late final _nightShiftRateController = TextEditingController(
      text: widget.existing?.metaJson['night_shift_rate']?.toString() ?? '');

  late DateTime _effectiveFrom = widget.existing?.effectiveFrom ?? DateTime.now();
  late DateTime? _effectiveTo = widget.existing?.effectiveTo;
  late final _notesController = TextEditingController(text: widget.existing?.notes ?? '');
  late final List<CompensationComponent> _components = widget.existing != null
      ? List.from(widget.existing!.components)
      : [];

  final _compNameController = TextEditingController();
  final _compAmountController = TextEditingController();
  String _compType = 'EARNING';

  @override
  void initState() {
    super.initState();
    _payGroupId = widget.existing?.payGroupId;
    _loadPayGroups();
  }

  Future<void> _loadPayGroups() async {
    try {
      final groups = await Database.listPayGroups();
      if (mounted) setState(() => _payGroups = groups);
    } catch (_) {}
  }

  @override
  void dispose() {
    _rateController.dispose();
    _otMultiplierController.dispose();
    _stdHoursDayController.dispose();
    _stdHoursWeekController.dispose();
    _lopDivisorController.dispose();
    _dailyFullThController.dispose();
    _dailyHalfThController.dispose();
    _nightShiftRateController.dispose();
    _notesController.dispose();
    _compNameController.dispose();
    _compAmountController.dispose();
    super.dispose();
  }

  void _addComponent() {
    final name = _compNameController.text.trim();
    final amt = double.tryParse(_compAmountController.text.trim()) ?? 0;
    if (name.isEmpty) {
      showSnack(context, 'Component name is required');
      return;
    }
    setState(() {
      _components.add(CompensationComponent(
        componentType: _compType,
        name: name,
        amountMinor: (amt * 100).round(),
      ));
      _compNameController.clear();
      _compAmountController.clear();
    });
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

  @override
  Widget build(BuildContext context) {
    return ResponsiveDialogShell(
      title: Text(widget.existing != null ? 'Edit Compensation Revision' : 'Add Compensation Revision',
          style: Theme.of(context).textTheme.titleMedium),
      footer: Row(
        mainAxisAlignment: MainAxisAlignment.end,
        children: [
          OutlinedButton(onPressed: () => Navigator.pop(context), child: const Text('Cancel')),
          const SizedBox(width: 12),
          ElevatedButton(
            onPressed: () {
              final rate = double.tryParse(_rateController.text.trim()) ?? 0;
              final otMult = double.tryParse(_otMultiplierController.text.trim()) ?? 1.5;
              final stdDay = double.tryParse(_stdHoursDayController.text.trim()) ?? 8.0;
              final stdWeek = double.tryParse(_stdHoursWeekController.text.trim()) ?? 40.0;
              if (rate <= 0) {
                showSnack(context, 'Rate must be greater than 0');
                return;
              }

              final meta = Map<String, dynamic>.from(widget.existing?.metaJson ?? const {});
              if (_payType == 'monthly_with_lop') {
                meta['lop_divisor'] = _lopDivisorController.text.trim().isNotEmpty
                    ? _lopDivisorController.text.trim()
                    : 'period_workdays';
              } else if (_payType == 'daily') {
                meta['daily_method'] = _dailyMethod;
                meta['daily_full_threshold'] = double.tryParse(_dailyFullThController.text.trim()) ?? 8.0;
                meta['daily_half_threshold'] = double.tryParse(_dailyHalfThController.text.trim()) ?? 4.0;
              } else if (_payType == 'shift') {
                final nsr = double.tryParse(_nightShiftRateController.text.trim());
                if (nsr != null && nsr > 0) {
                  meta['night_shift_rate'] = nsr;
                }
              }

              final comp = Compensation(
                id: widget.existing?.id,
                employeeId: widget.employeeId,
                payType: _payType,
                rateMinor: (rate * 100).round(),
                overtimeMultiplier: otMult,
                standardHoursPerDay: stdDay,
                standardHoursPerWeek: stdWeek,
                payGroupId: _payGroupId,
                status: widget.existing?.status ?? 'ACTIVE',
                effectiveFrom: _effectiveFrom,
                effectiveTo: _effectiveTo,
                notes: _notesController.text.trim(),
                components: _components,
                metaJson: meta,
              );
              Navigator.pop(context, comp);
            },
            child: const Text('Save Revision'),
          ),
        ],
      ),
      body: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          _section('Rate & Pay Model'),
          Row(children: [
            Expanded(
              child: Labeled(
                label: 'Pay Type',
                child: DropdownButtonFormField<String>(
                  initialValue: _payType,
                  items: const [
                    DropdownMenuItem(value: 'monthly_salary', child: Text('Monthly Salary')),
                    DropdownMenuItem(value: 'monthly_with_lop', child: Text('Monthly with Loss of Pay (LOP)')),
                    DropdownMenuItem(value: 'hourly', child: Text('Hourly Rate')),
                    DropdownMenuItem(value: 'daily', child: Text('Daily Rate')),
                    DropdownMenuItem(value: 'shift', child: Text('Shift Rate')),
                    DropdownMenuItem(value: 'annual_salary', child: Text('Annual Salary')),
                  ],
                  onChanged: (v) => setState(() => _payType = v ?? 'monthly_salary'),
                ),
              ),
            ),
            const SizedBox(width: 12),
            Expanded(
              child: TField(
                label: _payType == 'hourly'
                    ? 'Hourly Rate Amount'
                    : _payType == 'daily'
                        ? 'Daily Rate Amount'
                        : _payType == 'shift'
                            ? 'Day Shift Rate Amount'
                            : 'Base Rate Amount',
                controller: _rateController,
                keyboard: TextInputType.number,
                hint: 'e.g. 4500',
              ),
            ),
          ]),
          const SizedBox(height: 12),
          if (_payType == 'monthly_with_lop') ...[
            Row(children: [
              Expanded(
                child: Labeled(
                  label: 'LOP Daily Rate Divisor Policy',
                  child: DropdownButtonFormField<String>(
                    initialValue: ['period_workdays', '30', '26', '22', '20'].contains(_lopDivisorController.text)
                        ? _lopDivisorController.text
                        : 'period_workdays',
                    items: const [
                      DropdownMenuItem(value: 'period_workdays', child: Text('Period Working Days (Standard)')),
                      DropdownMenuItem(value: '30', child: Text('Fixed 30 Days (Calendar Month)')),
                      DropdownMenuItem(value: '26', child: Text('Fixed 26 Days (6-Day Workweek)')),
                      DropdownMenuItem(value: '22', child: Text('Fixed 22 Days (5-Day Workweek)')),
                      DropdownMenuItem(value: '20', child: Text('Fixed 20 Days')),
                    ],
                    onChanged: (v) {
                      if (v != null) setState(() => _lopDivisorController.text = v);
                    },
                  ),
                ),
              ),
            ]),
            const SizedBox(height: 12),
          ] else if (_payType == 'daily') ...[
            Row(children: [
              Expanded(
                child: Labeled(
                  label: 'Daily Qualification Method',
                  child: DropdownButtonFormField<String>(
                    initialValue: _dailyMethod,
                    items: const [
                      DropdownMenuItem(value: 'THRESHOLD', child: Text('Threshold (Full / Half Day)')),
                      DropdownMenuItem(value: 'PROPORTIONAL', child: Text('Proportional (Hours Worked / Std Day)')),
                    ],
                    onChanged: (v) => setState(() => _dailyMethod = v ?? 'THRESHOLD'),
                  ),
                ),
              ),
              if (_dailyMethod == 'THRESHOLD') ...[
                const SizedBox(width: 12),
                Expanded(
                  child: TField(
                    label: 'Full Day Threshold (Hrs)',
                    controller: _dailyFullThController,
                    keyboard: TextInputType.number,
                    hint: '8.0',
                  ),
                ),
                const SizedBox(width: 12),
                Expanded(
                  child: TField(
                    label: 'Half Day Threshold (Hrs)',
                    controller: _dailyHalfThController,
                    keyboard: TextInputType.number,
                    hint: '4.0',
                  ),
                ),
              ],
            ]),
            const SizedBox(height: 12),
          ] else if (_payType == 'shift') ...[
            Row(children: [
              Expanded(
                child: TField(
                  label: 'Night Shift Rate (Optional / Premium)',
                  controller: _nightShiftRateController,
                  keyboard: TextInputType.number,
                  hint: 'e.g. 220',
                ),
              ),
            ]),
            const SizedBox(height: 12),
          ],
          Row(children: [
            Expanded(
              child: TField(
                label: 'Overtime Multiplier',
                controller: _otMultiplierController,
                keyboard: TextInputType.number,
                hint: '1.5',
              ),
            ),
            const SizedBox(width: 12),
            Expanded(
              child: DateField(
                label: 'Effective From',
                value: _effectiveFrom,
                onChanged: (d) => setState(() => _effectiveFrom = d),
              ),
            ),
          ]),
          const SizedBox(height: 12),
          _OptionalDateField(
            label: 'Effective To (Optional / Present if empty)',
            value: _effectiveTo,
            onChanged: (d) => setState(() => _effectiveTo = d),
          ),
          const SizedBox(height: 16),
          _section('Standard Hours & Pay Schedule'),
          Row(children: [
            Expanded(
              child: Labeled(
                label: 'Pay Group / Schedule',
                child: DropdownButtonFormField<int?>(
                  initialValue: _payGroupId,
                  items: [
                    const DropdownMenuItem<int?>(value: null, child: Text('Default / None')),
                    for (final g in _payGroups)
                      DropdownMenuItem<int?>(value: g.id, child: Text('${g.name} (${g.frequency})')),
                  ],
                  onChanged: (v) => setState(() => _payGroupId = v),
                ),
              ),
            ),
            const SizedBox(width: 12),
            Expanded(
              child: TField(
                label: 'Std Hours / Day',
                controller: _stdHoursDayController,
                keyboard: TextInputType.number,
                hint: '8.0',
              ),
            ),
            const SizedBox(width: 12),
            Expanded(
              child: TField(
                label: 'Std Hours / Week',
                controller: _stdHoursWeekController,
                keyboard: TextInputType.number,
                hint: '40.0',
              ),
            ),
          ]),
          const SizedBox(height: 16),
          _section('Compensation Components'),
          if (_components.isNotEmpty) ...[
            Container(
              decoration: BoxDecoration(
                border: Border.all(color: AppTheme.border),
                borderRadius: BorderRadius.circular(8),
              ),
              child: Column(
                children: [
                  for (int i = 0; i < _components.length; i++) ...[
                    Padding(
                      padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 8),
                      child: Row(
                        children: [
                          Container(
                            padding: const EdgeInsets.symmetric(horizontal: 5, vertical: 2),
                            decoration: BoxDecoration(
                              color: _components[i].componentType == 'DEDUCTION'
                                   ? const Color(0xFFFEE2E2)
                                  : const Color(0xFFDCFCE7),
                              borderRadius: BorderRadius.circular(4),
                            ),
                            child: Text(
                              _components[i].componentType,
                              style: TextStyle(
                                fontSize: 9.5,
                                fontWeight: FontWeight.bold,
                                color: _components[i].componentType == 'DEDUCTION'
                                    ? const Color(0xFF991B1B)
                                    : const Color(0xFF166534),
                              ),
                            ),
                          ),
                          const SizedBox(width: 10),
                          Expanded(
                            child: Text(_components[i].name, style: const TextStyle(fontSize: 12.5, fontWeight: FontWeight.w500)),
                          ),
                          Text(Formatters.formatNumber(_components[i].amount),
                              style: const TextStyle(fontSize: 12.5, fontWeight: FontWeight.w600)),
                          IconButton(
                            icon: const Icon(Icons.close_rounded, size: 16),
                            color: AppTheme.muted,
                            onPressed: () => setState(() => _components.removeAt(i)),
                          ),
                        ],
                      ),
                    ),
                    if (i < _components.length - 1) const Divider(height: 1),
                  ],
                ],
              ),
            ),
            const SizedBox(height: 12),
          ],
          Row(
            children: [
              SizedBox(
                width: 130,
                child: DropdownButtonFormField<String>(
                  initialValue: _compType,
                  decoration: const InputDecoration(isDense: true, contentPadding: EdgeInsets.symmetric(horizontal: 10, vertical: 8)),
                  items: const [
                    DropdownMenuItem(value: 'EARNING', child: Text('Earning', style: TextStyle(fontSize: 12))),
                    DropdownMenuItem(value: 'DEDUCTION', child: Text('Deduction', style: TextStyle(fontSize: 12))),
                    DropdownMenuItem(value: 'REIMBURSEMENT', child: Text('Reimb.', style: TextStyle(fontSize: 12))),
                    DropdownMenuItem(value: 'BENEFIT', child: Text('Benefit', style: TextStyle(fontSize: 12))),
                  ],
                  onChanged: (v) => setState(() => _compType = v ?? 'EARNING'),
                ),
              ),
              const SizedBox(width: 8),
              Expanded(
                flex: 2,
                child: TextField(
                  controller: _compNameController,
                  decoration: const InputDecoration(
                    hintText: 'Component name',
                    isDense: true,
                    contentPadding: EdgeInsets.symmetric(horizontal: 10, vertical: 10),
                  ),
                ),
              ),
              const SizedBox(width: 8),
              Expanded(
                flex: 1,
                child: TextField(
                  controller: _compAmountController,
                  keyboardType: TextInputType.number,
                  decoration: const InputDecoration(
                    hintText: 'Amount',
                    isDense: true,
                    contentPadding: EdgeInsets.symmetric(horizontal: 10, vertical: 10),
                  ),
                ),
              ),
              const SizedBox(width: 8),
              IconButton.filledTonal(
                icon: const Icon(Icons.add_rounded, size: 18),
                onPressed: _addComponent,
              ),
            ],
          ),
          const SizedBox(height: 16),
          _section('Notes'),
          TField(label: 'Revision Notes (Optional)', controller: _notesController, hint: 'e.g. Annual appraisal or contractual rate update'),
        ],
      ),
    );
  }
}

class _OptionalDateField extends StatelessWidget {
  final String label;
  final DateTime? value;
  final ValueChanged<DateTime?> onChanged;
  const _OptionalDateField({
    required this.label, required this.value, required this.onChanged,
  });

  Future<void> _pick(BuildContext context) async {
    final picked = await showDatePicker(
      context: context,
      initialDate: value ?? DateTime.now(),
      firstDate: DateTime(1900),
      lastDate: DateTime(2100),
    );
    if (picked != null) onChanged(picked);
  }

  @override
  Widget build(BuildContext context) {
    final df = DateFormat.yMMMd();
    return Labeled(
      label: label,
      child: Container(
        decoration: BoxDecoration(
          color: Colors.white,
          borderRadius: BorderRadius.circular(8),
          border: Border.all(color: AppTheme.border),
        ),
        child: Row(children: [
          Expanded(
            child: InkWell(
              borderRadius: BorderRadius.circular(8),
              onTap: () => _pick(context),
              child: Padding(
                padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 12),
                child: Text(
                  value == null ? 'Not set' : df.format(value!),
                  style: TextStyle(
                    fontSize: 14,
                    color: value == null ? AppTheme.muted : AppTheme.text,
                  ),
                ),
              ),
            ),
          ),
          IconButton(
            onPressed: value == null ? () => _pick(context) : () => onChanged(null),
            icon: Icon(
              value == null ? Icons.calendar_today_outlined : Icons.close,
              size: 16,
            ),
            color: AppTheme.muted,
            tooltip: value == null ? 'Pick date' : 'Clear',
          ),
        ]),
      ),
    );
  }
}

class AttachmentStore {
  static const int maxFileBytes = 5 * 1024 * 1024;

  static Future<List<Attachment>> list(String ownerType, int ownerId) async {
    return Database.listAttachments(ownerType, ownerId);
  }

  static Future<Attachment> add({
    required String ownerType,
    required int ownerId,
    required String filename,
    required String mimeType,
    required Uint8List bytes,
  }) async {
    return Database.addAttachment(
      ownerType: ownerType,
      ownerId: ownerId,
      filename: filename,
      mimeType: mimeType,
      bytes: bytes,
    );
  }

  static Future<Uint8List> getBytes(int id) => Database.getAttachmentBytes(id);

  static Future<void> delete(int id) => Database.deleteAttachment(id);

  static String guessMime(String? ext) {
    switch (ext?.toLowerCase()) {
      case 'pdf': return 'application/pdf';
      case 'jpg': case 'jpeg': return 'image/jpeg';
      case 'png': return 'image/png';
      case 'webp': return 'image/webp';
      case 'gif': return 'image/gif';
      case 'doc': return 'application/msword';
      case 'docx':
        return 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
      case 'txt': return 'text/plain';
      default: return 'application/octet-stream';
    }
  }
}

class _AttachmentsList extends StatefulWidget {
  final String ownerType;
  final int ownerId;
  const _AttachmentsList({required this.ownerType, required this.ownerId});
  @override
  State<_AttachmentsList> createState() => _AttachmentsListState();
}

class _AttachmentsListState extends State<_AttachmentsList> {
  List<Attachment> _items = [];
  bool _loading = true;
  bool _uploading = false;
  String? _error;

  @override
  void initState() { super.initState(); _load(); }

  Future<void> _load() async {
    setState(() { _loading = true; _error = null; });
    try {
      final items = await AttachmentStore.list(widget.ownerType, widget.ownerId);
      if (!mounted) return;
      setState(() { _items = items; _loading = false; });
    } catch (e) {
      if (!mounted) return;
      setState(() { _error = e.toString(); _loading = false; });
    }
  }

  Future<void> _upload() async {
    final files = await FilePicker.pickFiles(type: FileType.any);
    if (files.isEmpty) return;
    final file = files.first;
    Uint8List? bytes;
    try {
      bytes = await file.readAsBytes();
    } catch (e) {
      debugPrint('[Attachment] Failed to read bytes: $e');
    }
    if (bytes == null) {
      if (mounted) showSnack(context, 'Could not read file data');
      return;
    }
    if (bytes.length > AttachmentStore.maxFileBytes) {
      if (mounted) {
        showSnack(context,
            'File too large (${(bytes.length / 1024 / 1024).toStringAsFixed(1)} MB) — max is 5 MB');
      }
      return;
    }
    final dot = file.name.lastIndexOf('.');
    final ext = (dot == -1 || dot == file.name.length - 1) ? null : file.name.substring(dot + 1).toLowerCase();
    setState(() => _uploading = true);
    try {
      await AttachmentStore.add(
        ownerType: widget.ownerType, ownerId: widget.ownerId,
        filename: file.name,
        mimeType: AttachmentStore.guessMime(ext),
        bytes: bytes,
      );
      await _load();
      if (mounted) showSnack(context, 'Uploaded ${file.name}');
    } catch (e) {
      if (mounted) showSnack(context, 'Upload failed: $e');
    } finally {
      if (mounted) setState(() => _uploading = false);
    }
  }

  Future<void> _open(Attachment a) async {
    try {
      final bytes = await AttachmentStore.getBytes(a.id!);
      await PdfSaver.saveAndOpen(bytes, a.filename);
    } catch (e) {
      if (mounted) showSnack(context, 'Open failed: $e');
    }
  }

  Future<void> _delete(Attachment a) async {
    final ok = await showDialog<bool>(
      context: context,
      builder: (_) => AlertDialog(
        title: const Text('Delete attachment?'),
        content: Text('"${a.filename}" will be permanently removed.'),
        actions: [
          TextButton(onPressed: () => Navigator.pop(context, false),
              child: const Text('Cancel')),
          ElevatedButton(
            style: ElevatedButton.styleFrom(backgroundColor: Colors.red),
            onPressed: () => Navigator.pop(context, true),
            child: const Text('Delete'),
          ),
        ],
      ),
    );
    if (ok != true) return;
    try {
      await AttachmentStore.delete(a.id!);
      await _load();
    } catch (e) {
      if (mounted) showSnack(context, 'Delete failed: $e');
    }
  }

  @override
  Widget build(BuildContext context) {
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        if (_loading)
          const Padding(
            padding: EdgeInsets.symmetric(vertical: 20),
            child: Center(
              child: SizedBox(width: 22, height: 22,
                  child: CircularProgressIndicator(strokeWidth: 2)),
            ),
          )
        else if (_error != null)
          Container(
            padding: const EdgeInsets.all(12),
            decoration: BoxDecoration(
              color: const Color(0xFFFEF2F2),
              borderRadius: BorderRadius.circular(8),
              border: Border.all(color: const Color(0xFFFECACA)),
            ),
            child: Row(children: [
              const Icon(Icons.cloud_off_outlined, size: 16, color: Color(0xFF991B1B)),
              const SizedBox(width: 8),
              Expanded(child: Text(_error!,
                  style: const TextStyle(color: Color(0xFF991B1B), fontSize: 12))),
              TextButton(onPressed: _load, child: const Text('Retry')),
            ]),
          )
        else if (_items.isEmpty)
          Padding(
            padding: const EdgeInsets.symmetric(vertical: 18),
            child: Text(
              'No attachments yet — upload passport scans, IDs, or signed documents.',
              textAlign: TextAlign.center,
              style: Theme.of(context).textTheme.bodySmall,
            ),
          )
        else
          Container(
            decoration: BoxDecoration(
              color: Colors.white,
              borderRadius: BorderRadius.circular(8),
              border: Border.all(color: AppTheme.border),
            ),
            child: Column(children: [
              for (int i = 0; i < _items.length; i++) ...[
                _AttachmentTile(
                  attachment: _items[i],
                  onOpen: () => _open(_items[i]),
                  onDelete: auth.isAdmin ? () => _delete(_items[i]) : null,
                ),
                if (i < _items.length - 1) const Divider(height: 1),
              ],
            ]),
          ),
        const SizedBox(height: 12),
        Row(children: [
          OutlinedButton.icon(
            onPressed: _uploading ? null : _upload,
            icon: _uploading
                ? const SizedBox(width: 14, height: 14,
                    child: CircularProgressIndicator(strokeWidth: 2))
                : const Icon(Icons.upload_file, size: 18),
            label: Text(_uploading ? 'Uploading…' : 'Upload file'),
          ),
          const SizedBox(width: 12),
          Expanded(
            child: Text(
              'Max 5 MB. PDFs and images work best.',
              style: Theme.of(context).textTheme.bodySmall,
            ),
          ),
        ]),
      ],
    );
  }
}

class _AttachmentTile extends StatelessWidget {
  final Attachment attachment;
  final VoidCallback onOpen;
  final VoidCallback? onDelete;
  const _AttachmentTile({
    required this.attachment, required this.onOpen, this.onDelete,
  });

  IconData get _icon {
    if (attachment.isImage) return Icons.image_outlined;
    if (attachment.isPdf) return Icons.picture_as_pdf_outlined;
    return Icons.insert_drive_file_outlined;
  }

  @override
  Widget build(BuildContext context) {
    final df = DateFormat.yMMMd();
    return InkWell(
      onTap: onOpen,
      child: Padding(
        padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 10),
        child: Row(children: [
          Container(
            width: 36, height: 36,
            decoration: BoxDecoration(
              color: AppTheme.subtle,
              borderRadius: BorderRadius.circular(8),
            ),
            child: Icon(_icon, size: 18, color: AppTheme.accent),
          ),
          const SizedBox(width: 12),
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(attachment.filename,
                    style: const TextStyle(fontWeight: FontWeight.w600, fontSize: 13),
                    maxLines: 1, overflow: TextOverflow.ellipsis),
                const SizedBox(height: 2),
                Text('${attachment.sizeLabel} · ${df.format(attachment.createdAt)}',
                    style: Theme.of(context).textTheme.bodySmall),
              ],
            ),
          ),
          IconButton(
            onPressed: onOpen,
            icon: const Icon(Icons.open_in_new, size: 16),
            color: AppTheme.muted,
            tooltip: 'Open',
          ),
          IconButton(
            onPressed: onDelete,
            icon: const Icon(Icons.delete_outline, size: 16),
            color: onDelete == null ? AppTheme.border : AppTheme.muted,
            tooltip: onDelete == null ? 'Admin only' : 'Delete',
          ),
        ]),
      ),
    );
  }
}

class _EmployeeDialog extends StatefulWidget {
  final Employee? existing;
  const _EmployeeDialog({this.existing});
  @override
  State<_EmployeeDialog> createState() => _EmployeeDialogState();
}

class _EmployeeDialogState extends State<_EmployeeDialog> {
  late final Employee _e = widget.existing ?? Employee(status: 'Active');
  late String _workerType = _e.workerType.isNotEmpty ? _e.workerType : 'employee';
  late String _contractorType = _e.contractorType.isNotEmpty ? _e.contractorType : 'subcontractor';
  late final _employeeCode = TextEditingController(text: _e.employeeCode);
  late final _name = TextEditingController(text: _e.name);
  late final _firstName = TextEditingController(
    text: _e.firstName.isNotEmpty
        ? _e.firstName
        : (_e.name.trim().isNotEmpty ? _e.name.trim().split(RegExp(r'\s+')).first : ''),
  );
  late final _lastName = TextEditingController(
    text: _e.lastName.isNotEmpty
        ? _e.lastName
        : (_e.name.trim().split(RegExp(r'\s+')).length > 1
            ? _e.name.trim().split(RegExp(r'\s+')).sublist(1).join(' ')
            : ''),
  );
  late final _middleName = TextEditingController(text: _e.middleName);
  late final _preferredName = TextEditingController(text: _e.preferredName);
  late final _email = TextEditingController(text: _e.email);
  late final _personalEmail = TextEditingController(text: _e.personalEmail);
  late final _phone = TextEditingController(text: _e.phone);
  late final _altPhone = TextEditingController(text: _e.alternatePhone);
  late final _role = TextEditingController(text: _e.role);
  late final _dept = TextEditingController(text: _e.department);
  late final _salary = TextEditingController(text: _e.salary == 0 ? '' : _e.salary.toString());
  late final _address = TextEditingController(text: _e.address);
  late final _nationality = TextEditingController(text: _e.nationality);
  late final _nationalId = TextEditingController(text: _e.nationalId);
  late final _passport = TextEditingController(text: _e.passportNumber);

  late String _employmentType;
  late final _workLocation = TextEditingController(text: _e.workLocation);
  late DateTime? _leavingDate = _e.leavingDate;
  late DateTime? _probationEndDate = _e.probationEndDate;
  late DateTime? _noticeStartDate = _e.noticeStartDate;
  int? _managerId;
  List<Employee> _managerCandidates = [];
  bool _loadingManagers = true;

  late final _emergencyName = TextEditingController(text: _e.emergencyContactName);
  late final _emergencyPhone = TextEditingController(text: _e.emergencyContactPhone);
  late final _emergencyRelation = TextEditingController(text: _e.emergencyContactRelation);
  late final _bankName = TextEditingController(text: _e.bankName);
  late final _accountNumber = TextEditingController(text: _e.accountNumber);
  late final _ifscCode = TextEditingController(text: _e.ifscCode);
  late final _upiId = TextEditingController(text: _e.upiId);

  @override
  void initState() {
    super.initState();
    _managerId = _e.managerId;
    final rawType = _e.employmentType.toUpperCase().replaceAll('-', '_');
    if (const ['FULL_TIME', 'PART_TIME', 'CONTRACT', 'TEMPORARY', 'HOURLY'].contains(rawType)) {
      _employmentType = rawType;
    } else if (rawType == 'CONTRACTOR' || rawType == 'FREELANCER') {
      _employmentType = 'CONTRACT';
    } else if (rawType == 'INTERN') {
      _employmentType = 'TEMPORARY';
    } else {
      _employmentType = 'FULL_TIME';
    }
    _loadManagers();
  }

  Future<void> _loadManagers() async {
    try {
      final list = await Database.listEmployees();
      if (!mounted) return;
      setState(() {
        _managerCandidates = list.where((m) => m.id != widget.existing?.id && !m.isTerminated && !m.isArchived).toList();
        _loadingManagers = false;
      });
    } catch (_) {
      if (mounted) setState(() => _loadingManagers = false);
    }
  }

  @override
  void dispose() {
    for (final c in [
      _employeeCode, _name, _firstName, _lastName, _middleName, _preferredName,
      _email, _personalEmail, _phone, _altPhone, _role, _dept, _salary, _address,
      _nationality, _nationalId, _passport,
      _workLocation, _emergencyName, _emergencyPhone, _emergencyRelation,
      _bankName, _accountNumber, _ifscCode, _upiId,
    ]) {
      c.dispose();
    }
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final isEdit = widget.existing != null;
    return ResponsiveDialogShell(
      title: Text(isEdit ? 'Edit employee' : 'Add employee',
          style: Theme.of(context).textTheme.titleMedium),
      footer: Row(mainAxisAlignment: MainAxisAlignment.end, children: [
        OutlinedButton(onPressed: () => Navigator.pop(context), child: const Text('Cancel')),
        const SizedBox(width: 12),
        ElevatedButton(
          onPressed: () {
            final first = _firstName.text.trim();
            final last = _lastName.text.trim();
            final middle = _middleName.text.trim();
            final preferred = _preferredName.text.trim();

            String fullName = _name.text.trim();
            if (first.isNotEmpty || last.isNotEmpty) {
              fullName = [first, middle, last].where((s) => s.isNotEmpty).join(' ');
            }
            if (fullName.isEmpty) {
              showSnack(context, 'Name is required');
              return;
            }
            if (_e.dateOfBirth != null && _e.dateOfBirth!.isAfter(_e.joiningDate)) {
              showSnack(context, 'Date of birth cannot be after joining date');
              return;
            }
            _e.name = fullName;
            _e.firstName = first;
            _e.lastName = last;
            _e.middleName = middle;
            _e.preferredName = preferred;
            _e.email = _email.text.trim();
            _e.personalEmail = _personalEmail.text.trim();
            _e.phone = _phone.text.trim();
            _e.alternatePhone = _altPhone.text.trim();
            _e.role = _role.text.trim();
            _e.department = _dept.text.trim();
            _e.workerType = _workerType;
            _e.contractorType = (_workerType == 'contractor' || _workerType == 'subcontractor') ? _contractorType : '';
            _e.managerId = _managerId;
            _e.probationEndDate = _probationEndDate;
            _e.noticeStartDate = _noticeStartDate;
            _e.employeeCode = _employeeCode.text.trim();
            _e.employmentType = _employmentType;
            _e.workLocation = _workLocation.text.trim();
            _e.address = _address.text.trim();
            _e.leavingDate = _leavingDate;
            _e.metaJson = {
              ..._e.metaJson,
              'first_name': first,
              'last_name': last,
              'middle_name': middle,
              'preferred_name': preferred,
              'personal_email': _personalEmail.text.trim(),
              'alternate_phone': _altPhone.text.trim(),
              'worker_type': _workerType,
              'contractor_type': _contractorType,
              'manager_id': _managerId,
              'employee_code': _employeeCode.text.trim(),
              'employment_type': _employmentType,
              'work_location': _workLocation.text.trim(),
              'address': _address.text.trim(),
              'emergency_contact_name': _emergencyName.text.trim(),
              'emergency_contact_phone': _emergencyPhone.text.trim(),
              'emergency_contact_relation': _emergencyRelation.text.trim(),
              'bank_name': _bankName.text.trim(),
              'account_number': _accountNumber.text.trim(),
              'ifsc_code': _ifscCode.text.trim(),
              'upi_id': _upiId.text.trim(),
            };
            Navigator.pop(context, _e);
          },
          child: Text(isEdit ? 'Save changes' : 'Add employee'),
        ),
      ]),
      body: Column(
                  crossAxisAlignment: CrossAxisAlignment.stretch,
                  children: [
                    _section('Basics'),
                    Labeled(
                      label: 'Worker Type',
                      child: SegmentedButton<String>(
                        segments: const [
                          ButtonSegment<String>(
                            value: 'employee',
                            label: Text('Direct Staff'),
                            icon: Icon(Icons.badge_outlined, size: 16),
                          ),
                          ButtonSegment<String>(
                            value: 'contractor',
                            label: Text('Contractor'),
                            icon: Icon(Icons.handshake_outlined, size: 16),
                          ),
                        ],
                        selected: {(_workerType == 'subcontractor' || _workerType == 'contractor') ? 'contractor' : 'employee'},
                        onSelectionChanged: (Set<String> newSelection) {
                          setState(() {
                            _workerType = newSelection.first;
                          });
                        },
                      ),
                    ),
                    if (_workerType == 'contractor' || _workerType == 'subcontractor') ...[
                      const SizedBox(height: 12),
                      Labeled(
                        label: 'Contractor Classification',
                        child: DropdownButtonFormField<String>(
                          value: _contractorType.isNotEmpty ? _contractorType : 'subcontractor',
                          items: const [
                            DropdownMenuItem(value: 'subcontractor', child: Text('Subcontractor (Trade / Site)')),
                            DropdownMenuItem(value: 'freelancer', child: Text('Freelancer (Direct)')),
                            DropdownMenuItem(value: 'consultant', child: Text('Consultant (Professional)')),
                            DropdownMenuItem(value: 'agency_temp', child: Text('Agency / Temp Staff')),
                          ],
                          onChanged: (v) => setState(() => _contractorType = v ?? 'subcontractor'),
                        ),
                      ),
                    ],
                    const SizedBox(height: 12),
                    Row(children: [
                      Expanded(
                        flex: 2,
                        child: TField(
                          label: 'Worker ID / Code',
                          controller: _employeeCode,
                          hint: (_workerType == 'contractor' || _workerType == 'subcontractor') ? 'e.g. SUB-001' : 'e.g. EMP-101',
                        ),
                      ),
                      const SizedBox(width: 12),
                      Expanded(
                        flex: 3,
                        child: TField(
                          label: 'First name *',
                          controller: _firstName,
                          onChanged: (v) {
                            _name.text = [_firstName.text.trim(), _middleName.text.trim(), _lastName.text.trim()].where((s) => s.isNotEmpty).join(' ');
                          },
                        ),
                      ),
                      const SizedBox(width: 12),
                      Expanded(
                        flex: 3,
                        child: TField(
                          label: 'Last name',
                          controller: _lastName,
                          onChanged: (v) {
                            _name.text = [_firstName.text.trim(), _middleName.text.trim(), _lastName.text.trim()].where((s) => s.isNotEmpty).join(' ');
                          },
                        ),
                      ),
                    ]),
                    const SizedBox(height: 12),
                    Row(children: [
                      Expanded(
                        child: TField(
                          label: 'Middle name (Optional)',
                          controller: _middleName,
                          onChanged: (v) {
                            _name.text = [_firstName.text.trim(), _middleName.text.trim(), _lastName.text.trim()].where((s) => s.isNotEmpty).join(' ');
                          },
                        ),
                      ),
                      const SizedBox(width: 12),
                      Expanded(
                        child: TField(
                          label: 'Preferred name / Alias (Optional)',
                          controller: _preferredName,
                        ),
                      ),
                    ]),
                    const SizedBox(height: 12),
                    Row(children: [
                      Expanded(
                        child: TField(
                          label: 'Work Email',
                          controller: _email,
                          keyboard: TextInputType.emailAddress,
                          onChanged: (v) => _e.email = v,
                        ),
                      ),
                      const SizedBox(width: 12),
                      Expanded(
                        child: TField(
                          label: 'Personal Email (Optional)',
                          controller: _personalEmail,
                          keyboard: TextInputType.emailAddress,
                        ),
                      ),
                    ]),
                    const SizedBox(height: 12),
                    Row(children: [
                      Expanded(
                        child: TField(
                          label: 'Primary Phone',
                          controller: _phone,
                          keyboard: TextInputType.phone,
                          onChanged: (v) => _e.phone = v,
                        ),
                      ),
                      const SizedBox(width: 12),
                      Expanded(
                        child: TField(
                          label: 'Alternate Phone (Optional)',
                          controller: _altPhone,
                          keyboard: TextInputType.phone,
                        ),
                      ),
                    ]),
                    const SizedBox(height: 12),
                    Row(children: [
                      Expanded(child: TField(label: 'Role / position',
                          controller: _role, onChanged: (v) => _e.role = v)),
                      const SizedBox(width: 12),
                      Expanded(child: TField(label: 'Department',
                          controller: _dept, onChanged: (v) => _e.department = v)),
                    ]),
                    const SizedBox(height: 12),
                    TField(
                      label: 'Physical Address',
                      controller: _address,
                      hint: 'Street address, city, state, postal code',
                    ),
                    const SizedBox(height: 20),
                    _section('Employment'),
                    Row(children: [
                      Expanded(
                        child: Labeled(
                          label: 'Employment type',
                          child: DropdownButtonFormField<String>(
                            initialValue: _employmentType,
                            items: const [
                              DropdownMenuItem(value: 'FULL_TIME', child: Text('Full-time')),
                              DropdownMenuItem(value: 'PART_TIME', child: Text('Part-time')),
                              DropdownMenuItem(value: 'CONTRACT', child: Text('Contract')),
                              DropdownMenuItem(value: 'TEMPORARY', child: Text('Temporary / Intern')),
                              DropdownMenuItem(value: 'HOURLY', child: Text('Hourly')),
                            ],
                            onChanged: (v) => setState(() => _employmentType = v ?? 'FULL_TIME'),
                          ),
                        ),
                      ),
                      const SizedBox(width: 12),
                      Expanded(
                        child: TField(
                          label: 'Work location / site',
                          controller: _workLocation,
                          hint: 'e.g. Headquarters, Remote, Site #3',
                        ),
                      ),
                    ]),
                    const SizedBox(height: 12),
                    Row(children: [
                      Expanded(
                        child: Labeled(
                          label: 'Reporting Manager',
                          child: DropdownButtonFormField<int?>(
                            value: _managerId,
                            decoration: const InputDecoration(isDense: true),
                            items: [
                              const DropdownMenuItem<int?>(
                                value: null,
                                child: Text('None (Top Level / Direct)'),
                              ),
                              ..._managerCandidates.map((m) => DropdownMenuItem<int?>(
                                    value: m.id,
                                    child: Text(
                                      '${m.displayName}${m.role.isNotEmpty ? ' (${m.role})' : ''}',
                                      overflow: TextOverflow.ellipsis,
                                    ),
                                  )),
                            ],
                            onChanged: _loadingManagers ? null : (v) => setState(() => _managerId = v),
                          ),
                        ),
                      ),
                      const SizedBox(width: 12),
                      Expanded(
                        child: Labeled(
                          label: 'Status',
                          child: DropdownButtonFormField<String>(
                            initialValue: _e.status,
                            items: const [
                              DropdownMenuItem(value: 'Active', child: Text('Active')),
                              DropdownMenuItem(value: 'On leave', child: Text('On leave')),
                              DropdownMenuItem(value: 'Notice Period', child: Text('Notice Period')),
                              DropdownMenuItem(value: 'Terminated', child: Text('Terminated')),
                            ],
                            onChanged: (v) => setState(() => _e.status = v ?? 'Active'),
                          ),
                        ),
                      ),
                    ]),
                    const SizedBox(height: 12),
                    Row(children: [
                      Expanded(child: DateField(label: 'Joining date', value: _e.joiningDate,
                          onChanged: (d) => setState(() => _e.joiningDate = d))),
                      const SizedBox(width: 12),
                      Expanded(child: _OptionalDateField(label: 'Probation End Date (Optional)', value: _probationEndDate,
                          onChanged: (d) => setState(() => _probationEndDate = d))),
                    ]),
                    const SizedBox(height: 12),
                    Row(children: [
                      Expanded(child: _OptionalDateField(label: 'Notice Start Date (Optional)', value: _noticeStartDate,
                          onChanged: (d) => setState(() => _noticeStartDate = d))),
                      const SizedBox(width: 12),
                      Expanded(child: _OptionalDateField(label: 'Leaving date (Optional)', value: _leavingDate,
                          onChanged: (d) => setState(() => _leavingDate = d))),
                    ]),
                    const SizedBox(height: 12),
                    Row(children: [
                      Expanded(child: TField(label: 'Salary / Base Rate', controller: _salary,
                          readOnly: _e.piiHidden,
                          hint: _e.piiHidden ? 'Hidden' : null,
                          keyboard: TextInputType.number,
                          onChanged: (v) => _e.salary = double.tryParse(v) ?? 0)),
                    ]),
                    const SizedBox(height: 20),
                    _section('Identity & documents'),
                    if (_e.piiHidden) ...[
                      Text(
                        _e.piiUnavailable
                            ? 'Personal details cannot be read right now, so they are not editable and will not be changed.'
                            : 'Salary, date of birth, national ID and passport number are hidden for your role and will not be changed.',
                        style: TextStyle(fontSize: 12, color: AppTheme.muted),
                      ),
                      const SizedBox(height: 8),
                    ],
                    Row(children: [
                      Expanded(
                        child: IgnorePointer(
                          ignoring: _e.piiHidden,
                          child: Opacity(
                            opacity: _e.piiHidden ? 0.5 : 1,
                            child: _OptionalDateField(
                              label: 'Date of birth',
                              value: _e.piiHidden ? null : _e.dateOfBirth,
                              onChanged: (d) => setState(() => _e.dateOfBirth = d),
                            ),
                          ),
                        ),
                      ),
                      const SizedBox(width: 12),
                      Expanded(
                        child: TField(label: 'Nationality', controller: _nationality,
                            hint: 'e.g. Indian, American',
                            onChanged: (v) => _e.nationality = v),
                      ),
                    ]),
                    const SizedBox(height: 12),
                    TField(label: 'National ID / SSN / Aadhaar',
                        controller: _nationalId,
                        readOnly: _e.piiHidden,
                        hint: 'Government-issued ID number',
                        onChanged: (v) => _e.nationalId = v),
                    const SizedBox(height: 12),
                    Row(children: [
                      Expanded(
                        child: TField(label: 'Passport number',
                            controller: _passport,
                            readOnly: _e.piiHidden,
                            onChanged: (v) => _e.passportNumber = v),
                      ),
                      const SizedBox(width: 12),
                      Expanded(
                        child: _OptionalDateField(
                          label: 'Passport expiry',
                          value: _e.passportExpiry,
                          onChanged: (d) => setState(() => _e.passportExpiry = d),
                        ),
                      ),
                    ]),
                    if (_e.passportExpiringSoon) ...[
                      const SizedBox(height: 10),
                      Container(
                        padding: const EdgeInsets.all(10),
                        decoration: BoxDecoration(
                          color: const Color(0xFFFEF2F2),
                          borderRadius: BorderRadius.circular(8),
                          border: Border.all(color: const Color(0xFFFECACA)),
                        ),
                        child: Row(children: const [
                          Icon(Icons.warning_amber_rounded,
                              size: 16, color: Color(0xFFB91C1C)),
                          SizedBox(width: 8),
                          Expanded(
                            child: Text(
                              'Passport expires within 90 days — consider renewing soon.',
                              style: TextStyle(fontSize: 12, color: Color(0xFF991B1B)),
                            ),
                          ),
                        ]),
                      ),
                    ],
                    const SizedBox(height: 20),
                    _section('Emergency Contact'),
                    Row(children: [
                      Expanded(
                        child: TField(
                          label: 'Emergency contact name',
                          controller: _emergencyName,
                          hint: 'e.g. Jane Doe',
                        ),
                      ),
                      const SizedBox(width: 12),
                      Expanded(
                        child: TField(
                          label: 'Relationship',
                          controller: _emergencyRelation,
                          hint: 'e.g. Spouse, Parent, Sibling',
                        ),
                      ),
                    ]),
                    const SizedBox(height: 12),
                    TField(
                      label: 'Emergency contact phone',
                      controller: _emergencyPhone,
                      keyboard: TextInputType.phone,
                      hint: 'e.g. +91 98765 43210',
                    ),
                    const SizedBox(height: 20),
                    _section('Bank & Payout Information'),
                    Row(children: [
                      Expanded(
                        child: TField(
                          label: 'Bank name',
                          controller: _bankName,
                          hint: 'e.g. HDFC Bank, Chase',
                        ),
                      ),
                      const SizedBox(width: 12),
                      Expanded(
                        child: TField(
                          label: 'Account number / IBAN',
                          controller: _accountNumber,
                          hint: 'Account #',
                        ),
                      ),
                    ]),
                    const SizedBox(height: 12),
                    Row(children: [
                      Expanded(
                        child: TField(
                          label: 'IFSC / Routing / SWIFT code',
                          controller: _ifscCode,
                          hint: 'e.g. HDFC0001234',
                        ),
                      ),
                      const SizedBox(width: 12),
                      Expanded(
                        child: TField(
                          label: 'UPI ID (Optional)',
                          controller: _upiId,
                          hint: 'e.g. name@okhdfc',
                        ),
                      ),
                    ]),
                    const SizedBox(height: 20),
                    _section('Attachments'),
                    if (_e.id == null)
                      Container(
                        padding: const EdgeInsets.all(14),
                        decoration: BoxDecoration(
                          color: AppTheme.subtle,
                          borderRadius: BorderRadius.circular(8),
                        ),
                        child: Row(children: [
                          Icon(Icons.info_outline,
                              size: 16, color: AppTheme.muted),
                          const SizedBox(width: 10),
                          Expanded(
                            child: Text(
                              'Save this employee first, then re-open to attach documents '
                              '(passport scans, ID cards, signed offer letters, etc.).',
                              style: Theme.of(context).textTheme.bodySmall,
                            ),
                          ),
                        ]),
                      )
                    else
                      _AttachmentsList(ownerType: 'employee', ownerId: _e.id!),
                  ],
      ),
    );
  }

  Widget _section(String title) => Padding(
        padding: const EdgeInsets.only(bottom: 12),
        child: Text(title.toUpperCase(),
            style: TextStyle(
                fontSize: 11,
                fontWeight: FontWeight.w700,
                letterSpacing: 0.8,
                color: AppTheme.muted)),
      );
}
