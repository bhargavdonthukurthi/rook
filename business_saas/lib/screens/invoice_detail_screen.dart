import 'dart:typed_data';
import 'package:flutter/material.dart';
import 'package:intl/intl.dart';
import 'package:pdf/pdf.dart';
import 'package:printing/printing.dart';
import '../models/models.dart';
import '../services/database.dart';
import '../services/pdf_service.dart';
import '../theme/app_theme.dart';
import '../widgets/common.dart';
import 'invoice_form_screen.dart';
import 'invoice_list_screen.dart' show StatusBadge;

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

  bool get _canEdit => _editableStatuses.contains(_doc.status);

  @override
  void initState() {
    super.initState();
    _doc = widget.doc;
  }

  Future<Uint8List> _buildPdf(PdfPageFormat format) async {
    final org = await Database.getOrganization() ?? Organization();
    return PdfService.invoice(org, _doc.toInvoice());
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

  Future<void> _changeStatus(DocumentStatus s) async {
    setState(() => _statusBusy = true);
    try {
      await Database.updateDocumentStatus(_doc.id!, s);
      setState(() {
        _doc = Document(
          id: _doc.id,
          orgId: _doc.orgId,
          kind: _doc.kind,
          reference: _doc.reference,
          clientName: _doc.clientName,
          clientEmail: _doc.clientEmail,
          clientAddress: _doc.clientAddress,
          status: s,
          issueDate: _doc.issueDate,
          dueDate: _doc.dueDate,
          notes: _doc.notes,
          taxPercent: _doc.taxPercent,
          items: _doc.items,
          total: _doc.total,
          balanceDue: _doc.balanceDue,
          storageKey: _doc.storageKey,
          createdByUserId: _doc.createdByUserId,
          createdAt: _doc.createdAt,
          updatedAt: DateTime.now(),
        );
        _didChange = true;
      });
      if (mounted) showSnack(context, 'Status → ${s.label}');
    } catch (e) {
      if (mounted) showSnack(context, 'Error: $e');
    } finally {
      if (mounted) setState(() => _statusBusy = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final dateFmt = DateFormat('MMM d, yyyy');
    final numFmt = NumberFormat.currency(symbol: '₹', decimalDigits: 2);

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
        title: Row(children: [
          Text(
            _doc.reference,
            style: const TextStyle(
                fontSize: 16,
                fontWeight: FontWeight.w600,
                color: AppTheme.text),
          ),
          const SizedBox(width: 12),
          StatusBadge(status: _doc.status),
        ]),
        bottom: const PreferredSize(
          preferredSize: Size.fromHeight(1),
          child: Divider(height: 1),
        ),
        actions: [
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
          const SizedBox(width: 16),
        ],
      ),
      body: Row(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          // ── Left panel: invoice meta + line items ──────────────────
          SizedBox(
            width: 340,
            child: SingleChildScrollView(
              padding: const EdgeInsets.all(20),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.stretch,
                children: [
                  // Status lock banner for non-editable statuses
                  if (!_canEdit)
                    _LockBanner(status: _doc.status),

                  // Client info
                  SectionCard(
                    title: 'Invoice details',
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        _Field('Invoice #', _doc.reference),
                        _Field('Issue date', dateFmt.format(_doc.issueDate)),
                        if (_doc.dueDate != null)
                          _Field('Due date', dateFmt.format(_doc.dueDate!),
                              valueColor: _isOverdue ? const Color(0xFFDC2626) : null),
                        _Field('Client', _doc.clientName),
                        if (_doc.clientEmail.isNotEmpty)
                          _Field('Email', _doc.clientEmail),
                        if (_doc.clientAddress.isNotEmpty)
                          _Field('Address', _doc.clientAddress),
                      ],
                    ),
                  ),
                  const SizedBox(height: 12),

                  // Line items
                  SectionCard(
                    title: 'Line items',
                    padding: EdgeInsets.zero,
                    child: Column(children: [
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
                          decoration: const BoxDecoration(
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
                                child: Text(item.quantity.toStringAsFixed(
                                    item.quantity % 1 == 0 ? 0 : 2),
                                    style: const TextStyle(
                                        fontSize: 13,
                                        color: AppTheme.muted))),
                            Expanded(
                                flex: 2,
                                child: Text(
                                    numFmt.format(item.unitPrice),
                                    style: const TextStyle(
                                        fontSize: 13,
                                        color: AppTheme.muted))),
                            Expanded(
                                flex: 2,
                                child: Text(numFmt.format(item.total),
                                    style: const TextStyle(
                                        fontSize: 13,
                                        fontWeight: FontWeight.w600))),
                          ]),
                        ),
                      // Totals
                      Container(
                        padding: const EdgeInsets.all(16),
                        decoration: const BoxDecoration(
                          color: AppTheme.subtle,
                          border: Border(
                              top: BorderSide(color: AppTheme.border)),
                        ),
                        child: Column(children: [
                          _TotalRow('Subtotal',
                              numFmt.format(_doc.subtotal)),
                          if (_doc.taxPercent > 0)
                            _TotalRow(
                                'Tax (${_doc.taxPercent.toStringAsFixed(0)}%)',
                                numFmt.format(_doc.tax)),
                          const SizedBox(height: 6),
                          _TotalRow('Total', numFmt.format(_doc.total),
                              bold: true),
                          _TotalRow('Balance due',
                              numFmt.format(_doc.balanceDue),
                              bold: true,
                              color: _doc.balanceDue > 0
                                  ? const Color(0xFFDC2626)
                                  : const Color(0xFF16A34A)),
                        ]),
                      ),
                    ]),
                  ),
                  if (_doc.notes.isNotEmpty) ...[
                    const SizedBox(height: 12),
                    SectionCard(
                      title: 'Notes',
                      child: Text(_doc.notes,
                          style: const TextStyle(
                              fontSize: 13, color: AppTheme.muted)),
                    ),
                  ],
                  if (_doc.storageKey != null) ...[
                    const SizedBox(height: 12),
                    _OciChip(storageKey: _doc.storageKey!),
                  ],
                ],
              ),
            ),
          ),
          // ── Right panel: live PDF preview ──────────────────────────
          Expanded(
            child: Container(
              margin: const EdgeInsets.all(20),
              decoration: BoxDecoration(
                color: Colors.white,
                borderRadius: BorderRadius.circular(12),
                border: Border.all(color: AppTheme.border),
                boxShadow: [
                  BoxShadow(
                    color: Colors.black.withValues(alpha: 0.04),
                    blurRadius: 8,
                    offset: const Offset(0, 2),
                  ),
                ],
              ),
              clipBehavior: Clip.antiAlias,
              child: PdfPreview(
                key: ValueKey('${_doc.id}-${_doc.status.dbValue}'),
                build: _buildPdf,
                allowPrinting: true,
                allowSharing: true,
                canChangePageFormat: false,
                canChangeOrientation: false,
                pdfFileName: '${_doc.reference}.pdf',
                loadingWidget: const Center(
                    child: CircularProgressIndicator()),
              ),
            ),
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
}

