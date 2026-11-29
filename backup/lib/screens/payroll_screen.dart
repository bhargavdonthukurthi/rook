import 'package:flutter/material.dart';
import 'package:intl/intl.dart';
import 'package:lucide_icons_flutter/lucide_icons.dart';

import '../models/models.dart';
import '../services/database.dart';
import '../services/formatters.dart';
import '../services/session.dart';
import '../theme/app_theme.dart';
import '../utils/money.dart';
import '../widgets/common.dart';

/// Main screen for managing organization Payroll Runs and Payslips.
class PayrollScreen extends StatefulWidget {
  const PayrollScreen({super.key});

  @override
  State<PayrollScreen> createState() => _PayrollScreenState();
}

class _PayrollScreenState extends State<PayrollScreen> {
  bool _loading = true;
  String? _errorMessage;
  List<PayrollRun> _runs = [];
  String _selectedStatus = 'ALL';
  String _search = '';

  String get _currency => Session.currency;

  @override
  void initState() {
    super.initState();
    _loadRuns();
  }

  Future<void> _loadRuns() async {
    setState(() {
      _loading = true;
      _errorMessage = null;
    });

    try {
      final runs = await Database.listPayrollRuns(
        status: _selectedStatus == 'ALL' ? null : _selectedStatus,
      );
      if (mounted) {
        setState(() {
          _runs = runs;
          _loading = false;
        });
      }
    } catch (e) {
      if (mounted) {
        setState(() {
          _errorMessage = e.toString();
          _loading = false;
        });
      }
    }
  }

  Future<void> _createRun() async {
    final created = await showDialog<bool>(
      context: context,
      barrierDismissible: false,
      builder: (ctx) => const PayrollRunFormDialog(),
    );
    if (created == true) {
      _loadRuns();
    }
  }

  Future<void> _openRunDetail(PayrollRun run) async {
    final changed = await showDialog<bool>(
      context: context,
      barrierDismissible: false,
      builder: (ctx) => PayrollRunDetailDialog(run: run),
    );
    if (changed == true) {
      _loadRuns();
    }
  }

  @override
  Widget build(BuildContext context) {
    final filteredRuns = _runs.where((r) {
      if (_search.isEmpty) return true;
      final q = _search.toLowerCase();
      return r.title.toLowerCase().contains(q) ||
          r.runNumber.toLowerCase().contains(q) ||
          r.status.toLowerCase().contains(q);
    }).toList();

    // Summary calculations
    final totalRunsCount = _runs.length;
    final draftOrCalcCount = _runs.where((r) => r.isDraft || r.isCalculated).length;
    final approvedCount = _runs.where((r) => r.isApproved).length;
    final totalPaidMinor = _runs
        .where((r) => r.isPaid)
        .fold<int>(0, (sum, r) => sum + r.totalNetMinor);

    return ModulePage(
      title: 'Payroll & Payslips',
      subtitle: 'Automated workforce salary calculations, timesheet overtime, advance deductions, and payslip generation.',
      actions: [
          SizedBox(
            width: 240,
            child: TextField(
              decoration: InputDecoration(
                hintText: 'Search payroll runs…',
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
              onChanged: (v) => setState(() => _search = v.trim()),
            ),
          ),
          const SizedBox(width: 8),
          IconButton.outlined(
            tooltip: 'Refresh',
            icon: const Icon(Icons.refresh_rounded, size: 18),
            onPressed: _loadRuns,
          ),
          const SizedBox(width: 8),
          ElevatedButton.icon(
            onPressed: _createRun,
            icon: const Icon(Icons.add_rounded, size: 18),
            label: const Text('New Payroll Run'),
          ),
        ],
        body: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            // KPI Summary Cards
            LayoutBuilder(
              builder: (context, constraints) {
                final isWide = constraints.maxWidth > 800;
                final cards = [
                  _kpiCard('Total Payroll Runs', '$totalRunsCount', LucideIcons.calendarClock, AppTheme.accent),
                  _kpiCard('Pending Review', '$draftOrCalcCount', LucideIcons.fileText, Colors.amber),
                  _kpiCard('Approved for Payout', '$approvedCount', LucideIcons.checkCircle2, Colors.blue),
                  _kpiCard(
                    'Disbursed Net Pay',
                    Formatters.currency(fromMinor(totalPaidMinor, exponentForCurrency(_currency)), currency: _currency),
                    LucideIcons.banknote,
                    AppTheme.green,
                  ),
                ];

                if (isWide) {
                  return Row(
                    children: [
                      for (int i = 0; i < cards.length; i++) ...[
                        if (i > 0) const SizedBox(width: 14),
                        Expanded(child: cards[i]),
                      ],
                    ],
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
            const SizedBox(height: 20),

            // Filter Chips Bar
            SectionCard(
              padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 12),
              child: SingleChildScrollView(
                scrollDirection: Axis.horizontal,
                child: Row(
                  children: [
                    Text('Status Filter:', style: TextStyle(fontSize: 12, fontWeight: FontWeight.w600, color: AppTheme.muted)),
                    const SizedBox(width: 12),
                    for (final status in ['ALL', 'DRAFT', 'CALCULATED', 'APPROVED', 'PAID', 'CANCELLED']) ...[
                      ChoiceChip(
                        label: Text(
                          status == 'ALL' ? 'All Runs' : status[0] + status.substring(1).toLowerCase(),
                          style: TextStyle(
                            fontSize: 12,
                            fontWeight: _selectedStatus == status ? FontWeight.w600 : FontWeight.w500,
                            color: _selectedStatus == status ? AppTheme.accent : AppTheme.text,
                          ),
                        ),
                        selected: _selectedStatus == status,
                        onSelected: (selected) {
                          if (selected) {
                            setState(() => _selectedStatus = status);
                            _loadRuns();
                          }
                        },
                        selectedColor: AppTheme.accent.withOpacity(0.12),
                        backgroundColor: AppTheme.surface,
                        side: BorderSide(
                          color: _selectedStatus == status ? AppTheme.accent : AppTheme.border,
                        ),
                      ),
                      const SizedBox(width: 8),
                    ],
                  ],
                ),
              ),
            ),
            const SizedBox(height: 16),

            // Content List
            if (_loading)
              const Padding(
                padding: EdgeInsets.all(60),
                child: Center(child: CircularProgressIndicator()),
              )
            else if (_errorMessage != null)
              SectionCard(
                child: Center(
                  child: Padding(
                    padding: const EdgeInsets.all(24),
                    child: Column(
                      children: [
                        const Icon(Icons.error_outline_rounded, color: Colors.red, size: 36),
                        const SizedBox(height: 8),
                        Text(_errorMessage!, style: const TextStyle(color: Colors.red)),
                        const SizedBox(height: 12),
                        OutlinedButton(onPressed: _loadRuns, child: const Text('Retry')),
                      ],
                    ),
                  ),
                ),
              )
            else if (filteredRuns.isEmpty)
              SectionCard(
                padding: const EdgeInsets.all(48),
                child: Center(
                  child: Column(
                    mainAxisSize: MainAxisSize.min,
                    children: [
                      Container(
                        padding: const EdgeInsets.all(16),
                        decoration: BoxDecoration(
                          color: AppTheme.accent.withOpacity(0.08),
                          shape: BoxShape.circle,
                        ),
                        child: Icon(LucideIcons.banknote, size: 36, color: AppTheme.accent),
                      ),
                      const SizedBox(height: 16),
                      Text(
                        'No Payroll Runs Found',
                        style: TextStyle(fontSize: 16, fontWeight: FontWeight.w700, color: AppTheme.text),
                      ),
                      const SizedBox(height: 6),
                      Text(
                        _selectedStatus == 'ALL'
                            ? 'Create your first payroll run to calculate employee salaries and generate payslips.'
                            : 'No payroll runs with status "$_selectedStatus".',
                        textAlign: TextAlign.center,
                        style: TextStyle(fontSize: 13, color: AppTheme.muted),
                      ),
                      if (_selectedStatus == 'ALL') ...[
                        const SizedBox(height: 20),
                        ElevatedButton.icon(
                          onPressed: _createRun,
                          icon: const Icon(Icons.add_rounded, size: 18),
                          label: const Text('Create First Payroll Run'),
                        ),
                      ],
                    ],
                  ),
                ),
              )
            else
              SectionCard(
                padding: EdgeInsets.zero,
                child: ListView.separated(
                  shrinkWrap: true,
                  physics: const NeverScrollableScrollPhysics(),
                  itemCount: filteredRuns.length,
                  separatorBuilder: (_, __) => const Divider(height: 1),
                  itemBuilder: (context, index) {
                    final run = filteredRuns[index];
                    return _buildRunRow(run);
                  },
                ),
              ),
          ],
        ),
      );
  }

  Widget _kpiCard(String label, String value, IconData icon, Color color) {
    return Container(
      padding: const EdgeInsets.all(16),
      decoration: BoxDecoration(
        color: AppTheme.surface,
        borderRadius: BorderRadius.circular(12),
        border: Border.all(color: AppTheme.border),
      ),
      child: Row(
        children: [
          Container(
            padding: const EdgeInsets.all(10),
            decoration: BoxDecoration(
              color: color.withOpacity(0.1),
              borderRadius: BorderRadius.circular(8),
            ),
            child: Icon(icon, size: 20, color: color),
          ),
          const SizedBox(width: 14),
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              mainAxisSize: MainAxisSize.min,
              children: [
                Text(label, style: TextStyle(fontSize: 12, fontWeight: FontWeight.w500, color: AppTheme.muted)),
                const SizedBox(height: 4),
                Text(value, style: TextStyle(fontSize: 18, fontWeight: FontWeight.w700, color: AppTheme.text)),
              ],
            ),
          ),
        ],
      ),
    );
  }

