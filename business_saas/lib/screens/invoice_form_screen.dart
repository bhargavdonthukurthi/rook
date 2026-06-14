import 'package:flutter/material.dart';
import '../main.dart' show auth;
import '../models/models.dart';
import '../services/database.dart';
import '../services/oci_storage.dart';
import '../services/pdf_saver.dart';
import '../services/pdf_service.dart';
import '../services/session.dart';
import '../theme/app_theme.dart';
import '../widgets/common.dart';
import 'invoice_list_screen.dart' show StatusBadge;

class InvoiceFormScreen extends StatefulWidget {
  final Document? doc; // null = new invoice
  const InvoiceFormScreen({super.key, this.doc});

  @override
  State<InvoiceFormScreen> createState() => _InvoiceFormScreenState();
}

class _InvoiceFormScreenState extends State<InvoiceFormScreen> {
  late final Invoice _inv;
  late final TextEditingController _number;
  late final TextEditingController _clientName;
  late final TextEditingController _clientEmail;
  late final TextEditingController _clientAddr;
  late final TextEditingController _notes;
  late final TextEditingController _tax;
  late DocumentStatus _status;

  int? _existingId;
  String? _storageKey;
  bool _busy = false;
  bool _didSave = false;

  @override
  void initState() {
    super.initState();
    final doc = widget.doc;
    if (doc != null) {
      _inv = doc.toInvoice();
      _existingId = doc.id;
      _storageKey = doc.storageKey;
      _status = doc.status;
    } else {
      _inv = Invoice(invoiceNumber: '');
      _status = DocumentStatus.draft;
      _autoNumber();
    }
    _number = TextEditingController(text: _inv.invoiceNumber);
    _clientName = TextEditingController(text: _inv.clientName);
    _clientEmail = TextEditingController(text: _inv.clientEmail);
    _clientAddr = TextEditingController(text: _inv.clientAddress);
    _notes = TextEditingController(text: _inv.notes);
    _tax = TextEditingController(
        text: _inv.taxPercent == 0 ? '0' : _inv.taxPercent.toString());
  }

  Future<void> _autoNumber() async {
    try {
      final docs = await Database.listDocuments('invoice');
      final n = docs.length + 1;
      final num =
          'INV-${DateTime.now().year}-${n.toString().padLeft(4, '0')}';
      if (!mounted) return;
      setState(() {
        _inv.invoiceNumber = num;
        _number.text = num;
      });
    } catch (_) {}
  }

  @override
  void dispose() {
    for (final c in [
      _number,
      _clientName,
      _clientEmail,
      _clientAddr,
      _notes,
      _tax
    ]) {
      c.dispose();
    }
    super.dispose();
  }

  Document _buildDoc() => Document(
        id: _existingId,
        orgId: Session.requireOrgId(),
        kind: 'invoice',
        reference: _number.text.trim(),
        clientName: _clientName.text.trim(),
        clientEmail: _clientEmail.text.trim(),
        clientAddress: _clientAddr.text.trim(),
        status: _status,
        issueDate: _inv.issueDate,
        dueDate: _inv.dueDate,
        notes: _notes.text.trim(),
        taxPercent: _inv.taxPercent,
        items: List.from(_inv.items),
        storageKey: _storageKey,
      );

