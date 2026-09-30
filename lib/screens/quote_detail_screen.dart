import 'dart:typed_data';
import 'package:flutter/material.dart';
import 'package:pdf/pdf.dart';
import 'package:printing/printing.dart';
import '../models/models.dart';
import '../services/database.dart';
import '../services/pdf_service.dart';
import '../theme/app_theme.dart';
import '../widgets/common.dart';
import '../services/formatters.dart';
import 'invoice_detail_screen.dart';
import 'invoice_form_screen.dart';
import 'quote_screen.dart';

class QuoteDetailScreen extends StatefulWidget {
  final Document doc;
  const QuoteDetailScreen({super.key, required this.doc});

  @override
  State<QuoteDetailScreen> createState() => _QuoteDetailScreenState();
}

class _QuoteDetailScreenState extends State<QuoteDetailScreen> {
  late Document _doc;
  bool _didChange = false;
  bool _statusBusy = false;
  DocumentTransitions? _transitions;

  @override
  void initState() {
    super.initState();
    _doc = widget.doc;
    _loadTransitions();
  }

  /// Asks the server which statuses this quote may move to next.
  Future<void> _loadTransitions() async {
    if (_doc.id == null) return;
    try {
      final t = await Database.getDocumentTransitions(_doc.id!);
      if (mounted) setState(() => _transitions = t);
    } catch (_) {}
  }

  Future<Uint8List> _buildPdf(PdfPageFormat format) async {
    final org = await Database.getOrganization() ?? Organization();
    return PdfService.quote(org, _doc.toQuote(), reference: _doc.reference, currency: _doc.currency, pageFormat: format);
  }

