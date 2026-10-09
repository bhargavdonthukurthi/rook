import 'package:flutter/material.dart';
import 'package:intl/intl.dart';

import '../models/models.dart';
import '../services/database.dart';
import '../services/formatters.dart';
import '../services/session.dart';
import '../theme/app_theme.dart';
import '../utils/money.dart';
import '../widgets/common.dart';

/// Full-featured Employee Financial Management Hub dialog.
/// Encompasses Salary/Travel Advances, Loans with EMI schedules,
/// Expense Reimbursements, and the unified Employee Financial Ledger.
class EmployeeFinancialsHub extends StatefulWidget {
  final Employee employee;
  final String? currencySymbol;

  const EmployeeFinancialsHub({
    super.key,
    required this.employee,
    this.currencySymbol,
  });

  @override
  State<EmployeeFinancialsHub> createState() => _EmployeeFinancialsHubState();
}

class _EmployeeFinancialsHubState extends State<EmployeeFinancialsHub>
    with SingleTickerProviderStateMixin {
  late TabController _tabController;
  bool _loading = true;
  String? _errorMessage;

  EmployeeFinancialSummary? _summary;
  List<EmployeeLedgerEntry> _ledger = [];
  List<EmployeeAdvance> _advances = [];
  List<EmployeeLoan> _loans = [];
  List<EmployeeReimbursement> _reimbursements = [];

  // Ledger filter: 'ALL', 'DEBIT', 'CREDIT'
  String _ledgerFilter = 'ALL';
  // Reimbursement filter: 'ALL', 'DRAFT', 'SUBMITTED', 'APPROVED', 'PAID', 'REJECTED'
  String _reimFilter = 'ALL';

  String get _currency {
    if (widget.currencySymbol != null && widget.currencySymbol!.isNotEmpty) {
      return widget.currencySymbol!;
    }
    if (widget.employee.currency.isNotEmpty) {
      return widget.employee.currency;
    }
    if (widget.employee.activeCompensation?.currency != null &&
        widget.employee.activeCompensation!.currency.isNotEmpty) {
      return widget.employee.activeCompensation!.currency;
    }
    return Session.currency.isNotEmpty ? Session.currency : 'USD';
  }

  @override
  void initState() {
    super.initState();
    _tabController = TabController(length: 4, vsync: this);
    _loadAll();
  }

  @override
  void dispose() {
    _tabController.dispose();
    super.dispose();
  }

  Future<void> _loadAll() async {
    if (widget.employee.id == null) return;
    setState(() {
      _loading = true;
      _errorMessage = null;
    });

    try {
      final empId = widget.employee.id!;
      final results = await Future.wait([
        Database.getEmployeeFinancialSummary(empId),
        Database.listEmployeeLedger(empId),
        Database.listAdvances(employeeId: empId),
        Database.listLoans(employeeId: empId),
        Database.listReimbursements(employeeId: empId),
      ]);

      if (mounted) {
        setState(() {
          _summary = results[0] as EmployeeFinancialSummary;
          _ledger = results[1] as List<EmployeeLedgerEntry>;
          _advances = results[2] as List<EmployeeAdvance>;
          _loans = results[3] as List<EmployeeLoan>;
          _reimbursements = results[4] as List<EmployeeReimbursement>;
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

  // --- Actions ---

  Future<void> _createAdvance() async {
    final res = await showDialog<bool>(
      context: context,
      builder: (_) => _AdvanceFormDialog(
        employeeId: widget.employee.id!,
        currency: _currency,
      ),
    );
    if (res == true) _loadAll();
  }

  Future<void> _editAdvance(EmployeeAdvance advance) async {
    final res = await showDialog<bool>(
      context: context,
      builder: (_) => _AdvanceFormDialog(
        employeeId: widget.employee.id!,
        currency: _currency,
        existing: advance,
      ),
    );
    if (res == true) _loadAll();
  }

  Future<void> _disburseAdvance(EmployeeAdvance advance) async {
    final res = await showDialog<bool>(
      context: context,
      builder: (_) => _DisburseAdvanceDialog(
        advance: advance,
        currency: _currency,
      ),
    );
    if (res == true) _loadAll();
  }

  Future<void> _repayAdvance(EmployeeAdvance advance) async {
    final res = await showDialog<bool>(
      context: context,
      builder: (_) => _RepayAdvanceDialog(
        advance: advance,
        currency: _currency,
      ),
    );
    if (res == true) _loadAll();
  }

  Future<void> _deleteAdvance(EmployeeAdvance advance) async {
    final ok = await showDialog<bool>(
      context: context,
      builder: (_) => AlertDialog(
        title: const Text('Delete Advance Request'),
        content: Text('Delete advance ${advance.advanceNumber}?'),
        actions: [
          TextButton(onPressed: () => Navigator.pop(context, false), child: const Text('Cancel')),
          ElevatedButton(
            style: ElevatedButton.styleFrom(backgroundColor: AppTheme.danger),
            onPressed: () => Navigator.pop(context, true),
            child: const Text('Delete', style: TextStyle(color: Colors.white)),
          ),
        ],
      ),
    );
    if (ok == true && advance.id != null) {
      try {
        await Database.deleteAdvance(advance.id!);
        _loadAll();
      } catch (e) {
        if (mounted) showSnack(context, 'Failed to delete: $e');
      }
    }
  }

  Future<void> _createLoan() async {
    final res = await showDialog<bool>(
      context: context,
      builder: (_) => _LoanFormDialog(
        employeeId: widget.employee.id!,
        currency: _currency,
      ),
    );
    if (res == true) _loadAll();
  }

  Future<void> _editLoan(EmployeeLoan loan) async {
    final res = await showDialog<bool>(
      context: context,
      builder: (_) => _LoanFormDialog(
        employeeId: widget.employee.id!,
        currency: _currency,
        existing: loan,
      ),
    );
    if (res == true) _loadAll();
  }

  Future<void> _disburseLoan(EmployeeLoan loan) async {
    final res = await showDialog<bool>(
      context: context,
      builder: (_) => _DisburseLoanDialog(
        loan: loan,
        currency: _currency,
      ),
    );
    if (res == true) _loadAll();
  }

  Future<void> _repayLoan(EmployeeLoan loan) async {
    final res = await showDialog<bool>(
      context: context,
      builder: (_) => _RepayLoanDialog(
        loan: loan,
        currency: _currency,
      ),
    );
    if (res == true) _loadAll();
  }

  Future<void> _deleteLoan(EmployeeLoan loan) async {
    final ok = await showDialog<bool>(
      context: context,
      builder: (_) => AlertDialog(
        title: const Text('Delete Loan Request'),
        content: Text('Delete loan ${loan.loanNumber}?'),
        actions: [
          TextButton(onPressed: () => Navigator.pop(context, false), child: const Text('Cancel')),
          ElevatedButton(
            style: ElevatedButton.styleFrom(backgroundColor: AppTheme.danger),
            onPressed: () => Navigator.pop(context, true),
            child: const Text('Delete', style: TextStyle(color: Colors.white)),
          ),
        ],
      ),
    );
    if (ok == true && loan.id != null) {
      try {
        await Database.deleteLoan(loan.id!);
        _loadAll();
      } catch (e) {
        if (mounted) showSnack(context, 'Failed to delete: $e');
      }
    }
  }

  Future<void> _createReimbursement() async {
    final res = await showDialog<bool>(
      context: context,
      builder: (_) => _ReimbursementFormDialog(
        employeeId: widget.employee.id!,
        currency: _currency,
      ),
    );
    if (res == true) _loadAll();
  }

  Future<void> _editReimbursement(EmployeeReimbursement claim) async {
    final res = await showDialog<bool>(
      context: context,
      builder: (_) => _ReimbursementFormDialog(
        employeeId: widget.employee.id!,
        currency: _currency,
        existing: claim,
      ),
    );
    if (res == true) _loadAll();
  }

  Future<void> _submitReimbursement(EmployeeReimbursement claim) async {
    try {
      await Database.submitReimbursement(claim.id!);
      _loadAll();
    } catch (e) {
      if (mounted) showSnack(context, 'Failed to submit: $e');
    }
  }

  Future<void> _approveReimbursement(EmployeeReimbursement claim) async {
    try {
      await Database.approveReimbursement(claim.id!);
      _loadAll();
    } catch (e) {
      if (mounted) showSnack(context, 'Failed to approve: $e');
    }
  }

  Future<void> _rejectReimbursement(EmployeeReimbursement claim) async {
    final res = await showDialog<bool>(
      context: context,
      builder: (_) => _RejectClaimDialog(claim: claim),
    );
    if (res == true) _loadAll();
  }

  Future<void> _payReimbursement(EmployeeReimbursement claim) async {
    final res = await showDialog<bool>(
      context: context,
      builder: (_) => _PayClaimDialog(claim: claim, currency: _currency),
    );
    if (res == true) _loadAll();
  }

  Future<void> _deleteReimbursement(EmployeeReimbursement claim) async {
    final ok = await showDialog<bool>(
      context: context,
      builder: (_) => AlertDialog(
        title: const Text('Delete Claim'),
        content: Text('Delete claim ${claim.claimNumber}?'),
        actions: [
          TextButton(onPressed: () => Navigator.pop(context, false), child: const Text('Cancel')),
          ElevatedButton(
            style: ElevatedButton.styleFrom(backgroundColor: AppTheme.danger),
            onPressed: () => Navigator.pop(context, true),
            child: const Text('Delete', style: TextStyle(color: Colors.white)),
          ),
        ],
      ),
    );
    if (ok == true && claim.id != null) {
      try {
        await Database.deleteReimbursement(claim.id!);
        _loadAll();
      } catch (e) {
        if (mounted) showSnack(context, 'Failed to delete: $e');
      }
    }
  }

  @override
  Widget build(BuildContext context) {
    return Dialog(
      shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(12)),
      child: ConstrainedBox(
        constraints: const BoxConstraints(maxWidth: 960, maxHeight: 820),
        child: Column(
          children: [
            _buildHeader(context),
            _buildTabBar(),
            Expanded(
              child: _loading
                  ? const Center(child: CircularProgressIndicator())
                  : _errorMessage != null
                      ? Center(
                          child: Column(
                            mainAxisSize: MainAxisSize.min,
                            children: [
                              Icon(Icons.error_outline, size: 36, color: AppTheme.danger),
                              const SizedBox(height: 8),
                              Text('Failed to load financials: $_errorMessage'),
                              const SizedBox(height: 12),
                              ElevatedButton(
                                onPressed: _loadAll,
                                child: const Text('Retry'),
                              ),
                            ],
                          ),
                        )
                      : TabBarView(
                          controller: _tabController,
                          children: [
                            _buildOverviewAndLedgerTab(),
                            _buildAdvancesTab(),
                            _buildLoansTab(),
                            _buildReimbursementsTab(),
                          ],
                        ),
            ),
          ],
        ),
      ),
    );
  }

  Widget _buildHeader(BuildContext context) {
    return Container(
      padding: const EdgeInsets.fromLTRB(20, 16, 16, 14),
      decoration: BoxDecoration(
        color: AppTheme.surface,
        border: Border(bottom: BorderSide(color: AppTheme.border)),
      ),
      child: Row(
        children: [
          Container(
            width: 42,
            height: 42,
            decoration: BoxDecoration(
              color: AppTheme.accentSoft,
              borderRadius: BorderRadius.circular(10),
            ),
            child: Icon(Icons.account_balance_wallet_rounded, color: AppTheme.accent, size: 22),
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
                      child: Text(
                        '${widget.employee.name} – Financial Hub',
                        style: Theme.of(context).textTheme.titleMedium?.copyWith(
                              fontWeight: FontWeight.w700,
                              fontSize: 16,
                            ),
                        overflow: TextOverflow.ellipsis,
                      ),
                    ),
                    if (widget.employee.employeeCode.isNotEmpty) ...[
                      const SizedBox(width: 8),
                      Container(
                        padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 2),
                        decoration: BoxDecoration(
                          color: AppTheme.subtle,
                          borderRadius: BorderRadius.circular(4),
                          border: Border.all(color: AppTheme.border),
                        ),
                        child: Text(
                          widget.employee.employeeCode,
                          style: TextStyle(fontSize: 11, fontWeight: FontWeight.w600, color: AppTheme.muted),
                        ),
                      ),
                    ],
                  ],
                ),
                const SizedBox(height: 2),
                Text(
                  '${widget.employee.workerType == 'subcontractor' ? 'Subcontractor' : 'Direct Employee'} • ${widget.employee.department.isEmpty ? 'General' : widget.employee.department} • Currency: $_currency',
                  style: TextStyle(fontSize: 12, color: AppTheme.muted),
                ),
              ],
            ),
          ),
          IconButton(
            tooltip: 'Refresh',
            icon: const Icon(Icons.refresh, size: 18),
            onPressed: _loadAll,
          ),
          IconButton(
            tooltip: 'Close',
            icon: const Icon(Icons.close, size: 20),
            onPressed: () => Navigator.pop(context),
          ),
        ],
      ),
    );
  }

  Widget _buildTabBar() {
    return Container(
      decoration: BoxDecoration(
        color: AppTheme.surface,
        border: Border(bottom: BorderSide(color: AppTheme.border)),
      ),
      child: TabBar(
        controller: _tabController,
        labelColor: AppTheme.accent,
        unselectedLabelColor: AppTheme.muted,
        indicatorColor: AppTheme.accent,
        indicatorWeight: 2.5,
        labelStyle: const TextStyle(fontWeight: FontWeight.w600, fontSize: 13),
        tabs: [
          const Tab(
            icon: Icon(Icons.account_balance_outlined, size: 17),
            text: 'Overview & Ledger',
          ),
          Tab(
            icon: const Icon(Icons.payments_outlined, size: 17),
            child: Row(
              mainAxisSize: MainAxisSize.min,
              children: [
                const Text('Advances'),
                if ((_summary?.activeAdvancesCount ?? 0) > 0) ...[
                  const SizedBox(width: 6),
                  _badge('${_summary!.activeAdvancesCount}', AppTheme.accent),
                ],
              ],
            ),
          ),
          Tab(
            icon: const Icon(Icons.credit_card_outlined, size: 17),
            child: Row(
              mainAxisSize: MainAxisSize.min,
              children: [
                const Text('Loans & EMIs'),
                if ((_summary?.activeLoansCount ?? 0) > 0) ...[
                  const SizedBox(width: 6),
                  _badge('${_summary!.activeLoansCount}', AppTheme.accent),
                ],
              ],
            ),
          ),
          Tab(
            icon: const Icon(Icons.receipt_long_outlined, size: 17),
            child: Row(
              mainAxisSize: MainAxisSize.min,
              children: [
                const Text('Reimbursements'),
                if ((_summary?.pendingReimbursementsCount ?? 0) > 0) ...[
                  const SizedBox(width: 6),
                  _badge('${_summary!.pendingReimbursementsCount}', AppTheme.warning),
                ],
              ],
            ),
          ),
        ],
      ),
    );
  }

  Widget _badge(String label, Color color) {
    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 1),
      decoration: BoxDecoration(
        color: color.withOpacity(0.15),
        borderRadius: BorderRadius.circular(10),
      ),
      child: Text(
        label,
        style: TextStyle(fontSize: 10, fontWeight: FontWeight.w700, color: color),
      ),
    );
  }

  // =========================================================================
  // TAB 0: OVERVIEW & AUDIT-GRADE FINANCIAL LEDGER
  // =========================================================================

  Widget _buildOverviewAndLedgerTab() {
    final s = _summary ?? const EmployeeFinancialSummary(employeeId: 0);

    final filteredLedger = _ledger.where((entry) {
      if (_ledgerFilter == 'DEBIT') return entry.direction == 'DEBIT';
      if (_ledgerFilter == 'CREDIT') return entry.direction == 'CREDIT';
      return true;
    }).toList();

    return SingleChildScrollView(
      padding: const EdgeInsets.all(20),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          // 4 Metric KPI Cards
          LayoutBuilder(
            builder: (context, constraints) {
              final isWide = constraints.maxWidth >= 700;
              final cards = [
                _metricCard(
                  'Advances Balance',
                  Formatters.currency(s.totalAdvanceBalance(_currency), currency: _currency),
                  '${s.activeAdvancesCount} active advance(s)',
                  Icons.payments_outlined,
                  AppTheme.accent,
                ),
                _metricCard(
                  'Loans Balance',
                  Formatters.currency(s.totalLoanBalance(_currency), currency: _currency),
                  '${s.activeLoansCount} active loan(s)',
                  Icons.credit_card_outlined,
                  const Color(0xFF6366F1),
                ),
                _metricCard(
                  'Pending Reimbursements',
                  Formatters.currency(s.totalPendingReimbursement(_currency), currency: _currency),
                  '${s.pendingReimbursementsCount} claim(s) approved to pay',
                  Icons.receipt_long_outlined,
                  AppTheme.warning,
                ),
                _metricCard(
                  s.netReceivableMinor >= 0
                      ? 'Net Debt Receivable'
                      : 'Net Company Payable',
                  Formatters.currency(
                    fromMinor(s.netReceivableMinor.abs(), exponentForCurrency(_currency)),
                    currency: _currency,
                  ),
                  s.netReceivableMinor > 0
                      ? 'Employee owes company (Advances + Loans - Claims)'
                      : s.netReceivableMinor < 0
                          ? 'Company owes employee (Net claim liability)'
                          : 'Zero balance (Fully settled)',
                  Icons.account_balance_outlined,
                  s.netReceivableMinor > 0
                      ? AppTheme.warning
                      : s.netReceivableMinor < 0
                          ? AppTheme.info
                          : AppTheme.success,
                ),
              ];

              if (isWide) {
                return Row(
                  children: cards.map((c) => Expanded(child: Padding(padding: const EdgeInsets.symmetric(horizontal: 6), child: c))).toList(),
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

          // Ledger Header & Filter Row
          Row(
            children: [
              Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text(
                    'Audit-Grade Financial Ledger',
                    style: Theme.of(context).textTheme.titleSmall?.copyWith(
                          fontWeight: FontWeight.w700,
                          fontSize: 14,
                        ),
                  ),
                  const SizedBox(height: 2),
                  Text(
                    'Append-only chronological record of advances, loans, repayments, and claims.',
                    style: TextStyle(fontSize: 12, color: AppTheme.muted),
                  ),
                ],
              ),
              const Spacer(),
              SegmentedButton<String>(
                segments: const [
                  ButtonSegment(value: 'ALL', label: Text('All')),
                  ButtonSegment(value: 'DEBIT', label: Text('Debits')),
                  ButtonSegment(value: 'CREDIT', label: Text('Credits')),
                ],
                selected: {_ledgerFilter},
                onSelectionChanged: (val) => setState(() => _ledgerFilter = val.first),
                style: SegmentedButton.styleFrom(
                  textStyle: const TextStyle(fontSize: 11.5),
                  padding: const EdgeInsets.symmetric(horizontal: 10),
                ),
              ),
            ],
          ),

          const SizedBox(height: 12),

          // Ledger Table / List
          Container(
            decoration: BoxDecoration(
              color: AppTheme.surface,
              borderRadius: BorderRadius.circular(8),
              border: Border.all(color: AppTheme.border),
            ),
            child: filteredLedger.isEmpty
                ? Padding(
                    padding: const EdgeInsets.symmetric(vertical: 36),
                    child: Center(
                      child: Text('No financial ledger transactions recorded yet.',
                          style: TextStyle(color: AppTheme.muted, fontSize: 13)),
                    ),
                  )
                : Column(
                    children: [
                      // Header Row
                      Container(
                        padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 10),
                        decoration: BoxDecoration(
                          color: AppTheme.subtle,
                          borderRadius: const BorderRadius.vertical(top: Radius.circular(8)),
                          border: Border(bottom: BorderSide(color: AppTheme.border)),
                        ),
                        child: Row(
                          children: [
                            SizedBox(width: 90, child: _colHeader('Date')),
                            SizedBox(width: 140, child: _colHeader('Event Type')),
                            Expanded(child: _colHeader('Description')),
                            SizedBox(width: 100, child: _colHeader('Direction', textAlign: TextAlign.center)),
                            SizedBox(width: 120, child: _colHeader('Amount', textAlign: TextAlign.right)),
                            SizedBox(width: 120, child: _colHeader('Net Balance', textAlign: TextAlign.right)),
                          ],
                        ),
                      ),
                      // Data Rows
                      ListView.separated(
                        shrinkWrap: true,
                        physics: const NeverScrollableScrollPhysics(),
                        itemCount: filteredLedger.length,
                        separatorBuilder: (_, __) => Divider(height: 1, color: AppTheme.border),
                        itemBuilder: (context, index) {
                          final e = filteredLedger[index];
                          final isDebit = e.direction == 'DEBIT';
                          final isPayout = e.direction == 'PAYOUT';
                          return Padding(
                            padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 10),
                            child: Row(
                              children: [
                                SizedBox(
                                  width: 90,
                                  child: Text(e.entryDate, style: TextStyle(fontSize: 12, color: AppTheme.muted)),
                                ),
                                SizedBox(
                                  width: 140,
                                  child: _ledgerTypeBadge(e.entryType),
                                ),
                                Expanded(
                                  child: Text(
                                    e.description,
                                    style: TextStyle(fontSize: 12.5, color: AppTheme.text),
                                    maxLines: 2,
                                    overflow: TextOverflow.ellipsis,
                                  ),
                                ),
                                SizedBox(
                                  width: 100,
                                  child: Center(
                                    child: Container(
                                      padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 2),
                                      decoration: BoxDecoration(
                                        color: isPayout
                                            ? AppTheme.primary.withOpacity(0.12)
                                            : isDebit
                                                ? AppTheme.warning.withOpacity(0.12)
                                                : AppTheme.success.withOpacity(0.12),
                                        borderRadius: BorderRadius.circular(4),
                                      ),
                                      child: Text(
                                        isPayout
                                            ? 'SALARY PAYOUT'
                                            : isDebit
                                                ? 'DISBURSEMENT (+)'
                                                : 'REPAYMENT (-)',
                                        style: TextStyle(
                                          fontSize: 10,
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
                                  width: 120,
                                  child: Text(
                                    Formatters.currency(e.amount, currency: e.currency.isNotEmpty ? e.currency : _currency),
                                    textAlign: TextAlign.right,
                                    style: TextStyle(
                                      fontSize: 12.5,
                                      fontWeight: FontWeight.w600,
                                      color: isPayout
                                          ? AppTheme.primary
                                          : isDebit
                                              ? AppTheme.warning
                                              : AppTheme.success,
                                    ),
                                  ),
                                ),
                                SizedBox(
                                  width: 120,
                                  child: Text(
                                    Formatters.currency(e.balanceAfter, currency: e.currency.isNotEmpty ? e.currency : _currency),
                                    textAlign: TextAlign.right,
                                    style: TextStyle(
                                      fontSize: 12.5,
                                      fontWeight: FontWeight.w700,
                                      color: AppTheme.text,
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

  Widget _colHeader(String text, {TextAlign textAlign = TextAlign.left}) {
    return Text(
      text,
      textAlign: textAlign,
      style: TextStyle(
        fontSize: 11,
        fontWeight: FontWeight.w700,
        color: AppTheme.muted,
        letterSpacing: 0.3,
      ),
    );
  }

  Widget _metricCard(String title, String value, String subtitle, IconData icon, Color color) {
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
            children: [
              Icon(icon, size: 16, color: color),
              const SizedBox(width: 6),
              Expanded(
                child: Text(
                  title,
                  style: TextStyle(fontSize: 11.5, fontWeight: FontWeight.w600, color: AppTheme.muted),
                  overflow: TextOverflow.ellipsis,
                ),
              ),
            ],
          ),
          const SizedBox(height: 8),
          Text(
            value,
            style: TextStyle(fontSize: 18, fontWeight: FontWeight.w700, color: AppTheme.text),
          ),
          const SizedBox(height: 4),
          Text(
            subtitle,
            style: TextStyle(fontSize: 11, color: AppTheme.muted),
            overflow: TextOverflow.ellipsis,
          ),
        ],
      ),
    );
  }

  Widget _ledgerTypeBadge(String type) {
    final (label, color) = switch (type) {
      'ADVANCE_DISBURSEMENT' => ('Advance Disbursed', Colors.purple),
      'ADVANCE_REPAYMENT' => ('Advance Repaid', Colors.teal),
      'LOAN_DISBURSEMENT' => ('Loan Disbursed', Colors.indigo),
      'LOAN_REPAYMENT' => ('Loan Repaid', Colors.blue),
      'REIMBURSEMENT_APPROVED' => ('Claim Approved', Colors.orange),
      'REIMBURSEMENT_PAID' => ('Claim Paid', Colors.green),
      'PAYROLL_NET_PAY' => ('Payroll Net Pay', Colors.indigo),
      _ => (type.replaceAll('_', ' '), Colors.grey),
    };

    return Text(
      label,
      style: TextStyle(fontSize: 11.5, fontWeight: FontWeight.w600, color: color),
      overflow: TextOverflow.ellipsis,
    );
  }

  // =========================================================================
  // TAB 1: ADVANCES
  // =========================================================================

  Widget _buildAdvancesTab() {
    return Column(
      children: [
        Container(
          padding: const EdgeInsets.symmetric(horizontal: 20, vertical: 12),
          decoration: BoxDecoration(
            color: AppTheme.surface,
            border: Border(bottom: BorderSide(color: AppTheme.border)),
          ),
          child: Row(
            children: [
              Text(
                'Salary & Travel Advances (${_advances.length})',
                style: const TextStyle(fontWeight: FontWeight.w600, fontSize: 13.5),
              ),
              const Spacer(),
              if (Session.canEdit)
                ElevatedButton.icon(
                  onPressed: _createAdvance,
                  icon: const Icon(Icons.add, size: 16),
                  label: const Text('Request Advance'),
                  style: ElevatedButton.styleFrom(
                    padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 8),
                    textStyle: const TextStyle(fontSize: 12),
                  ),
                ),
            ],
          ),
        ),
        Expanded(
          child: _advances.isEmpty
              ? Center(
                  child: Column(
                    mainAxisSize: MainAxisSize.min,
                    children: [
                      Icon(Icons.payments_outlined, size: 42, color: AppTheme.muted),
                      const SizedBox(height: 8),
                      Text('No advances recorded for this employee.',
                          style: TextStyle(color: AppTheme.muted, fontSize: 13)),
                      if (Session.canEdit) ...[
                        const SizedBox(height: 12),
                        OutlinedButton(
                          onPressed: _createAdvance,
                          child: const Text('Create Advance Request'),
                        ),
                      ],
                    ],
                  ),
                )
              : ListView.separated(
                  padding: const EdgeInsets.all(20),
                  itemCount: _advances.length,
                  separatorBuilder: (_, __) => const SizedBox(height: 12),
                  itemBuilder: (context, index) {
                    final adv = _advances[index];
                    return _buildAdvanceCard(adv);
                  },
                ),
        ),
      ],
    );
  }

  Widget _buildAdvanceCard(EmployeeAdvance adv) {
    final isDisbursed = adv.status == 'DISBURSED' || adv.status == 'PARTIALLY_REPAID';
    final isRequested = adv.status == 'REQUESTED';
    final progress = adv.amountMinor > 0 ? (adv.repaidAmountMinor / adv.amountMinor).clamp(0.0, 1.0) : 0.0;

    return Container(
      decoration: BoxDecoration(
        color: AppTheme.surface,
        borderRadius: BorderRadius.circular(10),
        border: Border.all(color: AppTheme.border),
      ),
      padding: const EdgeInsets.all(16),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Row(
            children: [
              Text(
                adv.advanceNumber.isNotEmpty ? adv.advanceNumber : 'Advance #${adv.id}',
                style: const TextStyle(fontWeight: FontWeight.w700, fontSize: 14),
              ),
              const SizedBox(width: 8),
              _statusChip(adv.status),
              const SizedBox(width: 8),
              Container(
                padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 2),
                decoration: BoxDecoration(
                  color: AppTheme.subtle,
                  borderRadius: BorderRadius.circular(4),
                ),
                child: Text(
                  adv.advanceType.replaceAll('_', ' '),
                  style: TextStyle(fontSize: 10.5, fontWeight: FontWeight.w600, color: AppTheme.muted),
                ),
              ),
              const Spacer(),
              Text(
                Formatters.currency(adv.amount, currency: adv.currency.isNotEmpty ? adv.currency : _currency),
                style: const TextStyle(fontWeight: FontWeight.w700, fontSize: 16),
              ),
            ],
          ),
          const SizedBox(height: 8),
          if (adv.purpose.isNotEmpty) ...[
            Text('Purpose: ${adv.purpose}', style: TextStyle(fontSize: 12.5, color: AppTheme.text)),
            const SizedBox(height: 6),
          ],
          Row(
            children: [
              Text('Requested: ${adv.requestDate}', style: TextStyle(fontSize: 11.5, color: AppTheme.muted)),
              if (adv.neededByDate != null) ...[
                const SizedBox(width: 12),
                Text('Needed By: ${adv.neededByDate}', style: TextStyle(fontSize: 11.5, color: AppTheme.muted)),
              ],
              if (adv.disbursedDate != null) ...[
                const SizedBox(width: 12),
                Text('Disbursed: ${adv.disbursedDate}', style: TextStyle(fontSize: 11.5, color: AppTheme.accent)),
              ],
              const Spacer(),
              Text(
                'Recovery: ${adv.recoveryMethod.replaceAll('_', ' ')} (${adv.installmentsCount} inst.)',
                style: TextStyle(fontSize: 11.5, color: AppTheme.muted),
              ),
            ],
          ),
          if (isDisbursed) ...[
            const SizedBox(height: 12),
            ClipRRect(
              borderRadius: BorderRadius.circular(4),
              child: LinearProgressIndicator(
                value: progress,
                backgroundColor: AppTheme.subtle,
                color: AppTheme.success,
                minHeight: 6,
              ),
            ),
            const SizedBox(height: 6),
            Row(
              children: [
                Text(
                  'Repaid: ${Formatters.currency(adv.repaidAmount, currency: adv.currency.isNotEmpty ? adv.currency : _currency)} (${(progress * 100).toStringAsFixed(0)}%)',
                  style: TextStyle(fontSize: 11.5, color: AppTheme.success, fontWeight: FontWeight.w600),
                ),
                const Spacer(),
                Text(
                  'Remaining Balance: ${Formatters.currency(adv.remainingAmount, currency: adv.currency.isNotEmpty ? adv.currency : _currency)}',
                  style: TextStyle(fontSize: 11.5, color: AppTheme.text, fontWeight: FontWeight.w700),
                ),
              ],
            ),
          ],
          const SizedBox(height: 12),
          Divider(height: 1, color: AppTheme.border),
          const SizedBox(height: 8),
          Row(
            mainAxisAlignment: MainAxisAlignment.end,
            children: [
              if (isRequested && Session.canEdit) ...[
                TextButton(
                  onPressed: () => _editAdvance(adv),
                  child: const Text('Edit', style: TextStyle(fontSize: 12)),
                ),
                const SizedBox(width: 8),
                TextButton(
                  onPressed: () => _deleteAdvance(adv),
                  style: TextButton.styleFrom(foregroundColor: AppTheme.danger),
                  child: const Text('Cancel Request', style: TextStyle(fontSize: 12)),
                ),
                const SizedBox(width: 8),
              ],
              if (isRequested && Session.canManage) ...[
                ElevatedButton.icon(
                  onPressed: () => _disburseAdvance(adv),
                  icon: const Icon(Icons.check_circle_outline, size: 15),
                  label: const Text('Disburse Advance'),
                  style: ElevatedButton.styleFrom(
                    backgroundColor: AppTheme.accent,
                    padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 6),
                    textStyle: const TextStyle(fontSize: 12),
                  ),
                ),
              ],
              if (isDisbursed && adv.remainingAmountMinor > 0 && Session.canEdit) ...[
                ElevatedButton.icon(
                  onPressed: () => _repayAdvance(adv),
                  icon: const Icon(Icons.add_card, size: 15),
                  label: const Text('Record Repayment'),
                  style: ElevatedButton.styleFrom(
                    backgroundColor: AppTheme.success,
                    padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 6),
                    textStyle: const TextStyle(fontSize: 12),
                  ),
                ),
              ],
            ],
          ),
        ],
      ),
    );
  }

  // =========================================================================
  // TAB 2: LOANS & EMIS
  // =========================================================================

  Widget _buildLoansTab() {
    return Column(
      children: [
        Container(
          padding: const EdgeInsets.symmetric(horizontal: 20, vertical: 12),
          decoration: BoxDecoration(
            color: AppTheme.surface,
            border: Border(bottom: BorderSide(color: AppTheme.border)),
          ),
          child: Row(
            children: [
              Text(
                'Employee Loans & EMIs (${_loans.length})',
                style: const TextStyle(fontWeight: FontWeight.w600, fontSize: 13.5),
              ),
              const Spacer(),
              if (Session.canEdit)
                ElevatedButton.icon(
                  onPressed: _createLoan,
                  icon: const Icon(Icons.add, size: 16),
                  label: const Text('New Loan'),
                  style: ElevatedButton.styleFrom(
                    padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 8),
                    textStyle: const TextStyle(fontSize: 12),
                  ),
                ),
            ],
          ),
        ),
        Expanded(
          child: _loans.isEmpty
              ? Center(
                  child: Column(
                    mainAxisSize: MainAxisSize.min,
                    children: [
                      Icon(Icons.credit_card_outlined, size: 42, color: AppTheme.muted),
                      const SizedBox(height: 8),
                      Text('No loans recorded for this employee.',
                          style: TextStyle(color: AppTheme.muted, fontSize: 13)),
                      if (Session.canEdit) ...[
                        const SizedBox(height: 12),
                        OutlinedButton(
                          onPressed: _createLoan,
                          child: const Text('Apply for Loan'),
                        ),
                      ],
                    ],
                  ),
                )
              : ListView.separated(
                  padding: const EdgeInsets.all(20),
                  itemCount: _loans.length,
                  separatorBuilder: (_, __) => const SizedBox(height: 12),
                  itemBuilder: (context, index) {
                    final loan = _loans[index];
                    return _buildLoanCard(loan);
                  },
                ),
        ),
      ],
    );
  }

  Widget _buildLoanCard(EmployeeLoan loan) {
    final isActive = loan.status == 'ACTIVE';
    final isRequested = loan.status == 'REQUESTED';
    final progress = loan.totalRepayableMinor > 0 ? (loan.totalRepaidMinor / loan.totalRepayableMinor).clamp(0.0, 1.0) : 0.0;

    return Container(
      decoration: BoxDecoration(
        color: AppTheme.surface,
        borderRadius: BorderRadius.circular(10),
        border: Border.all(color: AppTheme.border),
      ),
      padding: const EdgeInsets.all(16),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Row(
            children: [
              Text(
                loan.loanNumber.isNotEmpty ? loan.loanNumber : 'Loan #${loan.id}',
                style: const TextStyle(fontWeight: FontWeight.w700, fontSize: 14),
              ),
              const SizedBox(width: 8),
              _statusChip(loan.status),
              const SizedBox(width: 8),
              Container(
                padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 2),
                decoration: BoxDecoration(
                  color: AppTheme.subtle,
                  borderRadius: BorderRadius.circular(4),
                ),
                child: Text(
                  loan.loanType.replaceAll('_', ' '),
                  style: TextStyle(fontSize: 10.5, fontWeight: FontWeight.w600, color: AppTheme.muted),
                ),
              ),
              const Spacer(),
              Column(
                crossAxisAlignment: CrossAxisAlignment.end,
                children: [
                  Text(
                    Formatters.currency(loan.principalAmount, currency: loan.currency.isNotEmpty ? loan.currency : _currency),
                    style: const TextStyle(fontWeight: FontWeight.w700, fontSize: 16),
                  ),
                  Text(
                    '${loan.interestRatePercent}% p.a. • ${loan.termMonths} mos',
                    style: TextStyle(fontSize: 11, color: AppTheme.muted),
                  ),
                ],
              ),
            ],
          ),
          const SizedBox(height: 8),
          if (loan.purpose.isNotEmpty) ...[
            Text('Purpose: ${loan.purpose}', style: TextStyle(fontSize: 12.5, color: AppTheme.text)),
            const SizedBox(height: 6),
          ],
          Row(
            children: [
              Text('Monthly EMI: ', style: TextStyle(fontSize: 12, color: AppTheme.muted)),
              Text(
                Formatters.currency(loan.monthlyInstallment, currency: loan.currency.isNotEmpty ? loan.currency : _currency),
                style: TextStyle(fontSize: 12.5, fontWeight: FontWeight.w700, color: AppTheme.accent),
              ),
              const SizedBox(width: 14),
              Text('Total Repayable: ', style: TextStyle(fontSize: 12, color: AppTheme.muted)),
              Text(
                Formatters.currency(loan.totalRepayable, currency: loan.currency.isNotEmpty ? loan.currency : _currency),
                style: TextStyle(fontSize: 12.5, fontWeight: FontWeight.w600, color: AppTheme.text),
              ),
              const Spacer(),
              if (loan.startDeductionDate != null)
                Text('Start Deduction: ${loan.startDeductionDate}', style: TextStyle(fontSize: 11.5, color: AppTheme.muted)),
            ],
          ),
          if (isActive) ...[
            const SizedBox(height: 12),
            ClipRRect(
              borderRadius: BorderRadius.circular(4),
              child: LinearProgressIndicator(
                value: progress,
                backgroundColor: AppTheme.subtle,
                color: AppTheme.success,
                minHeight: 6,
              ),
            ),
            const SizedBox(height: 6),
            Row(
              children: [
                Text(
                  'Repaid: ${Formatters.currency(loan.totalRepaid, currency: loan.currency.isNotEmpty ? loan.currency : _currency)} (${(progress * 100).toStringAsFixed(0)}%)',
                  style: TextStyle(fontSize: 11.5, color: AppTheme.success, fontWeight: FontWeight.w600),
                ),
                const Spacer(),
                Text(
                  'Remaining Balance: ${Formatters.currency(loan.balance, currency: loan.currency.isNotEmpty ? loan.currency : _currency)}',
                  style: TextStyle(fontSize: 11.5, color: AppTheme.text, fontWeight: FontWeight.w700),
                ),
              ],
            ),
          ],
          const SizedBox(height: 12),
          Divider(height: 1, color: AppTheme.border),
          const SizedBox(height: 8),
          Row(
            mainAxisAlignment: MainAxisAlignment.end,
            children: [
              if (isRequested && Session.canEdit) ...[
                TextButton(
                  onPressed: () => _editLoan(loan),
                  child: const Text('Edit', style: TextStyle(fontSize: 12)),
                ),
                const SizedBox(width: 8),
                TextButton(
                  onPressed: () => _deleteLoan(loan),
                  style: TextButton.styleFrom(foregroundColor: AppTheme.danger),
                  child: const Text('Cancel Request', style: TextStyle(fontSize: 12)),
                ),
                const SizedBox(width: 8),
              ],
              if (isRequested && Session.canManage) ...[
                ElevatedButton.icon(
                  onPressed: () => _disburseLoan(loan),
                  icon: const Icon(Icons.check_circle_outline, size: 15),
                  label: const Text('Disburse & Activate Loan'),
                  style: ElevatedButton.styleFrom(
                    backgroundColor: AppTheme.accent,
                    padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 6),
                    textStyle: const TextStyle(fontSize: 12),
                  ),
                ),
              ],
              if (isActive && loan.balanceMinor > 0 && Session.canEdit) ...[
                ElevatedButton.icon(
                  onPressed: () => _repayLoan(loan),
                  icon: const Icon(Icons.add_card, size: 15),
                  label: const Text('Record EMI / Repayment'),
                  style: ElevatedButton.styleFrom(
                    backgroundColor: AppTheme.success,
                    padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 6),
                    textStyle: const TextStyle(fontSize: 12),
                  ),
                ),
              ],
            ],
          ),
        ],
      ),
    );
  }

  // =========================================================================
  // TAB 3: REIMBURSEMENTS (EXPENSE CLAIMS)
  // =========================================================================

  Widget _buildReimbursementsTab() {
    final filtered = _reimbursements.where((claim) {
      if (_reimFilter == 'ALL') return true;
      return claim.status == _reimFilter;
    }).toList();

    return Column(
      children: [
        Container(
          padding: const EdgeInsets.symmetric(horizontal: 20, vertical: 12),
          decoration: BoxDecoration(
            color: AppTheme.surface,
            border: Border(bottom: BorderSide(color: AppTheme.border)),
          ),
          child: Row(
            children: [
              Text(
                'Expense Claims (${_reimbursements.length})',
                style: const TextStyle(fontWeight: FontWeight.w600, fontSize: 13.5),
              ),
              const Spacer(),
              SegmentedButton<String>(
                segments: const [
                  ButtonSegment(value: 'ALL', label: Text('All')),
                  ButtonSegment(value: 'DRAFT', label: Text('Draft')),
                  ButtonSegment(value: 'SUBMITTED', label: Text('Submitted')),
                  ButtonSegment(value: 'APPROVED', label: Text('Approved')),
                  ButtonSegment(value: 'PAID', label: Text('Paid')),
                ],
                selected: {_reimFilter},
                onSelectionChanged: (val) => setState(() => _reimFilter = val.first),
                style: SegmentedButton.styleFrom(
                  textStyle: const TextStyle(fontSize: 11),
                  padding: const EdgeInsets.symmetric(horizontal: 8),
                ),
              ),
              const SizedBox(width: 12),
              if (Session.canEdit)
                ElevatedButton.icon(
                  onPressed: _createReimbursement,
                  icon: const Icon(Icons.add, size: 16),
                  label: const Text('Submit Claim'),
                  style: ElevatedButton.styleFrom(
                    padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 8),
                    textStyle: const TextStyle(fontSize: 12),
                  ),
                ),
            ],
          ),
        ),
        Expanded(
          child: filtered.isEmpty
              ? Center(
                  child: Column(
                    mainAxisSize: MainAxisSize.min,
                    children: [
                      Icon(Icons.receipt_long_outlined, size: 42, color: AppTheme.muted),
                      const SizedBox(height: 8),
                      Text('No reimbursement claims match the filter.',
                          style: TextStyle(color: AppTheme.muted, fontSize: 13)),
                      if (Session.canEdit) ...[
                        const SizedBox(height: 12),
                        OutlinedButton(
                          onPressed: _createReimbursement,
                          child: const Text('Submit Expense Claim'),
                        ),
                      ],
                    ],
                  ),
                )
              : ListView.separated(
                  padding: const EdgeInsets.all(20),
                  itemCount: filtered.length,
                  separatorBuilder: (_, __) => const SizedBox(height: 12),
                  itemBuilder: (context, index) {
                    final claim = filtered[index];
                    return _buildReimbursementCard(claim);
                  },
                ),
        ),
      ],
    );
  }

  Widget _buildReimbursementCard(EmployeeReimbursement claim) {
    return Container(
      decoration: BoxDecoration(
        color: AppTheme.surface,
        borderRadius: BorderRadius.circular(10),
        border: Border.all(color: AppTheme.border),
      ),
      padding: const EdgeInsets.all(16),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Row(
            children: [
              Text(
                claim.claimNumber.isNotEmpty ? claim.claimNumber : 'Claim #${claim.id}',
                style: const TextStyle(fontWeight: FontWeight.w700, fontSize: 14),
              ),
              const SizedBox(width: 8),
              _statusChip(claim.status),
              const SizedBox(width: 8),
              Container(
                padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 2),
                decoration: BoxDecoration(
                  color: AppTheme.subtle,
                  borderRadius: BorderRadius.circular(4),
                ),
                child: Text(
                  claim.category.replaceAll('_', ' '),
                  style: TextStyle(fontSize: 10.5, fontWeight: FontWeight.w600, color: AppTheme.muted),
                ),
              ),
              if (claim.isBillable) ...[
                const SizedBox(width: 6),
                Container(
                  padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 2),
                  decoration: BoxDecoration(
                    color: Colors.blue.withOpacity(0.12),
                    borderRadius: BorderRadius.circular(4),
                  ),
                  child: const Text(
                    'BILLABLE',
                    style: TextStyle(fontSize: 10, fontWeight: FontWeight.w700, color: Colors.blue),
                  ),
                ),
              ],
              const Spacer(),
              Text(
                Formatters.currency(claim.amount, currency: claim.currency.isNotEmpty ? claim.currency : _currency),
                style: const TextStyle(fontWeight: FontWeight.w700, fontSize: 16),
              ),
            ],
          ),
          const SizedBox(height: 8),
          Text(claim.title, style: const TextStyle(fontWeight: FontWeight.w600, fontSize: 13.5)),
          if (claim.description.isNotEmpty) ...[
            const SizedBox(height: 4),
            Text(claim.description, style: TextStyle(fontSize: 12, color: AppTheme.muted)),
          ],
          const SizedBox(height: 8),
          Row(
            children: [
              Text('Expense Date: ${claim.expenseDate}', style: TextStyle(fontSize: 11.5, color: AppTheme.muted)),
              if (claim.projectName.isNotEmpty) ...[
                const SizedBox(width: 12),
                Icon(Icons.business_center_outlined, size: 14, color: AppTheme.muted),
                const SizedBox(width: 4),
                Text('Project: ${claim.projectName}', style: TextStyle(fontSize: 11.5, color: AppTheme.muted)),
              ],
              if (claim.receiptUrl.isNotEmpty) ...[
                const SizedBox(width: 12),
                Icon(Icons.attachment_outlined, size: 14, color: AppTheme.accent),
                const SizedBox(width: 4),
                Text('Receipt Attached', style: TextStyle(fontSize: 11.5, color: AppTheme.accent, fontWeight: FontWeight.w600)),
              ],
            ],
          ),
          if (claim.status == 'REJECTED' && claim.rejectionReason.isNotEmpty) ...[
            const SizedBox(height: 8),
            Container(
              padding: const EdgeInsets.all(8),
              decoration: BoxDecoration(
                color: AppTheme.danger.withOpacity(0.08),
                borderRadius: BorderRadius.circular(6),
                border: Border.all(color: AppTheme.danger.withOpacity(0.2)),
              ),
              child: Row(
                children: [
                  Icon(Icons.cancel_outlined, size: 14, color: AppTheme.danger),
                  const SizedBox(width: 6),
                  Expanded(
                    child: Text('Rejection Reason: ${claim.rejectionReason}',
                        style: TextStyle(fontSize: 11.5, color: AppTheme.danger)),
                  ),
                ],
              ),
            ),
          ],
          if (claim.status == 'PAID' && claim.paidAt != null) ...[
            const SizedBox(height: 6),
            Text(
              'Paid on ${DateFormat.yMMMd().format(claim.paidAt!)} via ${claim.paymentMethod ?? 'DIRECT'} ${claim.paymentReference.isNotEmpty ? "(${claim.paymentReference})" : ""}',
              style: TextStyle(fontSize: 11.5, color: AppTheme.success, fontWeight: FontWeight.w600),
            ),
          ],
          const SizedBox(height: 12),
          Divider(height: 1, color: AppTheme.border),
          const SizedBox(height: 8),
          Row(
            mainAxisAlignment: MainAxisAlignment.end,
            children: [
              if (claim.status == 'DRAFT' && Session.canEdit) ...[
                TextButton(
                  onPressed: () => _editReimbursement(claim),
                  child: const Text('Edit', style: TextStyle(fontSize: 12)),
                ),
                const SizedBox(width: 8),
                TextButton(
                  onPressed: () => _deleteReimbursement(claim),
                  style: TextButton.styleFrom(foregroundColor: AppTheme.danger),
                  child: const Text('Delete', style: TextStyle(fontSize: 12)),
                ),
                const SizedBox(width: 8),
                ElevatedButton.icon(
                  onPressed: () => _submitReimbursement(claim),
                  icon: const Icon(Icons.send_rounded, size: 14),
                  label: const Text('Submit for Approval'),
                  style: ElevatedButton.styleFrom(
                    backgroundColor: AppTheme.accent,
                    padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 6),
                    textStyle: const TextStyle(fontSize: 12),
                  ),
                ),
              ],
              if (claim.status == 'SUBMITTED' && Session.canManage) ...[
                OutlinedButton(
                  onPressed: () => _rejectReimbursement(claim),
                  style: OutlinedButton.styleFrom(foregroundColor: AppTheme.danger),
                  child: const Text('Reject', style: TextStyle(fontSize: 12)),
                ),
                const SizedBox(width: 8),
                ElevatedButton.icon(
                  onPressed: () => _approveReimbursement(claim),
                  icon: const Icon(Icons.check, size: 14),
                  label: const Text('Approve Claim'),
                  style: ElevatedButton.styleFrom(
                    backgroundColor: AppTheme.success,
                    padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 6),
                    textStyle: const TextStyle(fontSize: 12),
                  ),
                ),
              ],
              if (claim.status == 'APPROVED' && Session.canManage) ...[
                ElevatedButton.icon(
                  onPressed: () => _payReimbursement(claim),
                  icon: const Icon(Icons.payment, size: 14),
                  label: const Text('Pay Claim'),
                  style: ElevatedButton.styleFrom(
                    backgroundColor: AppTheme.accent,
                    padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 6),
                    textStyle: const TextStyle(fontSize: 12),
                  ),
                ),
              ],
            ],
          ),
        ],
      ),
    );
  }

  Widget _statusChip(String status) {
    final (bg, fg) = switch (status) {
      'REQUESTED' || 'SUBMITTED' => (Colors.amber.shade100, Colors.amber.shade900),
      'APPROVED' => (Colors.blue.shade100, Colors.blue.shade900),
      'DISBURSED' || 'ACTIVE' => (Colors.indigo.shade100, Colors.indigo.shade900),
      'PARTIALLY_REPAID' => (Colors.purple.shade100, Colors.purple.shade900),
      'REPAID' || 'PAID' || 'PAID_OFF' => (Colors.green.shade100, Colors.green.shade900),
      'REJECTED' || 'DEFAULTED' => (Colors.red.shade100, Colors.red.shade900),
      'CANCELLED' => (Colors.grey.shade200, Colors.grey.shade700),
      _ => (AppTheme.subtle, AppTheme.muted),
    };

    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 2),
      decoration: BoxDecoration(
        color: bg,
        borderRadius: BorderRadius.circular(12),
      ),
      child: Text(
        status.replaceAll('_', ' '),
        style: TextStyle(fontSize: 10.5, fontWeight: FontWeight.w700, color: fg),
      ),
    );
  }
}

