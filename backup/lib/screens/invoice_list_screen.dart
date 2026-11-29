import 'package:flutter/material.dart';
import 'package:intl/intl.dart';
import '../models/models.dart';
import '../services/database.dart';
import '../theme/app_theme.dart';
import '../theme/tokens.dart';
import '../widgets/common.dart';
import '../widgets/mobile/entity_list_tile.dart';
import 'invoice_detail_screen.dart';
import 'invoice_form_screen.dart';

class InvoiceListScreen extends StatefulWidget {
  const InvoiceListScreen({super.key});
  @override
  State<InvoiceListScreen> createState() => _InvoiceListScreenState();
}

enum InvoiceMobileFilter { all, unpaid, overdue, paid, draft }

class _InvoiceListScreenState extends State<InvoiceListScreen> {
  List<Document> _all = [];
  List<Document> _filtered = [];
  InvoiceSummary _summary = const InvoiceSummary();
  bool _loading = true;
  String? _error;
  String _search = '';
  InvoiceMobileFilter _filter = InvoiceMobileFilter.all;

  Organization? _org;

  @override
  void initState() {
    super.initState();
    _load();
  }

  static bool _isOverdue(Document d) {
    if (d.status == DocumentStatus.paid || d.status == DocumentStatus.voided) return false;
    if (d.dueDate == null) return false;
    return d.dueDate!.isBefore(DateTime.now());
  }

  Future<void> _load() async {
    setState(() { _loading = true; _error = null; });
    try {
      final docs = await Database.listDocuments('invoice');
      final org = await Database.getOrganization();
      if (!mounted) return;
      setState(() {
        _all = docs;
        _summary = Database.computeInvoiceSummary(docs);
        _org = org;
        _applySearch();
        _loading = false;
      });
    } catch (e) {
      if (!mounted) return;
      setState(() { _error = e.toString(); _loading = false; });
    }
  }

  void _applySearch() {
    List<Document> list = _all;
    switch (_filter) {
      case InvoiceMobileFilter.all:
        break;
      case InvoiceMobileFilter.unpaid:
        list = list.where((d) => d.balanceDue > 0 && d.status != DocumentStatus.draft).toList();
        break;
      case InvoiceMobileFilter.overdue:
        list = list.where(_isOverdue).toList();
        break;
      case InvoiceMobileFilter.paid:
        list = list.where((d) => d.status == DocumentStatus.paid || d.balanceDue == 0).toList();
        break;
      case InvoiceMobileFilter.draft:
        list = list.where((d) => d.status == DocumentStatus.draft).toList();
        break;
    }

    if (_search.isNotEmpty) {
      final q = _search.toLowerCase();
      list = list
          .where((d) =>
              d.reference.toLowerCase().contains(q) ||
              d.clientName.toLowerCase().contains(q) ||
              d.clientDisplayName.toLowerCase().contains(q))
          .toList();
    }
    _filtered = list;
  }

  Future<void> _openNew() async {
    final changed = await Navigator.push<bool>(
      context,
      MaterialPageRoute(
          builder: (_) => const InvoiceFormScreen(), fullscreenDialog: true),
    );
    if (changed == true) _load();
  }

  Future<void> _openDetail(Document doc) async {
    final changed = await Navigator.push<bool>(
      context,
      MaterialPageRoute(
          builder: (_) => InvoiceDetailScreen(doc: doc)),
    );
    if (changed == true) _load();
  }