  Widget _buildRunRow(PayrollRun run) {
    final cur = run.currency.isNotEmpty ? run.currency : _currency;
    return InkWell(
      onTap: () => _openRunDetail(run),
      hoverColor: AppTheme.accent.withOpacity(0.03),
      child: Padding(
        padding: const EdgeInsets.symmetric(horizontal: 20, vertical: 16),
        child: Row(
          children: [
            // Left Run Identity
            Container(
              padding: const EdgeInsets.all(10),
              decoration: BoxDecoration(
                color: _statusColor(run.status).withOpacity(0.08),
                borderRadius: BorderRadius.circular(8),
              ),
              child: Icon(LucideIcons.calendarDays, size: 20, color: _statusColor(run.status)),
            ),
            const SizedBox(width: 14),
            Expanded(
              flex: 3,
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Row(
                    children: [
                      Text(
                        run.title,
                        style: TextStyle(fontSize: 14.5, fontWeight: FontWeight.w700, color: AppTheme.text),
                      ),
                      const SizedBox(width: 8),
                      _statusBadge(run.status),
                    ],
                  ),
                  const SizedBox(height: 4),
                  Text(
                    '${run.runNumber}  •  Period: ${run.periodStart} to ${run.periodEnd}  •  Pay Date: ${run.payDate}',
                    style: TextStyle(fontSize: 12, color: AppTheme.muted),
                  ),
                ],
              ),
            ),

            // Center: Employees count
            Container(
              padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 4),
              decoration: BoxDecoration(
                color: AppTheme.bg,
                borderRadius: BorderRadius.circular(6),
                border: Border.all(color: AppTheme.border),
              ),
              child: Row(
                mainAxisSize: MainAxisSize.min,
                children: [
                  Icon(LucideIcons.users, size: 14, color: AppTheme.muted),
                  const SizedBox(width: 6),
                  Text(
                    '${run.employeesCount} Workers',
                    style: TextStyle(fontSize: 12, fontWeight: FontWeight.w600, color: AppTheme.text),
                  ),
                ],
              ),
            ),
            const SizedBox(width: 24),

            // Financial Summary
            Expanded(
              flex: 2,
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.end,
                children: [
                  Text(
                    Formatters.currency(run.totalNet(cur), currency: cur),
                    style: TextStyle(fontSize: 15, fontWeight: FontWeight.w700, color: AppTheme.text),
                  ),
                  const SizedBox(height: 2),
                  Text(
                    'Gross: ${Formatters.currency(run.totalGross(cur), currency: cur)}  |  Ded: ${Formatters.currency(run.totalDeductions(cur), currency: cur)}',
                    style: TextStyle(fontSize: 11, color: AppTheme.muted),
                  ),
                ],
              ),
            ),
            const SizedBox(width: 16),

            // Chevron
            Icon(Icons.chevron_right_rounded, size: 20, color: AppTheme.muted),
          ],
        ),
      ),
    );
  }

  Color _statusColor(String status) {
    switch (status.toUpperCase()) {
      case 'DRAFT':
        return Colors.blueGrey;
      case 'CALCULATED':
        return Colors.indigo;
      case 'APPROVED':
        return Colors.orange;
      case 'PAID':
        return AppTheme.green;
      case 'CANCELLED':
        return Colors.red;
      default:
        return Colors.grey;
    }
  }

  Widget _statusBadge(String status) {
    final color = _statusColor(status);
    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 2),
      decoration: BoxDecoration(
        color: color.withOpacity(0.12),
        borderRadius: BorderRadius.circular(6),
        border: Border.all(color: color.withOpacity(0.3)),
      ),
      child: Text(
        status.toUpperCase(),
        style: TextStyle(fontSize: 10.5, fontWeight: FontWeight.w700, color: color, letterSpacing: 0.3),
      ),
    );
  }
}

/// Detailed view of a Payroll Run with payslips list and action controls.
class PayrollRunDetailDialog extends StatefulWidget {
  final PayrollRun run;

  const PayrollRunDetailDialog({super.key, required this.run});

  @override
  State<PayrollRunDetailDialog> createState() => _PayrollRunDetailDialogState();
}

class _PayrollRunDetailDialogState extends State<PayrollRunDetailDialog> {
  late PayrollRun _run;
  bool _loading = true;
  bool _actionInProgress = false;
  String? _errorMessage;
  List<Payslip> _payslips = [];
  String _search = '';
  bool _dataModified = false;

  String get _currency => _run.currency.isNotEmpty ? _run.currency : Session.currency;

  @override
  void initState() {
    super.initState();
    _run = widget.run;
    _loadPayslips();
  }

  Future<void> _loadPayslips() async {
    if (_run.id == null) return;
    setState(() {
      _loading = true;
      _errorMessage = null;
    });

    try {
      final updatedRun = await Database.getPayrollRun(_run.id!);
      final slips = await Database.listPayslips(runId: _run.id!);
      if (mounted) {
        setState(() {
          _run = updatedRun;
          _payslips = slips;
          _loading = false;
        });
      }
    } catch (e) {
      if (mounted) {
        setState(() {
          _errorMessage = e.toString();
          _loading = false;
        });
      }
    }
  }

  Future<void> _calculateRun() async {
    if (_run.id == null) return;
    setState(() => _actionInProgress = true);
    try {
      final updated = await Database.calculatePayrollRun(_run.id!);
      _dataModified = true;
      if (mounted) {
        setState(() {
          _run = updated;
          _actionInProgress = false;
        });
        _loadPayslips();
        ScaffoldMessenger.of(context).showSnackBar(
          const SnackBar(content: Text('Payroll calculated successfully! Payslips generated.')),
        );
      }
    } catch (e) {
      if (mounted) {
        setState(() => _actionInProgress = false);
        ScaffoldMessenger.of(context).showSnackBar(
          SnackBar(content: Text('Calculation failed: $e'), backgroundColor: Colors.red),
        );
      }
    }
  }

