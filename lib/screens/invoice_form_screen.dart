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
import '../theme/tokens.dart';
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
  late final TextEditingController _discount;
  late final TextEditingController _shipping;
  late final TextEditingController _adjustment;
  late final TextEditingController _roundOff;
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

    _number = TextEditingController(text: _inv.invoiceNumber);
    _clientName = TextEditingController(text: _inv.clientName);
    _clientEmail = TextEditingController(text: _inv.clientEmail);
    _clientAddr = TextEditingController(text: _inv.clientAddress);
    _notes = TextEditingController(text: _inv.notes);
    _tax = TextEditingController(
        text: _inv.taxPercent == 0 ? '0' : _inv.taxPercent.toString());
    _discount = TextEditingController(
        text: _inv.discountValue == 0 ? '0' : _inv.discountValue.toString());
    _shipping = TextEditingController(
        text: _inv.shippingCharges == 0 ? '0' : _inv.shippingCharges.toString());
    _adjustment = TextEditingController(
        text: _inv.adjustment == 0 ? '0' : _inv.adjustment.toString());
    _roundOff = TextEditingController(
        text: _inv.roundOff == 0 ? '0' : _inv.roundOff.toString());
    _project = TextEditingController(text: _inv.project);
    _paymentTerms = TextEditingController(
      text: _inv.paymentTerms.isEmpty && widget.doc == null ? defaultPaymentTerms : _inv.paymentTerms,
    );

    if (widget.doc == null) {
      _inv.paymentTerms = defaultPaymentTerms;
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
          if (widget.doc == null && _inv.bankDetails.isEmpty) {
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
    _discount.dispose();
    _shipping.dispose();
    _adjustment.dispose();
    _roundOff.dispose();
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
        items: _inv.items.where((it) => it.description.trim().isNotEmpty || it.unitPrice > 0).toList(),
        storageKey: _storageKey,
        project: _project.text.trim(),
        paymentTerms: _paymentTerms.text.trim(),
        bankDetails: _inv.bankDetails,
        pdfLayout: _inv.pdfLayout,
        subject: widget.doc?.subject ?? (widget.doc?.metaJson['subject'] as String? ?? ''),
        salutation: widget.doc?.salutation ?? (widget.doc?.metaJson['salutation'] as String? ?? ''),
        showSubtotal: widget.doc?.showSubtotal ?? true,
        metaJson: {
          ...?widget.doc?.metaJson,
          if (_selectedClient != null) 'client_display_name': _selectedClient!.displayName,
          'table_label': _inv.tableLabel,
        },
        isCustomTable: _inv.isCustomTable,
        customTable: _inv.customTable,
        additionalTables: _inv.additionalTables,
        retentionPercent: _inv.retentionPercent,
        retentionAmount: _inv.total * (_inv.retentionPercent / 100),
        retentionReleaseDate: _inv.retentionReleaseDate,
        retentionStatus: _inv.retentionStatus,
        discountValue: _inv.discountValue,
        discountIsPercent: _inv.discountIsPercent,
        shippingCharges: _inv.shippingCharges,
        adjustment: _inv.adjustment,
        roundOff: _inv.roundOff,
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
        if (widget.doc != null) widget.doc!.id = saved.id;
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
      final bytes = await PdfService.invoice(
        org,
        _inv,
        subject: widget.doc?.subject ?? (widget.doc?.metaJson['subject'] as String? ?? ''),
        showSubtotal: widget.doc?.showSubtotal ?? true,
      );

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

  /// [_invoiceStatuses] plus the current status if it's payment-driven --
  /// `DropdownButton` (which `StatusDropdown` wraps) asserts that its
  /// `value` is one of its `items`, so an already-paid invoice being edited
  /// (this dropdown shows for any admin editing, not just editable statuses)
  /// would crash on build if the current status weren't included here too.
  List<DocumentStatus> get _statusDropdownOptions => _isPaymentDrivenStatus(_status)
      ? [..._invoiceStatuses, _status]
      : _invoiceStatuses;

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
      final bytes = await PdfService.invoice(
        org,
        _inv,
        subject: widget.doc?.subject ?? (widget.doc?.metaJson['subject'] as String? ?? ''),
        showSubtotal: widget.doc?.showSubtotal ?? true,
      );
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
          content: Builder(
            builder: (ctx) {
              final size = MediaQuery.of(ctx).size;
              final dialogWidth = (size.width * 0.9).clamp(320.0, 900.0);
              final dialogHeight = (size.height * 0.85).clamp(400.0, 750.0);
              return SizedBox(
                width: dialogWidth,
                height: dialogHeight,
                child: PdfPreview(
                  build: (format) async => bytes,
                  allowPrinting: true,
                  allowSharing: true,
                  canChangePageFormat: false,
                  canChangeOrientation: false,
                  pdfFileName: '${_inv.invoiceNumber.isEmpty ? "invoice" : _inv.invoiceNumber}.pdf',
                  onError: (context, error) => Center(
                    child: Padding(
                      padding: const EdgeInsets.all(16.0),
                      child: SelectableText(
                        'Preview error: $error',
                        style: TextStyle(color: AppTheme.danger),
                      ),
                    ),
                  ),
                ),
              );
            },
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
    final isWide = MediaQuery.of(context).size.width >= AppMobile.mediumMax;
    final totalText = Column(
      mainAxisAlignment: MainAxisAlignment.center,
      crossAxisAlignment: isWide ? CrossAxisAlignment.end : CrossAxisAlignment.start,
      mainAxisSize: MainAxisSize.min,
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
    );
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
        // Below phone width, Total/Status/Preview/Save/Generate-PDF all in
        // one AppBar Row overflowed -- they move into a DocumentActionBar
        // (+ the status dropdown into the scrolling body) instead.
        actions: !isWide
            ? null
            : [
          Padding(
            padding: const EdgeInsets.symmetric(horizontal: 12),
            child: totalText,
          ),
          const SizedBox(width: 8),
          if (isEdit && auth.isAdmin)
            StatusDropdown(
              value: _status,
              statuses: _statusDropdownOptions,
              onChanged: (_busy || _isPaymentDrivenStatus(_status)) ? null : _changeStatus,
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
      bottomNavigationBar: isWide
          ? null
          : DocumentActionBar(
              leading: totalText,
              actions: [
                IconButton(
                  tooltip: 'Preview',
                  onPressed: _busy ? null : _previewPdf,
                  icon: const Icon(Icons.remove_red_eye_outlined),
                ),
                IconButton(
                  tooltip: 'Save',
                  onPressed: _busy ? null : _save,
                  icon: const Icon(Icons.save_outlined),
                ),
                FilledButton.icon(
                  onPressed: _busy ? null : _generatePdf,
                  icon: _busy
                      ? const SizedBox(
                          width: 14,
                          height: 14,
                          child: CircularProgressIndicator(strokeWidth: 2, color: Colors.white))
                      : const Icon(Icons.picture_as_pdf_outlined, size: 16),
                  label: const Text('Generate PDF'),
                ),
              ],
            ),
      body: SingleChildScrollView(
        padding: EdgeInsets.fromLTRB(24, 24, 24, isWide ? 24 : AppMobile.scrollBottomClearance),
        child: Column(
          children: [
                  if (!isWide && isEdit && auth.isAdmin) ...[
                    Align(
                      alignment: Alignment.centerLeft,
                      child: StatusDropdown(
                        value: _status,
                        statuses: _statusDropdownOptions,
                        onChanged: (_busy || _isPaymentDrivenStatus(_status)) ? null : _changeStatus,
                      ),
                    ),
                    const SizedBox(height: AppSpace.sm),
                  ],
                  LayoutBuilder(builder: (context, constraints) {
                    final isWide = constraints.maxWidth > 650;
                    final invoiceDetailsCard = SectionCard(
                      title: 'Invoice Details',
                      icon: Icons.receipt_long_outlined,
                      subtitle: 'Reference, dates, and project association',
                      child: Column(children: [
                        TField(
                          label: 'Invoice number',
                          controller: _number,
                          onChanged: (v) => _inv.invoiceNumber = v,
                        ),
                        const SizedBox(height: 12),
                        AppDropdownField<int?>(
                          label: 'Link to Project Profile (optional)',
                          value: _inv.projectId,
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
                    );
                    final billToCard = SectionCard(
                      title: 'Bill To',
                      icon: Icons.business_outlined,
                      subtitle: 'Recipient contact and billing address',
                      child: Column(children: [
                        AppDropdownField<Client?>(
                          label: 'Select client profile (optional)',
                          value: _selectedClient,
                          items: [
                            const DropdownMenuItem<Client?>(
                              value: null,
                              child: Text(
                                'Custom client / Enter details manually',
                                overflow: TextOverflow.ellipsis,
                              ),
                            ),
                            ..._clients.map((c) => DropdownMenuItem<Client?>(
                                  value: c,
                                  child: Text(
                                    c.hasCustomDisplayName
                                        ? '${c.displayName} (${c.name})'
                                        : '${c.displayName} (${c.contactName})',
                                    overflow: TextOverflow.ellipsis,
                                  ),
                                )),
                            if (_selectedClient != null && !_clients.any((c) => c.id == _selectedClient!.id))
                              DropdownMenuItem<Client?>(
                                value: _selectedClient,
                                child: Text(
                                  '${_selectedClient!.displayName} (Loading...)',
                                  overflow: TextOverflow.ellipsis,
                                ),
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
                          label: 'Address',
                          controller: _clientAddr,
                          lines: 3,
                          keyboard: TextInputType.multiline,
                          onChanged: (v) {
                            _inv.clientAddress = v;
                            if (_selectedClient != null && _selectedClient!.address != v) {
                              setState(() => _selectedClient = null);
                            }
                          },
                        ),
                      ]),
                    );
                    return isWide
                        ? Row(
                            crossAxisAlignment: CrossAxisAlignment.start,
                            children: [
                              Expanded(child: invoiceDetailsCard),
                              const SizedBox(width: 16),
                              Expanded(child: billToCard),
                            ],
                          )
                        : Column(
                            children: [
                              invoiceDetailsCard,
                              const SizedBox(height: 16),
                              billToCard,
                            ],
                          );
                  }),
                  const SizedBox(height: 16),
                  LineItemsSection(
                    currencySymbol: _org?.currency ?? '₹',
                    isCustomTable: _inv.isCustomTable,
                    standardTableLabel: _inv.tableLabel,
                    onStandardTableLabelChanged: (val) => setState(() {
                      _inv.tableLabel = val;
                    }),
                    onModeChanged: (val) => setState(() {
                      _inv.isCustomTable = val;
                      if (val) _inv.customTable ??= CustomTable.defaultTable(boxedTotal: true);
                    }),
                    getAllTables: () => [
                      _inv.customTable ??= CustomTable.defaultTable(boxedTotal: true),
                      ...?_inv.additionalTables,
                    ],
                    onTablesChanged: (list) => setState(() {
                      _inv.customTable = list.first;
                      _inv.additionalTables = list.length > 1 ? list.sublist(1) : null;
                    }),
                    items: _inv.items,
                    onChanged: () => setState(() {}),
                  ),
                  const SizedBox(height: 16),
                  SectionCard(
                    title: 'Notes, Terms & Tax',
                    icon: Icons.calculate_outlined,
                    subtitle: 'Payment schedule, taxes, discounts, and retention',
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
                      Row(children: [
                        Expanded(
                          child: TField(
                            label: 'Tax %',
                            controller: _tax,
                            keyboard: TextInputType.number,
                            onChanged: (v) => setState(() {
                              _inv.taxPercent = double.tryParse(v) ?? 0;
                              if (_inv.retentionPercent > 0) {
                                _inv.retentionAmount = _inv.total * (_inv.retentionPercent / 100);
                              }
                            }),
                          ),
                        ),
                        const SizedBox(width: 12),
                        Expanded(
                          child: TField(
                            label: 'Shipping Charges',
                            controller: _shipping,
                            keyboard: TextInputType.number,
                            onChanged: (v) => setState(() {
                              _inv.shippingCharges = double.tryParse(v) ?? 0;
                              if (_inv.retentionPercent > 0) {
                                _inv.retentionAmount = _inv.total * (_inv.retentionPercent / 100);
                              }
                            }),
                          ),
                        ),
                      ]),
                      const SizedBox(height: 12),
                      Row(children: [
                        Expanded(
                          flex: 2,
                          child: TField(
                            label: 'Discount',
                            controller: _discount,
                            keyboard: TextInputType.number,
                            onChanged: (v) => setState(() {
                              _inv.discountValue = double.tryParse(v) ?? 0;
                              if (_inv.retentionPercent > 0) {
                                _inv.retentionAmount = _inv.total * (_inv.retentionPercent / 100);
                              }
                            }),
                          ),
                        ),
                        const SizedBox(width: 12),
                        Expanded(
                          child: AppDropdownField<bool>(
                            label: 'Type',
                            value: _inv.discountIsPercent,
                            items: [
                              const DropdownMenuItem(value: true, child: Text('%')),
                              DropdownMenuItem(value: false, child: Text(_org?.currency ?? '₹')),
                            ],
                            onChanged: (v) {
                              if (v == null) return;
                              setState(() {
                                _inv.discountIsPercent = v;
                                if (_inv.retentionPercent > 0) {
                                  _inv.retentionAmount = _inv.total * (_inv.retentionPercent / 100);
                                }
                              });
                            },
                          ),
                        ),
                      ]),
                      const SizedBox(height: 12),
                      Row(children: [
                        Expanded(
                          child: TField(
                            label: 'Adjustment',
                            controller: _adjustment,
                            keyboard: const TextInputType.numberWithOptions(signed: true, decimal: true),
                            onChanged: (v) => setState(() {
                              _inv.adjustment = double.tryParse(v) ?? 0;
                              if (_inv.retentionPercent > 0) {
                                _inv.retentionAmount = _inv.total * (_inv.retentionPercent / 100);
                              }
                            }),
                          ),
                        ),
                        const SizedBox(width: 12),
                        Expanded(
                          child: TField(
                            label: 'Round Off',
                            controller: _roundOff,
                            keyboard: const TextInputType.numberWithOptions(signed: true, decimal: true),
                            onChanged: (v) => setState(() {
                              _inv.roundOff = double.tryParse(v) ?? 0;
                              if (_inv.retentionPercent > 0) {
                                _inv.retentionAmount = _inv.total * (_inv.retentionPercent / 100);
                              }
                            }),
                          ),
                        ),
                      ]),
                      const SizedBox(height: 16),
                      // Retention Configuration Panel
                      AppDropdownField<double>(
                        label: 'Retention Deduct %',
                        value: _inv.retentionPercent,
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
                        DateField(
                          label: 'Retention Release Date',
                          value: _inv.retentionReleaseDate ?? DateTime.now().add(const Duration(days: 365)),
                          onChanged: (d) => setState(() => _inv.retentionReleaseDate = d),
                        ),
                      ],
                      const SizedBox(height: 18),
                      // Live Calculation Summary Card
                      Container(
                        padding: const EdgeInsets.all(14),
                        decoration: BoxDecoration(
                          color: AppTheme.subtle,
                          borderRadius: BorderRadius.circular(10),
                          border: Border.all(color: AppTheme.border),
                        ),
                        child: Column(
                          children: [
                            _calcRow('Subtotal', '${_org?.currency ?? '₹'}${_inv.subtotal.toStringAsFixed(2)}'),
                            if (_inv.discountValue > 0)
                              _calcRow(
                                'Discount (${_inv.discountIsPercent ? "${_inv.discountValue.toStringAsFixed(0)}%" : "${_org?.currency ?? '₹'}${_inv.discountValue.toStringAsFixed(2)}"})',
                                '-${_org?.currency ?? '₹'}${_inv.discountAmount.toStringAsFixed(2)}',
                                isNegative: true,
                              ),
                            if (_inv.taxPercent > 0)
                              _calcRow('Tax (${_inv.taxPercent.toStringAsFixed(1)}%)', '+${_org?.currency ?? '₹'}${_inv.tax.toStringAsFixed(2)}'),
                            if (_inv.shippingCharges > 0)
                              _calcRow('Shipping Charges', '+${_org?.currency ?? '₹'}${_inv.shippingCharges.toStringAsFixed(2)}'),
                            if (_inv.adjustment != 0)
                              _calcRow('Adjustment', '${_inv.adjustment > 0 ? "+" : ""}${_org?.currency ?? '₹'}${_inv.adjustment.toStringAsFixed(2)}'),
                            if (_inv.roundOff != 0)
                              _calcRow('Round Off', '${_inv.roundOff > 0 ? "+" : ""}${_org?.currency ?? '₹'}${_inv.roundOff.toStringAsFixed(2)}'),
                            const Padding(
                              padding: EdgeInsets.symmetric(vertical: 6),
                              child: Divider(height: 1),
                            ),
                            _calcRow('Grand Total', '${_org?.currency ?? '₹'}${_inv.total.toStringAsFixed(2)}', isBold: true),
                            if (_inv.retentionPercent > 0) ...[
                              const SizedBox(height: 4),
                              _calcRow(
                                'Retention Held (${_inv.retentionPercent.toStringAsFixed(1)}%)',
                                '-${_org?.currency ?? '₹'}${_inv.retentionAmount.toStringAsFixed(2)}',
                                color: const Color(0xFF8B5CF6),
                              ),
                              _calcRow(
                                'Net Due',
                                '${_org?.currency ?? '₹'}${(_inv.total - _inv.retentionAmount).toStringAsFixed(2)}',
                                isBold: true,
                                color: AppTheme.success,
                              ),
                            ],
                          ],
                        ),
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
          );
  }

  Widget _calcRow(String label, String value, {bool isBold = false, bool isNegative = false, Color? color}) {
    return Padding(
      padding: const EdgeInsets.symmetric(vertical: 3),
      child: Row(
        mainAxisAlignment: MainAxisAlignment.spaceBetween,
        children: [
          Text(
            label,
            style: TextStyle(
              fontSize: 12.5,
              fontWeight: isBold ? FontWeight.w700 : FontWeight.w500,
              color: color ?? (isBold ? AppTheme.text : AppTheme.muted),
            ),
          ),
          Text(
            value,
            style: TextStyle(
              fontSize: 12.5,
              fontWeight: isBold ? FontWeight.w800 : FontWeight.w600,
              color: color ?? (isNegative ? AppTheme.danger : (isBold ? AppTheme.text : AppTheme.text)),
              fontFeatures: const [FontFeature.tabularFigures()],
            ),
          ),
        ],
      ),
    );
  }
}

// Paid/partiallyPaid/paidRetention are excluded here: they're calculated
// from recorded payments (see backend main.py's update_document_status,
// which 422s a direct change to any of these for an invoice), not something
// this dropdown should let a user set directly.
const _invoiceStatuses = [
  DocumentStatus.draft,
  DocumentStatus.pendingApproval,
  DocumentStatus.approved,
  DocumentStatus.overdue,
];

bool _isPaymentDrivenStatus(DocumentStatus s) =>
    s == DocumentStatus.paid || s == DocumentStatus.partiallyPaid || s == DocumentStatus.paidRetention;

class _StorageInfo extends StatelessWidget {
  final String storageKey;
  const _StorageInfo({required this.storageKey});

  @override
  Widget build(BuildContext context) {
    return SectionCard(
      child: Row(children: [
        Icon(Icons.cloud_done_outlined, size: 18, color: AppTheme.success),
        const SizedBox(width: 10),
        Expanded(
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Text('Stored in Oracle Object Storage',
                  style: TextStyle(
                      fontSize: 13,
                      fontWeight: FontWeight.w600,
                      color: AppTheme.success)),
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