  @override
  Widget build(BuildContext context) {
    final isWide = MediaQuery.of(context).size.width >= AppMobile.mediumMax;
    return ModulePage(
      title: 'Invoices',
      subtitle: 'Track, manage and collect payments.',
      mobileBody: _buildMobileInvoices(context),
      floatingActionButton: FloatingActionButton.extended(
        onPressed: _openNew,
        backgroundColor: AppTheme.accent,
        foregroundColor: Colors.white,
        icon: const Icon(Icons.add_rounded, size: 20),
        label: const Text('New Invoice', style: TextStyle(fontWeight: FontWeight.bold)),
      ),
      actions: [
        SizedBox(
          width: 220,
          child: TextField(
            decoration: InputDecoration(
              hintText: 'Search invoices…',
              prefixIcon: Icon(Icons.search_rounded, size: 18, color: AppTheme.muted),
              isDense: true,
              contentPadding:
                  const EdgeInsets.symmetric(vertical: 10, horizontal: 12),
              border: OutlineInputBorder(
                borderRadius: BorderRadius.circular(AppRadius.control),
                borderSide: BorderSide(color: AppTheme.border),
              ),
              enabledBorder: OutlineInputBorder(
                borderRadius: BorderRadius.circular(AppRadius.control),
                borderSide: BorderSide(color: AppTheme.border),
              ),
            ),
            onChanged: (v) =>
                setState(() { _search = v; _applySearch(); }),
          ),
        ),
        const SizedBox(width: 12),
        ElevatedButton.icon(
          onPressed: _openNew,
          icon: const Icon(Icons.add_rounded, size: 18),
          label: const Text('New Invoice'),
        ),
      ],
      body: _loading
          ? const Padding(
              padding: EdgeInsets.all(40),
              child: Center(child: CircularProgressIndicator()))
          : _error != null
              ? _ErrorBanner(error: _error!, onRetry: _load)
              : Column(
                  crossAxisAlignment: CrossAxisAlignment.stretch,
                  children: [
                    _SummaryBar(summary: _summary, currencySymbol: _org?.currency ?? '₹'),
                    const SizedBox(height: 16),
                    SectionCard(
                      padding: EdgeInsets.zero,
                      child: Column(children: [
                        if (isWide) const _TableHeader(),
                        if (_filtered.isEmpty)
                          _emptyState()
                        else
                          for (int i = 0; i < _filtered.length; i++) ...[
                            isWide
                                ? _InvoiceRow(
                                    doc: _filtered[i],
                                    onTap: () => _openDetail(_filtered[i]),
                                    currencySymbol: _org?.currency ?? '₹',
                                  )
                                : _InvoiceListTile(
                                    doc: _filtered[i],
                                    onTap: () => _openDetail(_filtered[i]),
                                    currencySymbol: _org?.currency ?? '₹',
                                  ),
                            if (i < _filtered.length - 1)
                              isWide ? const Divider(height: 1) : entityListDivider(),
                          ],
                      ]),
                    ),
                  ],
                ),
    );
  }

