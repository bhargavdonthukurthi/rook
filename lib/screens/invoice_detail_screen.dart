import 'dart:math' as math;
import 'dart:typed_data';
import 'package:flutter/material.dart';
import 'package:intl/intl.dart';
import 'package:pdf/pdf.dart';
import 'package:printing/printing.dart';
import '../models/models.dart';
import '../services/database.dart';
import '../services/pdf_service.dart';
import '../theme/app_theme.dart';
import '../theme/tokens.dart';
import '../widgets/common.dart';
import 'invoice_form_screen.dart';

/// Statuses where the invoice content can still be edited.
const _editableStatuses = {DocumentStatus.draft, DocumentStatus.open};


class InvoiceDetailScreen extends StatefulWidget {
  final Document doc;
  const InvoiceDetailScreen({super.key, required this.doc});

  @override
  State<InvoiceDetailScreen> createState() => _InvoiceDetailScreenState();
}

class _InvoiceDetailScreenState extends State<InvoiceDetailScreen> {
  late Document _doc;
  bool _didChange = false;
  bool _statusBusy = false;
  int _selectedTab = 0;
  List<InvoicePayment> _payments = [];
  DocumentTransitions? _transitions;

  bool get _canEdit => _editableStatuses.contains(_doc.status);

  Organization? _org;
  bool? _preferCustomTableGrid;

  @override
  void initState() {
    super.initState();
    _doc = widget.doc;
    _loadOrg();
    _loadPayments();
    _loadTransitions();
  }

  /// Asks the server what this invoice may become next (and whether it is locked).
  Future<void> _loadTransitions() async {
    if (_doc.id == null) return;
    try {
      final t = await Database.getDocumentTransitions(_doc.id!);
      if (mounted) setState(() => _transitions = t);
    } catch (_) {}
  }

  Future<void> _loadPayments() async {
    if (_doc.id == null) return;
    try {
      final payments = await Database.getPaymentsForInvoice(_doc.id!);
      if (mounted) {
        setState(() {
          _payments = payments;
        });
      }
    } catch (_) {}
  }

  Future<void> _reloadDoc() async {
    if (_doc.id == null) return;
    _loadTransitions();
    try {
      final fresh = await Database.getDocument(_doc.id!);
      if (fresh != null && mounted) {
        setState(() {
          _doc = fresh;
          _didChange = true;
        });
      }
    } catch (_) {}
  }

  Future<void> _loadOrg() async {
    try {
      final org = await Database.getOrganization();
      if (mounted) {
        setState(() => _org = org);
      }
    } catch (_) {}
  }

  Future<Uint8List> _buildPdf(PdfPageFormat format) async {
    try {
      final org = await Database.getOrganization() ?? Organization();
      return await PdfService.invoice(
        org,
        _doc.toInvoice(),
        subject: _doc.subject,
        extraFields: _doc.customFieldPairs,
        showSubtotal: _doc.showSubtotal,
        pageFormat: format,
      );
    } catch (e, st) {
      debugPrint('[PDF Error] _buildPdf failed: $e\n$st');
      rethrow;
    }
  }

