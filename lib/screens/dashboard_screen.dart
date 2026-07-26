import 'package:flutter/material.dart';
import 'package:intl/intl.dart';
import '../main.dart' show auth;
import '../models/models.dart';
import '../services/database.dart';
import '../theme/app_theme.dart';
import '../widgets/common.dart';
import 'home_shell.dart' show HomeShellController;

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
      final org = await Database.getOrganization();

      List<Document> recentDocs = [];
      double monthBilling = 0;
      List<Document> retentionAlerts = [];
      double totalExpenses = 0;
      List<Map<String, dynamic>> projectsProfit = [];
      double totalOutstanding = 0;
      double totalRetentionLocked = 0;
      double totalInvoiced = 0;

      if (org != null) {
        final invoices = await Database.listDocuments('invoice');
        final quotes = await Database.listDocuments('quote');
        retentionAlerts = await Database.getUpcomingRetentions();
        totalExpenses = await Database.getTotalExpenses();
        projectsProfit = await Database.getProjectsProfitabilitySummary();

        // Combine and sort by createdAt
        final allDocs = [...invoices, ...quotes]
          ..sort((a, b) => b.createdAt.compareTo(a.createdAt));
        recentDocs = allDocs.take(4).toList();

        final now = DateTime.now();
        final currentMonthInvoices = invoices.where((d) =>
            d.createdAt.year == now.year && d.createdAt.month == now.month);
        monthBilling = currentMonthInvoices.fold<double>(
            0.0, (sum, d) => sum + d.total);

        // Calculate aggregates:
        final finalizedInvoices = invoices.where((d) => d.status != DocumentStatus.draft);
        totalInvoiced = finalizedInvoices.fold<double>(0.0, (sum, d) => sum + d.total);
        totalOutstanding = finalizedInvoices.fold<double>(0.0, (sum, d) => sum + d.balanceDue);
        totalRetentionLocked = finalizedInvoices
            .where((d) => d.status == DocumentStatus.paidRetention && d.retentionStatus == 'held')
            .fold<double>(0.0, (sum, d) => sum + d.retentionAmount);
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

  String get _greeting {
    final hour = DateTime.now().hour;
    if (hour < 12) return 'Good morning';
    if (hour < 17) return 'Good afternoon';
    return 'Good evening';
  }

  @override
  Widget build(BuildContext context) {
    final hasOrg = _org?.isSetup ?? false;
    final userName = auth.current?.displayName ?? 'Admin';
    final dateString = DateFormat('EEEE, MMMM d').format(DateTime.now());

    return ModulePage(
      title: 'Command Center',
      subtitle: '$dateString · Business Health Summary',
      actions: [
        if (hasOrg)
          OutlinedButton.icon(
            onPressed: _editOrg,
            icon: const Icon(Icons.edit_outlined, size: 16),
            label: const Text('Edit Org Details'),
          ),
      ],
      body: _loading
          ? const Padding(
              padding: EdgeInsets.all(80),
              child: Center(
                child: Column(
                  mainAxisSize: MainAxisSize.min,
                  children: [
                    CircularProgressIndicator(strokeWidth: 3),
                    SizedBox(height: 16),
                    Text('Analyzing workspace data...',
                        style: TextStyle(color: Colors.grey, fontSize: 13)),
                  ],
                ),
              ),
            )
          : Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                if (_error != null) _ErrorBanner(error: _error!, onRetry: _load),

                // Hero Greeting Banner Card
                _HeroWelcomeBanner(
                  greeting: _greeting,
                  userName: userName,
                  hasOrg: hasOrg,
                  orgName: _org?.name ?? '',
                  dateString: dateString,
                ),
                const SizedBox(height: 28),

                if (!hasOrg) ...[
                  _OrgEmptyState(onSetup: _editOrg),
                  const SizedBox(height: 28),
                ],

                // Top KPIs Indicators Row
                _MetricsRow(
                  totalInvoiced: _totalInvoiced,
                  totalExpenses: _totalExpenses,
                  totalOutstanding: _totalOutstanding,
                  totalRetentionLocked: _totalRetentionLocked,
                  currencySymbol: _org?.currency ?? '₹',
                ),
                const SizedBox(height: 28),

                // Two Column Layout
                LayoutBuilder(builder: (context, constraints) {
                  final wide = constraints.maxWidth >= 1080;

                  final mainColumn = Column(
                    crossAxisAlignment: CrossAxisAlignment.stretch,
                    children: [
                      // Goals Widget
                      _GoalTracker(
                          monthBilling: _monthBilling, target: _billingTarget, currencySymbol: _org?.currency ?? '₹'),
                      const SizedBox(height: 24),

                      // Project Profitability Summary Matrix
                      _ProjectPerformanceMatrix(
                        projectsProfit: _projectsProfit,
                        currencySymbol: _org?.currency ?? '₹',
                      ),
                      const SizedBox(height: 24),

                      // Recent Documents Feed
                      _RecentActivity(
                        documents: _recentDocs,
                        onViewDoc: (doc) {
                          // Direct navigation based on kind
                          final index = doc.kind == 'quote' ? 3 : 4;
                          HomeShellController.of(context)?.onSelect(index);
                        },
                        currencySymbol: _org?.currency ?? '₹',
                      ),
                    ],
                  );

                  final sidebarColumn = Column(
                    crossAxisAlignment: CrossAxisAlignment.stretch,
                    children: [
                      _RetentionAlertsPanel(alerts: _retentionAlerts),
                      _QuickActionsPanel(),
                      const SizedBox(height: 24),
                      if (hasOrg) _WorkspaceSummaryCard(org: _org!),
                    ],
                  );

                  if (wide) {
                    return Row(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        Expanded(flex: 7, child: mainColumn),
                        const SizedBox(width: 28),
                        Expanded(flex: 4, child: sidebarColumn),
                      ],
                    );
                  } else {
                    return Column(
                      crossAxisAlignment: CrossAxisAlignment.stretch,
                      children: [
                        mainColumn,
                        const SizedBox(height: 24),
                        sidebarColumn,
                      ],
                    );
                  }
                }),
              ],
            ),
    );
  }
}