  Future<void> _approveRun() async {
    if (_run.id == null) return;
    final confirm = await showDialog<bool>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: const Text('Approve Payroll Run?'),
        content: Text(
          'Approving this payroll run locks the calculated earnings, deductions, and payslips. You can then proceed to disburse payments.',
        ),
        actions: [
          TextButton(onPressed: () => Navigator.pop(ctx, false), child: const Text('Cancel')),
          ElevatedButton(onPressed: () => Navigator.pop(ctx, true), child: const Text('Approve Run')),
        ],
      ),
    );
    if (confirm != true) return;

    setState(() => _actionInProgress = true);
    try {
      final updated = await Database.approvePayrollRun(_run.id!);
      _dataModified = true;
      if (mounted) {
        setState(() {
          _run = updated;
          _actionInProgress = false;
        });
        _loadPayslips();
        ScaffoldMessenger.of(context).showSnackBar(
          const SnackBar(content: Text('Payroll approved and locked for disbursement.')),
        );
      }
    } catch (e) {
      if (mounted) {
        setState(() => _actionInProgress = false);
        ScaffoldMessenger.of(context).showSnackBar(
          SnackBar(content: Text('Approval failed: $e'), backgroundColor: Colors.red),
        );
      }
    }
  }

  Future<void> _disbursePay() async {
    if (_run.id == null) return;
    final paid = await showDialog<bool>(
      context: context,
      builder: (ctx) => PayrollPayDialog(run: _run),
    );
    if (paid == true) {
      _dataModified = true;
      _loadPayslips();
    }
  }

  Future<void> _cancelRun() async {
    if (_run.id == null) return;
    final confirm = await showDialog<bool>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: const Text('Cancel Payroll Run?'),
        content: const Text('Are you sure you want to cancel this payroll run? This will cancel all associated payslips.'),
        actions: [
          TextButton(onPressed: () => Navigator.pop(ctx, false), child: const Text('Back')),
          ElevatedButton(
            style: ElevatedButton.styleFrom(backgroundColor: Colors.red, foregroundColor: Colors.white),
            onPressed: () => Navigator.pop(ctx, true),
            child: const Text('Cancel Run'),
          ),
        ],
      ),
    );
    if (confirm != true) return;

    setState(() => _actionInProgress = true);
    try {
      final updated = await Database.cancelPayrollRun(_run.id!);
      _dataModified = true;
      if (mounted) {
        setState(() {
          _run = updated;
          _actionInProgress = false;
        });
        _loadPayslips();
      }
    } catch (e) {
      if (mounted) {
        setState(() => _actionInProgress = false);
        ScaffoldMessenger.of(context).showSnackBar(
          SnackBar(content: Text('Cancellation failed: $e'), backgroundColor: Colors.red),
        );
      }
    }
  }

  Future<void> _deleteRun() async {
    if (_run.id == null) return;
    final confirm = await showDialog<bool>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: const Text('Delete Payroll Run?'),
        content: const Text('Are you sure you want to permanently delete this payroll run? This action cannot be undone.'),
        actions: [
          TextButton(onPressed: () => Navigator.pop(ctx, false), child: const Text('Back')),
          ElevatedButton(
            style: ElevatedButton.styleFrom(backgroundColor: Colors.red, foregroundColor: Colors.white),
            onPressed: () => Navigator.pop(ctx, true),
            child: const Text('Delete Permanently'),
          ),
        ],
      ),
    );
    if (confirm != true) return;

    setState(() => _actionInProgress = true);
    try {
      await Database.deletePayrollRun(_run.id!);
      if (mounted) {
        Navigator.pop(context, true);
      }
    } catch (e) {
      if (mounted) {
        setState(() => _actionInProgress = false);
        ScaffoldMessenger.of(context).showSnackBar(
          SnackBar(content: Text('Delete failed: $e'), backgroundColor: Colors.red),
        );
      }
    }
  }

  Future<void> _viewPayslip(Payslip payslip) async {
    final updated = await showDialog<bool>(
      context: context,
      builder: (ctx) => PayslipDetailDialog(payslip: payslip, run: _run),
    );
    if (updated == true) {
      _loadPayslips();
    }
  }

  @override
  Widget build(BuildContext context) {
    final cur = _currency;
    final filteredSlips = _payslips.where((p) {
      if (_search.isEmpty) return true;
      final q = _search.toLowerCase();
      return p.employeeName.toLowerCase().contains(q) ||
          p.employeeCode.toLowerCase().contains(q) ||
          p.department.toLowerCase().contains(q) ||
          p.payslipNumber.toLowerCase().contains(q);
    }).toList();

    return Dialog(
      shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(16)),
      insetPadding: const EdgeInsets.symmetric(horizontal: 24, vertical: 24),
      child: ConstrainedBox(
        constraints: const BoxConstraints(maxWidth: 1100, maxHeight: 850),
        child: Column(
          children: [
            // Modal Header
            Container(
              padding: const EdgeInsets.fromLTRB(24, 20, 24, 16),
              decoration: BoxDecoration(
                border: Border(bottom: BorderSide(color: AppTheme.border)),
              ),
              child: Row(
                children: [
                  Container(
                    padding: const EdgeInsets.all(10),
                    decoration: BoxDecoration(
                      color: AppTheme.accent.withOpacity(0.08),
                      borderRadius: BorderRadius.circular(10),
                    ),
                    child: Icon(LucideIcons.fileSpreadsheet, size: 22, color: AppTheme.accent),
                  ),
                  const SizedBox(width: 14),
                  Expanded(
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        Row(
                          children: [
                            Text(
                              _run.title,
                              style: TextStyle(fontSize: 17, fontWeight: FontWeight.w700, color: AppTheme.text),
                            ),
                            const SizedBox(width: 10),
                            _statusBadge(_run.status),
                          ],
                        ),
                        const SizedBox(height: 4),
                        Text(
                          '${_run.runNumber}  •  Period: ${_run.periodStart} to ${_run.periodEnd}  •  Pay Date: ${_run.payDate}',
                          style: TextStyle(fontSize: 12, color: AppTheme.muted),
                        ),
                      ],
                    ),
                  ),
                  IconButton(
                    icon: const Icon(Icons.close_rounded),
                    onPressed: () => Navigator.pop(context, _dataModified),
                  ),
                ],
              ),
            ),

            // Action Command Toolbar
            Container(
              padding: const EdgeInsets.symmetric(horizontal: 24, vertical: 10),
              color: AppTheme.bg,
              child: Row(
                children: [
                  if (_run.canCalculate) ...[
                    ElevatedButton.icon(
                      onPressed: _actionInProgress ? null : _calculateRun,
                      icon: const Icon(LucideIcons.calculator, size: 16),
                      label: Text(_run.isDraft ? 'Calculate Run' : 'Recalculate'),
                    ),
                    const SizedBox(width: 10),
                  ],
                  if (_run.canApprove) ...[
                    ElevatedButton.icon(
                      style: ElevatedButton.styleFrom(backgroundColor: Colors.amber.shade700, foregroundColor: Colors.white),
                      onPressed: _actionInProgress ? null : _approveRun,
                      icon: const Icon(LucideIcons.checkCheck, size: 16),
                      label: const Text('Approve Run'),
                    ),
                    const SizedBox(width: 10),
                  ],
                  if (_run.canPay) ...[
                    ElevatedButton.icon(
                      style: ElevatedButton.styleFrom(backgroundColor: AppTheme.green, foregroundColor: Colors.white),
                      onPressed: _actionInProgress ? null : _disbursePay,
                      icon: const Icon(LucideIcons.banknote, size: 16),
                      label: const Text('Disburse / Pay Run'),
                    ),
                    const SizedBox(width: 10),
                  ],
                  if (_run.canCancel) ...[
                    OutlinedButton.icon(
                      onPressed: _actionInProgress ? null : _cancelRun,
                      icon: const Icon(LucideIcons.ban, size: 16, color: Colors.red),
                      label: const Text('Cancel Run', style: TextStyle(color: Colors.red)),
                    ),
                    const SizedBox(width: 10),
                  ],
                  if (_run.canDelete) ...[
                    OutlinedButton.icon(
                      onPressed: _actionInProgress ? null : _deleteRun,
                      icon: const Icon(Icons.delete_outline_rounded, size: 16, color: Colors.red),
                      label: const Text('Delete Run', style: TextStyle(color: Colors.red)),
                    ),
                    const SizedBox(width: 10),
                  ],
                  const Spacer(),
                  // Search input
                  SizedBox(
                    width: 220,
                    child: TextField(
                      decoration: InputDecoration(
                        hintText: 'Search workers…',
                        prefixIcon: const Icon(Icons.search_rounded, size: 16),
                        isDense: true,
                        contentPadding: const EdgeInsets.symmetric(vertical: 8, horizontal: 10),
                        border: OutlineInputBorder(
                          borderRadius: BorderRadius.circular(8),
                          borderSide: BorderSide(color: AppTheme.border),
                        ),
                        enabledBorder: OutlineInputBorder(
                          borderRadius: BorderRadius.circular(8),
                          borderSide: BorderSide(color: AppTheme.border),
                        ),
                      ),
                      onChanged: (v) => setState(() => _search = v.trim()),
                    ),
                  ),
                ],
              ),
            ),
            const Divider(height: 1),

            // Metrics Summary Bar
            Container(
              padding: const EdgeInsets.symmetric(horizontal: 24, vertical: 14),
              decoration: BoxDecoration(
                color: AppTheme.surface,
                border: Border(bottom: BorderSide(color: AppTheme.border)),
              ),
              child: Row(
                mainAxisAlignment: MainAxisAlignment.spaceAround,
                children: [
                  _statItem('Workers', '${_run.employeesCount}'),
                  _dividerVertical(),
                  _statItem('Gross Earnings', Formatters.currency(_run.totalGross(cur), currency: cur)),
                  _dividerVertical(),
                  _statItem('Total Deductions', Formatters.currency(_run.totalDeductions(cur), currency: cur), isNegative: true),
                  _dividerVertical(),
                  _statItem('Reimbursements', Formatters.currency(_run.totalReimbursements(cur), currency: cur)),
                  _dividerVertical(),
                  _statItem('Net Salary Payable', Formatters.currency(_run.totalNet(cur), currency: cur), isHighlighted: true),
                ],
              ),
            ),

            if (_run.exceptions.isNotEmpty || _run.overrides.isNotEmpty)
              _buildExceptionsAndOverridesBanner(),

            // Payslips Table / List
            Expanded(
              child: _loading
                  ? const Center(child: CircularProgressIndicator())
                  : _errorMessage != null
                      ? Center(child: Text(_errorMessage!, style: const TextStyle(color: Colors.red)))
                      : filteredSlips.isEmpty
                          ? Center(
                              child: Column(
                                mainAxisSize: MainAxisSize.min,
                                children: [
                                  Icon(LucideIcons.fileQuestion, size: 36, color: AppTheme.muted),
                                  const SizedBox(height: 12),
                                  Text(
                                    _payslips.isEmpty
                                        ? 'No payslips generated yet.'
                                        : 'No payslips match your search.',
                                    style: TextStyle(fontSize: 15, fontWeight: FontWeight.w600, color: AppTheme.text),
                                  ),
                                  const SizedBox(height: 6),
                                  if (_payslips.isEmpty && _run.canCalculate)
                                    Text(
                                      'Click "Calculate Run" above to automatically compute salaries, overtime hours, and deductions.',
                                      style: TextStyle(fontSize: 12.5, color: AppTheme.muted),
                                    ),
                                ],
                              ),
                            )
                          : ListView.separated(
                              padding: const EdgeInsets.symmetric(horizontal: 24, vertical: 12),
                              itemCount: filteredSlips.length,
                              separatorBuilder: (_, __) => const Divider(height: 1),
                              itemBuilder: (context, index) {
                                final slip = filteredSlips[index];
                                return InkWell(
                                  onTap: () => _viewPayslip(slip),
                                  hoverColor: AppTheme.accent.withOpacity(0.04),
                                  child: Padding(
                                    padding: const EdgeInsets.symmetric(vertical: 12),
                                    child: Row(
                                      children: [
                                        // Worker Avatar / Code
                                        CircleAvatar(
                                          radius: 18,
                                          backgroundColor: AppTheme.accent.withOpacity(0.1),
                                          child: Text(
                                            slip.employeeName.isNotEmpty ? slip.employeeName[0].toUpperCase() : 'W',
                                            style: TextStyle(fontSize: 13, fontWeight: FontWeight.w700, color: AppTheme.accent),
                                          ),
                                        ),
                                        const SizedBox(width: 14),

                                        // Worker details
                                        Expanded(
                                          flex: 3,
                                          child: Column(
                                            crossAxisAlignment: CrossAxisAlignment.start,
                                            children: [
                                              Text(
                                                slip.employeeName.isNotEmpty ? slip.employeeName : 'Employee #${slip.employeeId}',
                                                style: TextStyle(fontSize: 14, fontWeight: FontWeight.w600, color: AppTheme.text),
                                              ),
                                              const SizedBox(height: 2),
                                              Text(
                                                '${slip.payslipNumber}  •  ${slip.department.isNotEmpty ? slip.department : 'General'}  •  ${slip.role}',
                                                style: TextStyle(fontSize: 11.5, color: AppTheme.muted),
                                              ),
                                            ],
                                          ),
                                        ),

                                        // Hours (Regular + OT)
                                        Expanded(
                                          flex: 2,
                                          child: Column(
                                            crossAxisAlignment: CrossAxisAlignment.start,
                                            children: [
                                              Text(
                                                'Reg: ${slip.regularHours.toStringAsFixed(1)} hrs',
                                                style: TextStyle(fontSize: 12, fontWeight: FontWeight.w500, color: AppTheme.text),
                                              ),
                                              Text(
                                                'OT: ${slip.overtimeHours.toStringAsFixed(1)} hrs',
                                                style: TextStyle(fontSize: 11, color: slip.overtimeHours > 0 ? Colors.orange.shade800 : AppTheme.muted),
                                              ),
                                            ],
                                          ),
                                        ),

                                        // Gross Pay
                                        Expanded(
                                          flex: 2,
                                          child: Text(
                                            Formatters.currency(slip.grossPay(cur), currency: cur),
                                            style: TextStyle(fontSize: 13.5, fontWeight: FontWeight.w600, color: AppTheme.text),
                                          ),
                                        ),

                                        // Deductions
                                        Expanded(
                                          flex: 2,
                                          child: Text(
                                            '- ${Formatters.currency(slip.totalDeductions(cur), currency: cur)}',
                                            style: const TextStyle(fontSize: 13, fontWeight: FontWeight.w500, color: Colors.red),
                                          ),
                                        ),

                                        // Reimbursements
                                        Expanded(
                                          flex: 2,
                                          child: Text(
                                            '+ ${Formatters.currency(slip.reimbursements(cur), currency: cur)}',
                                            style: TextStyle(fontSize: 13, fontWeight: FontWeight.w500, color: AppTheme.green),
                                          ),
                                        ),

                                        // Net Pay
                                        Expanded(
                                          flex: 2,
                                          child: Column(
                                            crossAxisAlignment: CrossAxisAlignment.end,
                                            children: [
                                              Text(
                                                Formatters.currency(slip.netPay(cur), currency: cur),
                                                style: TextStyle(fontSize: 14.5, fontWeight: FontWeight.w700, color: AppTheme.accent),
                                              ),
                                              const SizedBox(height: 2),
                                              Text('Net Pay', style: TextStyle(fontSize: 10, color: AppTheme.muted)),
                                            ],
                                          ),
                                        ),
                                        const SizedBox(width: 14),

                                        // Action button
                                        OutlinedButton(
                                          style: OutlinedButton.styleFrom(
                                            padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 6),
                                            minimumSize: Size.zero,
                                          ),
                                          onPressed: () => _viewPayslip(slip),
                                          child: const Text('View Slip', style: TextStyle(fontSize: 11.5)),
                                        ),
                                      ],
                                    ),
                                  ),
                                );
                              },
                            ),
            ),
          ],
        ),
      ),
    );
  }

  Widget _statItem(String label, String value, {bool isNegative = false, bool isHighlighted = false}) {
    Color valColor = AppTheme.text;
    if (isNegative) valColor = Colors.red;
    if (isHighlighted) valColor = AppTheme.accent;

    return Column(
      mainAxisSize: MainAxisSize.min,
      children: [
        Text(label, style: TextStyle(fontSize: 11, fontWeight: FontWeight.w500, color: AppTheme.muted)),
        const SizedBox(height: 4),
        Text(
          value,
          style: TextStyle(
            fontSize: isHighlighted ? 16 : 14.5,
            fontWeight: FontWeight.w700,
            color: valColor,
          ),
        ),
      ],
    );
  }

  Widget _dividerVertical() {
    return Container(
      height: 28,
      width: 1,
      color: AppTheme.border,
    );
  }

  Widget _statusBadge(String status) {
    Color color = Colors.grey;
    switch (status.toUpperCase()) {
      case 'DRAFT':
        color = Colors.blueGrey;
        break;
      case 'CALCULATED':
        color = Colors.indigo;
        break;
      case 'APPROVED':
        color = Colors.orange;
        break;
      case 'PAID':
        color = AppTheme.green;
        break;
      case 'CANCELLED':
        color = Colors.red;
        break;
    }

    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 2),
      decoration: BoxDecoration(
        color: color.withOpacity(0.12),
        borderRadius: BorderRadius.circular(6),
        border: Border.all(color: color.withOpacity(0.3)),
      ),
      child: Text(
        status.toUpperCase(),
        style: TextStyle(fontSize: 10.5, fontWeight: FontWeight.w700, color: color, letterSpacing: 0.3),
      ),
    );
  }

  Widget _buildExceptionsAndOverridesBanner() {
    final unapprovedExceptions = _run.exceptions.where((e) => e['code'] == 'UNAPPROVED_HOURS').toList();
    final hasUnapprovedToOverride = unapprovedExceptions.isNotEmpty && _run.canCalculate;

    return Container(
      margin: const EdgeInsets.symmetric(horizontal: 24, vertical: 10),
      decoration: BoxDecoration(
        color: _run.exceptions.isNotEmpty ? const Color(0xFFFFFBEB) : const Color(0xFFF0FDF4),
        borderRadius: BorderRadius.circular(10),
        border: Border.all(
          color: _run.exceptions.isNotEmpty ? const Color(0xFFFDE68A) : const Color(0xFFBBF7D0),
        ),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          // Banner header
          Padding(
            padding: const EdgeInsets.fromLTRB(16, 12, 16, 8),
            child: Row(
              children: [
                Icon(
                  _run.exceptions.isNotEmpty ? LucideIcons.alertTriangle : LucideIcons.shieldCheck,
                  size: 18,
                  color: _run.exceptions.isNotEmpty ? const Color(0xFFD97706) : const Color(0xFF16A34A),
                ),
                const SizedBox(width: 10),
                Expanded(
                  child: Text(
                    _run.exceptions.isNotEmpty
                        ? 'Payroll Exceptions Detected (${_run.exceptions.length})'
                        : 'Payroll Admin Overrides Active (${_run.overrides.length})',
                    style: TextStyle(
                      fontSize: 13,
                      fontWeight: FontWeight.w700,
                      color: _run.exceptions.isNotEmpty ? const Color(0xFF92400E) : const Color(0xFF166534),
                    ),
                  ),
                ),
                if (hasUnapprovedToOverride)
                  ElevatedButton.icon(
                    style: ElevatedButton.styleFrom(
                      backgroundColor: const Color(0xFFD97706),
                      foregroundColor: Colors.white,
                      padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 8),
                      textStyle: const TextStyle(fontSize: 12, fontWeight: FontWeight.w600),
                    ),
                    onPressed: _openAdminOverrideDialog,
                    icon: const Icon(LucideIcons.shieldAlert, size: 14),
                    label: const Text('Admin Override & Include'),
                  ),
              ],
            ),
          ),
          const Divider(height: 1),
          // Exception details list
          if (_run.exceptions.isNotEmpty)
            Padding(
              padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 8),
              child: Column(
                children: [
                  for (final ex in _run.exceptions) ...[
                    Padding(
                      padding: const EdgeInsets.symmetric(vertical: 4),
                      child: Row(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [
                          Container(
                            padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 2),
                            decoration: BoxDecoration(
                              color: ex['code'] == 'UNAPPROVED_HOURS'
                                  ? const Color(0xFFFEF3C7)
                                  : const Color(0xFFF3F4F6),
                              borderRadius: BorderRadius.circular(4),
                            ),
                            child: Text(
                              ex['code']?.toString() ?? 'EXCEPTION',
                              style: TextStyle(
                                fontSize: 10,
                                fontWeight: FontWeight.bold,
                                color: ex['code'] == 'UNAPPROVED_HOURS'
                                    ? const Color(0xFFB45309)
                                    : const Color(0xFF4B5563),
                              ),
                            ),
                          ),
                          const SizedBox(width: 8),
                          Expanded(
                            child: Text(
                              ex['message']?.toString() ?? '',
                              style: const TextStyle(fontSize: 12, color: Color(0xFF451A03), fontWeight: FontWeight.w500),
                            ),
                          ),
                        ],
                      ),
                    ),
                  ],
                ],
              ),
            ),
          // Overrides list
          if (_run.overrides.isNotEmpty)
            Container(
              padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 8),
              color: const Color(0xFFF0FDF4),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  for (final ov in _run.overrides) ...[
                    Row(
                      children: [
                        const Icon(LucideIcons.shieldCheck, size: 14, color: Color(0xFF16A34A)),
                        const SizedBox(width: 6),
                        Expanded(
                          child: Text(
                            'Override applied by ${ov['user_email'] ?? 'Admin'}: "${ov['reason']}" (${(ov['affected_entries'] as List? ?? []).length} unapproved entries included)',
                            style: const TextStyle(fontSize: 11.5, color: Color(0xFF166534), fontWeight: FontWeight.w600),
                          ),
                        ),
                      ],
                    ),
                  ],
                ],
              ),
            ),
        ],
      ),
    );
  }

  Future<void> _openAdminOverrideDialog() async {
    final unapprovedExceptions = _run.exceptions.where((e) => e['code'] == 'UNAPPROVED_HOURS').toList();
    final allEntryIds = <int>[];
    for (final ex in unapprovedExceptions) {
      final ids = (ex['entry_ids'] as List?)?.map((id) => (id as num).toInt()).toList() ?? [];
      allEntryIds.addAll(ids);
    }
    if (allEntryIds.isEmpty) {
      ScaffoldMessenger.of(context).showSnackBar(
        const SnackBar(content: Text('No specific entry IDs found to override.')),
      );
      return;
    }

    final result = await showDialog<Map<String, dynamic>>(
      context: context,
      barrierDismissible: false,
      builder: (ctx) => _PayrollAdminOverrideDialog(
        run: _run,
        unapprovedExceptions: unapprovedExceptions,
        initialEntryIds: allEntryIds,
      ),
    );

    if (result != null) {
      final entryIds = (result['entry_ids'] as List<int>);
      final reason = result['reason'] as String;

      setState(() => _actionInProgress = true);
      try {
        final updated = await Database.calculatePayrollRun(
          _run.id!,
          overrideEntryIds: entryIds,
          overrideReason: reason,
        );
        _dataModified = true;
        if (mounted) {
          setState(() {
            _run = updated;
            _actionInProgress = false;
          });
          _loadPayslips();
          ScaffoldMessenger.of(context).showSnackBar(
            const SnackBar(content: Text('Payroll recalculated with Admin Overrides applied.')),
          );
        }
      } catch (e) {
        if (mounted) {
          setState(() => _actionInProgress = false);
          ScaffoldMessenger.of(context).showSnackBar(
            SnackBar(content: Text('Override calculation failed: $e'), backgroundColor: Colors.red),
          );
        }
      }
    }
  }
}