  // A method, not a build()-local variable -- it's needed from two places
  // that don't share a scope: the wide-screen side panel, and the phone-width
  // FAB's separate full-screen route.
  Widget _pdfPreviewWidget() {
    return PdfPreview(
      // Includes updatedAt (bumped server-side on every save) so editing a
      // document's content -- not just its id or status -- actually
      // invalidates the cached preview. Without it, reopening this screen
      // after an edit kept showing whatever PDF was last rendered for this
      // id/status pair.
      key: ValueKey('${_doc.id}-${_doc.status.dbValue}-${_doc.updatedAt.millisecondsSinceEpoch}'),
      build: _buildPdf,
      scrollViewDecoration: BoxDecoration(
        color: themeNotifier.isDark ? const Color(0xFF0F172A) : const Color(0xFFE2E8F0),
      ),
      pdfPreviewPageDecoration: BoxDecoration(
        color: Colors.white,
        borderRadius: BorderRadius.circular(4),
        boxShadow: [
          BoxShadow(
            color: Colors.black.withValues(alpha: 0.12),
            blurRadius: 16,
            offset: const Offset(0, 8),
          ),
        ],
      ),
      useActions: false,
      allowPrinting: true,
      allowSharing: true,
      canChangePageFormat: false,
      canChangeOrientation: false,
      initialPageFormat: (_doc.customTable?.orientation == 'landscape') ? PdfPageFormat.a4.landscape : PdfPageFormat.a4,
      pdfFileName: '${_doc.reference.isNotEmpty ? _doc.reference : "invoice"}.pdf',
      loadingWidget: const Center(child: CircularProgressIndicator()),
      onError: (context, error) => Center(
        child: Padding(
          padding: const EdgeInsets.all(24.0),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            children: [
              Icon(Icons.error_outline, size: 40, color: AppTheme.danger),
              const SizedBox(height: 12),
              Text(
                'Failed to generate PDF preview',
                style: TextStyle(fontWeight: FontWeight.bold, color: AppTheme.danger),
              ),
              const SizedBox(height: 6),
              SelectableText(
                error.toString(),
                textAlign: TextAlign.center,
                style: TextStyle(color: AppTheme.muted, fontSize: 12),
              ),
              const SizedBox(height: 16),
              OutlinedButton.icon(
                onPressed: () => setState(() {}),
                icon: const Icon(Icons.refresh, size: 16),
                label: const Text('Retry'),
              ),
            ],
          ),
        ),
      ),
    );
  }

  Future<void> _openEdit() async {
    final changed = await Navigator.push<bool>(
      context,
      MaterialPageRoute(
        builder: (_) => InvoiceFormScreen(doc: _doc),
        fullscreenDialog: true,
      ),
    );
    if (changed == true) {
      // Reload the latest version from DB
      final fresh = await Database.getDocument(_doc.id!);
      if (!mounted) return;
      setState(() {
        if (fresh != null) _doc = fresh;
        _didChange = true;
      });
    }
  }

  /// Opens a new draft pre-filled from this invoice (client, items, tax, terms). The server numbers it when it is saved.
  Future<void> _duplicate() async {
    final created = await Navigator.push<bool>(
      context,
      MaterialPageRoute(
        builder: (_) => InvoiceFormScreen(doc: _doc.duplicateAsDraft()),
        fullscreenDialog: true,
      ),
    );
    if (created == true && mounted) setState(() => _didChange = true);
  }

  Future<void> _changeStatus(DocumentStatus s) async {
    if (s == DocumentStatus.voided) {
      final confirmed = await showDialog<bool>(
        context: context,
        builder: (ctx) => AlertDialog(
          title: const Text('Void this invoice?'),
          content: const Text(
              'A voided invoice is cancelled: it can no longer be edited or paid, and this cannot be undone. '
              'To bill the client again, issue a new invoice.'),
          actions: [
            TextButton(onPressed: () => Navigator.pop(ctx, false), child: const Text('Cancel')),
            FilledButton(onPressed: () => Navigator.pop(ctx, true), child: const Text('Void invoice')),
          ],
        ),
      );
      if (confirmed != true) return;
    }
    setState(() => _statusBusy = true);
    try {
      await Database.updateDocumentStatus(_doc.id!, s);
      setState(() {
        _doc.status = s;
        _doc.updatedAt = DateTime.now();
        _didChange = true;
      });
      await _loadTransitions();
      if (s == DocumentStatus.voided) await _reloadDoc();
      if (mounted) showSnack(context, 'Status → ${s.label}');
    } catch (e) {
      if (mounted) showSnack(context, 'Error: $e');
    } finally {
      if (mounted) setState(() => _statusBusy = false);
    }
  }

  Future<void> _showRecordPaymentDialog() async {
    final totalPaid = _payments.fold<double>(0.0, (sum, p) => sum + p.amount);
    final remainingCashExpected = (_doc.total - _doc.retentionAmount - totalPaid).clamp(0.0, _doc.total);
    final defaultAmount = remainingCashExpected > 0 ? remainingCashExpected : (_doc.total - totalPaid);
    final amountController = TextEditingController(text: defaultAmount.toStringAsFixed(2));
    final notesController = TextEditingController();
    DateTime selectedDate = DateTime.now();
    String selectedMethod = 'Bank Transfer';

    final methods = ['Bank Transfer', 'Cash', 'Check', 'Card', 'Other'];

    await showDialog(
      context: context,
      builder: (context) {
        return StatefulBuilder(
          builder: (context, setDialogState) {
            return AlertDialog(
              title: const Text('Record Payment'),
              content: Column(
                mainAxisSize: MainAxisSize.min,
                children: [
                  TextField(
                    controller: amountController,
                    decoration: const InputDecoration(
                      labelText: 'Amount Paid',
                      hintText: 'Enter amount',
                    ),
                    keyboardType: const TextInputType.numberWithOptions(decimal: true),
                  ),
                  const SizedBox(height: 12),
                  DropdownButtonFormField<String>(
                    initialValue: selectedMethod,
                    decoration: const InputDecoration(labelText: 'Payment Method'),
                    items: methods.map((m) => DropdownMenuItem(value: m, child: Text(m))).toList(),
                    onChanged: (v) {
                      if (v != null) {
                        setDialogState(() => selectedMethod = v);
                      }
                    },
                  ),
                  const SizedBox(height: 12),
                  InkWell(
                    onTap: () async {
                      final picked = await showDatePicker(
                        context: context,
                        initialDate: selectedDate,
                        firstDate: DateTime(2020),
                        lastDate: DateTime(2030),
                      );
                      if (picked != null) {
                        setDialogState(() => selectedDate = picked);
                      }
                    },
                    child: InputDecorator(
                      decoration: const InputDecoration(labelText: 'Payment Date'),
                      child: Text(DateFormat('yyyy-MM-dd').format(selectedDate)),
                    ),
                  ),
                  const SizedBox(height: 12),
                  TextField(
                    controller: notesController,
                    decoration: const InputDecoration(
                      labelText: 'Notes / Reference',
                      hintText: 'e.g. Check number or Bank TXID',
                    ),
                  ),
                ],
              ),
              actions: [
                TextButton(
                  onPressed: () => Navigator.pop(context),
                  child: const Text('Cancel'),
                ),
                ElevatedButton(
                  onPressed: () async {
                    final amt = double.tryParse(amountController.text.trim());
                    if (amt == null || amt <= 0) {
                      showSnack(context, 'Please enter a valid payment amount');
                      return;
                    }
                    final totalPaid = _payments.fold<double>(0.0, (sum, p) => sum + p.amount);
                    final maxPayable = _doc.total - totalPaid;
                    if (amt > maxPayable + 0.01) {
                      showSnack(context, 'Payment amount cannot exceed the remaining invoice total');
                      return;
                    }

                    try {
                      await Database.recordPayment(
                        invoiceId: _doc.id!,
                        amount: amt,
                        date: selectedDate,
                        method: selectedMethod,
                        notes: notesController.text.trim(),
                      );
                      await _reloadDoc();
                      await _loadPayments();
                      if (context.mounted) {
                        Navigator.pop(context);
                        showSnack(context, 'Payment recorded successfully');
                      }
                    } catch (e) {
                      if (context.mounted) {
                        showSnack(context, 'Error recording payment: $e');
                      }
                    }
                  },
                  child: const Text('Record'),
                ),
              ],
            );
          },
        );
      },
    );
  }

  Future<void> _deletePayment(int paymentId) async {
    final confirm = await showDialog<bool>(
      context: context,
      builder: (context) => AlertDialog(
        title: const Text('Delete Payment'),
        content: const Text('Are you sure you want to delete this payment log? This will update the invoice balance due.'),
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
      await _reloadDoc();
      await _loadPayments();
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
    final dateFmt = DateFormat('MMM d, yyyy');
    final numFmt = NumberFormat.currency(symbol: _org?.currency ?? '₹', decimalDigits: 2);
    final valFmt = NumberFormat.currency(symbol: '', decimalDigits: 2);
    // Matches home_shell.dart's own wide/narrow convention (MediaQuery, not
    // LayoutBuilder) for a top-level screen split.
    final isWide = MediaQuery.of(context).size.width >= AppMobile.mediumMax;

    return Scaffold(
      backgroundColor: AppTheme.bg,
      appBar: AppBar(
        backgroundColor: Colors.white,
        elevation: 0,
        titleSpacing: 0,
        leading: IconButton(
          icon: const Icon(Icons.arrow_back, size: 20),
          onPressed: () => Navigator.pop(context, _didChange),
        ),
        title: Text(
          _doc.reference,
          style: TextStyle(
              fontSize: 16,
              fontWeight: FontWeight.w600,
              color: AppTheme.text),
        ),
        bottom: PreferredSize(
          preferredSize: Size.fromHeight(isWide ? 1 : 46),
          child: Column(
            children: [
              if (!isWide)
                Padding(
                  padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 6),
                  child: SegmentedButton<int>(
                    segments: const [
                      ButtonSegment(
                        value: 0,
                        label: Text('Invoice Details'),
                        icon: Icon(Icons.receipt_outlined, size: 16),
                      ),
                      ButtonSegment(
                        value: 1,
                        label: Text('PDF Preview'),
                        icon: Icon(Icons.picture_as_pdf_outlined, size: 16),
                      ),
                    ],
                    selected: {_selectedTab},
                    onSelectionChanged: (val) => setState(() => _selectedTab = val.first),
                  ),
                ),
              const Divider(height: 1),
            ],
          ),
        ),
        // Below phone width these move into a DocumentActionBar instead --
        // StatusMenu + Edit/Lock + Record Payment all in one AppBar Row
        // overflowed the moment the screen got narrow.
        actions: !isWide
            ? null
            : [
          // Status changer — always available
          _statusBusy
              ? const Padding(
                  padding: EdgeInsets.symmetric(horizontal: 16),
                  child: SizedBox(
                      width: 18,
                      height: 18,
                      child: CircularProgressIndicator(strokeWidth: 2)),
                )
              : _StatusMenu(
                  current: _doc.status,
                  allowed: _transitions?.allowed,
                  onChanged: _changeStatus,
                ),
          const SizedBox(width: 8),
          // Edit only for draft / open
          if (_canEdit)
            ElevatedButton.icon(
              onPressed: _openEdit,
              icon: const Icon(Icons.edit_outlined, size: 16),
              label: const Text('Edit'),
            )
          else
            Tooltip(
              message:
                  'This invoice is ${_doc.status.label} and cannot be edited.',
              child: OutlinedButton.icon(
                onPressed: null,
                icon: const Icon(Icons.lock_outline, size: 16),
                label: const Text('Edit'),
              ),
            ),
          const SizedBox(width: 8),
          OutlinedButton.icon(
            onPressed: _duplicate,
            icon: const Icon(Icons.copy_all_outlined, size: 16),
            label: const Text('Duplicate'),
          ),
          if (_doc.status == DocumentStatus.approved ||
              _doc.status == DocumentStatus.partiallyPaid ||
              _doc.status == DocumentStatus.overdue ||
              _doc.status == DocumentStatus.paidRetention) ...[
            const SizedBox(width: 8),
            ElevatedButton.icon(
              onPressed: _showRecordPaymentDialog,
              icon: const Icon(Icons.payments_outlined, size: 16),
              label: const Text('Record Payment'),
              style: ElevatedButton.styleFrom(
                backgroundColor: AppTheme.success,
                foregroundColor: Colors.white,
              ),
            ),
          ],
          const SizedBox(width: 16),
        ],
      ),
      body: Builder(builder: (context) {
        final leftPanel = SingleChildScrollView(
              padding: EdgeInsets.fromLTRB(20, 20, 20, isWide ? 20 : AppMobile.scrollBottomClearanceWithFab),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.stretch,
                children: [
                  // Status lock banner for non-editable statuses
                  if (!_canEdit)
                    _LockBanner(status: _doc.status),

                  // Client info
                  SectionCard(
                    title: 'Invoice Details',
                    icon: Icons.receipt_long_outlined,
                    subtitle: 'Identifier, issuance, and billing recipient',
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        _Field('Invoice #', _doc.reference),
                        _Field('Issue date', dateFmt.format(_doc.issueDate)),
                        if (_doc.dueDate != null)
                          _Field('Due date', dateFmt.format(_doc.dueDate!),
                              valueColor: _isOverdue ? const Color(0xFFDC2626) : null),
                        _Field('Client', _doc.clientDisplayName != _doc.clientName ? '${_doc.clientDisplayName} (${_doc.clientName})' : _doc.clientName),
                        if (_doc.clientEmail.isNotEmpty)
                          _Field('Email', _doc.clientEmail),
                        if (_doc.clientAddress.isNotEmpty)
                          _Field('Address', _doc.clientAddress),
                        if (_doc.subject.trim().isNotEmpty) _Field('Subject', _doc.subject),
                        for (final (label, value) in _doc.customFieldPairs) _Field(label, value),
                      ],
                    ),
                  ),
                  const SizedBox(height: 12),

                  // Line items
                  SectionCard(
                    title: 'Line Items',
                    icon: Icons.format_list_bulleted_outlined,
                    subtitle: 'Deliverables and financial totals',
                    child: Builder(builder: (context) {
                      final isMultiTable = _doc.isCustomTable && _doc.customTable != null;
                      final allTables = isMultiTable
                          ? [_doc.customTable!, ...?_doc.additionalTables]
                          : const <CustomTable>[];
                      final showGrandTotal = !isMultiTable || allTables.last.showTotal;
                      final showGrandSubtotalRow = !isMultiTable || allTables.last.showSubtotal;
                      final useBoxedTotal = isMultiTable && allTables.last.boxedTotal;
                      final totalsColumn = Column(children: [
                        if (showGrandSubtotalRow)
                          _TotalRow('Subtotal', numFmt.format(_doc.subtotal)),
                        if (_doc.discountValue != 0)
                          _TotalRow(
                              _doc.discountIsPercent
                                  ? 'Discount (${_doc.discountValue.toStringAsFixed(0)}%)'
                                  : 'Discount',
                              '-${numFmt.format(_doc.discountAmount)}'),
                        if (_doc.taxPercent > 0)
                          _TotalRow('Tax (${_doc.taxPercent.toStringAsFixed(0)}%)',
                              numFmt.format(_doc.tax)),
                        if (_doc.shippingCharges != 0)
                          _TotalRow('Shipping Charges', numFmt.format(_doc.shippingCharges)),
                        if (_doc.adjustment != 0)
                          _TotalRow('Adjustment', numFmt.format(_doc.adjustment)),
                        if (_doc.roundOff != 0)
                          _TotalRow('Round Off', numFmt.format(_doc.roundOff)),
                        const SizedBox(height: 6),
                        _TotalRow('Total', numFmt.format(_doc.total), bold: true),
                        _TotalRow('Balance due', numFmt.format(_doc.balanceDue),
                            bold: true,
                            color: _doc.balanceDue > 0 ? AppTheme.danger : AppTheme.success),
                      ]);

                      return Column(
                      children: [
                        if (isMultiTable) ...[
                          // View Switcher (Cards vs Table)
                          Row(
                            mainAxisAlignment: MainAxisAlignment.spaceBetween,
                            children: [
                              Text(
                                (_preferCustomTableGrid ?? isWide) ? 'Table View' : 'Card View',
                                style: TextStyle(fontSize: 12, color: AppTheme.muted, fontWeight: FontWeight.w600),
                              ),
                              SegmentedButton<bool>(
                                segments: const [
                                  ButtonSegment(
                                    value: false,
                                    icon: Icon(Icons.view_agenda_outlined, size: 16),
                                    label: Text('Cards', style: TextStyle(fontSize: 11.5)),
                                  ),
                                  ButtonSegment(
                                    value: true,
                                    icon: Icon(Icons.table_chart_outlined, size: 16),
                                    label: Text('Table', style: TextStyle(fontSize: 11.5)),
                                  ),
                                ],
                                selected: {_preferCustomTableGrid ?? isWide},
                                onSelectionChanged: (val) => setState(() => _preferCustomTableGrid = val.first),
                              ),
                            ],
                          ),
                          const SizedBox(height: 12),
                          for (int blockIdx = 0; blockIdx < allTables.length; blockIdx++) ...[
                            (_preferCustomTableGrid ?? isWide)
                                ? _buildCustomTableGridView(allTables[blockIdx], blockIdx, numFmt)
                                : _buildCustomTableCardView(allTables[blockIdx], blockIdx, numFmt),
                          ],
                        ] else ...[
                          // Header
                          Container(
                            padding: const EdgeInsets.symmetric(
                                horizontal: 16, vertical: 10),
                            color: AppTheme.subtle,
                            child: const Row(children: [
                              Expanded(flex: 4, child: _TH('DESCRIPTION')),
                              Expanded(flex: 1, child: _TH('QTY')),
                              Expanded(flex: 2, child: _TH('RATE')),
                              Expanded(flex: 2, child: _TH('AMOUNT')),
                            ]),
                          ),
                          for (final item in _doc.items)
                            Container(
                              padding: const EdgeInsets.symmetric(
                                  horizontal: 16, vertical: 10),
                              decoration: BoxDecoration(
                                border: Border(
                                    top: BorderSide(color: AppTheme.border)),
                              ),
                              child: Row(children: [
                                Expanded(
                                    flex: 4,
                                    child: Text(item.description,
                                        style: const TextStyle(fontSize: 13))),
                                Expanded(
                                    flex: 1,
                                    child: Text(
                                        item.type == LineItemType.standard
                                            ? item.quantity.toStringAsFixed(
                                                item.quantity % 1 == 0 ? 0 : 2)
                                            : '',
                                        style: TextStyle(
                                            fontSize: 13,
                                            color: AppTheme.muted))),
                                Expanded(
                                    flex: 2,
                                    child: Text(
                                        item.type == LineItemType.standard
                                            ? valFmt.format(item.unitPrice)
                                            : '',
                                        style: TextStyle(
                                            fontSize: 13,
                                            color: AppTheme.muted))),
                                Expanded(
                                    flex: 2,
                                    child: Text(
                                        item.type == LineItemType.descriptionOnly
                                            ? ''
                                            : valFmt.format(item.total),
                                        style: const TextStyle(
                                            fontSize: 13,
                                            fontWeight: FontWeight.w600))),
                              ]),
                            ),
                        ],
                        // Totals -- boxed tables render this narrow and
                        // right-aligned, matching the generated PDF; the old
                        // way stays full-width, as it always has.
                        if (showGrandTotal)
                          useBoxedTotal
                              ? Align(
                                  alignment: Alignment.centerRight,
                                  child: ConstrainedBox(
                                    constraints: const BoxConstraints(maxWidth: 300),
                                    child: Container(
                                      padding: const EdgeInsets.all(16),
                                      decoration: BoxDecoration(
                                        color: AppTheme.subtle,
                                        border: Border.all(color: AppTheme.border),
                                        borderRadius: BorderRadius.circular(8),
                                      ),
                                      child: totalsColumn,
                                    ),
                                  ),
                                )
                              : Container(
                                  padding: const EdgeInsets.all(16),
                                  decoration: BoxDecoration(
                                    color: AppTheme.subtle,
                                    border: Border(top: BorderSide(color: AppTheme.border)),
                                  ),
                                  child: totalsColumn,
                                ),
                      ],
                      );
                    }),
                  ),
                  if (_doc.notes.isNotEmpty) ...[
                    const SizedBox(height: 12),
                    SectionCard(
                      title: 'Notes',
                      icon: Icons.notes_outlined,
                      child: Text(_doc.notes,
                          style: TextStyle(
                              fontSize: 13, color: AppTheme.muted)),
                    ),
                  ],
                  if (_payments.isNotEmpty) ...[
                    const SizedBox(height: 12),
                    SectionCard(
                      title: 'Payment History',
                      icon: Icons.payments_outlined,
                      subtitle: 'Recorded transactions and settlements',
                      child: Column(
                        crossAxisAlignment: CrossAxisAlignment.stretch,
                        children: [
                          for (final p in _payments) ...[
                            ListTile(
                              contentPadding: EdgeInsets.zero,
                              title: Row(
                                mainAxisAlignment: MainAxisAlignment.spaceBetween,
                                children: [
                                  Text(
                                    '${p.method} - ${numFmt.format(p.amount)}',
                                    style: const TextStyle(fontWeight: FontWeight.bold, fontSize: 13.5),
                                  ),
                                  IconButton(
                                    icon: const Icon(Icons.delete_outline, size: 18, color: Colors.red),
                                    onPressed: () => _deletePayment(p.id!),
                                    padding: EdgeInsets.zero,
                                    constraints: const BoxConstraints(),
                                  ),
                                ],
                              ),
                              subtitle: Text(
                                '${dateFmt.format(p.paymentDate)}${p.notes.isNotEmpty ? ' • ${p.notes}' : ''}',
                                style: TextStyle(color: AppTheme.muted, fontSize: 12),
                              ),
                            ),
                            if (p != _payments.last) Divider(height: 1, color: AppTheme.border),
                          ],
                        ],
                      ),
                    ),
                  ],
                  if (_doc.storageKey != null) ...[
                    const SizedBox(height: 12),
                    _OciChip(storageKey: _doc.storageKey!),
                  ],
                ],
              ),
            );

        if (!isWide) {
          if (_selectedTab == 1) {
            return Container(
              width: double.infinity,
              height: double.infinity,
              margin: const EdgeInsets.all(12),
              clipBehavior: Clip.antiAlias,
              decoration: BoxDecoration(borderRadius: BorderRadius.circular(12)),
              child: _pdfPreviewWidget(),
            );
          }
          return leftPanel;
        }

        // ── Right panel: live PDF preview (wide screens only) ────────
        return Row(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            SizedBox(width: 500, child: leftPanel),
            Expanded(
              child: Container(
                width: double.infinity,
                height: double.infinity,
                margin: const EdgeInsets.all(20),
                clipBehavior: Clip.antiAlias,
                decoration: BoxDecoration(borderRadius: BorderRadius.circular(12)),
                child: _pdfPreviewWidget(),
              ),
            ),
          ],
        );
      }),
      // Phone width: the PDF lives behind a FAB instead of a permanent
      // side-by-side panel there's no room for.
      floatingActionButton: isWide || _selectedTab == 1
          ? null
          : FloatingActionButton.extended(
              onPressed: () => Navigator.push(
                context,
                MaterialPageRoute(
                  fullscreenDialog: true,
                  builder: (_) => Scaffold(
                    appBar: AppBar(
                      leading: IconButton(icon: const Icon(Icons.close), onPressed: () => Navigator.pop(context)),
                      title: const Text('PDF preview'),
                    ),
                    body: SizedBox.expand(child: _pdfPreviewWidget()),
                  ),
                ),
              ),
              icon: const Icon(Icons.picture_as_pdf_outlined),
              label: const Text('View PDF'),
            ),
      bottomNavigationBar: isWide
          ? null
          : DocumentActionBar(
              leading: _statusBusy
                  ? const SizedBox(
                      width: 18, height: 18, child: CircularProgressIndicator(strokeWidth: 2))
                  : _StatusMenu(current: _doc.status, allowed: _transitions?.allowed, onChanged: _changeStatus),
              actions: [
                if (_canEdit)
                  IconButton(
                    tooltip: 'Edit',
                    onPressed: _openEdit,
                    icon: const Icon(Icons.edit_outlined),
                  )
                else
                  IconButton(
                    tooltip: 'This invoice is ${_doc.status.label} and cannot be edited.',
                    onPressed: null,
                    icon: const Icon(Icons.lock_outline),
                  ),
                IconButton(
                  tooltip: 'Duplicate as new draft',
                  onPressed: _duplicate,
                  icon: const Icon(Icons.copy_all_outlined),
                ),
                if (_doc.status == DocumentStatus.approved ||
                    _doc.status == DocumentStatus.partiallyPaid ||
                    _doc.status == DocumentStatus.overdue ||
                    _doc.status == DocumentStatus.paidRetention)
                  IconButton(
                    tooltip: 'Record Payment',
                    onPressed: _showRecordPaymentDialog,
                    icon: Icon(Icons.payments_outlined, color: AppTheme.success),
                  ),
              ],
            ),
    );
  }

  bool get _isOverdue {
    if (_doc.dueDate == null) return false;
    return _doc.dueDate!.isBefore(DateTime.now()) &&
        _doc.status != DocumentStatus.paid;
  }

  Widget _buildCustomTableCardView(CustomTable table, int blockIdx, NumberFormat numFmt) {
    final hasLabel = (table.label ?? '').isNotEmpty;
    return Container(
      margin: const EdgeInsets.only(bottom: 16),
      decoration: BoxDecoration(
        color: AppTheme.surface,
        borderRadius: BorderRadius.circular(10),
        border: Border.all(color: AppTheme.border),
      ),
      clipBehavior: Clip.antiAlias,
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          // Table Header Banner
          Container(
            padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 10),
            decoration: BoxDecoration(
              color: AppTheme.subtle,
              border: Border(bottom: BorderSide(color: AppTheme.border)),
            ),
            child: Row(
              children: [
                Icon(Icons.table_chart_outlined, size: 16, color: AppTheme.accent),
                const SizedBox(width: 8),
                Expanded(
                  child: Text(
                    hasLabel ? table.label! : 'Table #${blockIdx + 1}',
                    style: const TextStyle(fontSize: 13, fontWeight: FontWeight.bold),
                    overflow: TextOverflow.ellipsis,
                  ),
                ),
                Text(
                  '${table.rows.length} ${table.rows.length == 1 ? "item" : "items"}',
                  style: TextStyle(fontSize: 11.5, color: AppTheme.muted, fontWeight: FontWeight.w500),
                ),
              ],
            ),
          ),

          // Rows as clean touch-friendly cards
          if (table.rows.isEmpty)
            Padding(
              padding: const EdgeInsets.all(16),
              child: Center(
                child: Text('No items in this table', style: TextStyle(fontSize: 12, color: AppTheme.muted)),
              ),
            )
          else
            ListView.separated(
              shrinkWrap: true,
              physics: const NeverScrollableScrollPhysics(),
              itemCount: table.rows.length,
              separatorBuilder: (_, __) => Divider(height: 1, color: AppTheme.border),
              itemBuilder: (context, rIdx) {
                final row = table.rows[rIdx];

                if (table.isHeaderRow(rIdx)) {
                  final headerText = row.isNotEmpty ? row[0] : '';
                  return Container(
                    color: AppTheme.subtle,
                    padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 10),
                    child: Row(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        Icon(Icons.title, size: 16, color: AppTheme.accent),
                        const SizedBox(width: 8),
                        Container(
                          padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 2),
                          decoration: BoxDecoration(
                            color: AppTheme.accent.withValues(alpha: 0.1),
                            borderRadius: BorderRadius.circular(4),
                          ),
                          child: Text(
                            'WRITE-UP',
                            style: TextStyle(
                              fontSize: 9.5,
                              fontWeight: FontWeight.w700,
                              color: AppTheme.accent,
                              letterSpacing: 0.5,
                            ),
                          ),
                        ),
                        const SizedBox(width: 10),
                        Expanded(
                          child: Text(
                            headerText.isNotEmpty ? headerText : '(Write-up / Header Line)',
                            style: const TextStyle(
                              fontSize: 13,
                              fontWeight: FontWeight.bold,
                            ),
                          ),
                        ),
                      ],
                    ),
                  );
                }

                String rowNum = '${rIdx + 1}';
                String description = '';
                final details = <({String label, String value})>[];
                double amount = table.hasAutoAmount
                    ? table.computedAmountForRow(rIdx)
                    : (table.amountColumnIndex != null && table.amountColumnIndex! < row.length
                        ? (double.tryParse(row[table.amountColumnIndex!].replaceAll(RegExp(r'[^0-9.-]'), '')) ?? 0)
                        : 0);

                for (int cIdx = 0; cIdx < row.length && cIdx < table.headers.length; cIdx++) {
                  final header = table.headers[cIdx];
                  final val = row[cIdx].trim();
                  if (val.isEmpty || val == '^^' || val == '<<') continue;

                  final isSerialHeader = cIdx == 0 &&
                      (header.trim() == '#' ||
                          header.toLowerCase().contains('s.n') ||
                          header.toLowerCase().contains('s no') ||
                          header.toLowerCase().contains('sl'));
                  if (isSerialHeader) {
                    rowNum = val;
                  } else if (description.isEmpty &&
                      (header.toLowerCase().contains('desc') ||
                          header.toLowerCase().contains('item') ||
                          header.toLowerCase().contains('name') ||
                          header.toLowerCase().contains('particular') ||
                          header.toLowerCase().contains('scope') ||
                          header.toLowerCase().contains('work') ||
                          header.toLowerCase().contains('title'))) {
                    description = val;
                  } else if (cIdx == table.amountColumnIndex) {
                    // Handled as amount
                  } else {
                    details.add((label: header, value: val));
                  }
                }

                if (description.isEmpty) {
                  for (int cIdx = 0; cIdx < row.length; cIdx++) {
                    if (cIdx != 0 && row[cIdx].trim().isNotEmpty) {
                      description = row[cIdx].trim();
                      break;
                    }
                  }
                }

                return Padding(
                  padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 12),
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Row(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [
                          Container(
                            padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 2),
                            decoration: BoxDecoration(
                              color: AppTheme.accent.withValues(alpha: 0.1),
                              borderRadius: BorderRadius.circular(4),
                            ),
                            child: Text(
                              '#$rowNum',
                              style: TextStyle(fontSize: 11, fontWeight: FontWeight.bold, color: AppTheme.accent),
                            ),
                          ),
                          const SizedBox(width: 8),
                          Expanded(
                            child: Text(
                              description.isNotEmpty ? description : 'Item #${rIdx + 1}',
                              style: const TextStyle(fontSize: 13.5, fontWeight: FontWeight.w600),
                            ),
                          ),
                        ],
                      ),
                      if (details.isNotEmpty) ...[
                        const SizedBox(height: 8),
                        Wrap(
                          spacing: 12,
                          runSpacing: 4,
                          children: details.map((d) => Text(
                            '${d.label}: ${d.value}',
                            style: TextStyle(fontSize: 12, color: AppTheme.muted),
                          )).toList(),
                        ),
                      ],
                      const SizedBox(height: 6),
                      Align(
                        alignment: Alignment.centerRight,
                        child: Text(
                          numFmt.format(amount),
                          style: TextStyle(fontSize: 14, fontWeight: FontWeight.bold, color: AppTheme.text),
                        ),
                      ),
                    ],
                  ),
                );
              },
            ),

          // Subtotal row
          if (table.showSubtotal)
            Container(
              padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 10),
              decoration: BoxDecoration(
                color: AppTheme.subtle,
                border: Border(top: BorderSide(color: AppTheme.border)),
              ),
              child: Row(
                mainAxisAlignment: MainAxisAlignment.spaceBetween,
                children: [
                  Text(
                    'Table Subtotal',
                    style: TextStyle(fontSize: 12.5, fontWeight: FontWeight.w600, color: AppTheme.muted),
                  ),
                  Text(
                    numFmt.format(table.subtotal),
                    style: TextStyle(fontSize: 13.5, fontWeight: FontWeight.bold, color: AppTheme.accent),
                  ),
                ],
              ),
            ),
        ],
      ),
    );
  }

  Widget _buildCustomTableGridView(CustomTable table, int blockIdx, NumberFormat numFmt) {
    final hasLabel = (table.label ?? '').isNotEmpty;
    return Container(
      margin: const EdgeInsets.only(bottom: 16),
      decoration: BoxDecoration(
        color: AppTheme.surface,
        borderRadius: BorderRadius.circular(10),
        border: Border.all(color: AppTheme.border),
      ),
      clipBehavior: Clip.antiAlias,
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          if (hasLabel)
            Container(
              padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 10),
              color: AppTheme.subtle,
              child: Row(
                children: [
                  Icon(Icons.table_chart_outlined, size: 16, color: AppTheme.accent),
                  const SizedBox(width: 8),
                  Text(
                    table.label!,
                    style: const TextStyle(fontSize: 13, fontWeight: FontWeight.bold),
                  ),
                ],
              ),
            ),
          LayoutBuilder(
            builder: (context, constraints) {
              final colCount = table.headers.length;
              final totalFlex = List.generate(colCount, (i) => _getSmartFlex(table.headers[i], i)).fold(0, (a, b) => a + b);
              final availableWidth = math.max(550.0, constraints.maxWidth);

              // Check if table has custom columnWidths
              final hasCustomWidths = table.columnWidths != null && table.columnWidths!.isNotEmpty;
              List<double> colWidths;
              if (hasCustomWidths) {
                final explicitSum = table.columnWidths!.fold<double>(0.0, (sum, w) => sum + w);
                final unassignedCount = table.headers.length - table.columnWidths!.length;
                final remaining = math.max(0.0, availableWidth - explicitSum);
                final defaultW = unassignedCount > 0 ? (remaining / unassignedCount).clamp(80.0, 350.0) : 100.0;
                colWidths = List.generate(colCount, (i) {
                  if (i < table.columnWidths!.length) {
                    return table.columnWidths![i];
                  }
                  return defaultW;
                });
              } else {
                colWidths = List.generate(colCount, (i) {
                  final flex = _getSmartFlex(table.headers[i], i);
                  return math.max(75.0, (flex / (totalFlex > 0 ? totalFlex : 1)) * availableWidth);
                });
              }

              final totalTableWidth = colWidths.fold<double>(0.0, (a, b) => a + b);

              return SingleChildScrollView(
                scrollDirection: Axis.horizontal,
                child: SizedBox(
                  width: totalTableWidth,
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.stretch,
                    children: [
                      // Header Row
                      Container(
                        decoration: BoxDecoration(
                          color: AppTheme.subtle,
                          border: Border(bottom: BorderSide(color: AppTheme.border, width: 1.2)),
                        ),
                        child: Row(
                          children: [
                            for (int i = 0; i < table.headers.length; i++)
                              SizedBox(
                                width: colWidths[i],
                                child: Container(
                                  padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 10),
                                  decoration: BoxDecoration(
                                    border: Border(
                                      right: i < table.headers.length - 1
                                          ? BorderSide(color: AppTheme.border.withValues(alpha: 0.6))
                                          : BorderSide.none,
                                    ),
                                  ),
                                  child: Text(
                                    table.headers[i].toUpperCase(),
                                    style: TextStyle(
                                      fontSize: 11,
                                      fontWeight: FontWeight.w700,
                                      letterSpacing: 0.5,
                                      color: AppTheme.muted,
                                    ),
                                    textAlign: _isNumericColumn(table, i) ? TextAlign.right : TextAlign.left,
                                  ),
                                ),
                              ),
                          ],
                        ),
                      ),

                      // Data Rows
                      for (int rIdx = 0; rIdx < table.rows.length; rIdx++) ...[
                        if (table.isHeaderRow(rIdx))
                          Container(
                            width: totalTableWidth,
                            padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 9),
                            decoration: BoxDecoration(
                              color: AppTheme.subtle,
                              border: Border(top: BorderSide(color: AppTheme.border)),
                            ),
                            child: Row(
                              children: [
                                Icon(Icons.title, size: 15, color: AppTheme.accent),
                                const SizedBox(width: 8),
                                Container(
                                  padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 2),
                                  decoration: BoxDecoration(
                                    color: AppTheme.accent.withValues(alpha: 0.1),
                                    borderRadius: BorderRadius.circular(4),
                                  ),
                                  child: Text(
                                    'WRITE-UP',
                                    style: TextStyle(
                                      fontSize: 9.5,
                                      fontWeight: FontWeight.w700,
                                      color: AppTheme.accent,
                                      letterSpacing: 0.5,
                                    ),
                                  ),
                                ),
                                const SizedBox(width: 10),
                                Expanded(
                                  child: Text(
                                    table.rows[rIdx].isNotEmpty ? table.rows[rIdx][0] : '',
                                    style: const TextStyle(fontSize: 13, fontWeight: FontWeight.bold),
                                  ),
                                ),
                              ],
                            ),
                          )
                        else
                          Container(
                            decoration: BoxDecoration(
                              border: Border(top: BorderSide(color: AppTheme.border)),
                            ),
                            child: IntrinsicHeight(
                              child: Row(
                                crossAxisAlignment: CrossAxisAlignment.stretch,
                                children: [
                                  ...(() {
                                    final cells = <Widget>[];
                                    int cIdx = 0;
                                    while (cIdx < table.headers.length) {
                                      final (startCol, endCol) = table.horizontalMergeSpan(rIdx, cIdx);
                                      final span = (endCol - startCol) + 1;
                                      double combinedWidth = 0;
                                      for (int k = startCol; k <= endCol && k < colWidths.length; k++) {
                                        combinedWidth += colWidths[k];
                                      }

                                      final (startRow, endRow) = table.verticalMergeSpan(rIdx, startCol);
                                      final isMergedBottom = rIdx < endRow;
                                      final isLast = endCol >= table.headers.length - 1;
                                      final isMerged = endRow > startRow || endCol > startCol;

                                      cells.add(
                                        SizedBox(
                                          width: combinedWidth,
                                          child: Container(
                                            decoration: BoxDecoration(
                                              border: Border(
                                                right: isLast
                                                    ? BorderSide.none
                                                    : BorderSide(color: AppTheme.border.withValues(alpha: 0.6)),
                                                bottom: isMergedBottom
                                                    ? BorderSide.none
                                                    : BorderSide(color: AppTheme.border.withValues(alpha: 0.6)),
                                              ),
                                            ),
                                            alignment: (isMerged && table.centerMergedCells)
                                                ? Alignment.center
                                                : (_isNumericColumn(table, startCol) ? Alignment.centerRight : Alignment.centerLeft),
                                            padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 8),
                                            child: Text(
                                              _getCellDisplayValue(table, rIdx, startCol, numFmt),
                                              style: TextStyle(
                                                fontSize: 13,
                                                fontWeight: startCol == table.amountColumnIndex ? FontWeight.w600 : FontWeight.normal,
                                              ),
                                              textAlign: (isMerged && table.centerMergedCells)
                                                  ? TextAlign.center
                                                  : (_isNumericColumn(table, startCol) ? TextAlign.right : TextAlign.left),
                                            ),
                                          ),
                                        ),
                                      );

                                      cIdx += span;
                                    }
                                    return cells;
                                  })(),
                                ],
                              ),
                            ),
                          ),
                      ],

                      // Subtotal
                      if (table.showSubtotal)
                        Container(
                          width: totalTableWidth,
                          padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 10),
                          decoration: BoxDecoration(
                            color: AppTheme.subtle,
                            border: Border(top: BorderSide(color: AppTheme.border)),
                          ),
                          alignment: Alignment.centerRight,
                          child: Text(
                            'Subtotal: ${numFmt.format(table.subtotal)}',
                            style: TextStyle(fontSize: 13, fontWeight: FontWeight.bold, color: AppTheme.accent),
                          ),
                        ),
                    ],
                  ),
                ),
              );
            },
          ),
        ],
      ),
    );
  }

  int _getSmartFlex(String header, int index) {
    final h = header.toLowerCase().trim();
    if (h == '#' || h == 'sl' || h == 'sr' || h == 'no') return 1;
    if (h.contains('desc') || h.contains('item') || h.contains('particular')) return 5;
    if (h.contains('unit')) return 2;
    if (h.contains('qty') || h.contains('quantity')) return 2;
    if (h.contains('rate') || h.contains('price')) return 2;
    if (h.contains('amount') || h.contains('total')) return 3;
    return 2;
  }

  bool _isNumericColumn(CustomTable table, int colIndex) {
    if (colIndex == table.amountColumnIndex ||
        colIndex == table.quantityColumnIndex ||
        colIndex == table.rateColumnIndex) {
      return true;
    }
    if (colIndex < table.headers.length) {
      final h = table.headers[colIndex].toLowerCase();
      return h.contains('qty') || h.contains('rate') || h.contains('price') || h.contains('amount');
    }
    return false;
  }

  String _getCellDisplayValue(CustomTable table, int rIdx, int cIdx, NumberFormat numFmt) {
    if (rIdx >= table.rows.length) return '';
    final row = table.rows[rIdx];
    if (cIdx >= row.length) return '';

    if (table.hasAutoAmount && cIdx == table.amountColumnIndex) {
      return numFmt.format(table.computedAmountForRow(rIdx));
    }

    final (startRow, endRow) = table.verticalMergeSpan(rIdx, cIdx);
    final (startCol, endCol) = table.horizontalMergeSpan(startRow, cIdx);
    final isVMerged = endRow > startRow;
    final isHMerged = endCol > startCol;

    if (isVMerged) {
      final targetRow = table.centerMergedCells ? (startRow + (endRow - startRow) ~/ 2) : startRow;
      if (rIdx != targetRow) return '';
    }

    if (isHMerged && cIdx > startCol) {
      return '';
    }

    final raw = (startRow < table.rows.length && startCol < table.rows[startRow].length)
        ? table.rows[startRow][startCol]
        : '';
    if (raw == '^^' || raw == '<<') return '';
    return raw;
  }
}

