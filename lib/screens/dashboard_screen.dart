import 'package:flutter/material.dart';
import 'package:intl/intl.dart';
import 'package:lucide_icons_flutter/lucide_icons.dart';
import 'package:shimmer/shimmer.dart';
import 'package:flutter_animate/flutter_animate.dart';
import 'package:fl_chart/fl_chart.dart';
import '../models/models.dart';
import '../services/database.dart';
import '../theme/app_theme.dart';
import '../theme/tokens.dart';
import '../widgets/common.dart';
import '../widgets/mobile/app_card.dart';
import '../widgets/mobile/entity_list_tile.dart';
import '../widgets/mobile/status_chip.dart';
import 'home_shell.dart' show HomeShellController;
import 'invoice_detail_screen.dart';
import 'invoice_form_screen.dart';
import 'quote_detail_screen.dart';
import 'quote_screen.dart';

class DashboardScreen extends StatefulWidget {
  const DashboardScreen({super.key});
  @override
  State<DashboardScreen> createState() => _DashboardScreenState();
}

class _DashboardScreenState extends State<DashboardScreen> {
  Organization? _org;
  List<Document> _recentDocs = [];
  double _monthBilling = 0;
  List<Document> _retentionAlerts = [];
  final double _billingTarget = 500000; // ₹5,00,000 monthly target
  bool _loading = true;
  String? _error;

  double _totalExpenses = 0;
  List<Map<String, dynamic>> _projectsProfit = [];
  double _totalOutstanding = 0;
  double _totalRetentionLocked = 0;
  double _totalInvoiced = 0;

  @override
  void initState() {
    super.initState();
    _load();
  }

  Future<void> _load() async {
    setState(() {
      _loading = true;
      _error = null;
    });
    try {
      final orgFuture = Database.getOrganization();
      final dashFuture = Database.getDashboard();
      final results = await Future.wait([orgFuture, dashFuture]);
      final org = results[0] as Organization?;
      final dashboard = results[1] as Map<String, dynamic>;

      List<Document> recentDocs = [];
      double monthBilling = 0;
      List<Document> retentionAlerts = [];
      double totalExpenses = 0;
      List<Map<String, dynamic>> projectsProfit = [];
      double totalOutstanding = 0;
      double totalRetentionLocked = 0;
      double totalInvoiced = 0;

      if (org != null) {
        final rawRecent = (dashboard['recent_documents'] as List<dynamic>?) ?? [];
        recentDocs = rawRecent.map((r) => Document.fromRow(Map<String, dynamic>.from(r as Map))).take(4).toList();

        final rawRetentions = (dashboard['upcoming_retentions'] as List<dynamic>?) ?? [];
        retentionAlerts = rawRetentions.map((r) => Document.fromRow(Map<String, dynamic>.from(r as Map))).toList();

        final rawProfit = (dashboard['projects_profitability'] as List<dynamic>?) ?? [];
        projectsProfit = rawProfit.map((r) => Map<String, dynamic>.from(r as Map)).toList();

        totalExpenses = ((dashboard['total_expenses'] as num?) ?? 0).toDouble();
        monthBilling = ((dashboard['month_billing'] as num?) ?? 0).toDouble();
        totalInvoiced = ((dashboard['total_invoiced'] as num?) ?? 0).toDouble();
        totalOutstanding = ((dashboard['total_outstanding'] as num?) ?? 0).toDouble();
        totalRetentionLocked = ((dashboard['total_retention_locked'] as num?) ?? 0).toDouble();
      }

      if (!mounted) return;
      setState(() {
        _org = org;
        _recentDocs = recentDocs;
        _monthBilling = monthBilling;
        _retentionAlerts = retentionAlerts;
        _totalExpenses = totalExpenses;
        _projectsProfit = projectsProfit;
        _totalOutstanding = totalOutstanding;
        _totalRetentionLocked = totalRetentionLocked;
        _totalInvoiced = totalInvoiced;
        _loading = false;
      });
    } catch (e) {
      if (!mounted) return;
      setState(() {
        _error = e.toString();
        _loading = false;
      });
    }
  }

  Future<void> _editOrg() async {
    final result = await showDialog<Organization>(
      context: context,
      builder: (_) => OrgEditDialog(existing: _org),
    );
    if (result == null) return;
    try {
      final saved = await Database.saveOrganization(result);
      if (!mounted) return;
      setState(() => _org = saved);
      showSnack(context, 'Organization details updated');
    } catch (e) {
      if (mounted) showSnack(context, 'Error: $e');
    }
  }

  @override
  Widget build(BuildContext context) {
    final hasOrg = _org?.isSetup ?? false;
    final dateString = DateFormat('EEEE, MMMM d').format(DateTime.now());

    return ModulePage(
      title: 'Command Center',
      subtitle: '$dateString · Business Health Summary',
      mobileBody: _buildMobileDashboard(context),
      actions: [
        if (hasOrg)
          OutlinedButton.icon(
            onPressed: _editOrg,
            icon: const Icon(LucideIcons.pencil, size: 15),
            label: const Text('Edit Org Details'),
          ),
      ],
      body: _loading
          ? const Padding(
              padding: EdgeInsets.all(AppSpace.xl),
              child: _DashboardSkeleton(),
            )
          : Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                if (_error != null) _ErrorBanner(error: _error!, onRetry: _load),

                if (!hasOrg) ...[
                  _OrgEmptyState(onSetup: _editOrg),
                  const SizedBox(height: 24),
                ],

                // Attention strip -- surfaced above the KPIs since matured,
                // unreleased retention is the one thing here that's actually
                // time-sensitive.
                _RetentionAlertsStrip(alerts: _retentionAlerts, currencySymbol: _org?.currency ?? '₹'),

                // Top KPIs Indicators Row
                _MetricsRow(
                  totalInvoiced: _totalInvoiced,
                  totalExpenses: _totalExpenses,
                  totalOutstanding: _totalOutstanding,
                  totalRetentionLocked: _totalRetentionLocked,
                  currencySymbol: _org?.currency ?? '₹',
                ),
                const SizedBox(height: 28),

                // Two Column Layout: financial tracking on one side,
                // activity + shortcuts on the other.
                LayoutBuilder(builder: (context, constraints) {
                  final wide = constraints.maxWidth >= 1080;

                  final mainColumn = Column(
                    crossAxisAlignment: CrossAxisAlignment.stretch,
                    children: [
                      _FinancialOverviewChart(
                        totalInvoiced: _totalInvoiced,
                        totalExpenses: _totalExpenses,
                        totalOutstanding: _totalOutstanding,
                        totalRetentionLocked: _totalRetentionLocked,
                        currencySymbol: _org?.currency ?? '₹',
                      ).animate().fadeIn(duration: 350.ms).slideY(begin: 0.04, end: 0),
                      const SizedBox(height: 24),

                      // Goals Widget
                      _GoalTracker(
                          monthBilling: _monthBilling, target: _billingTarget, currencySymbol: _org?.currency ?? '₹'),
                      const SizedBox(height: 24),

                      // Project Profitability Summary Matrix
                      _ProjectPerformanceMatrix(
                        projectsProfit: _projectsProfit,
                        currencySymbol: _org?.currency ?? '₹',
                      ),
                    ],
                  );

                  final sidebarColumn = Column(
                    crossAxisAlignment: CrossAxisAlignment.stretch,
                    children: [
                      // Recent Documents Feed
                      _RecentActivity(
                        documents: _recentDocs,
                        onViewDoc: (doc) {
                          final moduleId = doc.kind == 'quote' ? 'quotes' : 'invoices';
                          HomeShellController.of(context)?.selectModule(moduleId);
                        },
                        currencySymbol: _org?.currency ?? '₹',
                      ),
                      const SizedBox(height: 24),
                      _QuickActionsPanel(),
                      const SizedBox(height: 24),
                      if (hasOrg) _WorkspaceSummaryCard(org: _org!),
                    ],
                  );

                  if (wide) {
                    return Row(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        Expanded(flex: 3, child: mainColumn),
                        const SizedBox(width: 24),
                        Expanded(flex: 2, child: sidebarColumn),
                      ],
                    );
                  }
                  return Column(
                    children: [
                      mainColumn,
                      const SizedBox(height: 24),
                      sidebarColumn,
                    ],
                  );
                }),
              ],
            ),
    );
  }

  Widget _buildMobileDashboard(BuildContext context) {
    if (_loading) {
      return const _DashboardSkeleton(isMobile: true);
    }

    final currency = _org?.currency ?? '₹';
    final hasOrg = _org?.isSetup ?? false;

    return RefreshIndicator(
      onRefresh: _load,
      color: AppTheme.accent,
      child: ListView(
        physics: const AlwaysScrollableScrollPhysics(),
        padding: const EdgeInsets.symmetric(horizontal: AppSpace.lg, vertical: AppSpace.md),
        children: [
          if (_error != null) ...[
            _ErrorBanner(error: _error!, onRetry: _load),
            const SizedBox(height: AppSpace.md),
          ],

          if (!hasOrg) ...[
            _OrgEmptyState(onSetup: _editOrg),
            const SizedBox(height: AppSpace.lg),
          ] else ...[
            _MobileOrgHeader(org: _org!, onEdit: _editOrg),
            const SizedBox(height: AppSpace.lg),
          ],

          _RetentionAlertsStrip(alerts: _retentionAlerts, currencySymbol: currency),

          _MobileMetricGrid(
            totalInvoiced: _totalInvoiced,
            totalOutstanding: _totalOutstanding,
            monthBilling: _monthBilling,
            totalRetentionLocked: _totalRetentionLocked,
            currencySymbol: currency,
          ),
          const SizedBox(height: AppSpace.xl),

          _FinancialOverviewChart(
            totalInvoiced: _totalInvoiced,
            totalExpenses: _totalExpenses,
            totalOutstanding: _totalOutstanding,
            totalRetentionLocked: _totalRetentionLocked,
            currencySymbol: currency,
          ).animate().fadeIn(duration: 350.ms).slideY(begin: 0.04, end: 0),
          const SizedBox(height: AppSpace.xl),

          _MobileQuickActions(
            onNewInvoice: () async {
              final changed = await Navigator.push<bool>(
                context,
                MaterialPageRoute(builder: (_) => const InvoiceFormScreen(), fullscreenDialog: true),
              );
              if (changed == true) _load();
            },
            onNewQuote: () async {
              final changed = await Navigator.push<bool>(
                context,
                MaterialPageRoute(builder: (_) => const QuoteFormScreen(), fullscreenDialog: true),
              );
              if (changed == true) _load();
            },
            onOpenPayments: () => HomeShellController.of(context)?.selectModule('payments'),
            onOpenClients: () => HomeShellController.of(context)?.selectModule('clients'),
          ),
          const SizedBox(height: AppSpace.xl),

          _MobileGoalCard(
            monthBilling: _monthBilling,
            target: _billingTarget,
            currencySymbol: currency,
          ),
          const SizedBox(height: AppSpace.xl),

          _MobileRecentActivity(
            documents: _recentDocs,
            currencySymbol: currency,
            onViewAll: () => HomeShellController.of(context)?.selectModule('invoices'),
            onSelectDoc: (doc) async {
              if (doc.kind == 'quote') {
                final changed = await Navigator.push<bool>(
                  context,
                  MaterialPageRoute(builder: (_) => QuoteDetailScreen(doc: doc)),
                );
                if (changed == true) _load();
              } else {
                final changed = await Navigator.push<bool>(
                  context,
                  MaterialPageRoute(builder: (_) => InvoiceDetailScreen(doc: doc)),
                );
                if (changed == true) _load();
              }
            },
          ),
          const SizedBox(height: AppMobile.scrollBottomClearanceWithFab),
        ],
      ),
    );
  }
}