class _PayrollAdminOverrideDialog extends StatefulWidget {
  final PayrollRun run;
  final List<Map<String, dynamic>> unapprovedExceptions;
  final List<int> initialEntryIds;

  const _PayrollAdminOverrideDialog({
    required this.run,
    required this.unapprovedExceptions,
    required this.initialEntryIds,
  });

  @override
  State<_PayrollAdminOverrideDialog> createState() => _PayrollAdminOverrideDialogState();
}

class _PayrollAdminOverrideDialogState extends State<_PayrollAdminOverrideDialog> {
  late final Set<int> _selectedIds = Set.from(widget.initialEntryIds);
  final _reasonController = TextEditingController();

  @override
  void dispose() {
    _reasonController.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    return AlertDialog(
      shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(16)),
      title: Row(
        children: [
          Container(
            padding: const EdgeInsets.all(8),
            decoration: BoxDecoration(
              color: const Color(0xFFFEF3C7),
              borderRadius: BorderRadius.circular(8),
            ),
            child: const Icon(LucideIcons.shieldAlert, size: 20, color: Color(0xFFD97706)),
          ),
          const SizedBox(width: 12),
          const Text('Payroll Admin Override & Include', style: TextStyle(fontSize: 16, fontWeight: FontWeight.w700)),
        ],
      ),
      content: SizedBox(
        width: 520,
        child: SingleChildScrollView(
          child: Column(
            mainAxisSize: MainAxisSize.min,
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              Text(
                'By default, only approved timesheets feed payable-time calculations. As an authorized Payroll Admin, you may explicitly override and include unapproved timesheets for this payroll run.',
                style: TextStyle(fontSize: 12.5, color: AppTheme.muted, height: 1.4),
              ),
              const SizedBox(height: 16),
              Text(
                'AFFECTED WORKERS & ENTRIES',
                style: TextStyle(fontSize: 11, fontWeight: FontWeight.w700, color: AppTheme.muted, letterSpacing: 0.8),
              ),
              const SizedBox(height: 8),
              Container(
                decoration: BoxDecoration(
                  border: Border.all(color: AppTheme.border),
                  borderRadius: BorderRadius.circular(8),
                ),
                child: Column(
                  children: [
                    for (final ex in widget.unapprovedExceptions) ...[
                      Padding(
                        padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 8),
                        child: Row(
                          children: [
                            Icon(LucideIcons.user, size: 16, color: AppTheme.accent),
                            const SizedBox(width: 8),
                            Expanded(
                              child: Text(
                                '${ex['employee_name'] ?? 'Worker'}: ${ex['unapproved_hours']} unapproved hours',
                                style: const TextStyle(fontSize: 12.5, fontWeight: FontWeight.w600),
                              ),
                            ),
                            Text(
                              '${(ex['entry_ids'] as List? ?? []).length} entries',
                              style: TextStyle(fontSize: 11, color: AppTheme.muted),
                            ),
                          ],
                        ),
                      ),
                      const Divider(height: 1),
                    ],
                  ],
                ),
              ),
              const SizedBox(height: 16),
              Text(
                'OVERRIDE REASON (REQUIRED FOR AUDIT)',
                style: TextStyle(fontSize: 11, fontWeight: FontWeight.w700, color: AppTheme.muted, letterSpacing: 0.8),
              ),
              const SizedBox(height: 8),
              TextField(
                controller: _reasonController,
                maxLines: 3,
                decoration: InputDecoration(
                  hintText: 'e.g. Manager unavailable; site supervisor confirmed hours on site.',
                  border: OutlineInputBorder(borderRadius: BorderRadius.circular(8)),
                  contentPadding: const EdgeInsets.all(12),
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
          style: ElevatedButton.styleFrom(
            backgroundColor: const Color(0xFFD97706),
            foregroundColor: Colors.white,
          ),
          onPressed: () {
            final reason = _reasonController.text.trim();
            if (reason.isEmpty) {
              ScaffoldMessenger.of(context).showSnackBar(
                const SnackBar(content: Text('Please enter an audit reason for the override.')),
              );
              return;
            }
            Navigator.pop(context, {
              'entry_ids': _selectedIds.toList(),
              'reason': reason,
            });
          },
          child: const Text('Apply Override & Recalculate'),
        ),
      ],
    );
  }
}

/// Detailed payslip breakdown modal dialog showing earnings, deductions, and reimbursements.
class PayslipDetailDialog extends StatefulWidget {
  final Payslip payslip;
  final PayrollRun run;

