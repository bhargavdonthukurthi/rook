import 'package:flutter/material.dart';
import 'package:intl/intl.dart';
import 'package:printing/printing.dart';
import '../main.dart' show auth;
import '../models/models.dart';
import '../services/database.dart';
import '../services/pdf_saver.dart';
import '../services/pdf_service.dart';
import '../services/session.dart';
import '../theme/app_theme.dart';
import '../widgets/common.dart';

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
  late final TextEditingController _project;
  late final TextEditingController _paymentTerms;
  late DocumentStatus _status;

  int? _existingId;
  String? _storageKey;
  bool _busy = false;
  bool _didSave = false;

  List<Client> _clients = [];
  Client? _selectedClient;
  List<Project> _projects = [];
  Organization? _org;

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
    final defaultPaymentTerms = "90% Payment due within 7 days from invoice date.\n10% Retention upon final inspection & handover.";
    final defaultBankDetails = "Account Name: NIKITH NOVA TECHNICAL SERVICES LLC\nAccount No: 144622145200011\nIBAN: AE62 0030 0144 6221 4920 001\nBank Name: Abu Dhabi Commercial Bank (ADCB)\nSWIFT CODE: ADCBAEAA";

    _number = TextEditingController(text: _inv.invoiceNumber);
    _clientName = TextEditingController(text: _inv.clientName);
    _clientEmail = TextEditingController(text: _inv.clientEmail);
    _clientAddr = TextEditingController(text: _inv.clientAddress);
    _notes = TextEditingController(text: _inv.notes);
    _tax = TextEditingController(
        text: _inv.taxPercent == 0 ? '0' : _inv.taxPercent.toString());
    _project = TextEditingController(text: _inv.project);
    _paymentTerms = TextEditingController(
      text: _inv.paymentTerms.isEmpty && widget.doc == null ? defaultPaymentTerms : _inv.paymentTerms,
    );

    if (widget.doc == null) {
      _inv.paymentTerms = defaultPaymentTerms;
      _inv.bankDetails = defaultBankDetails;
    }
    _loadClients();
    _loadProjects();
    _loadOrg();
  }

  Future<void> _loadOrg() async {
    try {
      final org = await Database.getOrganization();
      if (org != null) {
        setState(() {
          _org = org;
          final defaultBankDetails = "Account Name: NIKITH NOVA TECHNICAL SERVICES LLC\nAccount No: 144622145200011\nIBAN: AE62 0030 0144 6221 4920 001\nBank Name: Abu Dhabi Commercial Bank (ADCB)\nSWIFT CODE: ADCBAEAA";
          if (_inv.bankDetails == defaultBankDetails || _inv.bankDetails.isEmpty) {
            _inv.bankDetails = org.bankDetails;
          }
        });
      }
    } catch (_) {}
  }

  Future<void> _loadProjects() async {
    try {
      final list = await Database.listProjects();
      if (!mounted) return;
      setState(() {
        _projects = list;
      });
    } catch (_) {}
  }

  Future<void> _loadClients() async {
    try {
      final list = await Database.listClients();
      if (!mounted) return;
      setState(() {
        _clients = list;
        if (widget.doc?.clientId != null) {
          final match = _clients.where((c) => c.id == widget.doc!.clientId);
          if (match.isNotEmpty) {
            _selectedClient = match.first;
          }
        }
      });
    } catch (_) {}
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
    _number.dispose();
    _clientName.dispose();
    _clientEmail.dispose();
    _clientAddr.dispose();
    _notes.dispose();
    _tax.dispose();
    _project.dispose();
    _paymentTerms.dispose();
    super.dispose();
  }

  Document _buildDoc() => Document(
        id: _existingId,
        orgId: Session.requireOrgId(),
        clientId: _selectedClient?.id,
        projectId: _inv.projectId,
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
        project: _project.text.trim(),
        paymentTerms: _paymentTerms.text.trim(),
        bankDetails: _inv.bankDetails,
        pdfLayout: _inv.pdfLayout,
        retentionPercent: _inv.retentionPercent,
        retentionAmount: _inv.total * (_inv.retentionPercent / 100),
        retentionReleaseDate: _inv.retentionReleaseDate,
        retentionStatus: _inv.retentionStatus,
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

      // 3. Store the rendered PDF through the authenticated backend.
      final uploaded = await Database.uploadDocumentPdf(
        _existingId!, bytes, '${_inv.invoiceNumber}.pdf',
      );
      _storageKey = uploaded.storageKey;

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

  Future<void> _previewPdf() async {
    setState(() => _busy = true);
    try {
      final org = await Database.getOrganization() ?? Organization();
      final bytes = await PdfService.invoice(org, _inv);
      if (!mounted) return;
      showDialog(
        context: context,
        builder: (context) => AlertDialog(
          title: Row(
            mainAxisAlignment: MainAxisAlignment.spaceBetween,
            children: [
              const Text('PDF Preview'),
              IconButton(
                icon: const Icon(Icons.close),
                onPressed: () => Navigator.pop(context),
              ),
            ],
          ),
          contentPadding: const EdgeInsets.all(8),
          content: SizedBox(
            width: 900,
            height: 700,
            child: PdfPreview(
              build: (format) async => bytes,
              allowPrinting: true,
              allowSharing: true,
              canChangePageFormat: false,
              canChangeOrientation: false,
              pdfFileName: '${_inv.invoiceNumber}.pdf',
            ),
          ),
        ),
      );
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
          style: TextStyle(
              fontSize: 16,
              fontWeight: FontWeight.w600,
              color: AppTheme.text),
        ),
        bottom: const PreferredSize(
          preferredSize: Size.fromHeight(1),
          child: Divider(height: 1),
        ),
        actions: [
          Padding(
            padding: const EdgeInsets.symmetric(horizontal: 12),
            child: Column(
              mainAxisAlignment: MainAxisAlignment.center,
              crossAxisAlignment: CrossAxisAlignment.end,
              children: [
                Text(
                  'Total: ${_org?.currency ?? '₹'}${_inv.total.toStringAsFixed(2)}',
                  style: TextStyle(
                    fontWeight: FontWeight.bold,
                    color: AppTheme.text,
                    fontSize: 13,
                  ),
                ),
                if (_inv.retentionPercent > 0)
                  Text(
                    'Net Due: ${_org?.currency ?? '₹'}${(_inv.total - _inv.retentionAmount).toStringAsFixed(2)}',
                    style: const TextStyle(
                      color: Colors.green,
                      fontSize: 10,
                      fontWeight: FontWeight.w600,
                    ),
                  ),
              ],
            ),
          ),
          const SizedBox(width: 8),
          if (isEdit && auth.isAdmin)
            _StatusDropdown(
              value: _status,
              onChanged: _busy ? null : _changeStatus,
            ),
          const SizedBox(width: 8),
          OutlinedButton.icon(
            onPressed: _busy ? null : _previewPdf,
            icon: const Icon(Icons.remove_red_eye_outlined, size: 14),
            label: const Text('Preview'),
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
                      DropdownButtonFormField<int?>(
                        initialValue: _inv.projectId,
                        decoration: const InputDecoration(
                          labelText: 'Link to Project Profile (optional)',
                          isDense: true,
                        ),
                        items: [
                          const DropdownMenuItem<int?>(
                            value: null,
                            child: Text('Not linked to any project profile'),
                          ),
                          ..._projects.map((p) => DropdownMenuItem<int?>(
                                value: p.id,
                                child: Text(p.name),
                              )),
                          if (_inv.projectId != null && !_projects.any((p) => p.id == _inv.projectId))
                            DropdownMenuItem<int?>(
                              value: _inv.projectId,
                              child: Text(_inv.project.isNotEmpty ? _inv.project : 'Project Profile (Loading...)'),
                            ),
                        ],
                        onChanged: (pId) {
                          setState(() {
                            _inv.projectId = pId;
                            if (pId != null) {
                              final match = _projects.where((proj) => proj.id == pId);
                              if (match.isNotEmpty) {
                                _project.text = match.first.name;
                                _inv.project = match.first.name;
                              }
                            }
                          });
                        },
                      ),
                      const SizedBox(height: 12),
                      TField(
                        label: 'Project Name',
                        controller: _project,
                        onChanged: (v) => _inv.project = v,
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
                      DropdownButtonFormField<Client?>(
                        initialValue: _selectedClient,
                        decoration: const InputDecoration(
                          labelText: 'Select client profile (optional)',
                          isDense: true,
                        ),
                        items: [
                          const DropdownMenuItem<Client?>(
                            value: null,
                            child: Text('Custom client / Enter details manually'),
                          ),
                          ..._clients.map((c) => DropdownMenuItem<Client?>(
                                value: c,
                                child: Text('${c.name} (${c.contactName})'),
                              )),
                          if (_selectedClient != null && !_clients.any((c) => c.id == _selectedClient!.id))
                            DropdownMenuItem<Client?>(
                              value: _selectedClient,
                              child: Text('${_selectedClient!.name} (Loading...)'),
                            ),
                        ],
                        onChanged: (c) {
                          setState(() {
                            _selectedClient = c;
                            if (c != null) {
                              _clientName.text = c.name;
                              _clientEmail.text = c.email;
                              _clientAddr.text = c.address;
                              _inv.clientName = c.name;
                              _inv.clientEmail = c.email;
                              _inv.clientAddress = c.address;
                            }
                          });
                        },
                      ),
                      const SizedBox(height: 16),
                      TField(
                        label: 'Client name',
                        controller: _clientName,
                        onChanged: (v) {
                          _inv.clientName = v;
                          if (_selectedClient != null && _selectedClient!.name != v) {
                            setState(() => _selectedClient = null);
                          }
                        },
                      ),
                      const SizedBox(height: 12),
                      TField(
                        label: 'Email',
                        controller: _clientEmail,
                        keyboard: TextInputType.emailAddress,
                        onChanged: (v) {
                          _inv.clientEmail = v;
                          if (_selectedClient != null && _selectedClient!.email != v) {
                            setState(() => _selectedClient = null);
                          }
                        },
                      ),
                      const SizedBox(height: 12),
                      TField(
                        label: 'Address',
                        controller: _clientAddr,
                        lines: 2,
                        onChanged: (v) {
                          _inv.clientAddress = v;
                          if (_selectedClient != null && _selectedClient!.address != v) {
                            setState(() => _selectedClient = null);
                          }
                        },
                      ),
                    ]),
                  ),
                  const SizedBox(height: 16),
                  SectionCard(
                    title: 'Line items',
                    child: Column(children: [
                      Row(
                        mainAxisAlignment: MainAxisAlignment.end,
                        children: [
                          SegmentedButton<bool>(
                            segments: const [
                              ButtonSegment(value: false, label: Text('Standard Items')),
                              ButtonSegment(value: true, label: Text('Custom Table')),
                            ],
                            selected: {_inv.isCustomTable},
                            onSelectionChanged: (val) {
                              setState(() {
                                _inv.isCustomTable = val.first;
                                if (_inv.isCustomTable) {
                                  _inv.customTable ??= CustomTable.defaultTable();
                                }
                              });
                            },
                          ),
                        ],
                      ),
                      const SizedBox(height: 16),
                      if (_inv.isCustomTable)
                        CustomTableEditor(
                          table: _inv.customTable ??= CustomTable.defaultTable(),
                          onChanged: () => setState(() {}),
                        )
                      else ...[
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
                      ],
                    ]),
                  ),
                  const SizedBox(height: 16),
                  SectionCard(
                    title: 'Notes, terms & tax',
                    child: Column(children: [
                      TField(
                        label: 'Payment terms',
                        controller: _paymentTerms,
                        lines: 3,
                        onChanged: (v) => _inv.paymentTerms = v,
                      ),

                      const SizedBox(height: 12),
                      TField(
                        label: 'General notes',
                        controller: _notes,
                        lines: 2,
                        onChanged: (v) => _inv.notes = v,
                      ),
                      const SizedBox(height: 16),
                      // Retention Configuration Panel
                      DropdownButtonFormField<double>(
                        initialValue: _inv.retentionPercent,
                        decoration: const InputDecoration(
                          labelText: 'Retention Deduct %',
                          border: OutlineInputBorder(),
                          contentPadding: EdgeInsets.symmetric(horizontal: 12, vertical: 8),
                        ),
                        items: () {
                          final List<double> opts = [0.0, 5.0, 10.0, 15.0];
                          if (!opts.contains(_inv.retentionPercent)) {
                            opts.add(_inv.retentionPercent);
                          }
                          opts.sort();
                          return opts.map((val) => DropdownMenuItem(
                            value: val,
                            child: Text(val == 0.0 ? 'No Retention (0%)' : '${val.toStringAsFixed(2)}% Retention'),
                          )).toList();
                        }(),
                        onChanged: (val) {
                          if (val != null) {
                            setState(() {
                              _inv.retentionPercent = val;
                              _inv.retentionAmount = _inv.total * (val / 100);
                              _inv.balanceDue = _inv.total - _inv.retentionAmount;
                              if (val > 0 && _inv.retentionReleaseDate == null) {
                                _inv.retentionReleaseDate = _inv.issueDate.add(const Duration(days: 365));
                              }
                            });
                          }
                        },
                      ),
                      if (_inv.retentionPercent > 0) ...[
                        const SizedBox(height: 12),
                        InkWell(
                          onTap: () async {
                            final d = await showDatePicker(
                              context: context,
                              initialDate: _inv.retentionReleaseDate ?? DateTime.now().add(const Duration(days: 365)),
                              firstDate: DateTime.now().subtract(const Duration(days: 365)),
                              lastDate: DateTime.now().add(const Duration(days: 1825)),
                            );
                            if (d != null) {
                              setState(() {
                                _inv.retentionReleaseDate = d;
                              });
                            }
                          },
                          child: InputDecorator(
                            decoration: const InputDecoration(
                              labelText: 'Retention Release Date',
                              border: OutlineInputBorder(),
                              contentPadding: EdgeInsets.symmetric(horizontal: 12, vertical: 8),
                            ),
                            child: Text(
                              _inv.retentionReleaseDate == null
                                  ? 'Pick Date'
                                  : DateFormat('yyyy-MM-dd').format(_inv.retentionReleaseDate!),
                            ),
                          ),
                        ),
                      ],
                    ]),
                  ),
                  if (_storageKey != null) ...[
                    const SizedBox(height: 16),
                    _StorageInfo(storageKey: _storageKey!),
                  ],
                ],
              ),
            ),
          );
        }
}