class _MobileOrgHeader extends StatelessWidget {
  final Organization org;
  final VoidCallback onEdit;
  const _MobileOrgHeader({required this.org, required this.onEdit});

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);

    return AppCard(
      padding: const EdgeInsets.symmetric(horizontal: AppSpace.lg, vertical: AppSpace.md),
      child: Row(
        children: [
          Container(
            width: 44,
            height: 44,
            decoration: BoxDecoration(
              color: AppTheme.accent.withOpacity(0.12),
              borderRadius: BorderRadius.circular(10),
            ),
            alignment: Alignment.center,
            child: Text(
              org.name.isNotEmpty ? org.name[0].toUpperCase() : 'R',
              style: TextStyle(
                fontSize: 18,
                fontWeight: FontWeight.w800,
                color: AppTheme.accent,
              ),
            ),
          ),
          const SizedBox(width: AppSpace.md),
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              mainAxisSize: MainAxisSize.min,
              children: [
                Text(
                  org.name.isNotEmpty ? org.name : 'My Organization',
                  style: theme.textTheme.titleMedium?.copyWith(fontWeight: FontWeight.bold),
                  maxLines: 1,
                  overflow: TextOverflow.ellipsis,
                ),
                const SizedBox(height: 2),
                Text(
                  org.businessType.toUpperCase(),
                  style: TextStyle(
                    fontSize: 11,
                    fontWeight: FontWeight.w700,
                    letterSpacing: 0.6,
                    color: AppTheme.muted,
                  ),
                ),
              ],
            ),
          ),
          IconButton(
            icon: const Icon(LucideIcons.pencil, size: 18),
            tooltip: 'Edit Org Details',
            onPressed: onEdit,
            color: AppTheme.muted,
          ),
        ],
      ),
    );
  }
}

class _MobileMetricGrid extends StatelessWidget {
  final double totalInvoiced;
  final double totalOutstanding;
  final double monthBilling;
  final double totalRetentionLocked;
  final String currencySymbol;

  const _MobileMetricGrid({
    required this.totalInvoiced,
    required this.totalOutstanding,
    required this.monthBilling,
    required this.totalRetentionLocked,
    required this.currencySymbol,
  });

  @override
  Widget build(BuildContext context) {
    final numFmt = NumberFormat.compactCurrency(symbol: currencySymbol, decimalDigits: 1);

    return GridView.count(
      shrinkWrap: true,
      physics: const NeverScrollableScrollPhysics(),
      crossAxisCount: 2,
      crossAxisSpacing: 12,
      mainAxisSpacing: 12,
      childAspectRatio: 1.35,
      children: [
        _MobileMetricCard(
          label: 'Total Invoiced',
          value: numFmt.format(totalInvoiced),
          icon: LucideIcons.receipt,
          color: AppTheme.accent,
        ).animate().fadeIn(duration: 250.ms).slideY(begin: 0.05, end: 0),
        _MobileMetricCard(
          label: 'Outstanding',
          value: numFmt.format(totalOutstanding),
          icon: LucideIcons.clock,
          color: totalOutstanding > 0 ? AppTheme.warning : AppTheme.success,
        ).animate().fadeIn(duration: 250.ms, delay: 50.ms).slideY(begin: 0.05, end: 0),
        _MobileMetricCard(
          label: 'This Month',
          value: numFmt.format(monthBilling),
          icon: LucideIcons.trendingUp,
          color: AppTheme.success,
        ).animate().fadeIn(duration: 250.ms, delay: 100.ms).slideY(begin: 0.05, end: 0),
        _MobileMetricCard(
          label: 'Retention Locked',
          value: numFmt.format(totalRetentionLocked),
          icon: LucideIcons.shieldCheck,
          color: const Color(0xFF8B5CF6),
        ).animate().fadeIn(duration: 250.ms, delay: 150.ms).slideY(begin: 0.05, end: 0),
      ],
    );
  }
}

class _MobileMetricCard extends StatelessWidget {
  final String label;
  final String value;
  final IconData icon;
  final Color color;

  const _MobileMetricCard({
    required this.label,
    required this.value,
    required this.icon,
    required this.color,
  });

  @override
  Widget build(BuildContext context) {
    return AppCard(
      padding: const EdgeInsets.all(AppSpace.md),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        mainAxisAlignment: MainAxisAlignment.spaceBetween,
        children: [
          Row(
            mainAxisAlignment: MainAxisAlignment.spaceBetween,
            children: [
              Text(
                label,
                style: TextStyle(
                  fontSize: 11,
                  fontWeight: FontWeight.w600,
                  color: AppTheme.muted,
                ),
                maxLines: 1,
                overflow: TextOverflow.ellipsis,
              ),
              Container(
                width: 28,
                height: 28,
                decoration: BoxDecoration(
                  color: color.withOpacity(0.12),
                  shape: BoxShape.circle,
                ),
                alignment: Alignment.center,
                child: Icon(icon, size: 14, color: color),
              ),
            ],
          ),
          Text(
            value,
            style: const TextStyle(
              fontSize: 18,
              fontWeight: FontWeight.w800,
              letterSpacing: -0.5,
              fontFeatures: [FontFeature.tabularFigures()],
            ),
            maxLines: 1,
            overflow: TextOverflow.ellipsis,
          ),
        ],
      ),
    );
  }
}

class _MobileQuickActions extends StatelessWidget {
  final VoidCallback onNewInvoice;
  final VoidCallback onNewQuote;
  final VoidCallback onOpenPayments;
  final VoidCallback onOpenClients;

  const _MobileQuickActions({
    required this.onNewInvoice,
    required this.onNewQuote,
    required this.onOpenPayments,
    required this.onOpenClients,
  });

  @override
  Widget build(BuildContext context) {
    return AppCard(
      padding: const EdgeInsets.symmetric(horizontal: AppSpace.sm, vertical: AppSpace.md),
      child: Row(
        mainAxisAlignment: MainAxisAlignment.spaceAround,
        children: [
          _QuickActionButton(
            icon: LucideIcons.filePlus,
            label: '+ Invoice',
            color: AppTheme.accent,
            onTap: onNewInvoice,
          ),
          _QuickActionButton(
            icon: LucideIcons.fileSpreadsheet,
            label: '+ Quote',
            color: const Color(0xFF0284C7),
            onTap: onNewQuote,
          ),
          _QuickActionButton(
            icon: LucideIcons.wallet,
            label: 'Payments',
            color: AppTheme.success,
            onTap: onOpenPayments,
          ),
          _QuickActionButton(
            icon: LucideIcons.building2,
            label: 'Clients',
            color: const Color(0xFF7C3AED),
            onTap: onOpenClients,
          ),
        ],
      ),
    );
  }
}

class _QuickActionButton extends StatelessWidget {
  final IconData icon;
  final String label;
  final Color color;
  final VoidCallback onTap;

  const _QuickActionButton({
    required this.icon,
    required this.label,
    required this.color,
    required this.onTap,
  });

  @override
  Widget build(BuildContext context) {
    return InkWell(
      onTap: onTap,
      borderRadius: BorderRadius.circular(8),
      child: Padding(
        padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 4),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            Container(
              width: 44,
              height: 44,
              decoration: BoxDecoration(
                color: color.withOpacity(0.12),
                shape: BoxShape.circle,
              ),
              alignment: Alignment.center,
              child: Icon(icon, size: 22, color: color),
            ),
            const SizedBox(height: 6),
            Text(
              label,
              style: const TextStyle(fontSize: 11.5, fontWeight: FontWeight.w600),
            ),
          ],
        ),
      ),
    );
  }
}

class _MobileGoalCard extends StatelessWidget {
  final double monthBilling;
  final double target;
  final String currencySymbol;

  const _MobileGoalCard({
    required this.monthBilling,
    required this.target,
    required this.currencySymbol,
  });

