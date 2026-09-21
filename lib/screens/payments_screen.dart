import 'package:flutter/material.dart';
import 'package:intl/intl.dart';
import '../models/models.dart';
import '../services/database.dart';
import '../theme/app_theme.dart';
import '../theme/tokens.dart';
import '../widgets/common.dart';
import '../widgets/mobile/entity_list_tile.dart';
import 'invoice_detail_screen.dart';

class PaymentsScreen extends StatefulWidget {
  const PaymentsScreen({super.key});

  @override
  State<PaymentsScreen> createState() => _PaymentsScreenState();
}

class _PaymentsScreenState extends State<PaymentsScreen> {
  List<Map<String, dynamic>> _all = [];
  List<Map<String, dynamic>> _filtered = [];
  bool _loading = true;
  String? _error;
  String _search = '';
  String _filterMethod = 'All';

  Organization? _org;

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
      final payments = await Database.getAllPayments();
      final org = await Database.getOrganization();
      if (!mounted) return;
      setState(() {
        _all = payments;
        _org = org;
        _applyFilters();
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

  void _applyFilters() {
    var list = List<Map<String, dynamic>>.from(_all);
    if (_search.isNotEmpty) {
      final q = _search.toLowerCase();
      list = list.where((p) {
        final clientName = (p['client_name'] ?? '').toString().toLowerCase();
        final invoiceRef = (p['invoice_ref'] ?? '').toString().toLowerCase();
        return clientName.contains(q) || invoiceRef.contains(q);
      }).toList();
    }
    if (_filterMethod != 'All') {
      list = list.where((p) => p['method'] == _filterMethod).toList();
    }
    _filtered = list;
  }

  double get _totalCollected {
    return _all.fold<double>(0.0, (sum, p) => sum + ((p['amount'] as num?)?.toDouble() ?? 0.0));
  }

  double get _collectedThisMonth {
    final now = DateTime.now();
    return _all.where((p) {
      final dateStr = p['payment_date'] as String?;
      if (dateStr == null) return false;
      final date = DateTime.tryParse(dateStr);
      if (date == null) return false;
      return date.year == now.year && date.month == now.month;
    }).fold<double>(0.0, (sum, p) => sum + ((p['amount'] as num?)?.toDouble() ?? 0.0));
  }

  Future<void> _viewInvoice(int invoiceId) async {
    final doc = await Database.getDocument(invoiceId);
    if (doc != null && mounted) {
      final changed = await Navigator.push<bool>(
        context,
        MaterialPageRoute(builder: (_) => InvoiceDetailScreen(doc: doc)),
      );
      if (changed == true) {
        _load();
      }
    }
  }

  Future<void> _deletePayment(int paymentId) async {
    final confirm = await showDialog<bool>(
      context: context,
      builder: (context) => AlertDialog(
        title: const Text('Delete Payment'),
        content: const Text('Are you sure you want to delete this payment log? This will update the invoice balance due and status.'),
        actions: [
          TextButton(
            onPressed: () => Navigator.pop(context, false),
            child: const Text('Cancel'),
          ),
          ElevatedButton(
            onPressed: () => Navigator.pop(context, true),
            style: ElevatedButton.styleFrom(backgroundColor: Colors.red),
            child: const Text('Delete'),
          ),
        ],
      ),
    );

    if (confirm != true) return;

    try {
      await Database.deletePayment(paymentId);
      _load();
      if (mounted) {
        showSnack(context, 'Payment deleted successfully');
      }
    } catch (e) {
      if (mounted) {
        showSnack(context, 'Error deleting payment: $e');
      }
    }
  }

  @override
  Widget build(BuildContext context) {
    final symbol = _org?.currency ?? '₹';
    final numFmt = NumberFormat.currency(symbol: symbol, decimalDigits: 2);
    final dateFmt = DateFormat('MMM d, yyyy');
    final isWide = MediaQuery.of(context).size.width >= AppMobile.mediumMax;

    return ModulePage(
      title: 'Payments Ledger',
      subtitle: 'Track, reconcile and audit all collections.',
      body: _loading
          ? const Padding(
              padding: EdgeInsets.all(80),
              child: Center(child: CircularProgressIndicator()),
            )
          : Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                if (_error != null)
                  Container(
                    margin: const EdgeInsets.only(bottom: 20),
                    padding: const EdgeInsets.all(14),
                    decoration: BoxDecoration(
                      color: AppTheme.dangerSoft,
                      borderRadius: BorderRadius.circular(8),
                      border: Border.all(color: AppTheme.danger.withValues(alpha: 0.4)),
                    ),
                    child: Row(
                      children: [
                        Icon(Icons.error_outline_rounded, color: AppTheme.danger),
                        const SizedBox(width: 12),
                        Expanded(child: Text(_error!, style: TextStyle(color: AppTheme.danger))),
                        IconButton(icon: const Icon(Icons.refresh_rounded), onPressed: _load),
                      ],
                    ),
                  ),

                // Top stats blocks
                Row(
                  children: [
                    Expanded(
                      child: Container(
                        padding: const EdgeInsets.all(20),
                        decoration: BoxDecoration(
                          color: AppTheme.surface,
                          borderRadius: BorderRadius.circular(16),
                          border: Border.all(color: AppTheme.border),
                        ),
                        child: Column(
                          crossAxisAlignment: CrossAxisAlignment.start,
                          children: [
                            Text(
                              numFmt.format(_totalCollected),
                              style: const TextStyle(fontSize: 24, fontWeight: FontWeight.w800, letterSpacing: -0.5),
                            ),
                            const SizedBox(height: 4),
                            Text('Total Collections', style: TextStyle(color: AppTheme.muted, fontSize: 13, fontWeight: FontWeight.w500)),
                          ],
                        ),
                      ),
                    ),
                    const SizedBox(width: 16),
                    Expanded(
                      child: Container(
                        padding: const EdgeInsets.all(20),
                        decoration: BoxDecoration(
                          color: AppTheme.surface,
                          borderRadius: BorderRadius.circular(16),
                          border: Border.all(color: AppTheme.border),
                        ),
                        child: Column(
                          crossAxisAlignment: CrossAxisAlignment.start,
                          children: [
                            Text(
                              numFmt.format(_collectedThisMonth),
                              style: const TextStyle(fontSize: 24, fontWeight: FontWeight.w800, letterSpacing: -0.5),
                            ),
                            const SizedBox(height: 4),
                            Text('Collected This Month', style: TextStyle(color: AppTheme.muted, fontSize: 13, fontWeight: FontWeight.w500)),
                          ],
                        ),
                      ),
                    ),
                  ],
                ),
                const SizedBox(height: 24),

                // Search & Filter controls
                Row(
                  children: [
                    Expanded(
                      child: TextField(
                        decoration: InputDecoration(
                          prefixIcon: const Icon(Icons.search_rounded, size: 20),
                          hintText: 'Search by client or invoice #...',
                          contentPadding: const EdgeInsets.symmetric(horizontal: 16, vertical: 12),
                          border: OutlineInputBorder(
                            borderRadius: BorderRadius.circular(10),
                            borderSide: BorderSide(color: AppTheme.border),
                          ),
                          enabledBorder: OutlineInputBorder(
                            borderRadius: BorderRadius.circular(10),
                            borderSide: BorderSide(color: AppTheme.border),
                          ),
                          focusedBorder: OutlineInputBorder(
                            borderRadius: BorderRadius.circular(8),
                            borderSide: BorderSide(color: AppTheme.accent),
                          ),
                        ),
                        onChanged: (v) {
                          setState(() {
                            _search = v.trim();
                            _applyFilters();
                          });
                        },
                      ),
                    ),
                    const SizedBox(width: 16),
                    Container(
                      padding: const EdgeInsets.symmetric(horizontal: 12),
                      decoration: BoxDecoration(
                        border: Border.all(color: AppTheme.border),
                        borderRadius: BorderRadius.circular(8),
                      ),
                      child: DropdownButtonHideUnderline(
                        child: DropdownButton<String>(
                          value: _filterMethod,
                          items: ['All', 'Bank Transfer', 'Cash', 'Check', 'Card', 'Other']
                              .map((m) => DropdownMenuItem(value: m, child: Text(m)))
                              .toList(),
                          onChanged: (v) {
                            if (v != null) {
                              setState(() {
                                _filterMethod = v;
                                _applyFilters();
                              });
                            }
                          },
                        ),
                      ),
                    ),
                  ],
                ),
                const SizedBox(height: 20),

                // Payments History Card Table
                SectionCard(
                  title: 'Payments Logged',
                  padding: EdgeInsets.zero,
                  child: _filtered.isEmpty
                      ? Padding(
                          padding: const EdgeInsets.all(40),
                          child: Center(
                            child: Column(
                              children: [
                                Icon(Icons.payments_rounded, size: 40, color: AppTheme.muted),
                                const SizedBox(height: 12),
                                Text(
                                  _all.isEmpty ? 'No payments recorded yet.' : 'No records match search filters.',
                                  style: TextStyle(fontWeight: FontWeight.w600, color: AppTheme.text),
                                ),
                              ],
                            ),
                          ),
                        )
                      : !isWide
                          ? Column(
                              children: [
                                for (int idx = 0; idx < _filtered.length; idx++) ...[
                                  _buildPaymentTile(_filtered[idx], numFmt, dateFmt),
                                  if (idx < _filtered.length - 1) entityListDivider(),
                                ],
                              ],
                            )
                          : Column(
                          crossAxisAlignment: CrossAxisAlignment.stretch,
                          children: [
                            // Table Header Row
                            Container(
                              padding: const EdgeInsets.symmetric(horizontal: 20, vertical: 12),
                              color: AppTheme.subtle,
                              child: const Row(
                                children: [
                                  Expanded(flex: 2, child: Text('DATE', style: TextStyle(fontWeight: FontWeight.bold, fontSize: 11, letterSpacing: 0.5))),
                                  Expanded(flex: 3, child: Text('CLIENT', style: TextStyle(fontWeight: FontWeight.bold, fontSize: 11, letterSpacing: 0.5))),
                                  Expanded(flex: 2, child: Text('INVOICE', style: TextStyle(fontWeight: FontWeight.bold, fontSize: 11, letterSpacing: 0.5))),
                                  Expanded(flex: 2, child: Text('METHOD', style: TextStyle(fontWeight: FontWeight.bold, fontSize: 11, letterSpacing: 0.5))),
                                  Expanded(flex: 2, child: Text('NOTES', style: TextStyle(fontWeight: FontWeight.bold, fontSize: 11, letterSpacing: 0.5))),
                                  Expanded(flex: 2, child: Align(alignment: Alignment.centerRight, child: Text('AMOUNT', style: TextStyle(fontWeight: FontWeight.bold, fontSize: 11, letterSpacing: 0.5)))),
                                  SizedBox(width: 48), // Spacer matching delete action button
                                ],
                              ),
                            ),
                            // Data Rows
                            ListView.separated(
                              shrinkWrap: true,
                              physics: const NeverScrollableScrollPhysics(),
                              itemCount: _filtered.length,
                              separatorBuilder: (_, __) => Divider(height: 1, color: AppTheme.border),
                              itemBuilder: (context, idx) {
                                final p = _filtered[idx];
                                final id = p['id'] as int;
                                final invoiceId = p['invoice_id'] as int;
                                final amount = (p['amount'] as num?)?.toDouble() ?? 0.0;
                                final dateStr = p['payment_date'] as String;
                                final date = DateTime.parse(dateStr);
                                final method = p['method'] as String;
                                final notes = p['notes'] as String;
                                final clientName = p['client_name'] as String? ?? 'Unknown Client';
                                final invoiceRef = p['invoice_ref'] as String? ?? '#';

                                return Padding(
                                  padding: const EdgeInsets.symmetric(horizontal: 20, vertical: 8),
                                  child: Row(
                                    children: [
                                      Expanded(flex: 2, child: Text(dateFmt.format(date), style: const TextStyle(fontSize: 13.5))),
                                      Expanded(
                                        flex: 3,
                                        child: Text(
                                          clientName,
                                          style: const TextStyle(fontSize: 13.5, fontWeight: FontWeight.w500),
                                          maxLines: 1,
                                          overflow: TextOverflow.ellipsis,
                                        ),
                                      ),
                                      Expanded(
                                        flex: 2,
                                        child: InkWell(
                                          onTap: () => _viewInvoice(invoiceId),
                                          child: Text(
                                            invoiceRef,
                                            style: const TextStyle(
                                              fontSize: 13.5,
                                              fontWeight: FontWeight.bold,
                                              color: Colors.blue,
                                              decoration: TextDecoration.underline,
                                            ),
                                          ),
                                        ),
                                      ),
                                      Expanded(flex: 2, child: Text(method, style: const TextStyle(fontSize: 13))),
                                      Expanded(
                                        flex: 2,
                                        child: Text(
                                          notes.isNotEmpty ? notes : '-',
                                          style: TextStyle(fontSize: 12.5, color: AppTheme.muted),
                                          maxLines: 1,
                                          overflow: TextOverflow.ellipsis,
                                        ),
                                      ),
                                      Expanded(
                                        flex: 2,
                                        child: Align(
                                          alignment: Alignment.centerRight,
                                          child: Text(
                                            numFmt.format(amount),
                                            style: const TextStyle(fontSize: 13.5, fontWeight: FontWeight.bold),
                                          ),
                                        ),
                                      ),
                                      const SizedBox(width: 8),
                                      IconButton(
                                        icon: const Icon(Icons.delete_outline_rounded, color: Colors.red, size: 20),
                                        onPressed: () => _deletePayment(id),
                                        tooltip: 'Delete Payment',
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

  Widget _buildPaymentTile(Map<String, dynamic> p, NumberFormat numFmt, DateFormat dateFmt) {
    final id = p['id'] as int;
    final invoiceId = p['invoice_id'] as int;
    final amount = (p['amount'] as num?)?.toDouble() ?? 0.0;
    final date = DateTime.parse(p['payment_date'] as String);
    final method = p['method'] as String;
    final clientName = p['client_name'] as String? ?? 'Unknown Client';
    final invoiceRef = p['invoice_ref'] as String? ?? '#';

    return EntityListTile(
      leadingIcon: Icons.payments_rounded,
      title: clientName,
      subtitle: '$invoiceRef  •  $method  •  ${dateFmt.format(date)}',
      onTap: () => _viewInvoice(invoiceId),
      trailing: Column(
        crossAxisAlignment: CrossAxisAlignment.end,
        mainAxisSize: MainAxisSize.min,
        children: [
          Text(numFmt.format(amount), style: const TextStyle(fontSize: 13.5, fontWeight: FontWeight.bold)),
          IconButton(
            icon: const Icon(Icons.delete_outline_rounded, color: Colors.red, size: 20),
            onPressed: () => _deletePayment(id),
            tooltip: 'Delete Payment',
            padding: EdgeInsets.zero,
            constraints: const BoxConstraints(),
            visualDensity: VisualDensity.compact,
          ),
        ],
      ),
    );
  }
}