  Future<void> _save() async {
    if (_number.text.trim().isEmpty) {
      showSnack(context, 'Invoice number is required');
      return;
    }
    setState(() => _busy = true);
    try {
      final doc = _buildDoc();
      if (_existingId == null) {
        final saved = await Database.createDocument(doc);
        _existingId = saved.id;
      } else {
        await Database.updateDocument(doc);
      }
      _didSave = true;
      if (mounted) showSnack(context, 'Invoice saved');
    } catch (e) {
      if (mounted) showSnack(context, 'Error: $e');
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  Future<void> _generatePdf() async {
    if (_number.text.trim().isEmpty) {
      showSnack(context, 'Invoice number is required');
      return;
    }
    setState(() => _busy = true);
    try {
      // 1. Save first so we always have a DB record
      final doc = _buildDoc();
      if (_existingId == null) {
        final saved = await Database.createDocument(doc);
        _existingId = saved.id;
        doc.id = saved.id;
      }

      // 2. Generate PDF bytes
      final org = await Database.getOrganization() ?? Organization();
      final bytes = await PdfService.invoice(org, _inv);

      // 3. Upload to OCI
      final key = OciStorage.keyFor(
        orgId: Session.requireOrgId(),
        kind: 'invoice',
        reference: _number.text.trim(),
      );
      await OciStorage.upload(key: key, bytes: bytes);
      _storageKey = key;

      // 4. Update storage_key in DB
      doc.storageKey = key;
      doc.id = _existingId;
      await Database.updateDocument(doc);

      // 5. Open locally
      final path =
          await PdfSaver.saveAndOpen(bytes, '${_inv.invoiceNumber}.pdf');
      _didSave = true;
      if (mounted) showSnack(context, 'Saved & uploaded — $path');
    } catch (e) {
      if (mounted) showSnack(context, 'Error: $e');
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  Future<void> _changeStatus(DocumentStatus s) async {
    if (_existingId == null) {
      showSnack(context, 'Save the invoice first before changing status');
      return;
    }
    setState(() => _busy = true);
    try {
      await Database.updateDocumentStatus(_existingId!, s);
      setState(() => _status = s);
      _didSave = true;
      if (mounted) showSnack(context, 'Status updated to ${s.label}');
    } catch (e) {
      if (mounted) showSnack(context, 'Error: $e');
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final isEdit = _existingId != null;
    return Scaffold(
      backgroundColor: AppTheme.bg,
      appBar: AppBar(
        backgroundColor: Colors.white,
        elevation: 0,
        titleSpacing: 0,
        leading: IconButton(
          icon: const Icon(Icons.arrow_back, size: 20),
          onPressed: () => Navigator.pop(context, _didSave),
        ),
        title: Text(
          isEdit ? 'Edit Invoice' : 'New Invoice',
          style: const TextStyle(
              fontSize: 16,
              fontWeight: FontWeight.w600,
              color: AppTheme.text),
        ),
        bottom: const PreferredSize(
          preferredSize: Size.fromHeight(1),
          child: Divider(height: 1),
        ),
        actions: [
          if (isEdit && auth.isAdmin)
            _StatusDropdown(
              value: _status,
              onChanged: _busy ? null : _changeStatus,
            ),
          const SizedBox(width: 8),
          OutlinedButton(
            onPressed: _busy ? null : _save,
            child: const Text('Save'),
          ),
          const SizedBox(width: 8),
          ElevatedButton.icon(
            onPressed: _busy ? null : _generatePdf,
            icon: _busy
                ? const SizedBox(
                    width: 14,
                    height: 14,
                    child:
                        CircularProgressIndicator(strokeWidth: 2, color: Colors.white))
                : const Icon(Icons.picture_as_pdf_outlined, size: 16),
            label: const Text('Generate PDF'),
          ),
          const SizedBox(width: 16),
        ],
      ),
      body: SingleChildScrollView(
        padding: const EdgeInsets.all(24),
        child: Row(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Expanded(
              flex: 3,
              child: Column(
                children: [
                  SectionCard(
                    title: 'Invoice details',
                    child: Column(children: [
                      TField(
                        label: 'Invoice number',
                        controller: _number,
                        onChanged: (v) => _inv.invoiceNumber = v,
                      ),
                      const SizedBox(height: 12),
                      Row(children: [
                        Expanded(
                          child: DateField(
                            label: 'Issue date',
                            value: _inv.issueDate,
                            onChanged: (d) =>
                                setState(() => _inv.issueDate = d),
                          ),
                        ),
                        const SizedBox(width: 12),
                        Expanded(
                          child: DateField(
                            label: 'Due date',
                            // Invoice.dueDate defaults to issueDate+15d in constructor
                            value: _inv.dueDate,
                            onChanged: (d) =>
                                setState(() => _inv.dueDate = d),
                          ),
                        ),
                      ]),
                    ]),
                  ),
                  const SizedBox(height: 16),
                  SectionCard(
                    title: 'Bill to',
                    child: Column(children: [
                      TField(
                        label: 'Client name',
                        controller: _clientName,
                        onChanged: (v) => _inv.clientName = v,
                      ),
                      const SizedBox(height: 12),
                      TField(
                        label: 'Email',
                        controller: _clientEmail,
                        keyboard: TextInputType.emailAddress,
                        onChanged: (v) => _inv.clientEmail = v,
                      ),
                      const SizedBox(height: 12),
                      TField(
                        label: 'Address',
                        controller: _clientAddr,
                        lines: 2,
                        onChanged: (v) => _inv.clientAddress = v,
                      ),
                    ]),
                  ),
                  const SizedBox(height: 16),
                  SectionCard(
                    title: 'Line items',
                    child: Column(children: [
                      for (int i = 0; i < _inv.items.length; i++)
                        LineItemRow(
                          key: ValueKey(_inv.items[i]),
                          item: _inv.items[i],
                          onChanged: () => setState(() {}),
                          onRemove: _inv.items.length > 1
                              ? () =>
                                  setState(() => _inv.items.removeAt(i))
                              : null,
                        ),
                      Align(
                        alignment: Alignment.centerLeft,
                        child: TextButton.icon(
                          onPressed: () =>
                              setState(() => _inv.items.add(LineItem())),
                          icon: const Icon(Icons.add, size: 18),
                          label: const Text('Add item'),
                        ),
                      ),
                    ]),
                  ),
                  const SizedBox(height: 16),
                  SectionCard(
                    title: 'Notes & tax',
                    child: Column(children: [
                      TField(
                        label: 'Payment terms / notes',
                        controller: _notes,
                        lines: 3,
                        onChanged: (v) => _inv.notes = v,
                      ),
                      const SizedBox(height: 12),
                      TField(
                        label: 'Tax %',
                        controller: _tax,
                        keyboard: TextInputType.number,
                        onChanged: (v) {
                          _inv.taxPercent = double.tryParse(v) ?? 0;
                          setState(() {});
                        },
                      ),
                    ]),
                  ),
                  if (_storageKey != null) ...[
                    const SizedBox(height: 16),
                    _StorageInfo(storageKey: _storageKey!),
                  ],
                ],
              ),
            ),
            const SizedBox(width: 20),
            Expanded(
              flex: 2,
              child: TotalsPanel(
                subtotal: _inv.subtotal,
                tax: _inv.tax,
                total: _inv.total,
                taxPercent: _inv.taxPercent,
                busy: _busy,
                onGenerate: _generatePdf,
              ),
            ),
          ],
        ),
      ),
    );
  }
}

class _StatusDropdown extends StatelessWidget {
  final DocumentStatus value;
  final ValueChanged<DocumentStatus>? onChanged;
  const _StatusDropdown({required this.value, this.onChanged});

  @override
  Widget build(BuildContext context) {
    return DropdownButtonHideUnderline(
      child: DropdownButton<DocumentStatus>(
        value: value,
        isDense: true,
        items: DocumentStatus.values
            .map((s) => DropdownMenuItem(
                  value: s,
                  child: StatusBadge(status: s),
                ))
            .toList(),
        onChanged: onChanged == null ? null : (s) => onChanged!(s!),
      ),
    );
  }
}

class _StorageInfo extends StatelessWidget {
  final String storageKey;
  const _StorageInfo({required this.storageKey});

  @override
  Widget build(BuildContext context) {
    return SectionCard(
      child: Row(children: [
        const Icon(Icons.cloud_done_outlined,
            size: 18, color: Color(0xFF16A34A)),
        const SizedBox(width: 10),
        Expanded(
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              const Text('Stored in Oracle Object Storage',
                  style: TextStyle(
                      fontSize: 13,
                      fontWeight: FontWeight.w600,
                      color: Color(0xFF16A34A))),
              const SizedBox(height: 2),
              Text(storageKey,
                  style: const TextStyle(
                      fontSize: 11, color: AppTheme.muted),
                  maxLines: 1,
                  overflow: TextOverflow.ellipsis),
            ],
          ),
        ),
      ]),
    );
  }
}