  @override
  Widget build(BuildContext context) {
    final numFmt = NumberFormat.currency(symbol: currencySymbol, decimalDigits: 0);
    final pct = target > 0 ? (monthBilling / target).clamp(0.0, 1.0) : 0.0;
    final pctInt = (pct * 100).toInt();

    return AppCard(
      padding: const EdgeInsets.all(AppSpace.lg),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Row(
            mainAxisAlignment: MainAxisAlignment.spaceBetween,
            children: [
              Text(
                'MONTHLY BILLING TARGET',
                style: TextStyle(
                  fontSize: 10.5,
                  fontWeight: FontWeight.w700,
                  letterSpacing: 0.8,
                  color: AppTheme.muted,
                ),
              ),
              Text(
                '$pctInt%',
                style: TextStyle(
                  fontSize: 13,
                  fontWeight: FontWeight.w800,
                  color: pct >= 1.0 ? AppTheme.success : AppTheme.accent,
                ),
              ),
            ],
          ),
          const SizedBox(height: 10),
          ClipRRect(
            borderRadius: BorderRadius.circular(4),
            child: LinearProgressIndicator(
              value: pct,
              minHeight: 8,
              backgroundColor: AppTheme.border,
              valueColor: AlwaysStoppedAnimation<Color>(
                pct >= 1.0 ? AppTheme.success : AppTheme.accent,
              ),
            ),
          ),
          const SizedBox(height: 8),
          Row(
            mainAxisAlignment: MainAxisAlignment.spaceBetween,
            children: [
              Text(
                numFmt.format(monthBilling),
                style: const TextStyle(fontSize: 12, fontWeight: FontWeight.w700),
              ),
              Text(
                'Target: ${numFmt.format(target)}',
                style: TextStyle(fontSize: 11.5, color: AppTheme.muted),
              ),
            ],
          ),
        ],
      ),
    );
  }
}

class _MobileRecentActivity extends StatelessWidget {
  final List<Document> documents;
  final String currencySymbol;
  final VoidCallback onViewAll;
  final ValueChanged<Document> onSelectDoc;

  const _MobileRecentActivity({
    required this.documents,
    required this.currencySymbol,
    required this.onViewAll,
    required this.onSelectDoc,
  });

  AppTone _statusToTone(DocumentStatus status) {
    switch (status) {
      case DocumentStatus.paid:
      case DocumentStatus.approved:
        return AppTone.success;
      case DocumentStatus.pendingApproval:
      case DocumentStatus.partiallyPaid:
        return AppTone.warning;
      case DocumentStatus.overdue:
      case DocumentStatus.rejected:
        return AppTone.danger;
      case DocumentStatus.open:
        return AppTone.info;
      case DocumentStatus.draft:
      case DocumentStatus.paidRetention:
      case DocumentStatus.voided:
        return AppTone.neutral;
    }
  }

  @override
  Widget build(BuildContext context) {
    final numFmt = NumberFormat.currency(symbol: currencySymbol, decimalDigits: 2);
    final dateFmt = DateFormat('MMM d');

    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Row(
          mainAxisAlignment: MainAxisAlignment.spaceBetween,
          children: [
            Text(
              'RECENT ACTIVITY',
              style: TextStyle(
                fontSize: 11,
                fontWeight: FontWeight.w700,
                letterSpacing: 0.8,
                color: AppTheme.muted,
              ),
            ),
            TextButton(
              onPressed: onViewAll,
              child: const Text('View All', style: TextStyle(fontSize: 12)),
            ),
          ],
        ),
        const SizedBox(height: 4),
        AppCard(
          padding: EdgeInsets.zero,
          child: documents.isEmpty
              ? Padding(
                  padding: const EdgeInsets.all(AppSpace.xl),
                  child: Center(
                    child: Text(
                      'No recent documents created yet',
                      style: TextStyle(fontSize: 13, color: AppTheme.muted),
                    ),
                  ),
                )
              : Column(
                  children: [
                    for (int i = 0; i < documents.length; i++) ...[
                      if (i > 0) entityListDivider(),
                      EntityListTile(
                        leadingIcon: documents[i].kind == 'quote'
                            ? Icons.request_quote_outlined
                            : Icons.receipt_long_outlined,
                        title: documents[i].reference.isNotEmpty
                            ? documents[i].reference
                            : 'Draft ${documents[i].kind}',
                        subtitle:
                            '${documents[i].clientDisplayName} · ${dateFmt.format(documents[i].issueDate)}',
                        trailing: Column(
                          crossAxisAlignment: CrossAxisAlignment.end,
                          mainAxisAlignment: MainAxisAlignment.center,
                          children: [
                            Text(
                              numFmt.format(documents[i].total),
                              style: const TextStyle(
                                fontSize: 13,
                                fontWeight: FontWeight.w700,
                              ),
                            ),
                            const SizedBox(height: 4),
                            AppStatusChip(
                              label: documents[i].status.name,
                              tone: _statusToTone(documents[i].status),
                            ),
                          ],
                        ),
                        onTap: () => onSelectDoc(documents[i]),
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
//  Retention alert strip -- summary only; full detail already lives on
//  the Projects screen's Retention Ledger tab.
// ─────────────────────────────────────────────────────────

class _RetentionAlertsStrip extends StatelessWidget {
  final List<Document> alerts;
  final String currencySymbol;
  const _RetentionAlertsStrip({required this.alerts, required this.currencySymbol});

  @override
  Widget build(BuildContext context) {
    final matured = alerts.where((d) =>
        d.retentionReleaseDate != null &&
        d.retentionReleaseDate!.isBefore(DateTime.now()) &&
        d.retentionStatus == 'held').toList();
    if (matured.isEmpty) return const SizedBox();

    final total = matured.fold<double>(0, (sum, d) => sum + d.retentionAmount);
    final money = NumberFormat.currency(symbol: currencySymbol, decimalDigits: 0);

    return Padding(
      padding: const EdgeInsets.only(bottom: 20),
      child: Material(
        color: AppTheme.warningSoft,
        borderRadius: BorderRadius.circular(10),
        child: InkWell(
          borderRadius: BorderRadius.circular(10),
          onTap: () => HomeShellController.of(context)?.selectModule('projects'),
          child: Container(
            padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 12),
            decoration: BoxDecoration(
              borderRadius: BorderRadius.circular(10),
              border: Border.all(color: AppTheme.warning.withValues(alpha: 0.35)),
            ),
            child: Row(children: [
              Icon(Icons.warning_amber_rounded, color: AppTheme.warning, size: 18),
              const SizedBox(width: 10),
              Expanded(
                child: Text.rich(
                  TextSpan(
                    style: TextStyle(fontSize: 13, color: AppTheme.warning),
                    children: [
                      TextSpan(text: '${matured.length} retention${matured.length == 1 ? '' : 's'}', style: const TextStyle(fontWeight: FontWeight.w800)),
                      TextSpan(text: matured.length == 1 ? ' has matured and is ready to release — ' : ' have matured and are ready to release — '),
                      TextSpan(text: '${money.format(total)} combined.', style: const TextStyle(fontWeight: FontWeight.w700)),
                    ],
                  ),
                ),
              ),
              const SizedBox(width: 12),
              Text('Review in Projects →',
                  style: TextStyle(fontSize: 12.5, fontWeight: FontWeight.w800, color: AppTheme.warning)),
            ]),
          ),
        ),
      ),
    );
  }
}

// ─────────────────────────────────────────────────────────
//  Hover Elevation Card wrapper
// ─────────────────────────────────────────────────────────

class HoverCard extends StatefulWidget {
  final Widget child;
  final double scale;
  final Duration duration;

  const HoverCard({
    super.key,
    required this.child,
    this.scale = 1.015,
    this.duration = const Duration(milliseconds: 180),
  });

  @override
  State<HoverCard> createState() => _HoverCardState();
}

class _HoverCardState extends State<HoverCard> {
  bool _isHovered = false;

  @override
  Widget build(BuildContext context) {
    final isDark = Theme.of(context).brightness == Brightness.dark;

    return MouseRegion(
      onEnter: (_) => setState(() => _isHovered = true),
      onExit: (_) => setState(() => _isHovered = false),
      child: AnimatedContainer(
        duration: widget.duration,
        curve: Curves.easeOutCubic,
        transform: _isHovered
            ? (Matrix4.diagonal3Values(widget.scale, widget.scale, 1.0)
              ..setTranslationRaw(-1.0, -3.0, 0.0))
            : Matrix4.identity(),
        decoration: BoxDecoration(
          borderRadius: BorderRadius.circular(16),
          boxShadow: [
            BoxShadow(
              color: _isHovered
                  ? (isDark
                      ? Colors.black.withValues(alpha: 0.3)
                      : Colors.black.withValues(alpha: 0.08))
                  : (isDark
                      ? Colors.black.withValues(alpha: 0.15)
                      : Colors.black.withValues(alpha: 0.02)),
              blurRadius: _isHovered ? 18 : 10,
              offset: _isHovered ? const Offset(0, 8) : const Offset(0, 4),
            ),
          ],
        ),
        child: widget.child,
      ),
    );
  }
}

// ─────────────────────────────────────────────────────────
//  Workspace Empty State
// ─────────────────────────────────────────────────────────

class _OrgEmptyState extends StatelessWidget {
  final VoidCallback onSetup;
  const _OrgEmptyState({required this.onSetup});

  @override
  Widget build(BuildContext context) {
    final isDark = Theme.of(context).brightness == Brightness.dark;

    return LayoutBuilder(builder: (context, constraints) {
      final isWide = constraints.maxWidth > 650;

      final content = [
        Container(
          width: 48,
          height: 48,
          decoration: BoxDecoration(
            color: isDark ? const Color(0xFF1E1B4B) : const Color(0xFFEEF2FF),
            borderRadius: BorderRadius.circular(12),
          ),
          child: Icon(
            Icons.business_outlined,
            size: 24,
            color: isDark ? const Color(0xFF818CF8) : const Color(0xFF4F46E5),
          ),
        ),
        const SizedBox(width: 20),
        Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            const Text(
              'Workspace Profile Incomplete',
              style: TextStyle(fontSize: 16, fontWeight: FontWeight.w700),
            ),
            const SizedBox(height: 4),
            Text(
              'Add your company settings to populate headers on generated documents.',
              style: TextStyle(color: AppTheme.muted, fontSize: 13.5),
            ),
          ],
        ),
        ElevatedButton.icon(
          onPressed: onSetup,
          icon: const Icon(Icons.settings_outlined, size: 16),
          label: const Text('Configure workspace'),
        ),
      ];

      return Container(
        width: double.infinity,
        padding: const EdgeInsets.all(28),
        decoration: BoxDecoration(
          color: AppTheme.surface,
          borderRadius: BorderRadius.circular(16),
          border: Border.all(color: AppTheme.border, width: 1),
          boxShadow: [
            BoxShadow(
              color: isDark
                  ? Colors.black.withValues(alpha: 0.15)
                  : Colors.black.withValues(alpha: 0.02),
              blurRadius: 10,
              offset: const Offset(0, 4),
            ),
          ],
        ),
        child: isWide
            ? Row(
                children: [
                  content[0],
                  const SizedBox(width: 20),
                  Expanded(child: content[2]),
                  const SizedBox(width: 20),
                  content[3],
                ],
              )
            : Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Row(
                    children: [
                      content[0],
                      const SizedBox(width: 16),
                      Expanded(child: content[2]),
                    ],
                  ),
                  const SizedBox(height: 20),
                  SizedBox(
                    width: double.infinity,
                    child: content[3],
                  ),
                ],
              ),
      );
    });
  }
}

// ─────────────────────────────────────────────────────────
//  Workspace Summary (Sleek Sidebar Panel)
// ─────────────────────────────────────────────────────────

class _WorkspaceSummaryCard extends StatelessWidget {
  final Organization org;
  const _WorkspaceSummaryCard({required this.org});

  @override
  Widget build(BuildContext context) {
    return Container(
      decoration: BoxDecoration(
        color: AppTheme.surface,
        borderRadius: BorderRadius.circular(16),
        border: Border.all(color: AppTheme.border),
      ),
      padding: const EdgeInsets.all(20),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          const Text('Workspace Profile',
              style: TextStyle(fontWeight: FontWeight.w800, fontSize: 15)),
          const SizedBox(height: 16),
          Text(org.name,
              style:
                  const TextStyle(fontWeight: FontWeight.w700, fontSize: 16)),
          if (org.tagline.isNotEmpty) ...[
            const SizedBox(height: 2),
            Text(org.tagline,
                style: TextStyle(color: AppTheme.muted, fontSize: 12.5)),
          ],
          const SizedBox(height: 16),
          const Divider(height: 1),
          const SizedBox(height: 16),
          _metaField('Industry', org.industry),
          _metaField('Website', org.website),
          _metaField('Tax ID', org.taxId),
          _metaField('Signatory', org.email),
        ],
      ),
    );
  }