  const PayslipDetailDialog({super.key, required this.payslip, required this.run});

  @override
  State<PayslipDetailDialog> createState() => _PayslipDetailDialogState();
}

class _PayslipDetailDialogState extends State<PayslipDetailDialog> {
  late Payslip _payslip;
  bool _saving = false;
  late TextEditingController _notesController;

  String get _currency => _payslip.currency.isNotEmpty ? _payslip.currency : widget.run.currency;

  @override
  void initState() {
    super.initState();
    _payslip = widget.payslip;
    _notesController = TextEditingController(text: _payslip.notes);
  }

  @override
  void dispose() {
    _notesController.dispose();
    super.dispose();
  }

  Future<void> _saveNotes() async {
    if (_payslip.id == null) return;
    setState(() => _saving = true);
    try {
      final updated = await Database.updatePayslip(_payslip.id!, notes: _notesController.text.trim());
      if (mounted) {
        setState(() {
          _payslip = updated;
          _saving = false;
        });
        ScaffoldMessenger.of(context).showSnackBar(
          const SnackBar(content: Text('Payslip notes updated')),
        );
      }
    } catch (e) {
      if (mounted) {
        setState(() => _saving = false);
        ScaffoldMessenger.of(context).showSnackBar(
          SnackBar(content: Text('Failed to update notes: $e'), backgroundColor: Colors.red),
        );
      }
    }
  }