// ===========================================================================
// DIALOG: ADVANCE FORM (CREATE / EDIT)
// ===========================================================================

class _AdvanceFormDialog extends StatefulWidget {
  final int employeeId;
  final String currency;
  final EmployeeAdvance? existing;

  const _AdvanceFormDialog({
    required this.employeeId,
    required this.currency,
    this.existing,
  });

  @override
  State<_AdvanceFormDialog> createState() => _AdvanceFormDialogState();
}

class _AdvanceFormDialogState extends State<_AdvanceFormDialog> {
  final _formKey = GlobalKey<FormState>();
  late String _advanceType;
  late TextEditingController _amountCtrl;
  late TextEditingController _requestDateCtrl;
  late TextEditingController _neededByDateCtrl;
  late String _recoveryMethod;
  late TextEditingController _installmentsCtrl;
  late TextEditingController _purposeCtrl;
  late TextEditingController _notesCtrl;
  bool _saving = false;

  @override
  void initState() {
    super.initState();
    final e = widget.existing;
    _advanceType = e?.advanceType ?? 'SALARY';
    _amountCtrl = TextEditingController(text: e != null ? e.amount.toStringAsFixed(2) : '');
    _requestDateCtrl = TextEditingController(text: e?.requestDate ?? DateFormat('yyyy-MM-dd').format(DateTime.now()));
    _neededByDateCtrl = TextEditingController(text: e?.neededByDate ?? '');
    _recoveryMethod = e?.recoveryMethod ?? 'NEXT_PAYROLL';
    _installmentsCtrl = TextEditingController(text: e?.installmentsCount.toString() ?? '1');
    _purposeCtrl = TextEditingController(text: e?.purpose ?? '');
    _notesCtrl = TextEditingController(text: e?.notes ?? '');
  }

