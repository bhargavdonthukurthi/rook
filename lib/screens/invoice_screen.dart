import 'package:flutter/material.dart';
import '../models/models.dart';
import '../services/database.dart';
import '../services/pdf_saver.dart';
import '../services/pdf_service.dart';
import '../widgets/common.dart';

class InvoiceScreen extends StatefulWidget {
  const InvoiceScreen({super.key});
  @override
  State<InvoiceScreen> createState() => _InvoiceScreenState();
}

class _InvoiceScreenState extends State<InvoiceScreen> {
  final _inv = Invoice(invoiceNumber: 'INV-${DateTime.now().year}-0001');
  late final _number = TextEditingController(text: _inv.invoiceNumber);
  final _clientName = TextEditingController();
  final _clientEmail = TextEditingController();
  final _clientAddr = TextEditingController();
  final _notes = TextEditingController();
  final _tax = TextEditingController(text: '0');
  bool _busy = false;
  Organization? _org;

  @override
  void initState() {
    super.initState();
    _loadOrg();
  }

  Future<void> _loadOrg() async {
    try {
      final org = await Database.getOrganization();
      if (mounted) {
        setState(() => _org = org);
      }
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

  @override
  Widget build(BuildContext context) {
    return ModulePage(
      title: 'Invoice Generator',
      subtitle: 'Bill a client with a due date and export a clean PDF.',
      body: Row(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Expanded(
            flex: 3,
            child: Column(
              children: [
                SectionCard(
                  title: 'Invoice details',
                  child: Column(
                    children: [
                      TField(
                        label: 'Invoice number',
                        controller: _number,
                        onChanged: (v) => _inv.invoiceNumber = v,
                      ),
                      const SizedBox(height: 12),
                      Row(
                        children: [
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
                              value: _inv.dueDate,
                              onChanged: (d) =>
                                  setState(() => _inv.dueDate = d),
                            ),
                          ),
                        ],
                      ),
                    ],
                  ),
                ),
                const SizedBox(height: 16),
                SectionCard(
                  title: 'Bill to',
                  child: Column(
                    children: [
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
                                ? () => setState(
                                    () => _inv.items.removeAt(i))
                                : null,
                          ),
                        Align(
                          alignment: Alignment.centerLeft,
                          child: TextButton.icon(
                            onPressed: () => setState(
                                () => _inv.items.add(LineItem())),
                            icon: const Icon(Icons.add, size: 18),
                            label: const Text('Add item'),
                          ),
                        ),
                      ],
                    ],
                  ),
                ),
                const SizedBox(height: 16),
                SectionCard(
                  title: 'Notes & tax',
                  child: Column(
                    children: [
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
                    ],
                  ),
                ),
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
              onGenerate: _generate,
              currencySymbol: _org?.currency ?? '₹',
            ),
          ),
        ],
      ),
    );
  }

  Future<void> _generate() async {
    setState(() => _busy = true);
    try {
      final org = await Database.getOrganization() ?? Organization();
      final bytes = await PdfService.invoice(org, _inv);
      final path = await PdfSaver.saveAndOpen(
          bytes, '${_inv.invoiceNumber}.pdf');
      await Database.logDocument(
        kind: 'invoice',
        reference: _inv.invoiceNumber,
        recipient: _inv.clientName,
        total: _inv.total,
      );
      if (!mounted) return;
      showSnack(context, 'Saved to $path');
    } catch (e) {
      if (!mounted) return;
      showSnack(context, 'Error: $e');
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }
}