  @override
  Widget build(BuildContext context) {
    final cur = _currency;
    final earnings = _payslip.lineItems.where((i) => i.category == 'EARNING').toList();
    final deductions = _payslip.lineItems.where((i) => i.category == 'DEDUCTION').toList();
    final reimbursements = _payslip.lineItems.where((i) => i.category == 'REIMBURSEMENT').toList();

    return Dialog(
      shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(16)),
      insetPadding: const EdgeInsets.symmetric(horizontal: 24, vertical: 24),
      child: ConstrainedBox(
        constraints: const BoxConstraints(maxWidth: 800, maxHeight: 820),
        child: Column(
          children: [
            // Payslip Header
            Container(
              padding: const EdgeInsets.fromLTRB(24, 20, 24, 16),
              decoration: BoxDecoration(
                border: Border(bottom: BorderSide(color: AppTheme.border)),
              ),
              child: Row(
                children: [
                  Container(
                    padding: const EdgeInsets.all(10),
                    decoration: BoxDecoration(
                      color: AppTheme.accent.withOpacity(0.1),
                      borderRadius: BorderRadius.circular(8),
                    ),
                    child: Icon(LucideIcons.receipt, size: 22, color: AppTheme.accent),
                  ),
                  const SizedBox(width: 14),
                  Expanded(
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        Row(
                          children: [
                            Text('PAYSLIP', style: TextStyle(fontSize: 12, fontWeight: FontWeight.w700, color: AppTheme.muted, letterSpacing: 1.2)),
                            const SizedBox(width: 8),
                            Text(_payslip.payslipNumber, style: TextStyle(fontSize: 16, fontWeight: FontWeight.w800, color: AppTheme.text)),
                          ],
                        ),
                        const SizedBox(height: 2),
                        Text(
                          '${_payslip.employeeName} (${_payslip.employeeCode.isNotEmpty ? _payslip.employeeCode : 'ID #${_payslip.employeeId}'})  •  ${widget.run.title}',
                          style: TextStyle(fontSize: 12.5, color: AppTheme.muted),
                        ),
                      ],
                    ),
                  ),
                  IconButton(
                    icon: const Icon(Icons.close_rounded),
                    onPressed: () => Navigator.pop(context),
                  ),
                ],
              ),
            ),

            Expanded(
              child: SingleChildScrollView(
                padding: const EdgeInsets.all(24),
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.stretch,
                  children: [
                    // Worker & Period Info Card
                    Container(
                      padding: const EdgeInsets.all(16),
                      decoration: BoxDecoration(
                        color: AppTheme.surface,
                        borderRadius: BorderRadius.circular(12),
                        border: Border.all(color: AppTheme.border),
                      ),
                      child: Column(
                        children: [
                          Row(
                            children: [
                              _infoItem('Employee Name', _payslip.employeeName.isNotEmpty ? _payslip.employeeName : 'Employee #${_payslip.employeeId}'),
                              _infoItem('Department', _payslip.department.isNotEmpty ? _payslip.department : 'General'),
                              _infoItem('Designation / Role', _payslip.role.isNotEmpty ? _payslip.role : 'Worker'),
                            ],
                          ),
                          const Divider(height: 24),
                          Row(
                            children: [
                              _infoItem('Pay Period', '${_payslip.periodStart} to ${_payslip.periodEnd}'),
                              _infoItem('Disbursal Date', _payslip.payDate),
                              _infoItem('Logged Hours', '${_payslip.regularHours.toStringAsFixed(1)} Reg / ${_payslip.overtimeHours.toStringAsFixed(1)} OT'),
                            ],
                          ),
                        ],
                      ),
                    ),
                    const SizedBox(height: 20),

                    // Earnings Breakdown
                    _sectionTitle('EARNINGS & ALLOWANCES', LucideIcons.trendingUp, AppTheme.accent),
                    const SizedBox(height: 8),
                    Container(
                      decoration: BoxDecoration(
                        color: AppTheme.surface,
                        borderRadius: BorderRadius.circular(10),
                        border: Border.all(color: AppTheme.border),
                      ),
                      child: Column(
                        children: [
                          if (earnings.isEmpty)
                            Padding(
                              padding: const EdgeInsets.all(16),
                              child: Text('Basic monthly salary: ${Formatters.currency(_payslip.basicSalary(cur), currency: cur)}', style: TextStyle(color: AppTheme.muted)),
                            )
                          else
                            for (final item in earnings)
                              _lineItemRow(item.name, Formatters.currency(item.amount(cur), currency: cur), item: item),
                          const Divider(height: 1),
                          _totalRow('Total Gross Earnings', Formatters.currency(_payslip.grossPay(cur), currency: cur)),
                        ],
                      ),
                    ),
                    const SizedBox(height: 20),

                    // Deductions Breakdown
                    _sectionTitle('DEDUCTIONS & RECOVERIES', LucideIcons.trendingDown, Colors.red),
                    const SizedBox(height: 8),
                    Container(
                      decoration: BoxDecoration(
                        color: AppTheme.surface,
                        borderRadius: BorderRadius.circular(10),
                        border: Border.all(color: AppTheme.border),
                      ),
                      child: Column(
                        children: [
                          if (deductions.isEmpty)
                            Padding(
                              padding: const EdgeInsets.all(16),
                              child: Text('No deductions recorded for this pay period.', style: TextStyle(color: AppTheme.muted, fontSize: 13)),
                            )
                          else
                            for (final item in deductions)
                              _lineItemRow(item.name, '- ${Formatters.currency(item.amount(cur), currency: cur)}', isNegative: true, item: item),
                          const Divider(height: 1),
                          _totalRow('Total Deductions', '- ${Formatters.currency(_payslip.totalDeductions(cur), currency: cur)}', isNegative: true),
                        ],
                      ),
                    ),
                    const SizedBox(height: 20),

                    // Reimbursements Breakdown
                    if (reimbursements.isNotEmpty) ...[
                      _sectionTitle('APPROVED EXPENSE REIMBURSEMENTS', LucideIcons.receipt, AppTheme.green),
                      const SizedBox(height: 8),
                      Container(
                        decoration: BoxDecoration(
                          color: AppTheme.surface,
                          borderRadius: BorderRadius.circular(10),
                          border: Border.all(color: AppTheme.border),
                        ),
                        child: Column(
                          children: [
                            for (final item in reimbursements)
                              _lineItemRow(item.name, '+ ${Formatters.currency(item.amount(cur), currency: cur)}', isPositive: true, item: item),
                            const Divider(height: 1),
                            _totalRow('Total Reimbursements', '+ ${Formatters.currency(_payslip.reimbursements(cur), currency: cur)}', isPositive: true),
                          ],
                        ),
                      ),
                      const SizedBox(height: 20),
                    ],

                    // Prominent Net Pay Banner
                    Container(
                      padding: const EdgeInsets.all(20),
                      decoration: BoxDecoration(
                        color: AppTheme.accent.withOpacity(0.08),
                        borderRadius: BorderRadius.circular(12),
                        border: Border.all(color: AppTheme.accent.withOpacity(0.3)),
                      ),
                      child: Row(
                        mainAxisAlignment: MainAxisAlignment.spaceBetween,
                        children: [
                          Column(
                            crossAxisAlignment: CrossAxisAlignment.start,
                            children: [
                              Text(
                                'NET SALARY PAYABLE',
                                style: TextStyle(fontSize: 12, fontWeight: FontWeight.w700, color: AppTheme.accent, letterSpacing: 0.8),
                              ),
                              const SizedBox(height: 4),
                              Text(
                                'Gross (${Formatters.currency(_payslip.grossPay(cur), currency: cur)}) - Ded (${Formatters.currency(_payslip.totalDeductions(cur), currency: cur)})${reimbursements.isNotEmpty ? ' + Reim (${Formatters.currency(_payslip.reimbursements(cur), currency: cur)})' : ''}',
                                style: TextStyle(fontSize: 12, color: AppTheme.muted),
                              ),
                            ],
                          ),
                          Text(
                            Formatters.currency(_payslip.netPay(cur), currency: cur),
                            style: TextStyle(fontSize: 22, fontWeight: FontWeight.w800, color: AppTheme.accent),
                          ),
                        ],
                      ),
                    ),
                    const SizedBox(height: 20),

                    // Notes / Remarks Section
                    Text('Remarks & Notes:', style: TextStyle(fontSize: 13, fontWeight: FontWeight.w600, color: AppTheme.text)),
                    const SizedBox(height: 6),
                    TextField(
                      controller: _notesController,
                      maxLines: 2,
                      decoration: InputDecoration(
                        hintText: 'Add remarks for this payslip…',
                        border: OutlineInputBorder(borderRadius: BorderRadius.circular(8)),
                      ),
                    ),
                    if (widget.run.status != 'PAID') ...[
                      const SizedBox(height: 8),
                      Align(
                        alignment: Alignment.centerRight,
                        child: OutlinedButton(
                          onPressed: _saving ? null : _saveNotes,
                          child: _saving
                              ? const SizedBox(width: 14, height: 14, child: CircularProgressIndicator(strokeWidth: 2))
                              : const Text('Save Notes'),
                        ),
                      ),
                    ],
                  ],
                ),
              ),
            ),
          ],
        ),
      ),
    );
  }

  Widget _infoItem(String label, String value) {
    return Expanded(
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Text(label, style: TextStyle(fontSize: 11, fontWeight: FontWeight.w500, color: AppTheme.muted)),
          const SizedBox(height: 2),
          Text(value, style: TextStyle(fontSize: 13, fontWeight: FontWeight.w700, color: AppTheme.text)),
        ],
      ),
    );
  }

  Widget _sectionTitle(String title, IconData icon, Color color) {
    return Row(
      children: [
        Icon(icon, size: 16, color: color),
        const SizedBox(width: 8),
        Text(title, style: TextStyle(fontSize: 12, fontWeight: FontWeight.w700, color: color, letterSpacing: 0.5)),
      ],
    );
  }

  Widget _lineItemRow(
    String name,
    String amount, {
    bool isNegative = false,
    bool isPositive = false,
    PayslipLineItem? item,
  }) {
    Color amtColor = AppTheme.text;
    if (isNegative) amtColor = Colors.red;
    if (isPositive) amtColor = AppTheme.green;

    final hasTrace = item != null &&
        (item.quantity > 0 || item.rateSource.isNotEmpty || item.ruleUsed.isNotEmpty);

    return Padding(
      padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 10),
      child: Row(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(name, style: TextStyle(fontSize: 13, fontWeight: FontWeight.w600, color: AppTheme.text)),
                if (hasTrace) ...[
                  const SizedBox(height: 4),
                  Wrap(
                    spacing: 6,
                    runSpacing: 4,
                    children: [
                      if (item.quantity > 0)
                        _traceBadge(
                          '${item.quantity % 1 == 0 ? item.quantity.toInt() : item.quantity.toStringAsFixed(1)} ${item.unit.replaceAll('_', ' ').toLowerCase()}',
                          LucideIcons.clock,
                        ),
                      if (item.effectiveRateMinor > 0)
                        _traceBadge(
                          '@ ${Formatters.currency(item.effectiveRateMinor / 100.0, currency: _currency)}${item.multiplier > 1.0 ? ' (${item.multiplier}x)' : ''}',
                          Icons.sell_outlined,
                        ),
                      if (item.rateSource.isNotEmpty)
                        _traceBadge(
                          item.rateSource.replaceAll('_', ' '),
                          Icons.workspaces_outlined,
                          isSource: true,
                        ),
                      if (item.ruleUsed.isNotEmpty)
                        _traceBadge(
                          item.ruleUsed.replaceAll('_', ' '),
                          Icons.rule_outlined,
                        ),
                    ],
                  ),
                ],
              ],
            ),
          ),
          const SizedBox(width: 12),
          Text(amount, style: TextStyle(fontSize: 13, fontWeight: FontWeight.w700, color: amtColor)),
        ],
      ),
    );
  }

  Widget _traceBadge(String label, IconData icon, {bool isSource = false}) {
    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 2),
      decoration: BoxDecoration(
        color: isSource ? AppTheme.accent.withOpacity(0.08) : AppTheme.bg,
        borderRadius: BorderRadius.circular(4),
        border: Border.all(
          color: isSource ? AppTheme.accent.withOpacity(0.25) : AppTheme.border,
        ),
      ),
      child: Row(
        mainAxisSize: MainAxisSize.min,
        children: [
          Icon(icon, size: 10.5, color: isSource ? AppTheme.accent : AppTheme.muted),
          const SizedBox(width: 4),
          Text(
            label,
            style: TextStyle(
              fontSize: 10.5,
              fontWeight: isSource ? FontWeight.w600 : FontWeight.w500,
              color: isSource ? AppTheme.accent : AppTheme.muted,
            ),
          ),
        ],
      ),
    );
  }

  Widget _totalRow(String title, String amount, {bool isNegative = false, bool isPositive = false}) {
    Color amtColor = AppTheme.text;
    if (isNegative) amtColor = Colors.red;
    if (isPositive) amtColor = AppTheme.green;

    return Container(
      color: AppTheme.bg.withOpacity(0.5),
      padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 10),
      child: Row(
        mainAxisAlignment: MainAxisAlignment.spaceBetween,
        children: [
          Text(title, style: TextStyle(fontSize: 13, fontWeight: FontWeight.w700, color: AppTheme.text)),
          Text(amount, style: TextStyle(fontSize: 14, fontWeight: FontWeight.w800, color: amtColor)),
        ],
      ),
    );
  }
}