// ─────────────────────────────────────────────────────────
//  Status change menu
// ─────────────────────────────────────────────────────────

class _StatusMenu extends StatelessWidget {
  final DocumentStatus current;

  /// Statuses the server allows next; null until they have loaded.
  final List<DocumentStatus>? allowed;
  final ValueChanged<DocumentStatus> onChanged;
  const _StatusMenu({required this.current, required this.allowed, required this.onChanged});

  @override
  Widget build(BuildContext context) {
    final options = allowed ?? const <DocumentStatus>[];
    final isPaymentDriven = current == DocumentStatus.paid ||
        current == DocumentStatus.partiallyPaid ||
        current == DocumentStatus.paidRetention;
    final enabled = options.isNotEmpty;
    final locked = !enabled;

    return PopupMenuButton<DocumentStatus>(
      tooltip: isPaymentDriven && locked
          ? 'Status is updated automatically by recording payments'
          : (locked ? 'No status changes available' : 'Change status'),
      initialValue: current,
      enabled: enabled,
      itemBuilder: (_) => options
          .map((s) => PopupMenuItem(
                value: s,
                child: s == DocumentStatus.voided
                    ? Text('Void invoice', style: TextStyle(color: AppTheme.danger, fontWeight: FontWeight.w600))
                    : StatusBadge(status: s),
              ))
          .toList(),
      onSelected: onChanged,
      child: Container(
        padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 6),
        decoration: BoxDecoration(
          border: Border.all(color: AppTheme.border),
          borderRadius: BorderRadius.circular(6),
        ),
        child: Row(mainAxisSize: MainAxisSize.min, children: [
          Text(isPaymentDriven && locked ? 'Managed by payments' : 'Change status',
              style: TextStyle(fontSize: 13, color: AppTheme.muted)),
          const SizedBox(width: 4),
          Icon(locked ? Icons.lock_outline : Icons.expand_more, size: 16, color: AppTheme.muted),
        ]),
      ),
    );
  }
}