// ─────────────────────────────────────────────────────────
//  Status change menu
// ─────────────────────────────────────────────────────────

class _StatusMenu extends StatelessWidget {
  final DocumentStatus current;
  final ValueChanged<DocumentStatus> onChanged;
  const _StatusMenu({required this.current, required this.onChanged});

  @override
  Widget build(BuildContext context) {
    return PopupMenuButton<DocumentStatus>(
      tooltip: 'Change status',
      initialValue: current,
      itemBuilder: (_) => DocumentStatus.values
          .where((s) => s != current)
          .map((s) => PopupMenuItem(
                value: s,
                child: StatusBadge(status: s),
              ))
          .toList(),
      onSelected: onChanged,
      child: Container(
        padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 6),
        decoration: BoxDecoration(
          border: Border.all(color: AppTheme.border),
          borderRadius: BorderRadius.circular(6),
        ),
        child: const Row(mainAxisSize: MainAxisSize.min, children: [
          Text('Change status',
              style: TextStyle(fontSize: 13, color: AppTheme.muted)),
          SizedBox(width: 4),
          Icon(Icons.expand_more, size: 16, color: AppTheme.muted),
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
        color: const Color(0xFFFFF7ED),
        borderRadius: BorderRadius.circular(8),
        border: Border.all(color: const Color(0xFFFED7AA)),
      ),
      child: Row(children: [
        const Icon(Icons.lock_outline, size: 16, color: Color(0xFFEA580C)),
        const SizedBox(width: 10),
        Expanded(
          child: Text(
            'This invoice is ${status.label} and cannot be edited. '
            'Change the status to Draft or Open to enable editing.',
            style: const TextStyle(
                fontSize: 12, color: Color(0xFF9A3412)),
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
                style: const TextStyle(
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
      style: const TextStyle(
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
        color: const Color(0xFFF0FDF4),
        borderRadius: BorderRadius.circular(8),
        border: Border.all(color: const Color(0xFFBBF7D0)),
      ),
      child: Row(children: [
        const Icon(Icons.cloud_done_outlined,
            size: 16, color: Color(0xFF16A34A)),
        const SizedBox(width: 8),
        Expanded(
          child: Text(
            'Stored in OCI: $storageKey',
            style: const TextStyle(
                fontSize: 11, color: Color(0xFF166534)),
            maxLines: 1,
            overflow: TextOverflow.ellipsis,
          ),
        ),
      ]),
    );
  }
}