  Widget _metaField(String label, String value) {
    if (value.trim().isEmpty) return const SizedBox.shrink();
    return Padding(
      padding: const EdgeInsets.only(bottom: 12),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Text(label.toUpperCase(),
              style: TextStyle(
                  fontSize: 9.5,
                  fontWeight: FontWeight.w700,
                  color: AppTheme.muted,
                  letterSpacing: 0.5)),
          const SizedBox(height: 3),
          Text(value,
              style:
                  const TextStyle(fontSize: 13, fontWeight: FontWeight.w500)),
        ],
      ),
    );
  }
}

// ─────────────────────────────────────────────────────────
//  Dashboard Metrics row (Modern KPI Cards)
// ─────────────────────────────────────────────────────────

class _MetricsRow extends StatelessWidget {
  final double totalInvoiced;
  final double totalExpenses;
  final double totalOutstanding;
  final double totalRetentionLocked;
  final String currencySymbol;

  const _MetricsRow({
    required this.totalInvoiced,
    required this.totalExpenses,
    required this.totalOutstanding,
    required this.totalRetentionLocked,
    required this.currencySymbol,
  });

  @override
  Widget build(BuildContext context) {
    final currency = NumberFormat.currency(symbol: currencySymbol, decimalDigits: 0);
    final profit = totalInvoiced - totalExpenses;
    final margin = totalInvoiced > 0 ? (profit / totalInvoiced) * 100 : 0.0;

    return LayoutBuilder(builder: (context, constraints) {
      final width = constraints.maxWidth;

      final tiles = [
        _metricTile(
          context,
          label: 'Gross Billing',
          value: currency.format(totalInvoiced),
          icon: LucideIcons.receipt,
          lightBg: const Color(0xFFECFDF5),
          lightIcon: const Color(0xFF059669),
          darkBg: const Color(0xFF064E3B),
          darkIcon: const Color(0xFF34D399),
          trendText: 'Finalized invoices',
          trendColor: const Color(0xFF10B981),
        ).animate().fadeIn(duration: 250.ms).slideY(begin: 0.04, end: 0),
        _metricTile(
          context,
          label: 'Project Expenses',
          value: currency.format(totalExpenses),
          icon: LucideIcons.trendingDown,
          lightBg: const Color(0xFFFEF2F2),
          lightIcon: const Color(0xFFDC2626),
          darkBg: const Color(0xFF7F1D1D),
          darkIcon: const Color(0xFFF87171),
          trendText: 'Total logged costs',
          trendColor: const Color(0xFFEF4444),
        ).animate().fadeIn(duration: 250.ms, delay: 50.ms).slideY(begin: 0.04, end: 0),
        _metricTile(
          context,
          label: 'Operating Income',
          value: currency.format(profit),
          icon: LucideIcons.wallet,
          lightBg: const Color(0xFFEEF2FF),
          lightIcon: const Color(0xFF4F46E5),
          darkBg: const Color(0xFF1E1B4B),
          darkIcon: const Color(0xFF818CF8),
          trendText: 'Margin: ${margin.toStringAsFixed(1)}%',
          trendColor: const Color(0xFF6366F1),
        ).animate().fadeIn(duration: 250.ms, delay: 100.ms).slideY(begin: 0.04, end: 0),
        _metricTile(
          context,
          label: 'Accounts Receivable',
          value: currency.format(totalOutstanding),
          icon: LucideIcons.clock,
          lightBg: const Color(0xFFFFFBEB),
          lightIcon: const Color(0xFFD97706),
          darkBg: const Color(0xFF451A03),
          darkIcon: const Color(0xFFFBBF24),
          trendText: 'Unpaid balance',
          trendColor: const Color(0xFFF59E0B),
        ).animate().fadeIn(duration: 250.ms, delay: 150.ms).slideY(begin: 0.04, end: 0),
        _metricTile(
          context,
          label: 'Retention Held',
          value: currency.format(totalRetentionLocked),
          icon: LucideIcons.shieldCheck,
          lightBg: const Color(0xFFF0F9FF),
          lightIcon: const Color(0xFF0284C7),
          darkBg: const Color(0xFF0C4A6E),
          darkIcon: const Color(0xFF38BDF8),
          trendText: 'Locked contractor funds',
          trendColor: const Color(0xFF0EA5E9),
        ).animate().fadeIn(duration: 250.ms, delay: 200.ms).slideY(begin: 0.04, end: 0),
      ];

      if (width > 1200) {
        return Row(
          children: [
            Expanded(child: HoverCard(child: tiles[0])),
            const SizedBox(width: 14),
            Expanded(child: HoverCard(child: tiles[1])),
            const SizedBox(width: 14),
            Expanded(child: HoverCard(child: tiles[2])),
            const SizedBox(width: 14),
            Expanded(child: HoverCard(child: tiles[3])),
            const SizedBox(width: 14),
            Expanded(child: HoverCard(child: tiles[4])),
          ],
        );
      } else if (width > 750) {
        return Column(
          children: [
            Row(
              children: [
                Expanded(child: HoverCard(child: tiles[0])),
                const SizedBox(width: 14),
                Expanded(child: HoverCard(child: tiles[1])),
                const SizedBox(width: 14),
                Expanded(child: HoverCard(child: tiles[2])),
              ],
            ),
            const SizedBox(height: 14),
            Row(
              children: [
                Expanded(child: HoverCard(child: tiles[3])),
                const SizedBox(width: 14),
                Expanded(child: HoverCard(child: tiles[4])),
                const SizedBox(width: 14),
                const Expanded(child: SizedBox.shrink()),
              ],
            ),
          ],
        );
      } else {
        return Column(
          children: [
            HoverCard(child: tiles[0]),
            const SizedBox(height: 14),
            HoverCard(child: tiles[1]),
            const SizedBox(height: 14),
            HoverCard(child: tiles[2]),
            const SizedBox(height: 14),
            HoverCard(child: tiles[3]),
            const SizedBox(height: 14),
            HoverCard(child: tiles[4]),
          ],
        );
      }
    });
  }