// ─────────────────────────────────────────────────────────
//  Lock banner
// ─────────────────────────────────────────────────────────

class _LockBanner extends StatelessWidget {
  final DocumentStatus status;
  const _LockBanner({required this.status});

  @override
  Widget build(BuildContext context) {
    return Container(
      margin: const EdgeInsets.only(bottom: 12),
      padding: const EdgeInsets.all(12),
      decoration: BoxDecoration(
        color: AppTheme.warningSoft,
        borderRadius: BorderRadius.circular(8),
        border: Border.all(color: AppTheme.warning.withValues(alpha: 0.4)),
      ),
      child: Row(children: [
        Icon(Icons.lock_outline, size: 16, color: AppTheme.warning),
        const SizedBox(width: 10),
        Expanded(
          child: Text(
            'This invoice is ${status.label} and cannot be edited. '
            'Change the status to Draft or Open to enable editing.',
            style: TextStyle(fontSize: 12, color: AppTheme.warning),
          ),
        ),
      ]),
    );
  }
}

// ─────────────────────────────────────────────────────────
//  Small helpers
// ─────────────────────────────────────────────────────────

class _Field extends StatelessWidget {
  final String label;
  final String value;
  final Color? valueColor;
  const _Field(this.label, this.value, {this.valueColor});