  @override
  void dispose() {
    _amountCtrl.dispose();
    _requestDateCtrl.dispose();
    _neededByDateCtrl.dispose();
    _installmentsCtrl.dispose();
    _purposeCtrl.dispose();
    _notesCtrl.dispose();
    super.dispose();
  }

  Future<void> _save() async {
    if (!_formKey.currentState!.validate()) return;
    setState(() => _saving = true);

    try {
      final amt = double.tryParse(_amountCtrl.text.trim()) ?? 0;
      final exponent = exponentForCurrency(widget.currency);
      final minor = toMinor(amt, exponent);

      final advance = EmployeeAdvance(
        id: widget.existing?.id,
        employeeId: widget.employeeId,
        advanceType: _advanceType,
        amountMinor: minor,
        currency: widget.currency,
        requestDate: _requestDateCtrl.text.trim(),
        neededByDate: _neededByDateCtrl.text.trim().isEmpty ? null : _neededByDateCtrl.text.trim(),
        recoveryMethod: _recoveryMethod,
        installmentsCount: int.tryParse(_installmentsCtrl.text.trim()) ?? 1,
        purpose: _purposeCtrl.text.trim(),
        notes: _notesCtrl.text.trim(),
      );

      await Database.saveAdvance(advance);
      if (mounted) Navigator.pop(context, true);
    } catch (e) {
      if (mounted) showSnack(context, 'Failed to save advance: $e');
    } finally {
      if (mounted) setState(() => _saving = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final isEdit = widget.existing != null;
    return Dialog(
      shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(12)),
      child: ConstrainedBox(
        constraints: const BoxConstraints(maxWidth: 520),
        child: Padding(
          padding: const EdgeInsets.all(24),
          child: Form(
            key: _formKey,
            child: SingleChildScrollView(
              child: Column(
                mainAxisSize: MainAxisSize.min,
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text(
                    isEdit ? 'Edit Advance Request' : 'Request Advance',
                    style: const TextStyle(fontSize: 18, fontWeight: FontWeight.w700),
                  ),
                  const SizedBox(height: 16),
                  DropdownButtonFormField<String>(
                    value: _advanceType,
                    decoration: const InputDecoration(labelText: 'Advance Type'),
                    items: const [
                      DropdownMenuItem(value: 'SALARY', child: Text('Salary Advance')),
                      DropdownMenuItem(value: 'TRAVEL', child: Text('Travel / Field Advance')),
                      DropdownMenuItem(value: 'EMERGENCY', child: Text('Emergency Relief')),
                      DropdownMenuItem(value: 'SITE_DISBURSEMENT', child: Text('Site Disbursement')),
                      DropdownMenuItem(value: 'OTHER', child: Text('Other')),
                    ],
                    onChanged: (val) {
                      if (val != null) setState(() => _advanceType = val);
                    },
                  ),
                  const SizedBox(height: 12),
                  TextFormField(
                    controller: _amountCtrl,
                    decoration: InputDecoration(
                      labelText: 'Amount (${widget.currency})',
                      prefixText: '${widget.currency} ',
                    ),
                    keyboardType: const TextInputType.numberWithOptions(decimal: true),
                    validator: (v) {
                      final n = double.tryParse(v?.trim() ?? '');
                      if (n == null || n <= 0) return 'Enter a valid amount';
                      return null;
                    },
                  ),
                  const SizedBox(height: 12),
                  Row(
                    children: [
                      Expanded(
                        child: TextFormField(
                          controller: _requestDateCtrl,
                          decoration: const InputDecoration(labelText: 'Request Date (YYYY-MM-DD)'),
                          validator: (v) => v == null || v.trim().isEmpty ? 'Required' : null,
                        ),
                      ),
                      const SizedBox(width: 12),
                      Expanded(
                        child: TextFormField(
                          controller: _neededByDateCtrl,
                          decoration: const InputDecoration(labelText: 'Needed By Date (Optional)'),
                        ),
                      ),
                    ],
                  ),
                  const SizedBox(height: 12),
                  DropdownButtonFormField<String>(
                    value: _recoveryMethod,
                    decoration: const InputDecoration(labelText: 'Recovery Method'),
                    items: const [
                      DropdownMenuItem(value: 'NEXT_PAYROLL', child: Text('Deduct from Next Payroll')),
                      DropdownMenuItem(value: 'INSTALLMENTS', child: Text('Deduct via Installments')),
                      DropdownMenuItem(value: 'DIRECT', child: Text('Direct Cash / Bank Repayment')),
                    ],
                    onChanged: (val) {
                      if (val != null) setState(() => _recoveryMethod = val);
                    },
                  ),
                  if (_recoveryMethod == 'INSTALLMENTS') ...[
                    const SizedBox(height: 12),
                    TextFormField(
                      controller: _installmentsCtrl,
                      decoration: const InputDecoration(labelText: 'Number of Installments'),
                      keyboardType: TextInputType.number,
                      validator: (v) {
                        final n = int.tryParse(v?.trim() ?? '');
                        if (n == null || n <= 0) return 'Must be >= 1';
                        return null;
                      },
                    ),
                  ],
                  const SizedBox(height: 12),
                  TextFormField(
                    controller: _purposeCtrl,
                    decoration: const InputDecoration(labelText: 'Purpose / Reason'),
                    validator: (v) => v == null || v.trim().isEmpty ? 'Please specify purpose' : null,
                  ),
                  const SizedBox(height: 12),
                  TextFormField(
                    controller: _notesCtrl,
                    decoration: const InputDecoration(labelText: 'Additional Notes (Optional)'),
                    maxLines: 2,
                  ),
                  const SizedBox(height: 20),
                  Row(
                    mainAxisAlignment: MainAxisAlignment.end,
                    children: [
                      TextButton(
                        onPressed: () => Navigator.pop(context),
                        child: const Text('Cancel'),
                      ),
                      const SizedBox(width: 12),
                      ElevatedButton(
                        onPressed: _saving ? null : _save,
                        child: Text(_saving ? 'Saving…' : (isEdit ? 'Save Changes' : 'Submit Request')),
                      ),
                    ],
                  ),
                ],
              ),
            ),
          ),
        ),
      ),
    );
  }
}