  Widget _metricTile(
    BuildContext context, {
    required String label,
    required String value,
    required IconData icon,
    required Color lightBg,
    required Color lightIcon,
    required Color darkBg,
    required Color darkIcon,
    required String trendText,
    required Color trendColor,
  }) {
    final isDark = Theme.of(context).brightness == Brightness.dark;
    final bg = isDark ? darkBg : lightBg;
    final iconColor = isDark ? darkIcon : lightIcon;

    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 20, vertical: 22),
      decoration: BoxDecoration(
        color: AppTheme.surface,
        borderRadius: BorderRadius.circular(16),
        border: Border.all(color: AppTheme.border, width: 1),
      ),
      child: Row(
        children: [
          Container(
            padding: const EdgeInsets.all(12),
            decoration: BoxDecoration(
              color: bg,
              borderRadius: BorderRadius.circular(12),
            ),
            child: Icon(icon, size: 24, color: iconColor),
          ),
          const SizedBox(width: 16),
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              mainAxisSize: MainAxisSize.min,
              children: [
                Tooltip(
                  message: value,
                  child: Text(
                    value,
                    maxLines: 1,
                    overflow: TextOverflow.ellipsis,
                    style: const TextStyle(
                      fontSize: 20,
                      fontWeight: FontWeight.w800,
                      letterSpacing: -0.5,
                      fontFeatures: [FontFeature.tabularFigures()],
                    ),
                  ),
                ),
                const SizedBox(height: 4),
                Text(
                  label,
                  style: TextStyle(
                    color: AppTheme.muted,
                    fontSize: 13,
                    fontWeight: FontWeight.w500,
                  ),
                ),
                const SizedBox(height: 6),
                Container(
                  padding:
                      const EdgeInsets.symmetric(horizontal: 6, vertical: 2),
                  decoration: BoxDecoration(
                    color: trendColor.withValues(alpha: 0.1),
                    borderRadius: BorderRadius.circular(4),
                  ),
                  child: Text(
                    trendText,
                    style: TextStyle(
                      color: trendColor,
                      fontSize: 10,
                      fontWeight: FontWeight.w700,
                    ),
                  ),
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
//  Goal / Target tracker
// ─────────────────────────────────────────────────────────

class _GoalTracker extends StatelessWidget {
  final double monthBilling;
  final double target;
  final String currencySymbol;
  const _GoalTracker({required this.monthBilling, required this.target, required this.currencySymbol});

  @override
  Widget build(BuildContext context) {
    final currency = NumberFormat.currency(symbol: currencySymbol, decimalDigits: 0);
    final pct = (monthBilling / target).clamp(0.0, 1.0);
    final displayPct = (pct * 100).toStringAsFixed(1);
    final remaining = (target - monthBilling).clamp(0.0, target);
    final isDark = Theme.of(context).brightness == Brightness.dark;

    return Container(
      decoration: BoxDecoration(
        color: AppTheme.surface,
        borderRadius: BorderRadius.circular(16),
        border: Border.all(color: AppTheme.border),
      ),
      padding: const EdgeInsets.all(24),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Row(
            mainAxisAlignment: MainAxisAlignment.spaceBetween,
            children: [
              const Text(
                'Target Billing Progress',
                style: TextStyle(fontSize: 15, fontWeight: FontWeight.w800),
              ),
              Container(
                padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 4),
                decoration: BoxDecoration(
                  color: pct >= 1.0
                      ? const Color(0xFFDCFCE7)
                      : (isDark ? const Color(0xFF334155) : const Color(0xFFF3F4F6)),
                  borderRadius: BorderRadius.circular(12),
                ),
                child: Text(
                  '$displayPct% Goal Met',
                  style: TextStyle(
                    fontSize: 12,
                    fontWeight: FontWeight.w800,
                    color: pct >= 1.0 ? const Color(0xFF15803D) : AppTheme.accent,
                  ),
                ),
              ),
            ],
          ),
          const SizedBox(height: 20),
          Row(
            children: [
              Expanded(
                child: Text(
                  'Current Month: ${currency.format(monthBilling)}',
                  style: const TextStyle(
                      fontSize: 14, fontWeight: FontWeight.w600),
                ),
              ),
              Text(
                'Target: ${currency.format(target)}',
                style: TextStyle(
                    fontSize: 13,
                    color: AppTheme.muted,
                    fontWeight: FontWeight.w500),
              ),
            ],
          ),
          const SizedBox(height: 12),
          ClipRRect(
            borderRadius: BorderRadius.circular(8),
            child: SizedBox(
              height: 12,
              child: LinearProgressIndicator(
                value: pct,
                backgroundColor: isDark
                    ? const Color(0xFF334155)
                    : const Color(0xFFF3F4F6),
                color: pct >= 1.0 ? const Color(0xFF10B981) : const Color(0xFF4F46E5),
              ),
            ),
          ),
          const SizedBox(height: 16),
          Text(
            pct >= 1.0
                ? '🎉 Congratulations! You\'ve reached and exceeded your monthly target billing!'
                : 'Need ${currency.format(remaining)} more to achieve your monthly target goal.',
            style: TextStyle(
              fontSize: 12.5,
              fontWeight: FontWeight.w500,
              color: pct >= 1.0 ? const Color(0xFF10B981) : AppTheme.muted,
            ),
          ),
        ],
      ),
    );
  }
}

class _ProjectPerformanceMatrix extends StatelessWidget {
  final List<Map<String, dynamic>> projectsProfit;
  final String currencySymbol;

  const _ProjectPerformanceMatrix({
    required this.projectsProfit,
    required this.currencySymbol,
  });

  @override
  Widget build(BuildContext context) {
    final currency = NumberFormat.currency(symbol: currencySymbol, decimalDigits: 0);

    return SectionCard(
      title: 'Project Performance Matrix',
      padding: const EdgeInsets.all(24),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          if (projectsProfit.isEmpty)
            Padding(
              padding: const EdgeInsets.symmetric(vertical: 32),
              child: Center(
                child: Column(
                  mainAxisSize: MainAxisSize.min,
                  children: [
                    Icon(Icons.assignment_outlined, size: 40, color: AppTheme.muted),
                    const SizedBox(height: 12),
                    Text(
                      'No active projects configured.',
                      style: TextStyle(fontWeight: FontWeight.w600, color: AppTheme.text, fontSize: 14),
                    ),
                    const SizedBox(height: 4),
                    Text(
                      'Create a project and log expenses to track performance.',
                      style: TextStyle(color: AppTheme.muted, fontSize: 12),
                    ),
                  ],
                ),
              ),
            )
          else ...[
            Text(
              'Real-time profitability margins and budget tracking across your subcontracting projects.',
              style: TextStyle(color: AppTheme.muted, fontSize: 13),
            ),
            const SizedBox(height: 20),
            LayoutBuilder(builder: (context, constraints) {
              final isWide = constraints.maxWidth >= AppMobile.mediumMax;
              final count = projectsProfit.length.clamp(0, 5); // show top 5 projects

              if (!isWide) {
                return Column(
                  children: [
                    for (int idx = 0; idx < count; idx++) ...[
                      _phoneRow(context, projectsProfit[idx], currency),
                      if (idx < count - 1) entityListDivider(),
                    ],
                  ],
                );
              }

              return Column(
                crossAxisAlignment: CrossAxisAlignment.stretch,
                children: [
                  // Header Row
                  Container(
                    padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 8),
                    decoration: BoxDecoration(
                      color: AppTheme.subtle,
                      borderRadius: BorderRadius.circular(8),
                    ),
                    child: Row(
                      children: [
                        const Expanded(
                          flex: 3,
                          child: Text('PROJECT', style: TextStyle(fontWeight: FontWeight.bold, fontSize: 11, letterSpacing: 0.5)),
                        ),
                        const Expanded(
                          flex: 2,
                          child: Text('CONTRACT VALUE', style: TextStyle(fontWeight: FontWeight.bold, fontSize: 11, letterSpacing: 0.5)),
                        ),
                        const Expanded(
                          flex: 2,
                          child: Text('INVOICED REV', style: TextStyle(fontWeight: FontWeight.bold, fontSize: 11, letterSpacing: 0.5)),
                        ),
                        const Expanded(
                          flex: 2,
                          child: Text('LOGGED COST', style: TextStyle(fontWeight: FontWeight.bold, fontSize: 11, letterSpacing: 0.5)),
                        ),
                        const Expanded(
                          flex: 2,
                          child: Text('MARGIN', style: TextStyle(fontWeight: FontWeight.bold, fontSize: 11, letterSpacing: 0.5)),
                        ),
                      ],
                    ),
                  ),
                  const SizedBox(height: 8),
                  // Items List
                  ListView.separated(
                    shrinkWrap: true,
                    physics: const NeverScrollableScrollPhysics(),
                    itemCount: count,
                    separatorBuilder: (_, __) => Divider(height: 1, color: AppTheme.border),
                    itemBuilder: (context, idx) {
                      final p = projectsProfit[idx];
                      final String name = p['name'] ?? 'Unknown Project';
                      final double contract = (p['contract_value'] as num?)?.toDouble() ?? 0.0;
                      final double revenue = (p['revenue'] as num?)?.toDouble() ?? 0.0;
                      final double cost = (p['cost'] as num?)?.toDouble() ?? 0.0;

                      final double profit = revenue - cost;
                      final double margin = revenue > 0 ? (profit / revenue) * 100 : (cost > 0 ? -100.0 : 0.0);
                      final bool isPositive = margin >= 0;

                      return InkWell(
                        onTap: () {
                          HomeShellController.of(context)?.selectModule('projects');
                        },
                        borderRadius: BorderRadius.circular(8),
                        child: Padding(
                          padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 14),
                          child: Row(
                            children: [
                              Expanded(
                                flex: 3,
                                child: Column(
                                  crossAxisAlignment: CrossAxisAlignment.start,
                                  children: [
                                    Text(
                                      name,
                                      style: const TextStyle(fontWeight: FontWeight.bold, fontSize: 13.5),
                                      maxLines: 1,
                                      overflow: TextOverflow.ellipsis,
                                    ),
                                    const SizedBox(height: 2),
                                    Text(
                                      p['status'] ?? 'Active',
                                      style: TextStyle(color: AppTheme.muted, fontSize: 11),
                                    ),
                                  ],
                                ),
                              ),
                              Expanded(
                                flex: 2,
                                child: Text(currency.format(contract), style: const TextStyle(fontSize: 13)),
                              ),
                              Expanded(
                                flex: 2,
                                child: Text(currency.format(revenue), style: const TextStyle(fontSize: 13)),
                              ),
                              Expanded(
                                flex: 2,
                                child: Text(
                                  currency.format(cost),
                                  style: TextStyle(
                                    fontSize: 13,
                                    color: cost > 0 ? Colors.red.shade400 : null,
                                  ),
                                ),
                              ),
                              Expanded(
                                flex: 2,
                                child: Row(
                                  mainAxisSize: MainAxisSize.min,
                                  children: [
                                    _marginChip(margin, isPositive),
                                  ],
                                ),
                              ),
                            ],
                          ),
                        ),
                      );
                    },
                  ),
                ],
              );
            }),
          ],
        ],
      ),
    );
  }

  Widget _marginChip(double margin, bool isPositive) {
    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 4),
      decoration: BoxDecoration(
        color: isPositive ? const Color(0xFFD1FAE5) : const Color(0xFFFEE2E2),
        borderRadius: BorderRadius.circular(12),
      ),
      child: Text(
        '${margin.toStringAsFixed(0)}%',
        style: TextStyle(
          fontSize: 11,
          fontWeight: FontWeight.bold,
          color: isPositive ? const Color(0xFF065F46) : const Color(0xFF991B1B),
        ),
      ),
    );
  }

  Widget _phoneRow(BuildContext context, Map<String, dynamic> p, NumberFormat currency) {
    final String name = p['name'] ?? 'Unknown Project';
    final double revenue = (p['revenue'] as num?)?.toDouble() ?? 0.0;
    final double cost = (p['cost'] as num?)?.toDouble() ?? 0.0;
    final double profit = revenue - cost;
    final double margin = revenue > 0 ? (profit / revenue) * 100 : (cost > 0 ? -100.0 : 0.0);
    final bool isPositive = margin >= 0;

    return EntityListTile(
      leadingIcon: Icons.assignment_outlined,
      title: name,
      subtitle: p['status'] ?? 'Active',
      onTap: () => HomeShellController.of(context)?.selectModule('projects'),
      trailing: Column(
        crossAxisAlignment: CrossAxisAlignment.end,
        mainAxisSize: MainAxisSize.min,
        children: [
          _marginChip(margin, isPositive),
          const SizedBox(height: 4),
          Text(currency.format(revenue), style: TextStyle(fontSize: 12, color: AppTheme.muted)),
        ],
      ),
    );
  }
}