/// Modal for creating or editing a Payroll Run.
class PayrollRunFormDialog extends StatefulWidget {
  final PayrollRun? run;

  const PayrollRunFormDialog({super.key, this.run});

  @override
  State<PayrollRunFormDialog> createState() => _PayrollRunFormDialogState();
}

class _PayrollRunFormDialogState extends State<PayrollRunFormDialog> {
  final _formKey = GlobalKey<FormState>();
  late TextEditingController _titleController;
  late TextEditingController _notesController;
  DateTime _periodStart = DateTime(DateTime.now().year, DateTime.now().month, 1);
  DateTime _periodEnd = DateTime(DateTime.now().year, DateTime.now().month + 1, 0);
  DateTime _payDate = DateTime(DateTime.now().year, DateTime.now().month + 1, 5);
  String _currency = Session.currency;
  bool _saving = false;

  @override
  void initState() {
    super.initState();
    final r = widget.run;
    if (r != null) {
      _titleController = TextEditingController(text: r.title);
      _notesController = TextEditingController(text: r.notes);
      _periodStart = DateTime.tryParse(r.periodStart) ?? _periodStart;
      _periodEnd = DateTime.tryParse(r.periodEnd) ?? _periodEnd;
      _payDate = DateTime.tryParse(r.payDate) ?? _payDate;
      _currency = r.currency.isNotEmpty ? r.currency : _currency;
    } else {
      final now = DateTime.now();
      final monthName = DateFormat('MMMM yyyy').format(now);
      _titleController = TextEditingController(text: '$monthName Payroll');
      _notesController = TextEditingController();
    }
  }

  @override
  void dispose() {
    _titleController.dispose();
    _notesController.dispose();
    super.dispose();
  }

  Future<void> _pickDate(String field) async {
    DateTime initial = _periodStart;
    if (field == 'end') initial = _periodEnd;
    if (field == 'pay') initial = _payDate;

    final picked = await showDatePicker(
      context: context,
      initialDate: initial,
      firstDate: DateTime(2020),
      lastDate: DateTime(2040),
    );

    if (picked != null) {
      setState(() {
        if (field == 'start') _periodStart = picked;
        if (field == 'end') _periodEnd = picked;
        if (field == 'pay') _payDate = picked;
      });
    }
  }

  Future<void> _submit() async {
    if (!_formKey.currentState!.validate()) return;
    setState(() => _saving = true);

    try {
      final startStr = DateFormat('yyyy-MM-dd').format(_periodStart);
      final endStr = DateFormat('yyyy-MM-dd').format(_periodEnd);
      final payStr = DateFormat('yyyy-MM-dd').format(_payDate);

      await Database.savePayrollRun(
        id: widget.run?.id,
        title: _titleController.text.trim(),
        periodStart: startStr,
        periodEnd: endStr,
        payDate: payStr,
        currency: _currency,
        notes: _notesController.text.trim(),
      );

      if (mounted) {
        Navigator.pop(context, true);
      }
    } catch (e) {
      if (mounted) {
        setState(() => _saving = false);
        ScaffoldMessenger.of(context).showSnackBar(
          SnackBar(content: Text('Failed to save payroll run: $e'), backgroundColor: Colors.red),
        );
      }
    }
  }