  @override
  Widget build(BuildContext context) {
    return Padding(
      padding: const EdgeInsets.only(bottom: 10),
      child: Row(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          SizedBox(
            width: 90,
            child: Text(label,
                style: TextStyle(
                    fontSize: 11.5,
                    color: AppTheme.muted,
                    fontWeight: FontWeight.w500)),
          ),
          Expanded(
            child: Text(value,
                style: TextStyle(
                    fontSize: 13,
                    fontWeight: FontWeight.w500,
                    color: valueColor ?? AppTheme.text)),
          ),
        ],
      ),
    );
  }
}

class _TH extends StatelessWidget {
  final String t;
  const _TH(this.t);
  @override
  Widget build(BuildContext context) => Text(t,
      style: TextStyle(
          fontSize: 10,
          fontWeight: FontWeight.w700,
          color: AppTheme.muted,
          letterSpacing: 0.5));
}

class _TotalRow extends StatelessWidget {
  final String label;
  final String value;
  final bool bold;
  final Color? color;
  const _TotalRow(this.label, this.value,
      {this.bold = false, this.color});

  @override
  Widget build(BuildContext context) {
    return Padding(
      padding: const EdgeInsets.symmetric(vertical: 2),
      child: Row(
        mainAxisAlignment: MainAxisAlignment.spaceBetween,
        children: [
          Text(label,
              style: TextStyle(
                  fontSize: 12.5,
                  color: AppTheme.muted,
                  fontWeight:
                      bold ? FontWeight.w600 : FontWeight.w400)),
          Text(value,
              style: TextStyle(
                  fontSize: bold ? 14 : 12.5,
                  fontWeight:
                      bold ? FontWeight.w700 : FontWeight.w500,
                  fontFeatures: const [FontFeature.tabularFigures()],
                  color: color ?? AppTheme.text)),
        ],
      ),
    );
  }
}

class _OciChip extends StatelessWidget {
  final String storageKey;
  const _OciChip({required this.storageKey});

  @override
  Widget build(BuildContext context) {
    return Container(
      padding: const EdgeInsets.all(10),
      decoration: BoxDecoration(
        color: AppTheme.successSoft,
        borderRadius: BorderRadius.circular(8),
        border: Border.all(color: AppTheme.success.withValues(alpha: 0.4)),
      ),
      child: Row(children: [
        Icon(Icons.cloud_done_outlined, size: 16, color: AppTheme.success),
        const SizedBox(width: 8),
        Expanded(
          child: Text(
            'Stored in OCI: $storageKey',
            style: TextStyle(fontSize: 11, color: AppTheme.success),
            maxLines: 1,
            overflow: TextOverflow.ellipsis,
          ),
        ),
      ]),
    );
  }
}