// ─────────────────────────────────────────────────────────
//  Recent activity feed (Custom Pill Badges and Hover Rows)
// ─────────────────────────────────────────────────────────

class _RecentActivity extends StatelessWidget {
  final List<Document> documents;
  final ValueChanged<Document> onViewDoc;
  final String currencySymbol;
  const _RecentActivity({required this.documents, required this.onViewDoc, required this.currencySymbol});

  @override
  Widget build(BuildContext context) {
    final dateFmt = DateFormat('MMM d, yyyy');
    final currency = NumberFormat.currency(symbol: currencySymbol, decimalDigits: 2);

    return Container(
      decoration: BoxDecoration(
        color: AppTheme.surface,
        borderRadius: BorderRadius.circular(16),
        border: Border.all(color: AppTheme.border),
      ),
      padding: const EdgeInsets.all(24),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Row(
            mainAxisAlignment: MainAxisAlignment.spaceBetween,
            children: [
              const Text('Recent Documents Log',
                  style: TextStyle(fontWeight: FontWeight.w800, fontSize: 15)),
              if (documents.isNotEmpty)
                Text(
                  '${documents.length} Records',
                  style: TextStyle(fontSize: 12, color: AppTheme.muted),
                ),
            ],
          ),
          const SizedBox(height: 20),
          if (documents.isEmpty)
            Padding(
              padding: const EdgeInsets.symmetric(vertical: 40),
              child: Column(
                children: [
                  Icon(Icons.feed_outlined, size: 36, color: AppTheme.muted),
                  const SizedBox(height: 12),
                  Text('No recent activity to log.',
                      style: TextStyle(fontSize: 13, color: AppTheme.muted)),
                ],
              ),
            )
          else ...[
            for (int i = 0; i < documents.length; i++) ...[
              _DocumentActivityRow(
                document: documents[i],
                dateString: dateFmt.format(documents[i].issueDate),
                amountString: currency.format(documents[i].total),
                onView: () => onViewDoc(documents[i]),
              ),
              if (i < documents.length - 1) const Divider(height: 1),
            ],
          ]
        ],
      ),
    );
  }
}

class _DocumentActivityRow extends StatefulWidget {
  final Document document;
  final String dateString;
  final String amountString;
  final VoidCallback onView;

  const _DocumentActivityRow({
    required this.document,
    required this.dateString,
    required this.amountString,
    required this.onView,
  });

  @override
  State<_DocumentActivityRow> createState() => _DocumentActivityRowState();
}

class _DocumentActivityRowState extends State<_DocumentActivityRow> {
  bool _isHovered = false;

  @override
  Widget build(BuildContext context) {
    final isDark = Theme.of(context).brightness == Brightness.dark;

    return MouseRegion(
      onEnter: (_) => setState(() => _isHovered = true),
      onExit: (_) => setState(() => _isHovered = false),
      child: AnimatedContainer(
        duration: const Duration(milliseconds: 150),
        padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 14),
        decoration: BoxDecoration(
          color: _isHovered
              ? (isDark
                  ? const Color(0xFF1E293B).withValues(alpha: 0.5)
                  : const Color(0xFFF8FAFC))
              : Colors.transparent,
          borderRadius: BorderRadius.circular(8),
        ),
        child: Row(
          children: [
            Container(
              width: 38,
              height: 38,
              decoration: BoxDecoration(
                color: widget.document.kind == 'quote'
                    ? const Color(0xFFFFFBEB)
                    : const Color(0xFFF5F3FF),
                borderRadius: BorderRadius.circular(10),
              ),
              child: Icon(
                widget.document.kind == 'quote'
                    ? Icons.request_quote_outlined
                    : Icons.receipt_long_outlined,
                size: 18,
                color: widget.document.kind == 'quote'
                    ? const Color(0xFFD97706)
                    : const Color(0xFF7C3AED),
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
                        widget.document.reference,
                        style: const TextStyle(
                            fontWeight: FontWeight.w700, fontSize: 13.5),
                      ),
                      const SizedBox(width: 10),
                      _DashboardStatusBadge(
                        statusLabel: widget.document.status.label,
                        statusValue: widget.document.status.name,
                      ),
                    ],
                  ),
                  const SizedBox(height: 4),
                  Text(
                    '${widget.document.clientDisplayName} · ${widget.dateString}',
                    style: TextStyle(color: AppTheme.muted, fontSize: 12.5),
                  ),
                ],
              ),
            ),
            Text(
              widget.amountString,
              style: const TextStyle(
                fontWeight: FontWeight.w800,
                fontSize: 14,
                fontFeatures: [FontFeature.tabularFigures()],
              ),
            ),
            const SizedBox(width: 16),
            ElevatedButton(
              style: ElevatedButton.styleFrom(
                elevation: 0,
                padding:
                    const EdgeInsets.symmetric(horizontal: 14, vertical: 8),
                backgroundColor: isDark
                    ? const Color(0xFF334155)
                    : const Color(0xFFEEF2FF),
                foregroundColor: isDark
                    ? const Color(0xFFF8FAFC)
                    : const Color(0xFF4F46E5),
                shape: RoundedRectangleBorder(
                    borderRadius: BorderRadius.circular(6)),
                textStyle: const TextStyle(
                    fontWeight: FontWeight.w700, fontSize: 12),
              ),
              onPressed: widget.onView,
              child: const Text('View'),
            ),
          ],
        ),
      ),
    );
  }
}

class _DashboardStatusBadge extends StatelessWidget {
  final String statusLabel;
  final String statusValue;

  const _DashboardStatusBadge(
      {required this.statusLabel, required this.statusValue});

  @override
  Widget build(BuildContext context) {
    Color bg;
    Color fg;

    switch (statusValue.toLowerCase()) {
      case 'paid':
      case 'approved':
        bg = const Color(0xFFD1FAE5);
        fg = const Color(0xFF065F46);
        break;
      case 'draft':
        bg = const Color(0xFFF1F5F9);
        fg = const Color(0xFF475569);
        break;
      case 'overdue':
        bg = const Color(0xFFFEE2E2);
        fg = const Color(0xFF991B1B);
        break;
      case 'open':
      case 'sent':
      default:
        bg = const Color(0xFFDBEAFE);
        fg = const Color(0xFF1E40AF);
        break;
    }

    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 7, vertical: 2.5),
      decoration: BoxDecoration(
        color: bg,
        borderRadius: BorderRadius.circular(6),
        border: Border.all(color: fg.withOpacity(0.2), width: 1),
      ),
      child: Row(
        mainAxisSize: MainAxisSize.min,
        children: [
          Container(
            width: 5,
            height: 5,
            decoration: BoxDecoration(
              color: fg,
              shape: BoxShape.circle,
            ),
          ),
          const SizedBox(width: 4),
          Text(
            statusLabel.toUpperCase(),
            style: TextStyle(
              color: fg,
              fontSize: 9.5,
              fontWeight: FontWeight.w700,
              letterSpacing: 0.4,
            ),
          ),
        ],
      ),
    );
  }
}

// ─────────────────────────────────────────────────────────
//  Quick actions sidebar panel (Modern Grid layout with colored icons)
// ─────────────────────────────────────────────────────────

class _QuickActionsPanel extends StatelessWidget {
  static const _actions = [
    (label: 'New invoice', icon: Icons.receipt_long_rounded, color: Color(0xFF7C3AED), bg: Color(0xFFF5F3FF), moduleId: 'invoices'),
    (label: 'New quote', icon: Icons.request_quote_rounded, color: Color(0xFFD97706), bg: Color(0xFFFFFBEB), moduleId: 'quotes'),
    (label: 'Add employee', icon: Icons.person_add_rounded, color: Color(0xFF4F46E5), bg: Color(0xFFEEF2FF), moduleId: 'employees'),
    (label: 'Generate letter', icon: Icons.article_rounded, color: Color(0xFF2563EB), bg: Color(0xFFEFF6FF), moduleId: 'letters'),
    (label: 'Stamp & sign', icon: Icons.verified_rounded, color: Color(0xFF059669), bg: Color(0xFFECFDF5), moduleId: 'doc_stamper'),
  ];

