import 'package:flutter/material.dart';
import 'package:pdf/pdf.dart';
import 'package:printing/printing.dart';
import '../main.dart' show auth;
import '../models/models.dart';
import '../services/database.dart';
import '../services/formatters.dart';
import '../services/pdf_saver.dart';
import '../services/pdf_service.dart';
import '../services/session.dart';
import '../theme/app_theme.dart';
import '../theme/tokens.dart';
import '../widgets/common.dart';

class QuoteFormScreen extends StatefulWidget {
  final Document? doc; // null = new quote
  const QuoteFormScreen({super.key, this.doc});
  @override
  State<QuoteFormScreen> createState() => _QuoteFormScreenState();
}

class _QuoteFormScreenState extends State<QuoteFormScreen> {
  late final Quote _quote;
  late final TextEditingController _number;
  late final TextEditingController _clientName;
  late final TextEditingController _clientEmail;
  late final TextEditingController _clientAddr;
  late final TextEditingController _salutation;
  late final TextEditingController _subject;
  late final TextEditingController _notes;
  late final TextEditingController _paymentTerms;
  late final TextEditingController _tax;
  late final TextEditingController _project;
  late DocumentStatus _status;
  DocumentTransitions? _transitions;

  int? _existingId;
  String? _storageKey;
  bool _busy = false;
  bool _didSave = false;
  Organization? _org;

  List<Client> _clients = [];
  Client? _selectedClient;
  List<Project> _projects = [];

  String get _effectiveCurrency =>
      _quote.currency.isNotEmpty ? _quote.currency : (_org?.currency ?? Session.currency);