const _invoiceStatuses = [
  DocumentStatus.draft,
  DocumentStatus.pendingApproval,
  DocumentStatus.approved,
  DocumentStatus.overdue,
  DocumentStatus.partiallyPaid,
  DocumentStatus.paid,
  DocumentStatus.paidRetention,
];

class _StatusDropdown extends StatelessWidget {
  final DocumentStatus value;
  final ValueChanged<DocumentStatus>? onChanged;
  const _StatusDropdown({required this.value, this.onChanged});

  Color get _bg => switch (value) {
        DocumentStatus.draft => const Color(0xFFF3F4F6),
        DocumentStatus.open => const Color(0xFFEFF6FF),
        DocumentStatus.pendingApproval => const Color(0xFFFFF7ED),
        DocumentStatus.overdue => const Color(0xFFFEF2F2),
        DocumentStatus.partiallyPaid => const Color(0xFFFFF7ED),
        DocumentStatus.approved => const Color(0xFFECFDF5),
        DocumentStatus.paid => const Color(0xFFECFDF5),
        DocumentStatus.paidRetention => const Color(0xFFF5F3FF),
      };

  Color get _fg => switch (value) {
        DocumentStatus.draft => const Color(0xFF6B7280),
        DocumentStatus.open => const Color(0xFF1D4ED8),
        DocumentStatus.pendingApproval => const Color(0xFFEA580C),
        DocumentStatus.overdue => const Color(0xFFDC2626),
        DocumentStatus.partiallyPaid => const Color(0xFFEA580C),
        DocumentStatus.approved => const Color(0xFF16A34A),
        DocumentStatus.paid => const Color(0xFF16A34A),
        DocumentStatus.paidRetention => const Color(0xFF7C3AED),
      };