  @override
  Widget build(BuildContext context) {
    return Container(
      decoration: BoxDecoration(
        color: AppTheme.surface,
        borderRadius: BorderRadius.circular(16),
        border: Border.all(color: AppTheme.border),
      ),
      padding: const EdgeInsets.all(20),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          const Text('Quick start',
              style: TextStyle(fontWeight: FontWeight.w800, fontSize: 15)),
          const SizedBox(height: 16),
          GridView.count(
            crossAxisCount: 2,
            shrinkWrap: true,
            physics: const NeverScrollableScrollPhysics(),
            mainAxisSpacing: 10,
            crossAxisSpacing: 10,
            childAspectRatio: 1.35,
            children: [for (final a in _actions) _actionTile(context, action: a)],
          ),
        ],
      ),
    );
  }

  Widget _actionTile(BuildContext context, {required ({String label, IconData icon, Color color, Color bg, String moduleId}) action}) {
    final isDark = Theme.of(context).brightness == Brightness.dark;
    return Material(
      color: Colors.transparent,
      child: InkWell(
        onTap: () => HomeShellController.of(context)?.selectModule(action.moduleId),
        borderRadius: BorderRadius.circular(10),
        child: Container(
          padding: const EdgeInsets.all(12),
          decoration: BoxDecoration(
            border: Border.all(color: AppTheme.border),
            borderRadius: BorderRadius.circular(10),
            color: AppTheme.subtle,
          ),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            mainAxisAlignment: MainAxisAlignment.center,
            children: [
              Container(
                padding: const EdgeInsets.all(7),
                decoration: BoxDecoration(
                  color: isDark ? action.color.withValues(alpha: 0.18) : action.bg,
                  borderRadius: BorderRadius.circular(8),
                ),
                child: Icon(action.icon, size: 16, color: action.color),
              ),
              const SizedBox(height: 8),
              Text(action.label,
                  maxLines: 1, overflow: TextOverflow.ellipsis,
                  style: const TextStyle(fontWeight: FontWeight.w700, fontSize: 12.5)),
            ],
          ),
        ),
      ),
    );
  }
}

// ─────────────────────────────────────────────────────────
//  Error Banner widget
// ─────────────────────────────────────────────────────────

class _ErrorBanner extends StatelessWidget {
  final String error;
  final VoidCallback onRetry;
  const _ErrorBanner({required this.error, required this.onRetry});

  @override
  Widget build(BuildContext context) {
    return Container(
      margin: const EdgeInsets.only(bottom: 16),
      padding: const EdgeInsets.all(14),
      decoration: BoxDecoration(
        color: const Color(0xFFFEF2F2),
        borderRadius: BorderRadius.circular(12),
        border: Border.all(color: const Color(0xFFFECACA)),
      ),
      child: Row(children: [
        const Icon(Icons.cloud_off_outlined, size: 18, color: Color(0xFF991B1B)),
        const SizedBox(width: 10),
        Expanded(
          child: Text('Workspace sync failed — $error',
              style: const TextStyle(color: Color(0xFF991B1B), fontSize: 13)),
        ),
        TextButton(onPressed: onRetry, child: const Text('Retry')),
      ]),
    );
  }
}

// ─────────────────────────────────────────────────────────
//  Organization edit dialog
// ─────────────────────────────────────────────────────────

class OrgEditDialog extends StatefulWidget {
  final Organization? existing;
  const OrgEditDialog({super.key, this.existing});

  @override
  State<OrgEditDialog> createState() => _OrgEditDialogState();
}

class _OrgEditDialogState extends State<OrgEditDialog> {
  late final Organization _o = widget.existing?.copy() ?? Organization();
  late final _name = TextEditingController(text: _o.name);
  late final _tagline = TextEditingController(text: _o.tagline);
  late final _industry = TextEditingController(text: _o.industry);
  late final _address = TextEditingController(text: _o.address);
  late final _phone = TextEditingController(text: _o.phone);
  late final _email = TextEditingController(text: _o.email);
  late final _website = TextEditingController(text: _o.website);
  late final _taxId = TextEditingController(text: _o.taxId);
  late final _regNo = TextEditingController(text: _o.registrationNumber);
  late final _founded = TextEditingController(text: _o.foundedYear);
  late String _bankDetails = _o.bankDetails;
  late final _currency = TextEditingController(text: _o.currency.isEmpty ? '₹' : _o.currency);
  static const _sizes = [
    '1-10',
    '11-50',
    '51-200',
    '201-500',
    '501-1000',
    '1000+'
  ];

  @override
  void dispose() {
    for (final c in [
      _name,
      _tagline,
      _industry,
      _address,
      _phone,
      _email,
      _website,
      _taxId,
      _regNo,
      _founded,
      _currency
    ]) {
      c.dispose();
    }
    super.dispose();
  }

  void _apply() {
    _o
      ..name = _name.text.trim()
      ..tagline = _tagline.text.trim()
      ..industry = _industry.text.trim()
      ..address = _address.text.trim()
      ..phone = _phone.text.trim()
      ..email = _email.text.trim()
      ..website = _website.text.trim()
      ..taxId = _taxId.text.trim()
      ..registrationNumber = _regNo.text.trim()
      ..foundedYear = _founded.text.trim()
      ..bankDetails = _bankDetails
      ..currency = _currency.text.trim().isEmpty ? '₹' : _currency.text.trim();
  }

  @override
  Widget build(BuildContext context) {
    final isEdit = widget.existing?.isSetup ?? false;
    return Dialog(
      shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(12)),
      child: ConstrainedBox(
        constraints: const BoxConstraints(maxWidth: 640, maxHeight: 720),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Padding(
              padding: const EdgeInsets.fromLTRB(24, 24, 24, 16),
              child: Row(children: [
                Expanded(
                    child: Text(
                        isEdit ? 'Edit organization' : 'Set up organization',
                        style: Theme.of(context).textTheme.titleMedium)),
                IconButton(
                    onPressed: () => Navigator.pop(context),
                    icon: const Icon(Icons.close, size: 20),
                    color: AppTheme.muted),
              ]),
            ),
            const Divider(height: 1),
            Flexible(
              child: SingleChildScrollView(
                padding: const EdgeInsets.fromLTRB(24, 20, 24, 20),
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.stretch,
                  children: [
                    _section('Basics'),
                    TField(label: 'Company name', controller: _name),
                    const SizedBox(height: 12),
                    TField(
                        label: 'Tagline (optional)',
                        controller: _tagline,
                        hint: 'e.g. "Modern software for small teams"'),
                    const SizedBox(height: 12),
                    TField(
                        label: 'Industry',
                        controller: _industry,
                        hint: 'e.g. SaaS, Consulting, Retail'),
                    const SizedBox(height: 20),
                    _section('Contact'),
                    TField(label: 'Address', controller: _address, lines: 2),
                    const SizedBox(height: 12),
                    Row(children: [
                      Expanded(
                          child: TField(
                              label: 'Phone',
                              controller: _phone,
                              keyboard: TextInputType.phone)),
                      const SizedBox(width: 12),
                      Expanded(
                          child: TField(
                              label: 'Email',
                              controller: _email,
                              keyboard: TextInputType.emailAddress)),
                    ]),
                    const SizedBox(height: 12),
                    TField(
                        label: 'Website',
                        controller: _website,
                        keyboard: TextInputType.url,
                        hint: 'https://'),
                    const SizedBox(height: 20),
                    _section('Legal & registration'),
                    Row(children: [
                      Expanded(
                          child: TField(
                              label: 'Tax ID / GSTIN', controller: _taxId)),
                      const SizedBox(width: 12),
                      Expanded(
                          child: TField(
                              label: 'Registration number', controller: _regNo)),
                    ]),
                    const SizedBox(height: 20),
                    _section('Financial Settings'),
                    TField(
                      label: 'Currency Symbol',
                      controller: _currency,
                      hint: 'e.g. ₹, \$, AED, Rs.',
                    ),
                    const SizedBox(height: 12),
                    BankDetailsField(
                      value: _bankDetails,
                      onChanged: (v) => _bankDetails = v,
                    ),
                    const SizedBox(height: 20),
                    _section('Company info'),
                    Row(children: [
                      Expanded(
                          child: TField(
                              label: 'Founded year',
                              controller: _founded,
                              keyboard: TextInputType.number,
                              hint: 'e.g. 2020')),
                      const SizedBox(width: 12),
                      Expanded(
                        child: Labeled(
                          label: 'Company size',
                          child: DropdownButtonFormField<String>(
                            initialValue:
                                _sizes.contains(_o.companySize) ? _o.companySize : null,
                            hint: const Text('Select'),
                            items: [
                              for (final s in _sizes)
                                DropdownMenuItem(
                                    value: s, child: Text('$s employees'))
                            ],
                            onChanged: (v) =>
                                setState(() => _o.companySize = v ?? ''),
                          ),
                        ),
                      ),
                    ]),
                  ],
                ),
              ),
            ),
            const Divider(height: 1),
            Padding(
              padding: const EdgeInsets.all(20),
              child: Row(
                mainAxisAlignment: MainAxisAlignment.end,
                children: [
                  OutlinedButton(
                      onPressed: () => Navigator.pop(context),
                      child: const Text('Cancel')),
                  const SizedBox(width: 12),
                  ElevatedButton(
                    onPressed: () {
                      _apply();
                      if (_o.name.isEmpty) {
                        showSnack(context, 'Company name is required');
                        return;
                      }
                      Navigator.pop(context, _o);
                    },
                    child: Text(isEdit ? 'Save changes' : 'Create organization'),
                  ),
                ],
              ),
            ),
          ],
        ),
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

// ─────────────────────────────────────────────────────────
//  Dashboard Shimmer Skeleton Loading State
// ─────────────────────────────────────────────────────────

