import 'package:flutter/material.dart';
import '../models/models.dart';
import '../services/database.dart';
import '../services/pdf_saver.dart';
import '../services/pdf_service.dart';
import '../widgets/common.dart';

class QuoteScreen extends StatefulWidget {
  const QuoteScreen({super.key});
  @override
  State<QuoteScreen> createState() => _QuoteScreenState();
}

class _QuoteScreenState extends State<QuoteScreen> {
  final _quote = Quote();
  final _clientName = TextEditingController();
  final _clientEmail = TextEditingController();
  final _clientAddr = TextEditingController();
  final _notes = TextEditingController();
  final _tax = TextEditingController(text: '0');
  bool _busy = false;

  @override
  void dispose() {
    for (final c in [_clientName, _clientEmail, _clientAddr, _notes, _tax]) {
      c.dispose();
    }
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    return ModulePage(
      title: 'Quote Generator',
      subtitle: 'Create an itemized quote and export it as a PDF.',
      body: Row(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Expanded(
            flex: 3,
            child: Column(
              children: [
                SectionCard(
                  title: 'Client',
                  child: Column(
                    children: [
                      TField(
                        label: 'Client name',
                        controller: _clientName,
                        onChanged: (v) => _quote.clientName = v,
                      ),
                      const SizedBox(height: 12),
                      TField(
                        label: 'Email',
                        controller: _clientEmail,
                        keyboard: TextInputType.emailAddress,
                        onChanged: (v) => _quote.clientEmail = v,
                      ),
                      const SizedBox(height: 12),
                      TField(
                        label: 'Address',
                        controller: _clientAddr,
                        lines: 2,
                        onChanged: (v) => _quote.clientAddress = v,
                      ),
                    ],
                  ),
                ),
                const SizedBox(height: 16),
                SectionCard(
                  title: 'Line items',
                  child: Column(
                    children: [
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
                  ),
                ),
                const SizedBox(height: 16),
                SectionCard(
                  title: 'Notes & tax',
                  child: Column(
                    children: [
                      TField(
                        label: 'Notes (optional)',
                        controller: _notes,
                        lines: 3,
                        onChanged: (v) => _quote.notes = v,
                      ),
                      const SizedBox(height: 12),
                      TField(
                        label: 'Tax %',
                        controller: _tax,
                        keyboard: TextInputType.number,
                        onChanged: (v) {
                          _quote.taxPercent = double.tryParse(v) ?? 0;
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
              subtotal: _quote.subtotal,
              tax: _quote.tax,
              total: _quote.total,
              taxPercent: _quote.taxPercent,
              busy: _busy,
              onGenerate: _generate,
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
      final bytes = await PdfService.quote(org, _quote);
      final ref = 'Q-${DateTime.now().year}-${DateTime.now().millisecondsSinceEpoch % 100000}';
      final path = await PdfSaver.saveAndOpen(bytes, 'quote_$ref.pdf');
      await Database.logDocument(
        kind: 'quote',
        reference: ref,
        recipient: _quote.clientName,
        total: _quote.total,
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