// ─────────────────────────────────────────────────────────
//  Retention Alerts Widget
// ─────────────────────────────────────────────────────────

class _RetentionAlertsPanel extends StatelessWidget {
  final List<Document> alerts;
  const _RetentionAlertsPanel({required this.alerts});

  @override
  Widget build(BuildContext context) {
    final maturedAlerts = alerts.where((d) => d.retentionReleaseDate != null && d.retentionReleaseDate!.isBefore(DateTime.now()) && d.retentionStatus == 'held').toList();
    if (maturedAlerts.isEmpty) return const SizedBox();

    return SectionCard(
      title: 'Retention Alerts',
      padding: const EdgeInsets.all(16),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Row(
            children: [
              const Icon(Icons.warning_amber_rounded, color: Colors.orange, size: 20),
              const SizedBox(width: 8),
              Text(
                '${maturedAlerts.length} matured retentions!',
                style: const TextStyle(fontWeight: FontWeight.bold, fontSize: 13, color: Colors.orange),
              ),
            ],
          ),
          const SizedBox(height: 12),
          ListView.separated(
            shrinkWrap: true,
            physics: const NeverScrollableScrollPhysics(),
            itemCount: maturedAlerts.length.clamp(0, 3), // show up to 3 alerts
            separatorBuilder: (_, __) => const SizedBox(height: 10),
            itemBuilder: (context, idx) {
              final d = maturedAlerts[idx];
              final df = DateFormat('yyyy-MM-dd');
              return Container(
                padding: const EdgeInsets.all(10),
                decoration: BoxDecoration(
                  color: AppTheme.subtle,
                  borderRadius: BorderRadius.circular(8),
                ),
                child: Row(
                  children: [
                    Expanded(
                      child: Column(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [
                          Text('Invoice #${d.reference}', style: const TextStyle(fontWeight: FontWeight.bold, fontSize: 12)),
                          Text(d.project.isNotEmpty ? d.project : 'No Project Name', style: TextStyle(color: AppTheme.muted, fontSize: 11)),
                          Text('Released: ${df.format(d.retentionReleaseDate!)}', style: const TextStyle(color: Colors.red, fontSize: 10, fontWeight: FontWeight.w600)),
                        ],
                      ),
                    ),
                    Text(
                      '\$${d.retentionAmount.toStringAsFixed(0)}',
                      style: const TextStyle(fontWeight: FontWeight.bold, fontSize: 12, color: Colors.green),
                    ),
                  ],
                ),
              );
            },
          ),
          const SizedBox(height: 12),
          SizedBox(
            width: double.infinity,
            child: OutlinedButton(
              onPressed: () {
                // Navigate to Projects page (index 1)
                HomeShellController.of(context)?.onSelect(1);
              },
              child: const Text('Go to Projects Ledger', style: TextStyle(fontSize: 12)),
            ),
          ),
        ],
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
//  Hero Welcome Banner Card
// ─────────────────────────────────────────────────────────

class _HeroWelcomeBanner extends StatelessWidget {
  final String greeting;
  final String userName;
  final bool hasOrg;
  final String orgName;
  final String dateString;

  const _HeroWelcomeBanner({
    required this.greeting,
    required this.userName,
    required this.hasOrg,
    required this.orgName,
    required this.dateString,
  });

  @override
  Widget build(BuildContext context) {
    final isDark = Theme.of(context).brightness == Brightness.dark;

    return Container(
      width: double.infinity,
      padding: const EdgeInsets.symmetric(horizontal: 28, vertical: 32),
      decoration: BoxDecoration(
        borderRadius: BorderRadius.circular(16),
        gradient: LinearGradient(
          colors: isDark
              ? [
                  const Color(0xFF1E1B4B), // Indigo 950
                  const Color(0xFF0F172A), // Slate 900
                ]
              : [
                  const Color(0xFF4F46E5), // Indigo 600
                  const Color(0xFF3B82F6), // Blue 500
                ],
          begin: Alignment.topLeft,
          end: Alignment.bottomRight,
        ),
        boxShadow: [
          BoxShadow(
            color: isDark
                ? Colors.black.withValues(alpha: 0.3)
                : const Color(0xFF4F46E5).withValues(alpha: 0.15),
            blurRadius: 15,
            offset: const Offset(0, 6),
          ),
        ],
      ),
      child: LayoutBuilder(builder: (context, constraints) {
        final isWide = constraints.maxWidth > 650;

        final textBlock = Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Container(
              padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 4),
              decoration: BoxDecoration(
                color: isDark
                    ? const Color(0xFF312E81) // Indigo 900
                    : Colors.white.withValues(alpha: 0.15),
                borderRadius: BorderRadius.circular(20),
              ),
              child: Row(
                mainAxisSize: MainAxisSize.min,
                children: [
                  Icon(Icons.calendar_today_outlined,
                      size: 11, color: isDark ? const Color(0xFFC7D2FE) : Colors.white),
                  const SizedBox(width: 6),
                  Text(
                    dateString,
                    style: TextStyle(
                      fontSize: 11,
                      fontWeight: FontWeight.w700,
                      color: isDark ? const Color(0xFFC7D2FE) : Colors.white,
                      letterSpacing: 0.2,
                    ),
                  ),
                ],
              ),
            ),
            const SizedBox(height: 16),
            Text(
              '$greeting, $userName',
              style: const TextStyle(
                fontSize: 26,
                fontWeight: FontWeight.w900,
                color: Colors.white,
                letterSpacing: -0.5,
              ),
            ),
            const SizedBox(height: 6),
            Text(
              hasOrg
                  ? 'Welcome back to your workspace. Here\'s what\'s happening at $orgName today.'
                  : 'Let\'s configure your company settings to fully customize your templates and invoices.',
              style: TextStyle(
                color: isDark
                    ? const Color(0xFFCBD5E1) // Slate 300
                    : Colors.white.withValues(alpha: 0.85),
                fontSize: 14,
                fontWeight: FontWeight.w400,
              ),
            ),
          ],
        );

        if (isWide) {
          return Row(
            mainAxisAlignment: MainAxisAlignment.spaceBetween,
            children: [
              Expanded(child: textBlock),
              const SizedBox(width: 24),
              Container(
                width: 90,
                height: 90,
                decoration: BoxDecoration(
                  color: isDark
                      ? const Color(0xFF312E81).withValues(alpha: 0.4)
                      : Colors.white.withValues(alpha: 0.1),
                  shape: BoxShape.circle,
                ),
                child: Center(
                  child: Icon(
                    Icons.dashboard_customize_outlined,
                    size: 40,
                    color: isDark ? const Color(0xFFC7D2FE) : Colors.white,
                  ),
                ),
              ),
            ],
          );
        } else {
          return textBlock;
        }
      }),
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
          icon: Icons.receipt_long_outlined,
          lightBg: const Color(0xFFECFDF5),
          lightIcon: const Color(0xFF059669),
          darkBg: const Color(0xFF064E3B),
          darkIcon: const Color(0xFF34D399),
          trendText: 'Finalized invoices',
          trendColor: const Color(0xFF10B981),
        ),
        _metricTile(
          context,
          label: 'Project Expenses',
          value: currency.format(totalExpenses),
          icon: Icons.trending_up_outlined,
          lightBg: const Color(0xFFFEF2F2),
          lightIcon: const Color(0xFFDC2626),
          darkBg: const Color(0xFF7F1D1D),
          darkIcon: const Color(0xFFF87171),
          trendText: 'Total logged costs',
          trendColor: const Color(0xFFEF4444),
        ),
        _metricTile(
          context,
          label: 'Operating Income',
          value: currency.format(profit),
          icon: Icons.savings_outlined,
          lightBg: const Color(0xFFEEF2FF),
          lightIcon: const Color(0xFF4F46E5),
          darkBg: const Color(0xFF1E1B4B),
          darkIcon: const Color(0xFF818CF8),
          trendText: 'Margin: ${margin.toStringAsFixed(1)}%',
          trendColor: const Color(0xFF6366F1),
        ),
        _metricTile(
          context,
          label: 'Accounts Receivable',
          value: currency.format(totalOutstanding),
          icon: Icons.pending_actions_outlined,
          lightBg: const Color(0xFFFFFBEB),
          lightIcon: const Color(0xFFD97706),
          darkBg: const Color(0xFF451A03),
          darkIcon: const Color(0xFFFBBF24),
          trendText: 'Unpaid balance',
          trendColor: const Color(0xFFF59E0B),
        ),
        _metricTile(
          context,
          label: 'Retention Held',
          value: currency.format(totalRetentionLocked),
          icon: Icons.lock_clock_outlined,
          lightBg: const Color(0xFFF0F9FF),
          lightIcon: const Color(0xFF0284C7),
          darkBg: const Color(0xFF0C4A6E),
          darkIcon: const Color(0xFF38BDF8),
          trendText: 'Locked contractor funds',
          trendColor: const Color(0xFF0EA5E9),
        ),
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
                Text(
                  value,
                  style: const TextStyle(
                    fontSize: 20,
                    fontWeight: FontWeight.w800,
                    letterSpacing: -0.5,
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
              itemCount: projectsProfit.length.clamp(0, 5), // show top 5 projects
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
                    // Navigate to Projects Ledger (index 1)
                    HomeShellController.of(context)?.onSelect(1);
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
                              Container(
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
                              ),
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
                    '${widget.document.clientName} · ${widget.dateString}',
                    style: TextStyle(color: AppTheme.muted, fontSize: 12.5),
                  ),
                ],
              ),
            ),
            Text(
              widget.amountString,
              style:
                  const TextStyle(fontWeight: FontWeight.w800, fontSize: 14),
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
        bg = const Color(0xFFF3F4F6);
        fg = const Color(0xFF374151);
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
      padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 3),
      decoration: BoxDecoration(
        color: bg,
        borderRadius: BorderRadius.circular(20),
      ),
      child: Text(
        statusLabel.toUpperCase(),
        style: TextStyle(
          color: fg,
          fontSize: 9,
          fontWeight: FontWeight.w800,
          letterSpacing: 0.5,
        ),
      ),
    );
  }
}

