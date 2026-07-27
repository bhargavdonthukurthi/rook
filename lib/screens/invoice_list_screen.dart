import 'package:flutter/material.dart';
import 'package:intl/intl.dart';
import '../models/models.dart';
import '../services/database.dart';
import '../theme/app_theme.dart';
import '../widgets/common.dart';
import 'invoice_detail_screen.dart';
import 'invoice_form_screen.dart';

class InvoiceListScreen extends StatefulWidget {
  const InvoiceListScreen({super.key});
  @override
  State<InvoiceListScreen> createState() => _InvoiceListScreenState();
}

class _InvoiceListScreenState extends State<InvoiceListScreen> {
  List<Document> _all = [];
  List<Document> _filtered = [];
  InvoiceSummary _summary = const InvoiceSummary();
  bool _loading = true;
  String? _error;
  String _search = '';

  Organization? _org;

  @override
  void initState() {
    super.initState();
    _load();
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
    if (_search.isEmpty) {
      _filtered = List.from(_all);
    } else {
      final q = _search.toLowerCase();
      _filtered = _all
          .where((d) =>
              d.reference.toLowerCase().contains(q) ||
              d.clientName.toLowerCase().contains(q))
          .toList();
    }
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
    return ModulePage(
      title: 'Invoices',
      subtitle: 'Track, manage and collect payments.',
      actions: [
        SizedBox(
          width: 220,
          child: TextField(
            decoration: InputDecoration(
              hintText: 'Search invoices…',
              prefixIcon: const Icon(Icons.search, size: 18),
              isDense: true,
              contentPadding:
                  const EdgeInsets.symmetric(vertical: 10, horizontal: 12),
              border: OutlineInputBorder(
                borderRadius: BorderRadius.circular(8),
                borderSide: BorderSide(color: AppTheme.border),
              ),
              enabledBorder: OutlineInputBorder(
                borderRadius: BorderRadius.circular(8),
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
          icon: const Icon(Icons.add, size: 18),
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
                        const _TableHeader(),
                        if (_filtered.isEmpty)
                          _emptyState()
                        else
                          for (int i = 0; i < _filtered.length; i++) ...[
                            _InvoiceRow(
                              doc: _filtered[i],
                              onTap: () => _openDetail(_filtered[i]),
                              currencySymbol: _org?.currency ?? '₹',
                            ),
                            if (i < _filtered.length - 1)
                              const Divider(height: 1),
                          ],
                      ]),
                    ),
                  ],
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
          valueColor: summary.dueToday > 0
              ? const Color(0xFFEA580C)
              : null),
      _SummaryTile(
          label: 'Due Within 30 Days',
          value: fmt.format(summary.dueWithin30Days)),
      _SummaryTile(
          label: 'Overdue',
          value: fmt.format(summary.overdue),
          valueColor:
              summary.overdue > 0 ? const Color(0xFFDC2626) : null),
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
                  fontWeight: FontWeight.w500)),
          const SizedBox(height: 6),
          Text(value,
              style: TextStyle(
                fontSize: 16,
                fontWeight: FontWeight.w700,
                color: valueColor ?? AppTheme.text,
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
      padding: const EdgeInsets.symmetric(horizontal: 20, vertical: 12),
      decoration: BoxDecoration(
        color: AppTheme.subtle,
        borderRadius: const BorderRadius.vertical(top: Radius.circular(12)),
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
          fontSize: 10.5,
          fontWeight: FontWeight.w700,
          color: AppTheme.muted,
          letterSpacing: 0.5));
}

class _InvoiceRow extends StatelessWidget {
  final Document doc;
  final VoidCallback onTap;
  final String currencySymbol;
  const _InvoiceRow({required this.doc, required this.onTap, required this.currencySymbol});

  @override
  Widget build(BuildContext context) {
    final dateFmt = DateFormat('MMM d, yyyy');
    final numFmt =
        NumberFormat.currency(symbol: currencySymbol, decimalDigits: 2);

    return Padding(
      padding: const EdgeInsets.symmetric(horizontal: 20, vertical: 14),
      child: Row(children: [
        Expanded(
            flex: 2,
            child: Text(dateFmt.format(doc.issueDate),
                style: TextStyle(
                    fontSize: 13, color: AppTheme.muted))),
        Expanded(
          flex: 2,
          // ONLY the invoice # is clickable — opens the detail / overview screen
          child: Align(
            alignment: Alignment.centerLeft,
            child: InkWell(
              onTap: onTap,
              borderRadius: BorderRadius.circular(4),
              child: Padding(
                padding: const EdgeInsets.symmetric(vertical: 2, horizontal: 2),
                child: Text(
                  doc.reference.isEmpty ? '—' : doc.reference,
                  style: const TextStyle(
                    fontSize: 13,
                    fontWeight: FontWeight.w600,
                    color: Color(0xFF1D4ED8),
                    decoration: TextDecoration.underline,
                    decorationColor: Color(0xFF1D4ED8),
                  ),
                ),
              ),
            ),
          ),
        ),
          Expanded(
            flex: 3,
            child: Text(doc.clientName,
                style: const TextStyle(fontSize: 13),
                overflow: TextOverflow.ellipsis),
          ),
          Expanded(flex: 2, child: StatusBadge(status: doc.status)),
          Expanded(
            flex: 2,
            child: Text(
              doc.dueDate != null ? dateFmt.format(doc.dueDate!) : '—',
              style: TextStyle(
                fontSize: 13,
                color: _isDueRed(doc)
                    ? const Color(0xFFDC2626)
                    : AppTheme.muted,
              ),
            ),
          ),
          Expanded(
            flex: 2,
            child: Text(numFmt.format(doc.total),
                style: const TextStyle(
                    fontSize: 13, fontWeight: FontWeight.w600)),
          ),
          Expanded(
            flex: 2,
            child: Text(numFmt.format(doc.balanceDue),
                style: TextStyle(
                  fontSize: 13,
                  fontWeight: FontWeight.w600,
                  color: doc.balanceDue > 0
                      ? const Color(0xFFDC2626)
                      : const Color(0xFF16A34A),
                )),
          ),
        ]),
    );
  }

  bool _isDueRed(Document d) {
    if (d.status == DocumentStatus.paid) return false;
    if (d.dueDate == null) return false;
    return d.dueDate!.isBefore(DateTime.now());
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
        DocumentStatus.open => const Color(0xFF1D4ED8),
        DocumentStatus.pendingApproval => const Color(0xFFEA580C),
        DocumentStatus.overdue => const Color(0xFFDC2626),
        DocumentStatus.partiallyPaid => const Color(0xFFEA580C),
        DocumentStatus.approved => const Color(0xFF16A34A),
        DocumentStatus.paid => const Color(0xFF16A34A),
        DocumentStatus.paidRetention => const Color(0xFF8B5CF6),
      };

    @override
  Widget build(BuildContext context) {
    return Text(status.label,
        style: TextStyle(
            color: _fg,
            fontSize: 12,          ));    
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