  @override
  void initState() {
    super.initState();
    final doc = widget.doc;
    if (doc != null) {
      _quote = doc.toQuote();
      _existingId = doc.id;
      _storageKey = doc.storageKey;
      _status = doc.status;
      _loadTransitions();
    } else {
      _quote = Quote(showSubtotal: false);
      _status = DocumentStatus.draft;
    }
    
    _number = TextEditingController(text: doc?.reference ?? '');
    _clientName = TextEditingController(text: _quote.clientName);
    _clientEmail = TextEditingController(text: _quote.clientEmail);
    _clientAddr = TextEditingController(text: _quote.clientAddress);
    _salutation = TextEditingController(text: _quote.salutation);
    _subject = TextEditingController(text: _quote.subject);
    _notes = TextEditingController(text: _quote.notes);
    _paymentTerms = TextEditingController(text: _quote.paymentTerms);
    _tax = TextEditingController(
        text: _quote.taxPercent == 0 ? '0' : _quote.taxPercent.toString());
    _project = TextEditingController(text: _quote.project);

    // A new quote has no number yet: the server assigns the next one from the organization's settings when it is saved.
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
          if (org.bankDetails.isNotEmpty && widget.doc == null) {
            _quote.bankDetails = org.bankDetails;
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
        if (_existingId != null && widget.doc?.clientId != null) {
          final match = _clients.where((c) => c.id == widget.doc!.clientId);
          if (match.isNotEmpty) {
            _selectedClient = match.first;
          }
        }
      });
    } catch (_) {}
  }

  @override
  void dispose() {
    _number.dispose();
    _clientName.dispose();
    _clientEmail.dispose();
    _clientAddr.dispose();
    _salutation.dispose();
    _subject.dispose();
    _notes.dispose();
    _paymentTerms.dispose();
    _tax.dispose();
    _project.dispose();
    super.dispose();
  }

  Document _buildDoc() => Document(
        id: _existingId,
        orgId: Session.requireOrgId(),
        clientId: _selectedClient?.id,
        projectId: _quote.projectId,
        kind: 'quote',
        reference: _number.text.trim(),
        clientName: _clientName.text.trim(),
        clientEmail: _clientEmail.text.trim(),
        clientAddress: _clientAddr.text.trim(),
        subject: _subject.text.trim(),
        salutation: _salutation.text.trim(),
        status: _status,
        issueDate: widget.doc?.issueDate ?? DateTime.now(),
        notes: _notes.text.trim(),
        taxPercent: _quote.taxPercent,
        items: _quote.items.where((it) => it.description.trim().isNotEmpty || it.unitPrice > 0).toList(),
        total: _quote.total,
        balanceDue: 0,
        storageKey: _storageKey,
        createdByUserId: widget.doc?.createdByUserId ?? Session.user?.id,
        project: _project.text.trim(),
        pdfLayout: _quote.pdfLayout,
        bankDetails: _quote.bankDetails,
        showSubtotal: _quote.showSubtotal,
        metaJson: {
          ...?widget.doc?.metaJson,
          if (_selectedClient != null) 'client_display_name': _selectedClient!.displayName,
          'subject': _subject.text.trim(),
          'salutation': _salutation.text.trim(),
          'show_subtotal': _quote.showSubtotal,
          'table_label': _quote.tableLabel,
          'currency': _effectiveCurrency,
        },
        isCustomTable: _quote.isCustomTable,
        customTable: _quote.customTable,
        additionalTables: _quote.additionalTables,
        retentionPercent: _quote.retentionPercent,
        retentionAmount: _quote.retentionAmount,
        retentionReleaseDate: _quote.retentionReleaseDate,
        retentionStatus: _quote.retentionStatus,
        discountValue: _quote.discountValue,
        discountIsPercent: _quote.discountIsPercent,
        shippingCharges: _quote.shippingCharges,
        adjustment: _quote.adjustment,
        roundOff: _quote.roundOff,
      );

  Future<void> _saveOnly() async {
    if (_clientName.text.trim().isEmpty) {
      showSnack(context, 'Client name is required');
      return;
    }
    setState(() => _busy = true);
    try {
      _quote.reference = _number.text.trim();
      _quote.currency = _effectiveCurrency;
      _quote.subject = _subject.text.trim();
      _quote.salutation = _salutation.text.trim();
      final doc = _buildDoc();
      if (_existingId != null) {
        final updated = await Database.updateDocument(doc);
        _existingId = updated.id;
        _storageKey = updated.storageKey;
        if (updated.reference.isNotEmpty) _number.text = updated.reference;
      } else {
        final saved = await Database.createDocument(doc);
        _existingId = saved.id;
        _storageKey = saved.storageKey;
        if (saved.reference.isNotEmpty) _number.text = saved.reference;
      }
      _didSave = true;
      if (mounted) showSnack(context, 'Quote saved');
    } catch (e) {
      if (mounted) showSnack(context, 'Error: $e');
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  Future<void> _generate() async {
    if (_clientName.text.trim().isEmpty) {
      showSnack(context, 'Client name is required');
      return;
    }
    setState(() => _busy = true);
    try {
      _quote.reference = _number.text.trim();
      _quote.currency = _effectiveCurrency;
      _quote.subject = _subject.text.trim();
      _quote.salutation = _salutation.text.trim();
      if (_existingId == null) {
        // Save first so the quote has its number before the PDF is drawn.
        final created = await Database.createDocument(_buildDoc());
        _existingId = created.id;
        _storageKey = created.storageKey;
        if (created.reference.isNotEmpty) {
          _number.text = created.reference;
          _quote.reference = created.reference;
        }
      }
      final org = await Database.getOrganization() ?? Organization();
      final bytes = await PdfService.quote(org, _quote, currency: _effectiveCurrency);
      final ref = _number.text.trim().isEmpty ? 'quote' : _number.text.trim();
      final path = await PdfSaver.saveAndOpen(bytes, 'quote_$ref.pdf');
      
      final doc = _buildDoc();
      if (_existingId != null) {
        final updated = await Database.updateDocument(doc);
        _existingId = updated.id;
        _storageKey = updated.storageKey;
        if (updated.reference.isNotEmpty) _number.text = updated.reference;
      } else {
        final saved = await Database.createDocument(doc);
        _existingId = saved.id;
        _storageKey = saved.storageKey;
        if (saved.reference.isNotEmpty) _number.text = saved.reference;
      }
      _didSave = true;
      if (!mounted) return;
      showSnack(context, 'Saved to $path');
      Navigator.pop(context, true);
    } catch (e) {
      if (!mounted) return;
      showSnack(context, 'Error: $e');
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  List<DocumentStatus> get _statusDropdownOptions => [
        _status,
        ...(_transitions?.allowed ?? const <DocumentStatus>[]).where((s) => s != _status),
      ];

  bool get _canChangeStatus => (_transitions?.allowed ?? const <DocumentStatus>[]).isNotEmpty;

  Future<void> _loadTransitions() async {
    if (_existingId == null) return;
    try {
      final t = await Database.getDocumentTransitions(_existingId!);
      if (mounted) setState(() => _transitions = t);
    } catch (_) {}
  }

  Future<void> _changeStatus(DocumentStatus s) async {
    if (_existingId == null) {
      showSnack(context, 'Save the quote first before changing status');
      return;
    }
    setState(() => _busy = true);
    try {
      await Database.updateDocumentStatus(_existingId!, s);
      setState(() => _status = s);
      await _loadTransitions();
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
      _quote.reference = _number.text.trim();
      _quote.currency = _effectiveCurrency;
      _quote.subject = _subject.text.trim();
      _quote.salutation = _salutation.text.trim();
      final org = await Database.getOrganization() ?? Organization();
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
                  build: (format) async => PdfService.quote(
                    org,
                    _quote,
                    currency: _effectiveCurrency,
                    pageFormat: format,
                  ),
                  allowPrinting: true,
                  allowSharing: true,
                  canChangePageFormat: false,
                  canChangeOrientation: true,
                  initialPageFormat: (_quote.customTable?.orientation == 'landscape') ? PdfPageFormat.a4.landscape : PdfPageFormat.a4,
                  pdfFileName: '${_number.text.trim().isEmpty ? "quote" : _number.text.trim()}.pdf',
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
    final titleText = widget.doc != null ? 'Edit Quote' : 'New Quote';
    final isWide = MediaQuery.of(context).size.width >= AppMobile.mediumMax;
    final totalText = Text(
      'Total: ${Formatters.currency(_quote.total, currency: _effectiveCurrency)}',
      style: TextStyle(fontWeight: FontWeight.bold, color: AppTheme.text, fontSize: 13),
    );

    return Scaffold(
      backgroundColor: AppTheme.bg,
      appBar: AppBar(
        backgroundColor: Colors.white,
        elevation: 0,
        leading: IconButton(
          icon: const Icon(Icons.close),
          onPressed: () => Navigator.pop(context, _didSave),
        ),
        title: Text(titleText,
            style: TextStyle(
                color: AppTheme.text,
                fontSize: 16,
                fontWeight: FontWeight.w600)),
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
          if (_existingId != null && auth.isAdmin)
            StatusDropdown(
              value: _status,
              statuses: _statusDropdownOptions,
              onChanged: (_busy || !_canChangeStatus) ? null : _changeStatus,
            ),
          const SizedBox(width: 8),
          OutlinedButton.icon(
            onPressed: _busy ? null : _previewPdf,
            icon: const Icon(Icons.remove_red_eye_outlined, size: 14),
            label: const Text('Preview'),
          ),
          const SizedBox(width: 8),
          OutlinedButton(
            onPressed: _busy ? null : _saveOnly,
            child: const Text('Save Draft'),
          ),
          const SizedBox(width: 8),
          FilledButton.icon(
            onPressed: _busy ? null : _generate,
            icon: _busy
                ? const SizedBox(
                    width: 14,
                    height: 14,
                    child: CircularProgressIndicator(strokeWidth: 2, color: Colors.white))
                : const Icon(Icons.check, size: 16),
            label: Text(widget.doc != null ? 'Save Changes' : 'Create Quote'),
          ),
          const SizedBox(width: 16),
        ],
        bottom: const PreferredSize(
          preferredSize: Size.fromHeight(1),
          child: Divider(height: 1),
        ),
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
                OutlinedButton(
                  onPressed: _busy ? null : _saveOnly,
                  child: const Text('Save Draft'),
                ),
                FilledButton.icon(
                  onPressed: _busy ? null : _generate,
                  icon: _busy
                      ? const SizedBox(
                          width: 14,
                          height: 14,
                          child: CircularProgressIndicator(strokeWidth: 2, color: Colors.white))
                      : const Icon(Icons.check, size: 16),
                  label: Text(widget.doc != null ? 'Save' : 'Create'),
                ),
              ],
            ),
      body: Builder(builder: (context) {
        final formPanel = SingleChildScrollView(
              padding: EdgeInsets.fromLTRB(20, 20, 20, isWide ? 20 : AppMobile.scrollBottomClearance),
              child: Column(
                children: [
                  SectionCard(
                    title: 'Quote Details',
                    icon: Icons.request_quote_outlined,
                    subtitle: 'Client information, quotation number, and project association',
                    child: Column(
                      children: [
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
                          ],
                          onChanged: (c) {
                            setState(() {
                              _selectedClient = c;
                              if (c != null) {
                                _clientName.text = c.name;
                                _clientEmail.text = c.email;
                                _clientAddr.text = c.address;
                                if (c.salutation.isNotEmpty) {
                                  _salutation.text = c.salutation;
                                  _quote.salutation = c.salutation;
                                }
                                _quote.clientName = c.name;
                                _quote.clientEmail = c.email;
                                _quote.clientAddress = c.address;
                              }
                            });
                          },
                        ),
                        const SizedBox(height: 16),
                        Row(
                          children: [
                            Expanded(
                              child: TField(
                                label: 'Quote #',
                                controller: _number,
                                readOnly: true,
                                hint: _existingId == null ? 'Assigned when you save' : null,
                              ),
                            ),
                            const SizedBox(width: 12),
                            Expanded(
                              child: TField(
                                label: 'Client name',
                                controller: _clientName,
                                onChanged: (v) {
                                  _quote.clientName = v;
                                  if (_selectedClient != null && _selectedClient!.name != v) {
                                    setState(() => _selectedClient = null);
                                  }
                                },
                              ),
                            ),
                          ],
                        ),
                        const SizedBox(height: 12),
                        TField(
                          label: 'Salutation / Attention (e.g. The Manager)',
                          controller: _salutation,
                          hint: 'e.g. The Manager, Managing Director, Attn: Project Head',
                          onChanged: (v) => _quote.salutation = v,
                        ),
                        const SizedBox(height: 12),
                        TField(
                          label: 'Email',
                          controller: _clientEmail,
                          keyboard: TextInputType.emailAddress,
                          onChanged: (v) {
                            _quote.clientEmail = v;
                            if (_selectedClient != null && _selectedClient!.email != v) {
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
                            _quote.clientAddress = v;
                            if (_selectedClient != null && _selectedClient!.address != v) {
                              setState(() => _selectedClient = null);
                            }
                          },
                        ),
                        const SizedBox(height: 12),
                        TField(
                          label: 'Subject (optional)',
                          controller: _subject,
                          onChanged: (v) => _quote.subject = v,
                        ),
                        const SizedBox(height: 12),
                        AppDropdownField<int?>(
                          label: 'Link to Project Profile (optional)',
                          value: _quote.projectId,
                          items: [
                            const DropdownMenuItem<int?>(
                              value: null,
                              child: Text('Not linked to any project profile'),
                            ),
                            ..._projects.map((p) => DropdownMenuItem<int?>(
                                  value: p.id,
                                  child: Text(p.name),
                                )),
                          ],
                          onChanged: (pId) {
                            setState(() {
                              _quote.projectId = pId;
                              if (pId != null) {
                                final match = _projects.where((proj) => proj.id == pId);
                                if (match.isNotEmpty) {
                                  _project.text = match.first.name;
                                  _quote.project = match.first.name;
                                }
                              }
                            });
                          },
                        ),
                        const SizedBox(height: 12),
                        TField(
                          label: 'Project Name',
                          controller: _project,
                          onChanged: (v) => _quote.project = v,
                        ),
                      ],
                    ),
                  ),
                  const SizedBox(height: 16),
                  LineItemsSection(
                    currencySymbol: _org?.currency ?? '₹',
                    isCustomTable: _quote.isCustomTable,
                    standardTableLabel: _quote.tableLabel,
                    onStandardTableLabelChanged: (val) => setState(() {
                      _quote.tableLabel = val;
                    }),
                    onModeChanged: (val) => setState(() {
                      _quote.isCustomTable = val;
                      if (val) {
                        _quote.customTable ??= CustomTable.defaultTable();
                        _quote.customTable!.showSubtotal = _quote.showSubtotal;
                      }
                    }),
                    getAllTables: () => [
                      _quote.customTable ??= CustomTable.defaultTable(),
                      ...?_quote.additionalTables,
                    ],
                    onTablesChanged: (list) => setState(() {
                      _quote.customTable = list.first;
                      _quote.additionalTables = list.length > 1 ? list.sublist(1) : null;
                    }),
                    items: _quote.items,
                    onChanged: () => setState(() {}),
                  ),
                  SectionCard(
                    title: 'Notes (optional)',
                    icon: Icons.notes_outlined,
                    subtitle: 'Customer-facing notes and remarks',
                    child: TField(
                      label: 'Notes',
                      controller: _notes,
                      lines: 3,
                      onChanged: (v) => _quote.notes = v,
                    ),
                  ),
                  SectionCard(
                    title: 'Payment Terms (optional)',
                    icon: Icons.schedule_outlined,
                    subtitle: 'Milestones and schedule stipulations',
                    child: TField(
                      label: 'Payment Terms',
                      controller: _paymentTerms,
                      lines: 3,
                      onChanged: (v) => _quote.paymentTerms = v,
                    ),
                  ),
                  const SizedBox(height: 16),
                  TotalsPanel(
                    subtotal: _quote.subtotal,
                    tax: _quote.tax,
                    total: _quote.total,
                    taxPercent: _quote.taxPercent,
                    showSubtotal: _quote.showSubtotal,
                    onShowSubtotalChanged: (val) => setState(() {
                      _quote.showSubtotal = val;
                      if (_quote.customTable != null) {
                        _quote.customTable!.showSubtotal = val;
                      }
                    }),
                    busy: _busy,
                    onGenerate: _generate,
                    buttonLabel: widget.doc != null ? 'Save Changes' : 'Create Quote',
                    showActionButton: isWide,
                    currencySymbol: _effectiveCurrency,
                  ),
                ],
              ),
            );

        return formPanel;
      }),
    );
  }
}