  Widget _buildMobileInvoices(BuildContext context) {
    if (_loading) {
      return const Center(child: CircularProgressIndicator());
    }

    if (_error != null) {
      return _ErrorBanner(error: _error!, onRetry: _load);
    }

    final currency = _org?.currency ?? '₹';
    final fmt = NumberFormat.compactCurrency(symbol: currency, decimalDigits: 1);

    return RefreshIndicator(
      onRefresh: _load,
      color: AppTheme.accent,
      child: Column(
        children: [
          // Sticky Search & Filter Header
          Container(
            color: AppTheme.surface,
            padding: const EdgeInsets.fromLTRB(AppSpace.lg, AppSpace.sm, AppSpace.lg, AppSpace.sm),
            child: Column(
              children: [
                // Search Input
                TextField(
                  decoration: InputDecoration(
                    hintText: 'Search invoices or clients…',
                    prefixIcon: const Icon(Icons.search, size: 18),
                    suffixIcon: _search.isNotEmpty
                        ? IconButton(
                            icon: const Icon(Icons.clear, size: 18),
                            onPressed: () {
                              setState(() {
                                _search = '';
                                _applySearch();
                              });
                            },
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
                  onChanged: (v) {
                    setState(() {
                      _search = v;
                      _applySearch();
                    });
                  },
                ),
                const SizedBox(height: AppSpace.sm),

                // Horizontal Filter Chips
                SingleChildScrollView(
                  scrollDirection: Axis.horizontal,
                  child: Row(
                    children: [
                      _filterChip(InvoiceMobileFilter.all, 'All (${_all.length})'),
                      const SizedBox(width: 8),
                      _filterChip(
                        InvoiceMobileFilter.unpaid,
                        'Unpaid (${_all.where((d) => d.balanceDue > 0 && d.status != DocumentStatus.draft).length})',
                      ),
                      const SizedBox(width: 8),
                      _filterChip(
                        InvoiceMobileFilter.overdue,
                        'Overdue (${_all.where(_isOverdue).length})',
                      ),
                      const SizedBox(width: 8),
                      _filterChip(
                        InvoiceMobileFilter.paid,
                        'Paid (${_all.where((d) => d.status == DocumentStatus.paid || d.balanceDue == 0).length})',
                      ),
                      const SizedBox(width: 8),
                      _filterChip(
                        InvoiceMobileFilter.draft,
                        'Drafts (${_all.where((d) => d.status == DocumentStatus.draft).length})',
                      ),
                    ],
                  ),
                ),
              ],
            ),
          ),
          const Divider(height: 1),

          // Mobile Summary Glance Strip
          Container(
            padding: const EdgeInsets.symmetric(horizontal: AppSpace.lg, vertical: AppSpace.sm),
            color: AppTheme.subtle,
            child: Row(
              children: [
                Expanded(
                  child: Row(
                    children: [
                      Text('OUTSTANDING: ',
                          style: TextStyle(fontSize: 10.5, fontWeight: FontWeight.w700, color: AppTheme.muted)),
                      Text(fmt.format(_summary.totalOutstanding),
                          style: const TextStyle(fontSize: 12, fontWeight: FontWeight.w800)),
                    ],
                  ),
                ),
                if (_summary.overdue > 0) ...[
                  Container(
                    padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 2),
                    decoration: BoxDecoration(
                      color: AppTheme.dangerSoft,
                      borderRadius: BorderRadius.circular(4),
                    ),
                    child: Text(
                      'OVERDUE: ${fmt.format(_summary.overdue)}',
                      style: TextStyle(fontSize: 10.5, fontWeight: FontWeight.w700, color: AppTheme.danger),
                    ),
                  ),
                ],
              ],
            ),
          ),
          const Divider(height: 1),

          // Invoice Feed
          Expanded(
            child: _filtered.isEmpty
                ? _emptyState()
                : ListView.separated(
                    padding: const EdgeInsets.only(bottom: AppMobile.scrollBottomClearanceWithFab),
                    itemCount: _filtered.length,
                    separatorBuilder: (_, __) => entityListDivider(),
                    itemBuilder: (context, i) {
                      final doc = _filtered[i];
                      return _InvoiceListTile(
                        doc: doc,
                        onTap: () => _openDetail(doc),
                        currencySymbol: currency,
                      );
                    },
                  ),
          ),
        ],
      ),
    );
  }

  Widget _filterChip(InvoiceMobileFilter filter, String label) {
    final isSelected = _filter == filter;
    return InkWell(
      onTap: () {
        setState(() {
          _filter = filter;
          _applySearch();
        });
      },
      borderRadius: BorderRadius.circular(20),
      child: Container(
        padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 6),
        decoration: BoxDecoration(
          color: isSelected ? AppTheme.accent : Colors.transparent,
          borderRadius: BorderRadius.circular(20),
          border: Border.all(
            color: isSelected ? AppTheme.accent : AppTheme.border,
          ),
        ),
        child: Text(
          label,
          style: TextStyle(
            fontSize: 12,
            fontWeight: isSelected ? FontWeight.w700 : FontWeight.w500,
            color: isSelected ? Colors.white : AppTheme.text,
          ),
        ),
      ),
    );
  }

  Widget _emptyState() => Padding(
        padding: const EdgeInsets.all(40),
        child: Column(children: [
          Icon(Icons.receipt_long_outlined,
              size: 40, color: AppTheme.muted),
          const SizedBox(height: 12),
          Text('No invoices yet',
              style: Theme.of(context).textTheme.titleMedium),
          const SizedBox(height: 4),
          Text(
            _search.isEmpty
                ? 'Click "New Invoice" to create your first one.'
                : 'No invoices match "$_search".',
            style: Theme.of(context).textTheme.bodySmall,
          ),
        ]),
      );
}

