import 'package:flutter/material.dart';
import '../models/models.dart';
import '../services/database.dart';
import '../services/pdf_saver.dart';
import '../services/pdf_service.dart';
import '../services/session.dart';
import '../theme/app_theme.dart';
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
  late final TextEditingController _notes;
  late final TextEditingController _tax;
  late final TextEditingController _project;
  late DocumentStatus _status;

  int? _existingId;
  String? _storageKey;
  bool _busy = false;
  bool _didSave = false;
  Organization? _org;

  List<Client> _clients = [];
  Client? _selectedClient;
  List<Project> _projects = [];

  @override
  void initState() {
    super.initState();
    final doc = widget.doc;
    if (doc != null) {
      _quote = doc.toQuote();
      _existingId = doc.id;
      _storageKey = doc.storageKey;
      _status = doc.status;
    } else {
      _quote = Quote();
      _status = DocumentStatus.draft;
    }
    
    _number = TextEditingController(text: doc?.reference ?? '');
    _clientName = TextEditingController(text: _quote.clientName);
    _clientEmail = TextEditingController(text: _quote.clientEmail);
    _clientAddr = TextEditingController(text: _quote.clientAddress);
    _notes = TextEditingController(text: _quote.notes);
    _tax = TextEditingController(
        text: _quote.taxPercent == 0 ? '0' : _quote.taxPercent.toString());
    _project = TextEditingController(text: _quote.project);

    if (doc == null) {
      _autoNumber();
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

  Future<void> _autoNumber() async {
    try {
      final docs = await Database.listDocuments('quote');
      final n = docs.length + 1;
      final num = 'Q-${DateTime.now().year}-${n.toString().padLeft(4, '0')}';
      if (!mounted) return;
      setState(() {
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
        status: _status,
        issueDate: widget.doc?.issueDate ?? DateTime.now(),
        notes: _notes.text.trim(),
        taxPercent: _quote.taxPercent,
        items: _quote.items,
        total: _quote.total,
        balanceDue: 0,
        storageKey: _storageKey,
        createdByUserId: widget.doc?.createdByUserId ?? Session.user?.id,
        project: _project.text.trim(),
        pdfLayout: _quote.pdfLayout,
        bankDetails: _quote.bankDetails,
      );

  Future<void> _saveOnly() async {
    if (_clientName.text.trim().isEmpty) {
      showSnack(context, 'Client name is required');
      return;
    }
    setState(() => _busy = true);
    try {
      final doc = _buildDoc();
      if (_existingId != null) {
        await Database.updateDocument(doc);
      } else {
        final saved = await Database.createDocument(doc);
        _existingId = saved.id;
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
      final org = await Database.getOrganization() ?? Organization();
      final bytes = await PdfService.quote(org, _quote);
      final ref = _number.text.trim().isEmpty
          ? 'Q-${DateTime.now().year}-${DateTime.now().millisecondsSinceEpoch % 100000}'
          : _number.text.trim();
      final path = await PdfSaver.saveAndOpen(bytes, 'quote_$ref.pdf');
      
      final doc = _buildDoc();
      if (_existingId != null) {
        await Database.updateDocument(doc);
      } else {
        final saved = await Database.createDocument(doc);
        _existingId = saved.id;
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

  @override
  Widget build(BuildContext context) {
    final titleText = widget.doc != null ? 'Edit Quote' : 'New Quote';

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
        actions: [
          TextButton(
            onPressed: _busy ? null : _saveOnly,
            child: const Text('Save draft'),
          ),
          const SizedBox(width: 16),
        ],
        bottom: const PreferredSize(
          preferredSize: Size.fromHeight(1),
          child: Divider(height: 1),
        ),
      ),
      body: Row(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Expanded(
            flex: 3,
            child: SingleChildScrollView(
              padding: const EdgeInsets.all(20),
              child: Column(
                children: [
                  SectionCard(
                    title: 'Quote Details',
                    child: Column(
                      children: [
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
                          ],
                          onChanged: (c) {
                            setState(() {
                              _selectedClient = c;
                              if (c != null) {
                                _clientName.text = c.name;
                                _clientEmail.text = c.email;
                                _clientAddr.text = c.address;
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
                        Row(
                          children: [
                            Expanded(
                              child: TField(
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
                            ),
                            const SizedBox(width: 12),
                            Expanded(
                              child: TField(
                                label: 'Address',
                                controller: _clientAddr,
                                lines: 1,
                                onChanged: (v) {
                                  _quote.clientAddress = v;
                                  if (_selectedClient != null && _selectedClient!.address != v) {
                                    setState(() => _selectedClient = null);
                                  }
                                },
                              ),
                            ),
                          ],
                        ),
                        const SizedBox(height: 12),
                        DropdownButtonFormField<int?>(
                          initialValue: _quote.projectId,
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
                  SectionCard(
                    title: 'Line items',
                    child: Column(
                      children: [
                        Row(
                          mainAxisAlignment: MainAxisAlignment.end,
                          children: [
                            SegmentedButton<bool>(
                              segments: const [
                                ButtonSegment(value: false, label: Text('Standard Items')),
                                ButtonSegment(value: true, label: Text('Custom Table')),
                              ],
                              selected: {_quote.isCustomTable},
                              onSelectionChanged: (val) {
                                setState(() {
                                  _quote.isCustomTable = val.first;
                                  if (_quote.isCustomTable) {
                                    _quote.customTable ??= CustomTable.defaultTable();
                                  }
                                });
                              },
                            ),
                          ],
                        ),
                        const SizedBox(height: 16),
                        if (_quote.isCustomTable)
                          CustomTableEditor(
                            table: _quote.customTable ??= CustomTable.defaultTable(),
                            onChanged: () => setState(() {}),
                          )
                        else ...[
                          for (int i = 0; i < _quote.items.length; i++)
                            LineItemRow(
                              key: ValueKey(_quote.items[i]),
                              item: _quote.items[i],
                              onChanged: () => setState(() {}),
                              onRemove: _quote.items.length > 1
                                  ? () => setState(
                                      () => _quote.items.removeAt(i))
                                  : null,
                            ),
                          Align(
                            alignment: Alignment.centerLeft,
                            child: TextButton.icon(
                              onPressed: () => setState(
                                  () => _quote.items.add(LineItem())),
                              icon: const Icon(Icons.add, size: 18),
                              label: const Text('Add item'),
                            ),
                          ),
                        ],
                      ],
                    ),
                  ),
                  SectionCard(
                    title: 'Notes (optional)',
                    child: TField(
                      label: 'Notes',
                      controller: _notes,
                      lines: 3,
                      onChanged: (v) => _quote.notes = v,
                    ),
                  ),
                ],
              ),
            ),
          ),
          const SizedBox(width: 20),
          Expanded(
            flex: 2,
            child: Container(
              padding: const EdgeInsets.all(20),
              child: TotalsPanel(
                subtotal: _quote.subtotal,
                tax: _quote.tax,
                total: _quote.total,
                taxPercent: _quote.taxPercent,
                busy: _busy,
                onGenerate: _generate,
                currencySymbol: _org?.currency ?? '₹',
              ),
            ),
          ),
        ],
      ),
    );
  }
}