class _DashboardSkeleton extends StatelessWidget {
  final bool isMobile;
  const _DashboardSkeleton({this.isMobile = false});

  @override
  Widget build(BuildContext context) {
    final isDark = Theme.of(context).brightness == Brightness.dark;
    final baseColor = isDark ? const Color(0xFF1E293B) : const Color(0xFFE2E8F0);
    final highlightColor = isDark ? const Color(0xFF334155) : const Color(0xFFF1F5F9);

    if (isMobile) {
      return Shimmer.fromColors(
        baseColor: baseColor,
        highlightColor: highlightColor,
        child: ListView(
          physics: const NeverScrollableScrollPhysics(),
          padding: const EdgeInsets.symmetric(horizontal: AppSpace.lg, vertical: AppSpace.md),
          children: [
            Container(
              height: 64,
              decoration: BoxDecoration(color: Colors.white, borderRadius: BorderRadius.circular(12)),
            ),
            const SizedBox(height: 16),
            GridView.count(
              shrinkWrap: true,
              physics: const NeverScrollableScrollPhysics(),
              crossAxisCount: 2,
              crossAxisSpacing: 12,
              mainAxisSpacing: 12,
              childAspectRatio: 1.35,
              children: List.generate(
                4,
                (_) => Container(
                  decoration: BoxDecoration(color: Colors.white, borderRadius: BorderRadius.circular(12)),
                ),
              ),
            ),
            const SizedBox(height: 20),
            Container(
              height: 240,
              decoration: BoxDecoration(color: Colors.white, borderRadius: BorderRadius.circular(12)),
            ),
            const SizedBox(height: 20),
            Container(
              height: 140,
              decoration: BoxDecoration(color: Colors.white, borderRadius: BorderRadius.circular(12)),
            ),
          ],
        ),
      );
    }

    return Shimmer.fromColors(
      baseColor: baseColor,
      highlightColor: highlightColor,
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Row(
            children: List.generate(
              4,
              (index) => Expanded(
                child: Container(
                  margin: EdgeInsets.only(right: index < 3 ? 12 : 0),
                  height: 105,
                  decoration: BoxDecoration(color: Colors.white, borderRadius: BorderRadius.circular(12)),
                ),
              ),
            ),
          ),
          const SizedBox(height: 24),
          Row(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Expanded(
                flex: 3,
                child: Column(
                  children: [
                    Container(
                      height: 260,
                      decoration: BoxDecoration(color: Colors.white, borderRadius: BorderRadius.circular(12)),
                    ),
                    const SizedBox(height: 20),
                    Container(
                      height: 160,
                      decoration: BoxDecoration(color: Colors.white, borderRadius: BorderRadius.circular(12)),
                    ),
                  ],
                ),
              ),
              const SizedBox(width: 24),
              Expanded(
                flex: 2,
                child: Container(
                  height: 440,
                  decoration: BoxDecoration(color: Colors.white, borderRadius: BorderRadius.circular(12)),
                ),
              ),
            ],
          ),
        ],
      ),
    );
  }
}

// ─────────────────────────────────────────────────────────
//  Interactive Financial Health Overview Bar Chart (fl_chart)
// ─────────────────────────────────────────────────────────

class _FinancialOverviewChart extends StatelessWidget {
  final double totalInvoiced;
  final double totalExpenses;
  final double totalOutstanding;
  final double totalRetentionLocked;
  final String currencySymbol;

  const _FinancialOverviewChart({
    required this.totalInvoiced,
    required this.totalExpenses,
    required this.totalOutstanding,
    required this.totalRetentionLocked,
    required this.currencySymbol,
  });

  @override
  Widget build(BuildContext context) {
    final isDark = Theme.of(context).brightness == Brightness.dark;
    final compact = NumberFormat.compactCurrency(symbol: currencySymbol, decimalDigits: 1);

    final values = [totalInvoiced, totalExpenses, totalOutstanding, totalRetentionLocked];
    final maxVal = values.fold<double>(0.0, (prev, elem) => elem > prev ? elem : prev);
    final effectiveMaxY = maxVal <= 0 ? 1000.0 : maxVal * 1.25;

    return AppCard(
      padding: const EdgeInsets.all(AppSpace.xl),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          LayoutBuilder(
            builder: (context, constraints) {
              final isNarrow = constraints.maxWidth < 540;
              final legend = Wrap(
                spacing: 12,
                runSpacing: 6,
                children: [
                  _legendItem('Invoiced', const Color(0xFF3B82F6)),
                  _legendItem('Expenses', const Color(0xFFEF4444)),
                  _legendItem('Receivable', const Color(0xFFF59E0B)),
                  _legendItem('Retention', const Color(0xFF06B6D4)),
                ],
              );

              final headerTitle = Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text(
                    'FINANCIAL HEALTH OVERVIEW',
                    style: TextStyle(
                      fontSize: 11,
                      fontWeight: FontWeight.w700,
                      letterSpacing: 0.8,
                      color: AppTheme.muted,
                    ),
                  ),
                  const SizedBox(height: 4),
                  Text(
                    'Cashflow & Obligations',
                    style: TextStyle(
                      fontSize: 16,
                      fontWeight: FontWeight.bold,
                      color: AppTheme.text,
                    ),
                  ),
                ],
              );

              if (isNarrow) {
                return Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    headerTitle,
                    const SizedBox(height: 12),
                    legend,
                  ],
                );
              }

              return Row(
                mainAxisAlignment: MainAxisAlignment.spaceBetween,
                crossAxisAlignment: CrossAxisAlignment.end,
                children: [
                  headerTitle,
                  Flexible(
                    child: Align(
                      alignment: Alignment.centerRight,
                      child: legend,
                    ),
                  ),
                ],
              );
            },
          ),
          const SizedBox(height: 28),
          SizedBox(
            height: 220,
            child: BarChart(
              BarChartData(
                maxY: effectiveMaxY,
                barTouchData: BarTouchData(
                  touchTooltipData: BarTouchTooltipData(
                    getTooltipColor: (group) => isDark ? const Color(0xFF1E293B) : const Color(0xFF0F172A),
                    tooltipRoundedRadius: 8,
                    getTooltipItem: (group, groupIndex, rod, rodIndex) {
                      final titles = ['Invoiced', 'Expenses', 'Receivable', 'Retention'];
                      return BarTooltipItem(
                        '${titles[groupIndex]}\n',
                        const TextStyle(color: Colors.white70, fontSize: 11, fontWeight: FontWeight.w500),
                        children: [
                          TextSpan(
                            text: compact.format(rod.toY),
                            style: const TextStyle(color: Colors.white, fontSize: 13, fontWeight: FontWeight.bold),
                          ),
                        ],
                      );
                    },
                  ),
                ),
                titlesData: FlTitlesData(
                  show: true,
                  topTitles: const AxisTitles(sideTitles: SideTitles(showTitles: false)),
                  rightTitles: const AxisTitles(sideTitles: SideTitles(showTitles: false)),
                  leftTitles: AxisTitles(
                    sideTitles: SideTitles(
                      showTitles: true,
                      reservedSize: 48,
                      getTitlesWidget: (value, meta) {
                        if (value == 0 || value == meta.max) return const SizedBox.shrink();
                        return Text(
                          compact.format(value),
                          style: TextStyle(fontSize: 10, color: AppTheme.muted, fontWeight: FontWeight.w500),
                        );
                      },
                    ),
                  ),
                  bottomTitles: AxisTitles(
                    sideTitles: SideTitles(
                      showTitles: true,
                      getTitlesWidget: (value, meta) {
                        final labels = ['Invoiced', 'Expenses', 'Receivable', 'Retention'];
                        final idx = value.toInt();
                        if (idx < 0 || idx >= labels.length) return const SizedBox.shrink();
                        return Padding(
                          padding: const EdgeInsets.only(top: 8),
                          child: Text(
                            labels[idx],
                            style: TextStyle(
                              fontSize: 11,
                              fontWeight: FontWeight.w600,
                              color: AppTheme.muted,
                            ),
                          ),
                        );
                      },
                    ),
                  ),
                ),
                gridData: FlGridData(
                  show: true,
                  drawVerticalLine: false,
                  horizontalInterval: effectiveMaxY / 4 > 0 ? effectiveMaxY / 4 : 250,
                  getDrawingHorizontalLine: (value) => FlLine(
                    color: AppTheme.border.withOpacity(0.5),
                    strokeWidth: 1,
                    dashArray: [4, 4],
                  ),
                ),
                borderData: FlBorderData(show: false),
                barGroups: [
                  _barGroup(0, totalInvoiced, const Color(0xFF3B82F6)),
                  _barGroup(1, totalExpenses, const Color(0xFFEF4444)),
                  _barGroup(2, totalOutstanding, const Color(0xFFF59E0B)),
                  _barGroup(3, totalRetentionLocked, const Color(0xFF06B6D4)),
                ],
              ),
            ),
          ),
        ],
      ),
    );
  }

  static BarChartGroupData _barGroup(int x, double y, Color color) {
    return BarChartGroupData(
      x: x,
      barRods: [
        BarChartRodData(
          toY: y < 0 ? 0 : y,
          color: color,
          width: 28,
          borderRadius: const BorderRadius.vertical(top: Radius.circular(6)),
          backDrawRodData: BackgroundBarChartRodData(
            show: true,
            toY: 0,
            color: Colors.transparent,
          ),
        ),
      ],
    );
  }

  static Widget _legendItem(String label, Color color) {
    return Row(
      mainAxisSize: MainAxisSize.min,
      children: [
        Container(
          width: 8,
          height: 8,
          decoration: BoxDecoration(color: color, shape: BoxShape.circle),
        ),
        const SizedBox(width: 6),
        Text(label, style: TextStyle(fontSize: 11.5, color: AppTheme.muted, fontWeight: FontWeight.w500)),
      ],
    );
  }
}