// ─────────────────────────────────────────────────────────
//  Quick actions sidebar panel (Modern Grid layout with colored icons)
// ─────────────────────────────────────────────────────────

class _QuickActionsPanel extends StatelessWidget {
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
          const Text('Quick Start Actions',
              style: TextStyle(fontWeight: FontWeight.w800, fontSize: 15)),
          const SizedBox(height: 16),
          _actionTile(
            context,
            label: 'New Invoice',
            desc: 'Create and issue a bill to a client',
            icon: Icons.receipt_long_outlined,
            iconColor: const Color(0xFF7C3AED),
            bgColor: const Color(0xFFF5F3FF),
            targetTab: 4,
          ),
          const SizedBox(height: 12),
          _actionTile(
            context,
            label: 'New Quote',
            desc: 'Generate a cost estimate proposal',
            icon: Icons.request_quote_outlined,
            iconColor: const Color(0xFFD97706),
            bgColor: const Color(0xFFFFFBEB),
            targetTab: 3,
          ),
          const SizedBox(height: 12),
          _actionTile(
            context,
            label: 'Add Employee',
            desc: 'Register a team member profile',
            icon: Icons.person_add_alt_1_outlined,
            iconColor: const Color(0xFF4F46E5),
            bgColor: const Color(0xFFEEF2FF),
            targetTab: 6,
          ),
          const SizedBox(height: 12),
          _actionTile(
            context,
            label: 'Generate Letters',
            desc: 'Create HR/warning/promo letters',
            icon: Icons.description_outlined,
            iconColor: const Color(0xFF2563EB),
            bgColor: const Color(0xFFEFF6FF),
            targetTab: 7,
          ),
          const SizedBox(height: 12),
          _actionTile(
            context,
            label: 'Stamp & Sign Doc',
            desc: 'Upload document and drag-and-drop stamp/sign',
            icon: Icons.approval_outlined,
            iconColor: const Color(0xFF059669),
            bgColor: const Color(0xFFECFDF5),
            targetTab: 8,
          ),
        ],
      ),
    );
  }

  Widget _actionTile(
    BuildContext context, {
    required String label,
    required String desc,
    required IconData icon,
    required Color iconColor,
    required Color bgColor,
    required int targetTab,
  }) {
    final isDark = Theme.of(context).brightness == Brightness.dark;

    return HoverCard(
      scale: 1.01,
      child: Material(
        color: Colors.transparent,
        child: InkWell(
          onTap: () {
            HomeShellController.of(context)?.onSelect(targetTab);
          },
          borderRadius: BorderRadius.circular(12),
          child: Container(
            padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 14),
            decoration: BoxDecoration(
              border: Border.all(color: AppTheme.border),
              borderRadius: BorderRadius.circular(12),
            ),
            child: Row(
              children: [
                Container(
                  padding: const EdgeInsets.all(10),
                  decoration: BoxDecoration(
                    color: isDark ? iconColor.withValues(alpha: 0.15) : bgColor,
                    borderRadius: BorderRadius.circular(10),
                  ),
                  child: Icon(icon, size: 18, color: iconColor),
                ),
                const SizedBox(width: 14),
                Expanded(
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Text(
                        label,
                        style: const TextStyle(
                            fontWeight: FontWeight.w700, fontSize: 13.5),
                      ),
                      const SizedBox(height: 2),
                      Text(
                        desc,
                        style: TextStyle(
                            color: AppTheme.muted,
                            fontSize: 11,
                            fontWeight: FontWeight.w500),
                      ),
                    ],
                  ),
                ),
                Icon(Icons.arrow_forward_ios_outlined,
                    size: 11, color: AppTheme.muted),
              ],
            ),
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
  late final _bankDetails = TextEditingController(text: _o.bankDetails);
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
      _bankDetails,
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
      ..bankDetails = _bankDetails.text.trim()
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
                    TField(
                      label: 'Default Bank Details',
                      controller: _bankDetails,
                      lines: 3,
                      hint: 'e.g. Account Name, Bank Name, Account Number, IBAN, Swift etc.',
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