// ─────────────────────────────────────────────────────────
//  Payment summary bar
// ─────────────────────────────────────────────────────────

class _SummaryBar extends StatelessWidget {
  final InvoiceSummary summary;
  final String currencySymbol;
  const _SummaryBar({required this.summary, required this.currencySymbol});

  @override
  Widget build(BuildContext context) {
    final fmt = NumberFormat.currency(symbol: currencySymbol, decimalDigits: 2);
    final tiles = [
      _SummaryTile(
          label: 'Total Outstanding',
          value: fmt.format(summary.totalOutstanding)),
      _SummaryTile(
          label: 'Due Today',
          value: fmt.format(summary.dueToday),
          valueColor: summary.dueToday > 0 ? AppTheme.warning : null),
      _SummaryTile(
          label: 'Due Within 30 Days',
          value: fmt.format(summary.dueWithin30Days)),
      _SummaryTile(
          label: 'Overdue',
          value: fmt.format(summary.overdue),
          valueColor: summary.overdue > 0 ? AppTheme.danger : null),
      _SummaryTile(
          label: 'Avg Days to Pay',
          value: summary.avgDaysToPay == 0
              ? '0 Days'
              : '${summary.avgDaysToPay.toStringAsFixed(1)} Days'),
    ];

    return SectionCard(
      padding: EdgeInsets.zero,
      child: LayoutBuilder(builder: (_, c) {
        final cols = c.maxWidth > 800 ? 5 : c.maxWidth > 500 ? 3 : 2;
        return GridView.count(
          shrinkWrap: true,
          physics: const NeverScrollableScrollPhysics(),
          crossAxisCount: cols,
          childAspectRatio: 2.4,
          children: tiles,
        );
      }),
    );
  }
}

class _SummaryTile extends StatelessWidget {
  final String label;
  final String value;
  final Color? valueColor;
  const _SummaryTile(
      {required this.label, required this.value, this.valueColor});

  @override
  Widget build(BuildContext context) {
    return Container(
      padding: const EdgeInsets.all(16),
      decoration: BoxDecoration(
        color: AppTheme.surface,
        border: Border(right: BorderSide(color: AppTheme.border)),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        mainAxisAlignment: MainAxisAlignment.center,
        children: [
          Text(label,
              style: TextStyle(
                  fontSize: 11,
                  color: AppTheme.muted,
                  fontWeight: FontWeight.w600,
                  letterSpacing: 0.4)),
          const SizedBox(height: 6),
          Text(value,
              style: TextStyle(
                fontSize: 16,
                fontWeight: FontWeight.w800,
                color: valueColor ?? AppTheme.text,
                fontFeatures: const [FontFeature.tabularFigures()],
              ),
              maxLines: 1,
              overflow: TextOverflow.ellipsis),
        ],
      ),
    );
  }
}

// ─────────────────────────────────────────────────────────
//  Table header + row
// ─────────────────────────────────────────────────────────

class _TableHeader extends StatelessWidget {
  const _TableHeader();

  @override
  Widget build(BuildContext context) {
    return Container(
      padding: const EdgeInsets.symmetric(horizontal: AppSpace.xl, vertical: AppSpace.md),
      decoration: BoxDecoration(
        color: AppTheme.surface,
        border:
            Border(bottom: BorderSide(color: AppTheme.border)),
      ),
      child: const Row(children: [
        Expanded(flex: 2, child: _H('DATE')),
        Expanded(flex: 2, child: _H('INVOICE #')),
        Expanded(flex: 3, child: _H('CUSTOMER NAME')),
        Expanded(flex: 2, child: _H('STATUS')),
        Expanded(flex: 2, child: _H('DUE DATE')),
        Expanded(flex: 2, child: _H('AMOUNT')),
        Expanded(flex: 2, child: _H('BALANCE DUE')),
      ]),
    );
  }
}