  Future<void> _openEdit() async {
    final changed = await Navigator.push<bool>(
      context,
      MaterialPageRoute(
        builder: (_) => QuoteFormScreen(doc: _doc),
        fullscreenDialog: true,
      ),
    );
    if (changed == true) {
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
        _doc.status = s;
        _doc.updatedAt = DateTime.now();
        _didChange = true;
      });
      await _loadTransitions();
      if (mounted) showSnack(context, 'Status → ${s.label}');
    } catch (e) {
      if (mounted) showSnack(context, 'Error: $e');
    } finally {
      if (mounted) setState(() => _statusBusy = false);
    }
  }

  Widget _conversionCheckRow(String label, String value, {bool isBold = false, Color? color}) {
    return Padding(
      padding: const EdgeInsets.symmetric(vertical: 3),
      child: Row(
        mainAxisAlignment: MainAxisAlignment.spaceBetween,
        children: [
          Text(label, style: TextStyle(fontSize: 12, color: AppTheme.muted)),
          Text(
            value,
            style: TextStyle(
              fontSize: 12,
              fontWeight: isBold ? FontWeight.bold : FontWeight.w600,
              color: color ?? AppTheme.text,
            ),
          ),
        ],
      ),
    );
  }

  Future<void> _convertToInvoice() async {
    final org = await Database.getOrganization() ?? Organization();
    final defaultRef = '${org.invoiceNumberPrefix}${DateTime.now().year}-${(org.nextInvoiceNumber).toString().padLeft(4, '0')}';
    final invNumController = TextEditingController(text: defaultRef);

    if (!mounted) return;
    final action = await showDialog<String>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: Row(
          children: [
            Container(
              padding: const EdgeInsets.all(8),
              decoration: BoxDecoration(
                color: AppTheme.accent.withValues(alpha: 0.1),
                borderRadius: BorderRadius.circular(8),
              ),
              child: Icon(Icons.receipt_long_outlined, size: 20, color: AppTheme.accent),
            ),
            const SizedBox(width: 12),
            const Expanded(
              child: Text(
                'Convert Quote to Invoice',
                style: TextStyle(fontSize: 16, fontWeight: FontWeight.bold),
              ),
            ),
          ],
        ),
        content: ConstrainedBox(
          constraints: const BoxConstraints(maxWidth: 420),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Text(
                'Review carry-forward details for quote ${_doc.reference}:',
                style: TextStyle(fontSize: 12.5, color: AppTheme.muted),
              ),
              const SizedBox(height: 12),
              Container(
                padding: const EdgeInsets.all(12),
                decoration: BoxDecoration(
                  color: AppTheme.subtle,
                  borderRadius: BorderRadius.circular(8),
                  border: Border.all(color: AppTheme.border),
                ),
                child: Column(
                  children: [
                    _conversionCheckRow('Client', _doc.clientDisplayName),
                    if (_doc.project.isNotEmpty)
                      _conversionCheckRow('Project', _doc.project),
                    _conversionCheckRow(
                      'Items',
                      _doc.isCustomTable
                          ? '${_doc.customTable?.rows.length ?? 0} custom table rows'
                          : '${_doc.items.length} line items',
                    ),
                    _conversionCheckRow(
                      'Gross Amount',
                      Formatters.currency(_doc.total, currency: _doc.currency),
                      isBold: true,
                    ),
                    if (_doc.retentionPercent > 0)
                      _conversionCheckRow(
                        'Retention Held',
                        '${_doc.retentionPercent.toStringAsFixed(0)}% (${Formatters.currency(_doc.retentionAmount, currency: _doc.currency)})',
                        color: const Color(0xFF8B5CF6),
                      ),
                    if (_doc.paymentTerms.isNotEmpty)
                      _conversionCheckRow('Payment Terms', _doc.paymentTerms),
                  ],
                ),
              ),
              const SizedBox(height: 16),
              TextField(
                controller: invNumController,
                decoration: const InputDecoration(
                  labelText: 'Target Invoice Number',
                  border: OutlineInputBorder(),
                  isDense: true,
                ),
              ),
            ],
          ),
        ),
        actions: [
          TextButton(
            onPressed: () => Navigator.pop(ctx),
            child: const Text('Cancel'),
          ),
          OutlinedButton(
            onPressed: () => Navigator.pop(ctx, 'edit'),
            child: const Text('Review & Edit'),
          ),
          FilledButton(
            onPressed: () => Navigator.pop(ctx, 'create'),
            child: const Text('Convert Now'),
          ),
        ],
      ),
    );

    if (action == null || !mounted) return;

    final targetInvoiceNumber = invNumController.text.trim().isNotEmpty
        ? invNumController.text.trim()
        : defaultRef;

    final draftInvoice = Document(
      orgId: _doc.orgId,
      clientId: _doc.clientId,
      projectId: _doc.projectId,
      kind: 'invoice',
      reference: targetInvoiceNumber,
      clientName: _doc.clientName,
      clientEmail: _doc.clientEmail,
      clientAddress: _doc.clientAddress,
      project: _doc.project,
      paymentTerms: _doc.paymentTerms,
      notes: _doc.notes,
      items: List.from(_doc.items),
      taxPercent: _doc.taxPercent,
      retentionPercent: _doc.retentionPercent,
      retentionAmount: _doc.retentionAmount,
      retentionReleaseDate: _doc.retentionReleaseDate,
      retentionStatus: _doc.retentionStatus,
      status: DocumentStatus.draft,
      bankDetails: _doc.bankDetails,
      pdfLayout: _doc.pdfLayout,
      subject: _doc.subject,
      salutation: _doc.salutation,
      showSubtotal: _doc.showSubtotal,
      metaJson: {
        ..._doc.metaJson,
        if (_doc.currency.isNotEmpty) 'currency': _doc.currency,
      },
      isCustomTable: _doc.isCustomTable,
      customTable: _doc.customTable,
      additionalTables: _doc.additionalTables,
      discountValue: _doc.discountValue,
      discountIsPercent: _doc.discountIsPercent,
      shippingCharges: _doc.shippingCharges,
      adjustment: _doc.adjustment,
      roundOff: _doc.roundOff,
    );

    if (action == 'edit') {
      final saved = await Navigator.push<bool>(
        context,
        MaterialPageRoute(
          builder: (_) => InvoiceFormScreen(doc: draftInvoice),
        ),
      );
      if (saved == true) {
        await _changeStatus(DocumentStatus.approved);
        if (mounted) showSnack(context, 'Quote converted to Invoice & approved!');
      }
    } else if (action == 'create') {
      setState(() => _statusBusy = true);
      try {
        final res = await Database.convertQuoteToInvoice(
          quoteId: _doc.id!,
          invoice: draftInvoice,
        );
        final createdInvoice = Document.fromRow(res['invoice'] as Map<String, dynamic>);
        await _changeStatus(DocumentStatus.approved);
        if (!mounted) return;
        showSnack(context, 'Converted to Invoice ${createdInvoice.reference}!');
        Navigator.pushReplacement(
          context,
          MaterialPageRoute(
            builder: (_) => InvoiceDetailScreen(doc: createdInvoice),
          ),
        );
      } catch (e) {
        if (mounted) showSnack(context, 'Conversion failed: $e');
      } finally {
        if (mounted) setState(() => _statusBusy = false);
      }
    }
  }

  Future<void> _createProject() async {
    final ok = await showDialog<bool>(
      context: context,
      builder: (context) => AlertDialog(
        title: const Text('Create Project from Quote'),
        content: const Text(
          'This will initialize a new tracked Project from this quotation details.',
        ),
        actions: [
          TextButton(onPressed: () => Navigator.pop(context, false), child: const Text('Cancel')),
          ElevatedButton(
            onPressed: () => Navigator.pop(context, true),
            child: const Text('Create Project'),
          ),
        ],
      ),
    );

    if (ok == true && _doc.id != null) {
      try {
        final res = await Database.convertQuoteToProject(_doc.id!);
        final projectData = Map<String, dynamic>.from(res['project'] as Map);
        _doc.projectId = (projectData['id'] as num).toInt();
        if (mounted) {
          showSnack(context, 'Project "${projectData['name']}" created!');
          setState(() {});
        }
      } catch (e) {
        if (mounted) showSnack(context, 'Error: $e');
      }
    }
  }

  @override
  Widget build(BuildContext context) {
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
        title: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          mainAxisSize: MainAxisSize.min,
          children: [
            Row(
              children: [
                Text(
                  _doc.reference,
                  style: TextStyle(
                    fontSize: 16,
                    fontWeight: FontWeight.w600,
                    color: AppTheme.text,
                  ),
                ),
                const SizedBox(width: 12),
                StatusBadge(status: _doc.status),
              ],
            ),
            if (_doc.subject.isNotEmpty) ...[
              const SizedBox(height: 2),
              Text(
                _doc.subject,
                style: TextStyle(
                  fontSize: 12,
                  color: AppTheme.muted,
                  fontWeight: FontWeight.w500,
                ),
                overflow: TextOverflow.ellipsis,
              ),
            ],
          ],
        ),
      ),
      body: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          // ── Toolbar ──────────────────────────
          Container(
            padding: const EdgeInsets.symmetric(horizontal: 24, vertical: 10),
            decoration: BoxDecoration(
              color: Colors.white,
              border: Border(bottom: BorderSide(color: AppTheme.border)),
            ),
            child: Wrap(
              // Was a Row with a Spacer pushing the status menu to the far
              // right -- five buttons plus that menu in one unwrapped Row
              // overflowed well before phone width. Wrap reflows instead;
              // the status menu just wraps onto the same line-group as
              // everything else on a narrow screen rather than staying
              // pinned right, which is fine once there's no room to spare.
              spacing: 8,
              runSpacing: 8,
              crossAxisAlignment: WrapCrossAlignment.center,
              children: [
                OutlinedButton.icon(
                  onPressed: _openEdit,
                  icon: const Icon(Icons.edit_outlined, size: 14),
                  label: const Text('Edit', style: TextStyle(fontSize: 12)),
                ),
                OutlinedButton.icon(
                  onPressed: () => showSnack(context, 'Send email feature coming soon!'),
                  icon: const Icon(Icons.mail_outline, size: 14),
                  label: const Text('Send', style: TextStyle(fontSize: 12)),
                ),
                OutlinedButton.icon(
                  onPressed: () => showSnack(context, 'Share link feature coming soon!'),
                  icon: const Icon(Icons.share_outlined, size: 14),
                  label: const Text('Share', style: TextStyle(fontSize: 12)),
                ),
                OutlinedButton.icon(
                  onPressed: () async {
                    final org = await Database.getOrganization() ?? Organization();
                    final bytes = await PdfService.quote(org, _doc.toQuote(), reference: _doc.reference, currency: _doc.currency);
                    await Printing.layoutPdf(onLayout: (format) async => bytes);
                  },
                  icon: const Icon(Icons.print_outlined, size: 14),
                  label: const Text('PDF/Print', style: TextStyle(fontSize: 12)),
                ),
                OutlinedButton.icon(
                  onPressed: _convertToInvoice,
                  icon: const Icon(Icons.receipt_long_outlined, size: 14),
                  label: const Text('Convert to Invoice', style: TextStyle(fontSize: 12)),
                ),
                if (_statusBusy)
                  const SizedBox(
                    width: 16,
                    height: 16,
                    child: CircularProgressIndicator(strokeWidth: 2),
                  )
                else
                  PopupMenuButton<DocumentStatus>(
                    tooltip: 'Change status',
                    enabled: (_transitions?.allowed ?? const <DocumentStatus>[]).isNotEmpty,
                    onSelected: _changeStatus,
                    itemBuilder: (_) => [
                      for (final s in _transitions?.allowed ?? const <DocumentStatus>[])
                        PopupMenuItem(
                          value: s,
                          child: Text('Mark as ${s.label}'),
                        ),
                    ],
                    child: Container(
                      padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 8),
                      decoration: BoxDecoration(
                        color: AppTheme.subtle,
                        borderRadius: BorderRadius.circular(8),
                        border: Border.all(color: AppTheme.border),
                      ),
                      child: Row(
                        mainAxisSize: MainAxisSize.min,
                        children: [
                          Text('Mark status', style: TextStyle(fontSize: 12.5, fontWeight: FontWeight.w600, color: AppTheme.text)),
                          const SizedBox(width: 4),
                          Icon(Icons.keyboard_arrow_down, size: 16, color: AppTheme.text),
                        ],
                      ),
                    ),
                  ),
              ],
            ),
          ),
          
          // ── "What's Next" Banner ──────────────────────────
          if (_doc.status == DocumentStatus.approved)
            Container(
              margin: const EdgeInsets.fromLTRB(24, 16, 24, 0),
              padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 12),
            decoration: BoxDecoration(
              color: Colors.deepPurple.shade50.withValues(alpha: 0.5),
              borderRadius: BorderRadius.circular(8),
              border: Border.all(color: Colors.deepPurple.shade100.withValues(alpha: 0.5)),
            ),
            child: Row(
              children: [
                const Icon(Icons.auto_awesome, color: Colors.deepPurple, size: 18),
                const SizedBox(width: 8),
                Expanded(
                  child: Text(
                    "WHAT'S NEXT? Create an invoice for this quote to confirm the sale and bill your customer.",
                    style: TextStyle(
                      fontSize: 12.5,
                      color: Colors.deepPurple.shade900,
                      fontWeight: FontWeight.w500,
                    ),
                  ),
                ),
                const SizedBox(width: 16),
                ElevatedButton(
                  style: ElevatedButton.styleFrom(
                    backgroundColor: AppTheme.success,
                    foregroundColor: Colors.white,
                    padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 8),
                    textStyle: const TextStyle(fontSize: 11.5, fontWeight: FontWeight.bold),
                  ),
                  onPressed: _convertToInvoice,
                  child: const Text('Convert to Invoice'),
                ),
                const SizedBox(width: 8),
                if (_doc.projectId == null)
                  OutlinedButton(
                    style: OutlinedButton.styleFrom(
                      padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 8),
                      textStyle: const TextStyle(fontSize: 11.5),
                    ),
                    onPressed: _createProject,
                    child: const Text('Create Project'),
                  )
                else
                  Container(
                    padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 6),
                    decoration: BoxDecoration(
                      color: AppTheme.successSoft,
                      borderRadius: BorderRadius.circular(6),
                      border: Border.all(color: AppTheme.success.withValues(alpha: 0.3)),
                    ),
                    child: Text(
                      'Project Linked',
                      style: TextStyle(color: AppTheme.success, fontSize: 11, fontWeight: FontWeight.bold),
                    ),
                  ),
              ],
            ),
          ),
          
          // ── Centered PDF document preview ──────────────────────────
          Expanded(
            child: Align(
              alignment: Alignment.topCenter,
              child: Container(
                width: double.infinity,
                height: double.infinity,
                constraints: const BoxConstraints(maxWidth: 1100),
                margin: const EdgeInsets.fromLTRB(24, 16, 24, 24),
                clipBehavior: Clip.antiAlias,
                decoration: BoxDecoration(
                  borderRadius: BorderRadius.circular(12),
                ),
                child: PdfPreview(
                  // Includes updatedAt (bumped server-side on every save) so
                  // editing a document's content actually invalidates the
                  // cached preview, not just changes to id/status/layout.
                  key: ValueKey('${_doc.id}-${_doc.status.dbValue}-${_doc.pdfLayout}-${_doc.updatedAt.millisecondsSinceEpoch}'),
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
                  canDebug: false,
                  initialPageFormat: (_doc.customTable?.orientation == 'landscape') ? PdfPageFormat.a4.landscape : PdfPageFormat.a4,
                  maxPageWidth: 1050,
                ),
              ),
            ),
          ),
        ],
      ),
    );
  }
}