  @override
  Widget build(BuildContext context) {
    return AlertDialog(
      shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(16)),
      title: Text(widget.run == null ? 'Create Payroll Run' : 'Edit Payroll Run'),
      content: SizedBox(
        width: 480,
        child: Form(
          key: _formKey,
          child: Column(
            mainAxisSize: MainAxisSize.min,
            children: [
              TextFormField(
                controller: _titleController,
                decoration: const InputDecoration(labelText: 'Payroll Title *', hintText: 'e.g. October 2026 Payroll'),
                validator: (v) => v == null || v.trim().isEmpty ? 'Required' : null,
              ),
              const SizedBox(height: 16),
              Row(
                children: [
                  Expanded(
                    child: InkWell(
                      onTap: () => _pickDate('start'),
                      child: InputDecorator(
                        decoration: const InputDecoration(labelText: 'Period Start *'),
                        child: Text(DateFormat('yyyy-MM-dd').format(_periodStart)),
                      ),
                    ),
                  ),
                  const SizedBox(width: 12),
                  Expanded(
                    child: InkWell(
                      onTap: () => _pickDate('end'),
                      child: InputDecorator(
                        decoration: const InputDecoration(labelText: 'Period End *'),
                        child: Text(DateFormat('yyyy-MM-dd').format(_periodEnd)),
                      ),
                    ),
                  ),
                ],
              ),
              const SizedBox(height: 16),
              Row(
                children: [
                  Expanded(
                    child: InkWell(
                      onTap: () => _pickDate('pay'),
                      child: InputDecorator(
                        decoration: const InputDecoration(labelText: 'Pay Date *'),
                        child: Text(DateFormat('yyyy-MM-dd').format(_payDate)),
                      ),
                    ),
                  ),
                  const SizedBox(width: 12),
                  Expanded(
                    child: DropdownButtonFormField<String>(
                      value: _currency,
                      decoration: const InputDecoration(labelText: 'Currency'),
                      items: ['₹', '\$', '€', '£', 'AED', 'SAR']
                          .map((c) => DropdownMenuItem(value: c, child: Text(c)))
                          .toList(),
                      onChanged: (v) {
                        if (v != null) setState(() => _currency = v);
                      },
                    ),
                  ),
                ],
              ),
              const SizedBox(height: 16),
              TextFormField(
                controller: _notesController,
                maxLines: 2,
                decoration: const InputDecoration(labelText: 'Notes & Remarks', hintText: 'Optional instructions or run context'),
              ),
            ],
          ),
        ),
      ),
      actions: [
        TextButton(onPressed: () => Navigator.pop(context), child: const Text('Cancel')),
        ElevatedButton(
          onPressed: _saving ? null : _submit,
          child: _saving
              ? const SizedBox(width: 14, height: 14, child: CircularProgressIndicator(strokeWidth: 2))
              : Text(widget.run == null ? 'Create Run' : 'Save Changes'),
        ),
      ],
    );
  }
}

/// Disbursal modal for confirming and paying an approved payroll run.
class PayrollPayDialog extends StatefulWidget {
  final PayrollRun run;

  const PayrollPayDialog({super.key, required this.run});

  @override
  State<PayrollPayDialog> createState() => _PayrollPayDialogState();
}

class _PayrollPayDialogState extends State<PayrollPayDialog> {
  final _refController = TextEditingController();
  final _notesController = TextEditingController();
  DateTime _paidDate = DateTime.now();
  bool _processing = false;

  String get _currency => widget.run.currency.isNotEmpty ? widget.run.currency : Session.currency;

  @override
  void initState() {
    super.initState();
    _refController.text = 'NEFT-BATCH-${DateFormat('yyyyMMdd').format(DateTime.now())}';
  }

  @override
  void dispose() {
    _refController.dispose();
    _notesController.dispose();
    super.dispose();
  }

  Future<void> _pickDate() async {
    final picked = await showDatePicker(
      context: context,
      initialDate: _paidDate,
      firstDate: DateTime(2020),
      lastDate: DateTime(2040),
    );
    if (picked != null) {
      setState(() => _paidDate = picked);
    }
  }

  Future<void> _disburse() async {
    if (widget.run.id == null) return;
    setState(() => _processing = true);

    try {
      final dateStr = DateFormat('yyyy-MM-dd').format(_paidDate);
      await Database.payPayrollRun(
        widget.run.id!,
        paymentReference: _refController.text.trim(),
        paidDate: dateStr,
        notes: _notesController.text.trim(),
      );

      if (mounted) {
        Navigator.pop(context, true);
        ScaffoldMessenger.of(context).showSnackBar(
          const SnackBar(content: Text('Payroll disbursed! Advances and loans settled, and ledgers updated.')),
        );
      }
    } catch (e) {
      if (mounted) {
        setState(() => _processing = false);
        ScaffoldMessenger.of(context).showSnackBar(
          SnackBar(content: Text('Disbursal failed: $e'), backgroundColor: Colors.red),
        );
      }
    }
  }

  @override
  Widget build(BuildContext context) {
    final cur = _currency;

    return AlertDialog(
      shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(16)),
      title: Row(
        children: [
          Icon(LucideIcons.banknote, color: AppTheme.green, size: 22),
          const SizedBox(width: 10),
          const Text('Disburse Payroll'),
        ],
      ),
      content: SizedBox(
        width: 460,
        child: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            // Amount Summary Card
            Container(
              padding: const EdgeInsets.all(16),
              decoration: BoxDecoration(
                color: (AppTheme.green).withOpacity(0.08),
                borderRadius: BorderRadius.circular(10),
                border: Border.all(color: (AppTheme.green).withOpacity(0.3)),
              ),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text('TOTAL DISBURSAL AMOUNT', style: TextStyle(fontSize: 11, fontWeight: FontWeight.w700, color: AppTheme.green)),
                  const SizedBox(height: 4),
                  Text(
                    Formatters.currency(widget.run.totalNet(cur), currency: cur),
                    style: TextStyle(fontSize: 22, fontWeight: FontWeight.w800, color: AppTheme.green),
                  ),
                  const SizedBox(height: 4),
                  Text(
                    'Across ${widget.run.employeesCount} employees in ${widget.run.title}',
                    style: TextStyle(fontSize: 12, color: AppTheme.muted),
                  ),
                ],
              ),
            ),
            const SizedBox(height: 16),

            // Ledger info alert
            Container(
              padding: const EdgeInsets.all(12),
              decoration: BoxDecoration(
                color: AppTheme.bg,
                borderRadius: BorderRadius.circular(8),
                border: Border.all(color: AppTheme.border),
              ),
              child: Row(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Icon(Icons.info_outline_rounded, size: 16, color: AppTheme.accent),
                  const SizedBox(width: 8),
                  Expanded(
                    child: Text(
                      'Executing disbursal atomically records repayments on employee advances, deducts active loan EMIs, marks approved reimbursements as paid, and creates debit ledger entries.',
                      style: TextStyle(fontSize: 11.5, color: AppTheme.text),
                    ),
                  ),
                ],
              ),
            ),
            const SizedBox(height: 16),

            TextField(
              controller: _refController,
              decoration: const InputDecoration(
                labelText: 'Payment / Bank Reference *',
                hintText: 'e.g. UTR number, NEFT batch ID, or cheque #',
              ),
            ),
            const SizedBox(height: 14),

            InkWell(
              onTap: _pickDate,
              child: InputDecorator(
                decoration: const InputDecoration(labelText: 'Disbursal Date *'),
                child: Text(DateFormat('yyyy-MM-dd').format(_paidDate)),
              ),
            ),
            const SizedBox(height: 14),

            TextField(
              controller: _notesController,
              maxLines: 2,
              decoration: const InputDecoration(
                labelText: 'Disbursal Notes',
                hintText: 'Optional banking or ledger notes',
              ),
            ),
          ],
        ),
      ),
      actions: [
        TextButton(onPressed: () => Navigator.pop(context), child: const Text('Cancel')),
        ElevatedButton.icon(
          style: ElevatedButton.styleFrom(backgroundColor: AppTheme.green, foregroundColor: Colors.white),
          onPressed: _processing ? null : _disburse,
          icon: const Icon(LucideIcons.checkCheck, size: 16),
          label: _processing
              ? const SizedBox(width: 14, height: 14, child: CircularProgressIndicator(strokeWidth: 2, color: Colors.white))
              : const Text('Confirm & Disburse Payout'),
        ),
      ],
    );
  }
}
