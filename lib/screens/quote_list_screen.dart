import 'package:flutter/material.dart';
import 'package:intl/intl.dart';
import '../models/models.dart';
import '../services/database.dart';
import '../theme/app_theme.dart';
import '../widgets/common.dart';
import 'invoice_list_screen.dart' show StatusBadge;
import 'quote_detail_screen.dart';
import 'quote_screen.dart'; // Contains QuoteFormScreen

class QuoteSummary {
  final double total;
  final double approved;
  final double pending;
  final int count;
  const QuoteSummary({this.total = 0, this.approved = 0, this.pending = 0, this.count = 0});
}

class QuoteListScreen extends StatefulWidget {
  const QuoteListScreen({super.key});
  @override
  State<QuoteListScreen> createState() => _QuoteListScreenState();
}

class _QuoteListScreenState extends State<QuoteListScreen> {
  List<Document> _all = [];
  List<Document> _filtered = [];
  QuoteSummary _summary = const QuoteSummary();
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
      final docs = await Database.listDocuments('quote');
      final org = await Database.getOrganization();
      if (!mounted) return;
      setState(() {
        _all = docs;
        _summary = _computeSummary(docs);
        _org = org;
        _applySearch();
        _loading = false;
      });
    } catch (e) {
      if (!mounted) return;
      setState(() { _error = e.toString(); _loading = false; });
    }
  }

  QuoteSummary _computeSummary(List<Document> docs) {
    double total = 0;
    double approved = 0;
    double pending = 0;
    for (final d in docs) {
      total += d.total;
      if (d.status == DocumentStatus.approved || d.status == DocumentStatus.paid) {
        approved += d.total;
      } else {
        pending += d.total;
      }
    }
    return QuoteSummary(total: total, approved: approved, pending: pending, count: docs.length);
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
          builder: (_) => const QuoteFormScreen(), fullscreenDialog: true),
    );
    if (changed == true) _load();
  }

  Future<void> _openDetail(Document doc) async {
    final changed = await Navigator.push<bool>(
      context,
      MaterialPageRoute(
          builder: (_) => QuoteDetailScreen(doc: doc)),
    );
    if (changed == true) _load();
  }

  @override
  Widget build(BuildContext context) {
    return ModulePage(
      title: 'Quotes',
      subtitle: 'Create, track, and manage client quotes.',
      actions: [
        SizedBox(
          width: 220,
          child: TextField(
            decoration: InputDecoration(
              hintText: 'Search quotes…',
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
          label: const Text('New Quote'),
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
                            _QuoteRow(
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
          Icon(Icons.request_quote_outlined,
              size: 40, color: AppTheme.muted),
          const SizedBox(height: 12),
          Text('No quotes yet',
              style: Theme.of(context).textTheme.titleMedium),
          const SizedBox(height: 4),
          Text(
            _search.isEmpty
                ? 'Click "New Quote" to create your first one.'
                : 'No quotes match "$_search".',
            style: Theme.of(context).textTheme.bodySmall,
          ),
        ]),
      );
}

class _SummaryBar extends StatelessWidget {
  final QuoteSummary summary;
  final String currencySymbol;
  const _SummaryBar({required this.summary, required this.currencySymbol});

  @override
  Widget build(BuildContext context) {
    final fmt = NumberFormat.currency(symbol: currencySymbol, decimalDigits: 2);
    final tiles = [
      _SummaryTile(
          label: 'Total Quotes Value',
          value: fmt.format(summary.total)),
      _SummaryTile(
          label: 'Approved Value',
          value: fmt.format(summary.approved),
          valueColor: const Color(0xFF16A34A)),
      _SummaryTile(
          label: 'Pending/Draft Value',
          value: fmt.format(summary.pending),
          valueColor: const Color(0xFFEA580C)),
      _SummaryTile(
          label: 'Total Quotes Count',
          value: '${summary.count} Quotes'),
    ];

    return SectionCard(
      padding: EdgeInsets.zero,
      child: LayoutBuilder(builder: (_, c) {
        final cols = c.maxWidth > 800 ? 4 : c.maxWidth > 500 ? 2 : 1;
        return GridView.count(
          shrinkWrap: true,
          physics: const NeverScrollableScrollPhysics(),
          crossAxisCount: cols,
          childAspectRatio: cols == 1 ? 5 : 2.5,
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

class _TableHeader extends StatelessWidget {
  const _TableHeader();

  @override
  Widget build(BuildContext context) {
    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 20, vertical: 12),
      decoration: BoxDecoration(
        color: AppTheme.subtle,
        borderRadius: const BorderRadius.vertical(top: Radius.circular(12)),
        border: Border(bottom: BorderSide(color: AppTheme.border)),
      ),
      child: const Row(children: [
        Expanded(flex: 2, child: _H('DATE')),
        Expanded(flex: 2, child: _H('QUOTE #')),
        Expanded(flex: 3, child: _H('CUSTOMER NAME')),
        Expanded(flex: 2, child: _H('STATUS')),
        Expanded(flex: 2, child: _H('AMOUNT')),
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

class _QuoteRow extends StatelessWidget {
  final Document doc;
  final VoidCallback onTap;
  final String currencySymbol;
  const _QuoteRow({required this.doc, required this.onTap, required this.currencySymbol});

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
          child: Text(numFmt.format(doc.total),
              style: const TextStyle(
                  fontSize: 13, fontWeight: FontWeight.w600)),
        ),
      ]),
    );
  }
}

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