// ===========================================================================
// DIALOG: ADVANCE DISBURSE
// ===========================================================================

class _DisburseAdvanceDialog extends StatefulWidget {
  final EmployeeAdvance advance;
  final String currency;

  const _DisburseAdvanceDialog({required this.advance, required this.currency});

  @override
  State<_DisburseAdvanceDialog> createState() => _DisburseAdvanceDialogState();
}

class _DisburseAdvanceDialogState extends State<_DisburseAdvanceDialog> {
  late TextEditingController _dateCtrl;
  late TextEditingController _refCtrl;
  late TextEditingController _notesCtrl;
  bool _saving = false;

  @override
  void initState() {
    super.initState();
    _dateCtrl = TextEditingController(text: DateFormat('yyyy-MM-dd').format(DateTime.now()));
    _refCtrl = TextEditingController();
    _notesCtrl = TextEditingController();
  }

  @override
  void dispose() {
    _dateCtrl.dispose();
    _refCtrl.dispose();
    _notesCtrl.dispose();
    super.dispose();
  }

  Future<void> _disburse() async {
    setState(() => _saving = true);
    try {
      await Database.disburseAdvance(
        widget.advance.id!,
        disbursedDate: _dateCtrl.text.trim(),
        paymentReference: _refCtrl.text.trim(),
        notes: _notesCtrl.text.trim(),
      );
      if (mounted) Navigator.pop(context, true);
    } catch (e) {
      if (mounted) showSnack(context, 'Failed to disburse: $e');
    } finally {
      if (mounted) setState(() => _saving = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    return Dialog(
      shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(12)),
      child: ConstrainedBox(
        constraints: const BoxConstraints(maxWidth: 460),
        child: Padding(
          padding: const EdgeInsets.all(24),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              const Text('Disburse Advance', style: TextStyle(fontSize: 18, fontWeight: FontWeight.w700)),
              const SizedBox(height: 8),
              Text(
                'Disbursing ${Formatters.currency(widget.advance.amount, currency: widget.advance.currency.isNotEmpty ? widget.advance.currency : widget.currency)} to employee. This creates an auditable DEBIT transaction in the ledger.',
                style: TextStyle(fontSize: 12.5, color: AppTheme.muted),
              ),
              const SizedBox(height: 16),
              TextFormField(
                controller: _dateCtrl,
                decoration: const InputDecoration(labelText: 'Disbursal Date (YYYY-MM-DD)'),
              ),
              const SizedBox(height: 12),
              TextFormField(
                controller: _refCtrl,
                decoration: const InputDecoration(
                  labelText: 'Payment Reference (UTR / Check # / Voucher)',
                ),
              ),
              const SizedBox(height: 12),
              TextFormField(
                controller: _notesCtrl,
                decoration: const InputDecoration(labelText: 'Notes (Optional)'),
              ),
              const SizedBox(height: 20),
              Row(
                mainAxisAlignment: MainAxisAlignment.end,
                children: [
                  TextButton(onPressed: () => Navigator.pop(context), child: const Text('Cancel')),
                  const SizedBox(width: 12),
                  ElevatedButton(
                    onPressed: _saving ? null : _disburse,
                    style: ElevatedButton.styleFrom(backgroundColor: AppTheme.accent),
                    child: Text(_saving ? 'Disbursing…' : 'Confirm Disbursal'),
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

// ===========================================================================
// DIALOG: ADVANCE REPAY
// ===========================================================================

class _RepayAdvanceDialog extends StatefulWidget {
  final EmployeeAdvance advance;
  final String currency;

  const _RepayAdvanceDialog({required this.advance, required this.currency});

  @override
  State<_RepayAdvanceDialog> createState() => _RepayAdvanceDialogState();
}

class _RepayAdvanceDialogState extends State<_RepayAdvanceDialog> {
  final _formKey = GlobalKey<FormState>();
  late TextEditingController _amountCtrl;
  late TextEditingController _dateCtrl;
  late TextEditingController _refCtrl;
  late TextEditingController _notesCtrl;
  bool _saving = false;

  @override
  void initState() {
    super.initState();
    _amountCtrl = TextEditingController(text: widget.advance.remainingAmount.toStringAsFixed(2));
    _dateCtrl = TextEditingController(text: DateFormat('yyyy-MM-dd').format(DateTime.now()));
    _refCtrl = TextEditingController();
    _notesCtrl = TextEditingController();
  }

  @override
  void dispose() {
    _amountCtrl.dispose();
    _dateCtrl.dispose();
    _refCtrl.dispose();
    _notesCtrl.dispose();
    super.dispose();
  }

  Future<void> _repay() async {
    if (!_formKey.currentState!.validate()) return;
    setState(() => _saving = true);

    try {
      final amt = double.tryParse(_amountCtrl.text.trim()) ?? 0;
      final exponent = exponentForCurrency(widget.advance.currency.isNotEmpty ? widget.advance.currency : widget.currency);
      final minor = toMinor(amt, exponent);

      await Database.repayAdvance(
        widget.advance.id!,
        amountMinor: minor,
        repaidDate: _dateCtrl.text.trim(),
        paymentReference: _refCtrl.text.trim(),
        notes: _notesCtrl.text.trim(),
      );
      if (mounted) Navigator.pop(context, true);
    } catch (e) {
      if (mounted) showSnack(context, 'Failed to record repayment: $e');
    } finally {
      if (mounted) setState(() => _saving = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    return Dialog(
      shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(12)),
      child: ConstrainedBox(
        constraints: const BoxConstraints(maxWidth: 460),
        child: Padding(
          padding: const EdgeInsets.all(24),
          child: Form(
            key: _formKey,
            child: Column(
              mainAxisSize: MainAxisSize.min,
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                const Text('Record Advance Repayment', style: TextStyle(fontSize: 18, fontWeight: FontWeight.w700)),
                const SizedBox(height: 8),
                Text(
                  'Outstanding Balance: ${Formatters.currency(widget.advance.remainingAmount, currency: widget.advance.currency.isNotEmpty ? widget.advance.currency : widget.currency)}',
                  style: TextStyle(fontSize: 13, fontWeight: FontWeight.w600, color: AppTheme.accent),
                ),
                const SizedBox(height: 16),
                TextFormField(
                  controller: _amountCtrl,
                  decoration: InputDecoration(
                    labelText: 'Repayment Amount',
                    prefixText: '${widget.currency} ',
                  ),
                  keyboardType: const TextInputType.numberWithOptions(decimal: true),
                  validator: (v) {
                    final n = double.tryParse(v?.trim() ?? '');
                    if (n == null || n <= 0) return 'Enter a valid amount';
                    if (n > widget.advance.remainingAmount + 0.01) {
                      return 'Cannot exceed outstanding balance';
                    }
                    return null;
                  },
                ),
                const SizedBox(height: 12),
                TextFormField(
                  controller: _dateCtrl,
                  decoration: const InputDecoration(labelText: 'Repayment Date (YYYY-MM-DD)'),
                ),
                const SizedBox(height: 12),
                TextFormField(
                  controller: _refCtrl,
                  decoration: const InputDecoration(labelText: 'Payment Reference (Receipt / UTR #)'),
                ),
                const SizedBox(height: 12),
                TextFormField(
                  controller: _notesCtrl,
                  decoration: const InputDecoration(labelText: 'Notes (Optional)'),
                ),
                const SizedBox(height: 20),
                Row(
                  mainAxisAlignment: MainAxisAlignment.end,
                  children: [
                    TextButton(onPressed: () => Navigator.pop(context), child: const Text('Cancel')),
                    const SizedBox(width: 12),
                    ElevatedButton(
                      onPressed: _saving ? null : _repay,
                      style: ElevatedButton.styleFrom(backgroundColor: AppTheme.success),
                      child: Text(_saving ? 'Recording…' : 'Record Repayment'),
                    ),
                  ],
                ),
              ],
            ),
          ),
        ),
      ),
    );
  }
}

// ===========================================================================
// DIALOG: LOAN FORM (CREATE / EDIT)
// ===========================================================================

class _LoanFormDialog extends StatefulWidget {
  final int employeeId;
  final String currency;
  final EmployeeLoan? existing;

  const _LoanFormDialog({
    required this.employeeId,
    required this.currency,
    this.existing,
  });

  @override
  State<_LoanFormDialog> createState() => _LoanFormDialogState();
}

class _LoanFormDialogState extends State<_LoanFormDialog> {
  final _formKey = GlobalKey<FormState>();
  late String _loanType;
  late TextEditingController _principalCtrl;
  late TextEditingController _interestCtrl;
  late TextEditingController _termCtrl;
  late TextEditingController _requestDateCtrl;
  late TextEditingController _startDeductionDateCtrl;
  late TextEditingController _purposeCtrl;
  late TextEditingController _notesCtrl;
  bool _saving = false;

  double _computedEmi = 0.0;
  double _computedTotalRepayable = 0.0;

  @override
  void initState() {
    super.initState();
    final e = widget.existing;
    _loanType = e?.loanType ?? 'PERSONAL';
    _principalCtrl = TextEditingController(text: e != null ? e.principalAmount.toStringAsFixed(2) : '');
    _interestCtrl = TextEditingController(text: e != null ? e.interestRatePercent.toString() : '0.0');
    _termCtrl = TextEditingController(text: e != null ? e.termMonths.toString() : '12');
    _requestDateCtrl = TextEditingController(text: e?.requestDate ?? DateFormat('yyyy-MM-dd').format(DateTime.now()));
    _startDeductionDateCtrl = TextEditingController(text: e?.startDeductionDate ?? '');
    _purposeCtrl = TextEditingController(text: e?.purpose ?? '');
    _notesCtrl = TextEditingController(text: e?.notes ?? '');

    _principalCtrl.addListener(_recalculateEmi);
    _interestCtrl.addListener(_recalculateEmi);
    _termCtrl.addListener(_recalculateEmi);
    _recalculateEmi();
  }

  void _recalculateEmi() {
    final p = double.tryParse(_principalCtrl.text.trim()) ?? 0;
    final r = (double.tryParse(_interestCtrl.text.trim()) ?? 0) / 100.0;
    final n = int.tryParse(_termCtrl.text.trim()) ?? 12;

    if (p <= 0 || n <= 0) {
      setState(() {
        _computedEmi = 0.0;
        _computedTotalRepayable = 0.0;
      });
      return;
    }

    if (r == 0) {
      setState(() {
        _computedEmi = p / n;
        _computedTotalRepayable = p;
      });
    } else {
      final monthlyRate = r / 12.0;
      // standard amortization formula
      final factor = (1.0 + monthlyRate);
      double fPow = 1.0;
      for (int i = 0; i < n; i++) {
        fPow *= factor;
      }
      final emi = (p * monthlyRate * fPow) / (fPow - 1.0);
      setState(() {
        _computedEmi = emi;
        _computedTotalRepayable = emi * n;
      });
    }
  }

  @override
  void dispose() {
    _principalCtrl.dispose();
    _interestCtrl.dispose();
    _termCtrl.dispose();
    _requestDateCtrl.dispose();
    _startDeductionDateCtrl.dispose();
    _purposeCtrl.dispose();
    _notesCtrl.dispose();
    super.dispose();
  }

  Future<void> _save() async {
    if (!_formKey.currentState!.validate()) return;
    setState(() => _saving = true);

    try {
      final p = double.tryParse(_principalCtrl.text.trim()) ?? 0;
      final exponent = exponentForCurrency(widget.currency);
      final minor = toMinor(p, exponent);

      final loan = EmployeeLoan(
        id: widget.existing?.id,
        employeeId: widget.employeeId,
        loanType: _loanType,
        principalAmountMinor: minor,
        interestRatePercent: double.tryParse(_interestCtrl.text.trim()) ?? 0.0,
        termMonths: int.tryParse(_termCtrl.text.trim()) ?? 12,
        currency: widget.currency,
        requestDate: _requestDateCtrl.text.trim(),
        startDeductionDate: _startDeductionDateCtrl.text.trim().isEmpty ? null : _startDeductionDateCtrl.text.trim(),
        purpose: _purposeCtrl.text.trim(),
        notes: _notesCtrl.text.trim(),
      );

      await Database.saveLoan(loan);
      if (mounted) Navigator.pop(context, true);
    } catch (e) {
      if (mounted) showSnack(context, 'Failed to save loan: $e');
    } finally {
      if (mounted) setState(() => _saving = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final isEdit = widget.existing != null;
    return Dialog(
      shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(12)),
      child: ConstrainedBox(
        constraints: const BoxConstraints(maxWidth: 520),
        child: Padding(
          padding: const EdgeInsets.all(24),
          child: Form(
            key: _formKey,
            child: SingleChildScrollView(
              child: Column(
                mainAxisSize: MainAxisSize.min,
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text(
                    isEdit ? 'Edit Loan Application' : 'Apply for Employee Loan',
                    style: const TextStyle(fontSize: 18, fontWeight: FontWeight.w700),
                  ),
                  const SizedBox(height: 16),
                  DropdownButtonFormField<String>(
                    value: _loanType,
                    decoration: const InputDecoration(labelText: 'Loan Type'),
                    items: const [
                      DropdownMenuItem(value: 'PERSONAL', child: Text('Personal Loan')),
                      DropdownMenuItem(value: 'HOUSING', child: Text('Housing / Rent Assistance')),
                      DropdownMenuItem(value: 'VEHICLE', child: Text('Vehicle Purchase / Repair')),
                      DropdownMenuItem(value: 'EDUCATION', child: Text('Education Assistance')),
                      DropdownMenuItem(value: 'EMERGENCY', child: Text('Medical / Family Emergency')),
                      DropdownMenuItem(value: 'OTHER', child: Text('Other')),
                    ],
                    onChanged: (val) {
                      if (val != null) setState(() => _loanType = val);
                    },
                  ),
                  const SizedBox(height: 12),
                  TextFormField(
                    controller: _principalCtrl,
                    decoration: InputDecoration(
                      labelText: 'Principal Amount (${widget.currency})',
                      prefixText: '${widget.currency} ',
                    ),
                    keyboardType: const TextInputType.numberWithOptions(decimal: true),
                    validator: (v) {
                      final n = double.tryParse(v?.trim() ?? '');
                      if (n == null || n <= 0) return 'Enter a valid amount';
                      return null;
                    },
                  ),
                  const SizedBox(height: 12),
                  Row(
                    children: [
                      Expanded(
                        child: TextFormField(
                          controller: _interestCtrl,
                          decoration: const InputDecoration(
                            labelText: 'Annual Interest %',
                            suffixText: '%',
                          ),
                          keyboardType: const TextInputType.numberWithOptions(decimal: true),
                          validator: (v) {
                            final n = double.tryParse(v?.trim() ?? '');
                            if (n == null || n < 0) return '>= 0.0%';
                            return null;
                          },
                        ),
                      ),
                      const SizedBox(width: 12),
                      Expanded(
                        child: TextFormField(
                          controller: _termCtrl,
                          decoration: const InputDecoration(
                            labelText: 'Term (Months)',
                            suffixText: 'mos',
                          ),
                          keyboardType: TextInputType.number,
                          validator: (v) {
                            final n = int.tryParse(v?.trim() ?? '');
                            if (n == null || n <= 0) return '>= 1 month';
                            return null;
                          },
                        ),
                      ),
                    ],
                  ),
                  const SizedBox(height: 14),
                  // Live EMI Preview Banner
                  Container(
                    padding: const EdgeInsets.all(12),
                    decoration: BoxDecoration(
                      color: AppTheme.subtle,
                      borderRadius: BorderRadius.circular(8),
                      border: Border.all(color: AppTheme.border),
                    ),
                    child: Row(
                      children: [
                        Expanded(
                          child: Column(
                            crossAxisAlignment: CrossAxisAlignment.start,
                            children: [
                              Text('Computed Monthly EMI', style: TextStyle(fontSize: 11, color: AppTheme.muted)),
                              const SizedBox(height: 2),
                              Text(
                                Formatters.currency(_computedEmi, currency: widget.currency),
                                style: TextStyle(fontSize: 15, fontWeight: FontWeight.w700, color: AppTheme.accent),
                              ),
                            ],
                          ),
                        ),
                        Expanded(
                          child: Column(
                            crossAxisAlignment: CrossAxisAlignment.start,
                            children: [
                              Text('Total Repayable', style: TextStyle(fontSize: 11, color: AppTheme.muted)),
                              const SizedBox(height: 2),
                              Text(
                                Formatters.currency(_computedTotalRepayable, currency: widget.currency),
                                style: TextStyle(fontSize: 15, fontWeight: FontWeight.w700, color: AppTheme.text),
                              ),
                            ],
                          ),
                        ),
                      ],
                    ),
                  ),
                  const SizedBox(height: 14),
                  Row(
                    children: [
                      Expanded(
                        child: TextFormField(
                          controller: _requestDateCtrl,
                          decoration: const InputDecoration(labelText: 'Request Date'),
                          validator: (v) => v == null || v.trim().isEmpty ? 'Required' : null,
                        ),
                      ),
                      const SizedBox(width: 12),
                      Expanded(
                        child: TextFormField(
                          controller: _startDeductionDateCtrl,
                          decoration: const InputDecoration(labelText: 'Start Deduction (YYYY-MM-DD)'),
                        ),
                      ),
                    ],
                  ),
                  const SizedBox(height: 12),
                  TextFormField(
                    controller: _purposeCtrl,
                    decoration: const InputDecoration(labelText: 'Purpose / Reason'),
                    validator: (v) => v == null || v.trim().isEmpty ? 'Required' : null,
                  ),
                  const SizedBox(height: 12),
                  TextFormField(
                    controller: _notesCtrl,
                    decoration: const InputDecoration(labelText: 'Notes (Optional)'),
                    maxLines: 2,
                  ),
                  const SizedBox(height: 20),
                  Row(
                    mainAxisAlignment: MainAxisAlignment.end,
                    children: [
                      TextButton(onPressed: () => Navigator.pop(context), child: const Text('Cancel')),
                      const SizedBox(width: 12),
                      ElevatedButton(
                        onPressed: _saving ? null : _save,
                        child: Text(_saving ? 'Saving…' : (isEdit ? 'Save Changes' : 'Submit Loan Application')),
                      ),
                    ],
                  ),
                ],
              ),
            ),
          ),
        ),
      ),
    );
  }
}

// ===========================================================================
// DIALOG: LOAN DISBURSE
// ===========================================================================

class _DisburseLoanDialog extends StatefulWidget {
  final EmployeeLoan loan;
  final String currency;

  const _DisburseLoanDialog({required this.loan, required this.currency});

  @override
  State<_DisburseLoanDialog> createState() => _DisburseLoanDialogState();
}

class _DisburseLoanDialogState extends State<_DisburseLoanDialog> {
  late TextEditingController _dateCtrl;
  late TextEditingController _startDeductionCtrl;
  late TextEditingController _refCtrl;
  late TextEditingController _notesCtrl;
  bool _saving = false;

  @override
  void initState() {
    super.initState();
    _dateCtrl = TextEditingController(text: DateFormat('yyyy-MM-dd').format(DateTime.now()));
    _startDeductionCtrl = TextEditingController(text: widget.loan.startDeductionDate ?? '');
    _refCtrl = TextEditingController();
    _notesCtrl = TextEditingController();
  }

  @override
  void dispose() {
    _dateCtrl.dispose();
    _startDeductionCtrl.dispose();
    _refCtrl.dispose();
    _notesCtrl.dispose();
    super.dispose();
  }

  Future<void> _disburse() async {
    setState(() => _saving = true);
    try {
      await Database.disburseLoan(
        widget.loan.id!,
        disbursedDate: _dateCtrl.text.trim(),
        startDeductionDate: _startDeductionCtrl.text.trim().isEmpty ? null : _startDeductionCtrl.text.trim(),
        paymentReference: _refCtrl.text.trim(),
        notes: _notesCtrl.text.trim(),
      );
      if (mounted) Navigator.pop(context, true);
    } catch (e) {
      if (mounted) showSnack(context, 'Failed to disburse loan: $e');
    } finally {
      if (mounted) setState(() => _saving = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    return Dialog(
      shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(12)),
      child: ConstrainedBox(
        constraints: const BoxConstraints(maxWidth: 460),
        child: Padding(
          padding: const EdgeInsets.all(24),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              const Text('Disburse & Activate Loan', style: TextStyle(fontSize: 18, fontWeight: FontWeight.w700)),
              const SizedBox(height: 8),
              Text(
                'Disbursing ${Formatters.currency(widget.loan.principalAmount, currency: widget.loan.currency.isNotEmpty ? widget.loan.currency : widget.currency)} to employee. Loan becomes ACTIVE with scheduled monthly EMI of ${Formatters.currency(widget.loan.monthlyInstallment, currency: widget.loan.currency.isNotEmpty ? widget.loan.currency : widget.currency)}.',
                style: TextStyle(fontSize: 12.5, color: AppTheme.muted),
              ),
              const SizedBox(height: 16),
              TextFormField(
                controller: _dateCtrl,
                decoration: const InputDecoration(labelText: 'Disbursal Date (YYYY-MM-DD)'),
              ),
              const SizedBox(height: 12),
              TextFormField(
                controller: _startDeductionCtrl,
                decoration: const InputDecoration(labelText: 'First Deduction Date (YYYY-MM-DD)'),
              ),
              const SizedBox(height: 12),
              TextFormField(
                controller: _refCtrl,
                decoration: const InputDecoration(labelText: 'Payment Reference (UTR / Check #)'),
              ),
              const SizedBox(height: 12),
              TextFormField(
                controller: _notesCtrl,
                decoration: const InputDecoration(labelText: 'Notes (Optional)'),
              ),
              const SizedBox(height: 20),
              Row(
                mainAxisAlignment: MainAxisAlignment.end,
                children: [
                  TextButton(onPressed: () => Navigator.pop(context), child: const Text('Cancel')),
                  const SizedBox(width: 12),
                  ElevatedButton(
                    onPressed: _saving ? null : _disburse,
                    style: ElevatedButton.styleFrom(backgroundColor: AppTheme.accent),
                    child: Text(_saving ? 'Activating…' : 'Activate Loan'),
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

// ===========================================================================
// DIALOG: LOAN REPAY
// ===========================================================================

class _RepayLoanDialog extends StatefulWidget {
  final EmployeeLoan loan;
  final String currency;

  const _RepayLoanDialog({required this.loan, required this.currency});

  @override
  State<_RepayLoanDialog> createState() => _RepayLoanDialogState();
}

class _RepayLoanDialogState extends State<_RepayLoanDialog> {
  final _formKey = GlobalKey<FormState>();
  late TextEditingController _amountCtrl;
  late TextEditingController _dateCtrl;
  late TextEditingController _refCtrl;
  late TextEditingController _notesCtrl;
  bool _saving = false;

  @override
  void initState() {
    super.initState();
    // Default to monthly EMI, or remaining balance if less
    final suggested = widget.loan.monthlyInstallment > widget.loan.balance
        ? widget.loan.balance
        : widget.loan.monthlyInstallment;
    _amountCtrl = TextEditingController(text: suggested.toStringAsFixed(2));
    _dateCtrl = TextEditingController(text: DateFormat('yyyy-MM-dd').format(DateTime.now()));
    _refCtrl = TextEditingController();
    _notesCtrl = TextEditingController();
  }

  @override
  void dispose() {
    _amountCtrl.dispose();
    _dateCtrl.dispose();
    _refCtrl.dispose();
    _notesCtrl.dispose();
    super.dispose();
  }

  Future<void> _repay() async {
    if (!_formKey.currentState!.validate()) return;
    setState(() => _saving = true);

    try {
      final amt = double.tryParse(_amountCtrl.text.trim()) ?? 0;
      final exponent = exponentForCurrency(widget.loan.currency.isNotEmpty ? widget.loan.currency : widget.currency);
      final minor = toMinor(amt, exponent);

      await Database.repayLoan(
        widget.loan.id!,
        amountMinor: minor,
        repaidDate: _dateCtrl.text.trim(),
        paymentReference: _refCtrl.text.trim(),
        notes: _notesCtrl.text.trim(),
      );
      if (mounted) Navigator.pop(context, true);
    } catch (e) {
      if (mounted) showSnack(context, 'Failed to record loan repayment: $e');
    } finally {
      if (mounted) setState(() => _saving = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    return Dialog(
      shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(12)),
      child: ConstrainedBox(
        constraints: const BoxConstraints(maxWidth: 460),
        child: Padding(
          padding: const EdgeInsets.all(24),
          child: Form(
            key: _formKey,
            child: Column(
              mainAxisSize: MainAxisSize.min,
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                const Text('Record Loan EMI / Repayment', style: TextStyle(fontSize: 18, fontWeight: FontWeight.w700)),
                const SizedBox(height: 8),
                Row(
                  children: [
                    Text('Outstanding: ', style: TextStyle(fontSize: 12.5, color: AppTheme.muted)),
                    Text(
                      Formatters.currency(widget.loan.balance, currency: widget.loan.currency.isNotEmpty ? widget.loan.currency : widget.currency),
                      style: TextStyle(fontSize: 13, fontWeight: FontWeight.w700, color: AppTheme.accent),
                    ),
                    const SizedBox(width: 14),
                    Text('Standard EMI: ', style: TextStyle(fontSize: 12.5, color: AppTheme.muted)),
                    Text(
                      Formatters.currency(widget.loan.monthlyInstallment, currency: widget.loan.currency.isNotEmpty ? widget.loan.currency : widget.currency),
                      style: TextStyle(fontSize: 13, fontWeight: FontWeight.w600, color: AppTheme.text),
                    ),
                  ],
                ),
                const SizedBox(height: 16),
                TextFormField(
                  controller: _amountCtrl,
                  decoration: InputDecoration(
                    labelText: 'Installment Amount',
                    prefixText: '${widget.currency} ',
                  ),
                  keyboardType: const TextInputType.numberWithOptions(decimal: true),
                  validator: (v) {
                    final n = double.tryParse(v?.trim() ?? '');
                    if (n == null || n <= 0) return 'Enter a valid amount';
                    if (n > widget.loan.balance + 0.01) {
                      return 'Cannot exceed outstanding balance';
                    }
                    return null;
                  },
                ),
                const SizedBox(height: 12),
                TextFormField(
                  controller: _dateCtrl,
                  decoration: const InputDecoration(labelText: 'Payment Date (YYYY-MM-DD)'),
                ),
                const SizedBox(height: 12),
                TextFormField(
                  controller: _refCtrl,
                  decoration: const InputDecoration(labelText: 'Payment Reference (Payroll Ref / Receipt #)'),
                ),
                const SizedBox(height: 12),
                TextFormField(
                  controller: _notesCtrl,
                  decoration: const InputDecoration(labelText: 'Notes (Optional)'),
                ),
                const SizedBox(height: 20),
                Row(
                  mainAxisAlignment: MainAxisAlignment.end,
                  children: [
                    TextButton(onPressed: () => Navigator.pop(context), child: const Text('Cancel')),
                    const SizedBox(width: 12),
                    ElevatedButton(
                      onPressed: _saving ? null : _repay,
                      style: ElevatedButton.styleFrom(backgroundColor: AppTheme.success),
                      child: Text(_saving ? 'Recording…' : 'Record Repayment'),
                    ),
                  ],
                ),
              ],
            ),
          ),
        ),
      ),
    );
  }
}

// ===========================================================================
// DIALOG: REIMBURSEMENT FORM (CREATE / EDIT)
// ===========================================================================

class _ReimbursementFormDialog extends StatefulWidget {
  final int employeeId;
  final String currency;
  final EmployeeReimbursement? existing;

  const _ReimbursementFormDialog({
    required this.employeeId,
    required this.currency,
    this.existing,
  });

  @override
  State<_ReimbursementFormDialog> createState() => _ReimbursementFormDialogState();
}

class _ReimbursementFormDialogState extends State<_ReimbursementFormDialog> {
  final _formKey = GlobalKey<FormState>();
  late String _category;
  late TextEditingController _titleCtrl;
  late TextEditingController _descriptionCtrl;
  late TextEditingController _amountCtrl;
  late TextEditingController _expenseDateCtrl;
  late TextEditingController _receiptUrlCtrl;
  late TextEditingController _notesCtrl;
  int? _projectId;
  bool _isBillable = false;
  bool _saving = false;

  List<Project> _projects = [];

  @override
  void initState() {
    super.initState();
    final e = widget.existing;
    _category = e?.category ?? 'TRAVEL';
    _titleCtrl = TextEditingController(text: e?.title ?? '');
    _descriptionCtrl = TextEditingController(text: e?.description ?? '');
    _amountCtrl = TextEditingController(text: e != null ? e.amount.toStringAsFixed(2) : '');
    _expenseDateCtrl = TextEditingController(text: e?.expenseDate ?? DateFormat('yyyy-MM-dd').format(DateTime.now()));
    _receiptUrlCtrl = TextEditingController(text: e?.receiptUrl ?? '');
    _notesCtrl = TextEditingController(text: e?.notes ?? '');
    _projectId = e?.projectId;
    _isBillable = e?.isBillable ?? false;

    _loadProjects();
  }

  Future<void> _loadProjects() async {
    try {
      final list = await Database.listProjects();
      if (mounted) setState(() => _projects = list);
    } catch (_) {}
  }

  @override
  void dispose() {
    _titleCtrl.dispose();
    _descriptionCtrl.dispose();
    _amountCtrl.dispose();
    _expenseDateCtrl.dispose();
    _receiptUrlCtrl.dispose();
    _notesCtrl.dispose();
    super.dispose();
  }

  Future<void> _save() async {
    if (!_formKey.currentState!.validate()) return;
    setState(() => _saving = true);

    try {
      final amt = double.tryParse(_amountCtrl.text.trim()) ?? 0;
      final exponent = exponentForCurrency(widget.currency);
      final minor = toMinor(amt, exponent);

      final claim = EmployeeReimbursement(
        id: widget.existing?.id,
        employeeId: widget.employeeId,
        category: _category,
        title: _titleCtrl.text.trim(),
        description: _descriptionCtrl.text.trim(),
        amountMinor: minor,
        currency: widget.currency,
        expenseDate: _expenseDateCtrl.text.trim(),
        receiptUrl: _receiptUrlCtrl.text.trim(),
        projectId: _projectId,
        isBillable: _isBillable,
        notes: _notesCtrl.text.trim(),
      );

      await Database.saveReimbursement(claim);
      if (mounted) Navigator.pop(context, true);
    } catch (e) {
      if (mounted) showSnack(context, 'Failed to save claim: $e');
    } finally {
      if (mounted) setState(() => _saving = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final isEdit = widget.existing != null;
    return Dialog(
      shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(12)),
      child: ConstrainedBox(
        constraints: const BoxConstraints(maxWidth: 520),
        child: Padding(
          padding: const EdgeInsets.all(24),
          child: Form(
            key: _formKey,
            child: SingleChildScrollView(
              child: Column(
                mainAxisSize: MainAxisSize.min,
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text(
                    isEdit ? 'Edit Reimbursement Claim' : 'Submit Out-of-Pocket Expense Claim',
                    style: const TextStyle(fontSize: 18, fontWeight: FontWeight.w700),
                  ),
                  const SizedBox(height: 16),
                  DropdownButtonFormField<String>(
                    value: _category,
                    decoration: const InputDecoration(labelText: 'Expense Category'),
                    items: const [
                      DropdownMenuItem(value: 'TRAVEL', child: Text('Travel & Transit')),
                      DropdownMenuItem(value: 'FUEL', child: Text('Fuel & Mileage')),
                      DropdownMenuItem(value: 'MEALS', child: Text('Meals & Per Diem')),
                      DropdownMenuItem(value: 'LODGING', child: Text('Hotel / Lodging')),
                      DropdownMenuItem(value: 'TOOLS_MATERIALS', child: Text('Tools, Hardware & Site Materials')),
                      DropdownMenuItem(value: 'CLIENT_ENTERTAINMENT', child: Text('Client Entertainment / Meeting')),
                      DropdownMenuItem(value: 'MEDICAL', child: Text('Medical Expense')),
                      DropdownMenuItem(value: 'OTHER', child: Text('Other Expense')),
                    ],
                    onChanged: (val) {
                      if (val != null) setState(() => _category = val);
                    },
                  ),
                  const SizedBox(height: 12),
                  TextFormField(
                    controller: _titleCtrl,
                    decoration: const InputDecoration(labelText: 'Claim Title (e.g. Site Visit Cab Fare)'),
                    validator: (v) => v == null || v.trim().isEmpty ? 'Required' : null,
                  ),
                  const SizedBox(height: 12),
                  Row(
                    children: [
                      Expanded(
                        child: TextFormField(
                          controller: _amountCtrl,
                          decoration: InputDecoration(
                            labelText: 'Amount (${widget.currency})',
                            prefixText: '${widget.currency} ',
                          ),
                          keyboardType: const TextInputType.numberWithOptions(decimal: true),
                          validator: (v) {
                            final n = double.tryParse(v?.trim() ?? '');
                            if (n == null || n <= 0) return 'Enter a valid amount';
                            return null;
                          },
                        ),
                      ),
                      const SizedBox(width: 12),
                      Expanded(
                        child: TextFormField(
                          controller: _expenseDateCtrl,
                          decoration: const InputDecoration(labelText: 'Date Incurred'),
                          validator: (v) => v == null || v.trim().isEmpty ? 'Required' : null,
                        ),
                      ),
                    ],
                  ),
                  const SizedBox(height: 12),
                  // Project Attribution
                  DropdownButtonFormField<int?>(
                    value: _projectId,
                    decoration: const InputDecoration(labelText: 'Attributed Project (Optional)'),
                    items: [
                      const DropdownMenuItem<int?>(value: null, child: Text('None (General Overhead)')),
                      ..._projects.map(
                        (p) => DropdownMenuItem<int?>(
                          value: p.id,
                          child: Text(p.name, overflow: TextOverflow.ellipsis),
                        ),
                      ),
                    ],
                    onChanged: (val) => setState(() => _projectId = val),
                  ),
                  const SizedBox(height: 8),
                  CheckboxListTile(
                    title: const Text('Billable to Client', style: TextStyle(fontSize: 13)),
                    subtitle: const Text('Include in contract and project progress billing', style: TextStyle(fontSize: 11.5)),
                    value: _isBillable,
                    onChanged: (val) => setState(() => _isBillable = val ?? false),
                    contentPadding: EdgeInsets.zero,
                    controlAffinity: ListTileControlAffinity.leading,
                  ),
                  const SizedBox(height: 8),
                  TextFormField(
                    controller: _receiptUrlCtrl,
                    decoration: const InputDecoration(labelText: 'Receipt / Invoice Attachment URL (Optional)'),
                  ),
                  const SizedBox(height: 12),
                  TextFormField(
                    controller: _descriptionCtrl,
                    decoration: const InputDecoration(labelText: 'Description / Item Details'),
                    maxLines: 2,
                  ),
                  const SizedBox(height: 20),
                  Row(
                    mainAxisAlignment: MainAxisAlignment.end,
                    children: [
                      TextButton(onPressed: () => Navigator.pop(context), child: const Text('Cancel')),
                      const SizedBox(width: 12),
                      ElevatedButton(
                        onPressed: _saving ? null : _save,
                        child: Text(_saving ? 'Saving…' : (isEdit ? 'Save Changes' : 'Save Claim')),
                      ),
                    ],
                  ),
                ],
              ),
            ),
          ),
        ),
      ),
    );
  }
}

// ===========================================================================
// DIALOG: REJECT CLAIM
// ===========================================================================

class _RejectClaimDialog extends StatefulWidget {
  final EmployeeReimbursement claim;

  const _RejectClaimDialog({required this.claim});

  @override
  State<_RejectClaimDialog> createState() => _RejectClaimDialogState();
}

class _RejectClaimDialogState extends State<_RejectClaimDialog> {
  final _ctrl = TextEditingController();
  bool _saving = false;

  @override
  void dispose() {
    _ctrl.dispose();
    super.dispose();
  }

  Future<void> _reject() async {
    final reason = _ctrl.text.trim();
    if (reason.isEmpty) {
      showSnack(context, 'Please enter a rejection reason.');
      return;
    }
    setState(() => _saving = true);
    try {
      await Database.rejectReimbursement(widget.claim.id!, reason: reason);
      if (mounted) Navigator.pop(context, true);
    } catch (e) {
      if (mounted) showSnack(context, 'Failed to reject claim: $e');
    } finally {
      if (mounted) setState(() => _saving = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    return AlertDialog(
      title: const Text('Reject Reimbursement Claim'),
      content: Column(
        mainAxisSize: MainAxisSize.min,
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Text('Rejecting ${widget.claim.claimNumber} (${widget.claim.title}).'),
          const SizedBox(height: 12),
          TextField(
            controller: _ctrl,
            decoration: const InputDecoration(
              labelText: 'Rejection Reason (Required)',
              hintText: 'e.g. Missing valid tax invoice / receipt',
            ),
            maxLines: 3,
          ),
        ],
      ),
      actions: [
        TextButton(onPressed: () => Navigator.pop(context), child: const Text('Cancel')),
        ElevatedButton(
          onPressed: _saving ? null : _reject,
          style: ElevatedButton.styleFrom(backgroundColor: AppTheme.danger),
          child: Text(_saving ? 'Rejecting…' : 'Confirm Rejection', style: const TextStyle(color: Colors.white)),
        ),
      ],
    );
  }
}

// ===========================================================================
// DIALOG: PAY CLAIM
// ===========================================================================

class _PayClaimDialog extends StatefulWidget {
  final EmployeeReimbursement claim;
  final String currency;

  const _PayClaimDialog({required this.claim, required this.currency});

  @override
  State<_PayClaimDialog> createState() => _PayClaimDialogState();
}

class _PayClaimDialogState extends State<_PayClaimDialog> {
  String _method = 'DIRECT';
  final _refCtrl = TextEditingController();
  final _notesCtrl = TextEditingController();
  bool _saving = false;

  @override
  void dispose() {
    _refCtrl.dispose();
    _notesCtrl.dispose();
    super.dispose();
  }

  Future<void> _pay() async {
    setState(() => _saving = true);
    try {
      await Database.payReimbursement(
        widget.claim.id!,
        paymentMethod: _method,
        paymentReference: _refCtrl.text.trim(),
        notes: _notesCtrl.text.trim(),
      );
      if (mounted) Navigator.pop(context, true);
    } catch (e) {
      if (mounted) showSnack(context, 'Failed to record payment: $e');
    } finally {
      if (mounted) setState(() => _saving = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    return Dialog(
      shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(12)),
      child: ConstrainedBox(
        constraints: const BoxConstraints(maxWidth: 460),
        child: Padding(
          padding: const EdgeInsets.all(24),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              const Text('Disburse Reimbursement Payment', style: TextStyle(fontSize: 18, fontWeight: FontWeight.w700)),
              const SizedBox(height: 8),
              Text(
                'Paying ${Formatters.currency(widget.claim.amount, currency: widget.claim.currency.isNotEmpty ? widget.claim.currency : widget.currency)} to employee. Settles the approved reimbursement payable in the ledger.',
                style: TextStyle(fontSize: 12.5, color: AppTheme.muted),
              ),
              const SizedBox(height: 16),
              DropdownButtonFormField<String>(
                value: _method,
                decoration: const InputDecoration(labelText: 'Payment Method'),
                items: const [
                  DropdownMenuItem(value: 'DIRECT', child: Text('Direct Bank Transfer / Cash')),
                  DropdownMenuItem(value: 'PAYROLL', child: Text('Included in Next Payroll Cycle')),
                ],
                onChanged: (val) {
                  if (val != null) setState(() => _method = val);
                },
              ),
              const SizedBox(height: 12),
              TextFormField(
                controller: _refCtrl,
                decoration: const InputDecoration(labelText: 'Payment Reference (UTR / Transfer #)'),
              ),
              const SizedBox(height: 12),
              TextFormField(
                controller: _notesCtrl,
                decoration: const InputDecoration(labelText: 'Notes (Optional)'),
              ),
              const SizedBox(height: 20),
              Row(
                mainAxisAlignment: MainAxisAlignment.end,
                children: [
                  TextButton(onPressed: () => Navigator.pop(context), child: const Text('Cancel')),
                  const SizedBox(width: 12),
                  ElevatedButton(
                    onPressed: _saving ? null : _pay,
                    style: ElevatedButton.styleFrom(backgroundColor: AppTheme.accent),
                    child: Text(_saving ? 'Processing…' : 'Confirm Payment'),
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