class _H extends StatelessWidget {
  final String t;
  const _H(this.t);
  @override
  Widget build(BuildContext context) => Text(t,
      style: TextStyle(
          fontSize: 11,
          fontWeight: FontWeight.w600,
          color: AppTheme.muted,
          letterSpacing: 0.6));
}

class _InvoiceRow extends StatefulWidget {
  final Document doc;
  final VoidCallback onTap;
  final String currencySymbol;
  const _InvoiceRow({Key? key, required this.doc, required this.onTap, required this.currencySymbol}) : super(key: key);

  @override
  State<_InvoiceRow> createState() => _InvoiceRowState();
}

class _InvoiceRowState extends State<_InvoiceRow> {
  bool _hovered = false;

  @override
  Widget build(BuildContext context) {
    final doc = widget.doc;
    final dateFmt = DateFormat('MMM d, yyyy');
    final numFmt = NumberFormat.currency(symbol: widget.currencySymbol, decimalDigits: 2);

    final isOverdue = doc.status == DocumentStatus.overdue;

    return MouseRegion(
      onEnter: (_) => setState(() => _hovered = true),
      onExit: (_) => setState(() => _hovered = false),
      child: InkWell(
        onTap: widget.onTap,
        child: Container(
          color: _hovered ? AppTheme.hover : Colors.transparent,
          padding: const EdgeInsets.symmetric(horizontal: 20, vertical: 14),
          child: Row(children: [
            Expanded(
              flex: 2,
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                mainAxisSize: MainAxisSize.min,
                children: [
                  Text(dateFmt.format(doc.issueDate),
                      style: TextStyle(fontSize: 13, color: AppTheme.text, fontWeight: FontWeight.w500)),
                  if (doc.dueDate != null)
                    Text('Due ${dateFmt.format(doc.dueDate!)}',
                        style: TextStyle(
                            fontSize: 11.5,
                            color: isOverdue ? AppTheme.danger : AppTheme.muted)),
                ],
              ),
            ),
            Expanded(
              flex: 2,
              child: Align(
                alignment: Alignment.centerLeft,
                child: Padding(
                  padding: const EdgeInsets.symmetric(vertical: 2, horizontal: 2),
                  child: Text(
                    doc.reference.isEmpty ? '—' : doc.reference,
                    style: TextStyle(
                      fontSize: 13,
                      fontWeight: FontWeight.w600,
                      color: AppTheme.text,
                    ),
                  ),
                ),
              ),
            ),
            Expanded(
              flex: 3,
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                mainAxisSize: MainAxisSize.min,
                children: [
                  Text(
                    doc.clientDisplayName,
                    style: const TextStyle(fontSize: 13, fontWeight: FontWeight.w600),
                    overflow: TextOverflow.ellipsis,
                  ),
                  if (doc.subject.isNotEmpty)
                    Text(
                      doc.subject,
                      style: TextStyle(fontSize: 11.5, color: AppTheme.muted),
                      overflow: TextOverflow.ellipsis,
                    ),
                ],
              ),
            ),
            Expanded(flex: 2, child: Align(alignment: Alignment.centerLeft, child: StatusBadge(status: doc.status))),
            Expanded(
              flex: 2,
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                mainAxisSize: MainAxisSize.min,
                children: [
                  Text(numFmt.format(doc.total),
                      style: const TextStyle(
                          fontSize: 13, fontWeight: FontWeight.w600, fontFeatures: [FontFeature.tabularFigures()])),
                  if (doc.balanceDue > 0 && doc.balanceDue < doc.total)
                    Text('Due: ${numFmt.format(doc.balanceDue)}',
                        style: TextStyle(
                            fontSize: 11.5, color: AppTheme.muted, fontFeatures: const [FontFeature.tabularFigures()])),
                ],
              ),
            ),
          ]),
        ),
      ),
    );
  }
}
class _InvoiceListTile extends StatelessWidget {
  final Document doc;
  final VoidCallback onTap;
  final String currencySymbol;
  const _InvoiceListTile({required this.doc, required this.onTap, required this.currencySymbol});