  @override
  Widget build(BuildContext context) {
    return Container(
      margin: const EdgeInsets.symmetric(vertical: 8),
      padding: const EdgeInsets.symmetric(horizontal: 10),
      decoration: BoxDecoration(
        color: _bg,
        borderRadius: BorderRadius.circular(20),
        border: Border.all(color: _fg.withValues(alpha: 0.3)),
      ),
      child: DropdownButtonHideUnderline(
        child: DropdownButton<DocumentStatus>(
          value: value,
          isDense: true,
          icon: Icon(Icons.arrow_drop_down, color: _fg, size: 18),
          dropdownColor: Colors.white,
          borderRadius: BorderRadius.circular(8),
          selectedItemBuilder: (context) {
            return _invoiceStatuses.map((s) {
              return Center(
                child: Text(
                  s.label.toUpperCase(),
                  style: TextStyle(
                    fontSize: 10.5,
                    fontWeight: FontWeight.bold,
                    color: _fg,
                  ),
                ),
              );
            }).toList();
          },
          items: _invoiceStatuses
              .map((s) => DropdownMenuItem(
                    value: s,
                    child: Padding(
                      padding: const EdgeInsets.symmetric(vertical: 4),
                      child: Text(
                        s.label.toUpperCase(),
                        style: const TextStyle(fontSize: 11.5, fontWeight: FontWeight.w600),
                      ),
                    ),
                  ))
              .toList(),
          onChanged: onChanged == null ? null : (s) => onChanged!(s!),
        ),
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
                  style: TextStyle(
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