  @override
  Widget build(BuildContext context) {
    final dateFmt = DateFormat('MMM d, yyyy');
    final numFmt = NumberFormat.currency(symbol: currencySymbol, decimalDigits: 2);
    return EntityListTile(
      leadingIcon: Icons.receipt_long_outlined,
      title: doc.reference.isEmpty ? '—' : doc.reference,
      subtitle: '${doc.clientDisplayName} · ${dateFmt.format(doc.issueDate)}',
      onTap: onTap,
      trailing: Column(
        crossAxisAlignment: CrossAxisAlignment.end,
        mainAxisSize: MainAxisSize.min,
        children: [
          StatusBadge(status: doc.status),
          const SizedBox(height: 4),
          Text(
            numFmt.format(doc.balanceDue),
            style: TextStyle(
              fontSize: 13,
              fontWeight: FontWeight.w600,
              fontFeatures: const [FontFeature.tabularFigures()],
              color: doc.balanceDue > 0 ? AppTheme.danger : AppTheme.success,
            ),
          ),
          Text('of ${numFmt.format(doc.total)}',
              style: TextStyle(fontSize: 11, color: AppTheme.muted, fontFeatures: const [FontFeature.tabularFigures()])),
        ],
      ),
    );
  }
}

// ─────────────────────────────────────────────────────────
//  Shared status badge (also used in form screen)
// ─────────────────────────────────────────────────────────

class StatusBadge extends StatelessWidget {
  final DocumentStatus status;
  const StatusBadge({super.key, required this.status});

  Color get _fg => switch (status) {
        DocumentStatus.draft => AppTheme.muted,
        DocumentStatus.open => AppTheme.accent,
        DocumentStatus.pendingApproval => AppTheme.warning,
        DocumentStatus.overdue => AppTheme.danger,
        DocumentStatus.partiallyPaid => AppTheme.warning,
        DocumentStatus.approved => AppTheme.success,
        DocumentStatus.paid => AppTheme.success,
        DocumentStatus.paidRetention => const Color(0xFF8B5CF6),
        DocumentStatus.voided => AppTheme.muted,
        DocumentStatus.rejected => AppTheme.danger,
      };

  @override
  Widget build(BuildContext context) {
    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 3),
      decoration: BoxDecoration(
        color: _fg.withOpacity(0.08),
        borderRadius: BorderRadius.circular(6),
        border: Border.all(color: _fg.withOpacity(0.24), width: 1),
      ),
      child: Row(
        mainAxisSize: MainAxisSize.min,
        children: [
          Container(
            width: 5.5,
            height: 5.5,
            decoration: BoxDecoration(
              color: _fg,
              shape: BoxShape.circle,
            ),
          ),
          const SizedBox(width: 5),
          Text(
            status.label,
            style: TextStyle(
              color: _fg,
              fontSize: 11,
              fontWeight: FontWeight.w600,
              letterSpacing: 0.1,
            ),
          ),
        ],
      ),
    );
  }
}

// ─────────────────────────────────────────────────────────
//  Error banner
// ─────────────────────────────────────────────────────────

class _ErrorBanner extends StatelessWidget {
  final String error;
  final VoidCallback onRetry;
  const _ErrorBanner({required this.error, required this.onRetry});

  @override
  Widget build(BuildContext context) {
    return Container(
      padding: const EdgeInsets.all(14),
      decoration: BoxDecoration(
        color: const Color(0xFFFEF2F2),
        borderRadius: BorderRadius.circular(8),
        border: Border.all(color: const Color(0xFFFECACA)),
      ),
      child: Row(children: [
        const Icon(Icons.cloud_off_outlined,
            size: 18, color: Color(0xFF991B1B)),
        const SizedBox(width: 10),
        Expanded(
          child: Text(error,
              style: const TextStyle(
                  color: Color(0xFF991B1B), fontSize: 13)),
        ),
        TextButton(onPressed: onRetry, child: const Text('Retry')),
      ]),
    );
  }
}
