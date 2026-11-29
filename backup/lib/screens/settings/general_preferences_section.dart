import 'package:flutter/material.dart';
import '../../models/models.dart';
import '../../services/database.dart';
import '../../theme/app_theme.dart';
import '../../widgets/common.dart';

/// Defaults applied to every new quote/invoice unless overridden -- currency,
/// numbering scheme, payment terms, due-date offset, and fiscal year start.
class GeneralPreferencesSection extends StatefulWidget {
  const GeneralPreferencesSection({super.key});
  @override
  State<GeneralPreferencesSection> createState() => _GeneralPreferencesSectionState();
}

class _GeneralPreferencesSectionState extends State<GeneralPreferencesSection> {
  Organization? _org;
  bool _loading = true;
  bool _saving = false;
  String? _error;

  late final TextEditingController _currency;
  String _bankDetails = '';
  late final TextEditingController _quotePrefix;
  late final TextEditingController _invoicePrefix;
  late final TextEditingController _nextQuoteNumber;
  late final TextEditingController _nextInvoiceNumber;
  late final TextEditingController _paymentTerms;
  late final TextEditingController _dueDays;
  late final TextEditingController _stdHoursPerDay;
  late final TextEditingController _stdHoursPerWeek;

  static const _months = [
    'January', 'February', 'March', 'April', 'May', 'June',
    'July', 'August', 'September', 'October', 'November', 'December',
  ];

  @override
  void initState() {
    super.initState();
    _currency = TextEditingController();
    _quotePrefix = TextEditingController();
    _invoicePrefix = TextEditingController();
    _nextQuoteNumber = TextEditingController();
    _nextInvoiceNumber = TextEditingController();
    _paymentTerms = TextEditingController();
    _dueDays = TextEditingController();
    _stdHoursPerDay = TextEditingController();
    _stdHoursPerWeek = TextEditingController();
    _load();
  }

  Future<void> _load() async {
    setState(() {
      _loading = true;
      _error = null;
    });
    try {
      final org = await Database.getOrganization() ?? Organization();
      _currency.text = org.currency.isEmpty ? '₹' : org.currency;
      _bankDetails = org.bankDetails;
      _quotePrefix.text = org.quoteNumberPrefix;
      _invoicePrefix.text = org.invoiceNumberPrefix;
      _nextQuoteNumber.text = org.nextQuoteNumber.toString();
      _nextInvoiceNumber.text = org.nextInvoiceNumber.toString();
      _paymentTerms.text = org.defaultPaymentTerms;
      _dueDays.text = org.defaultDueDays.toString();
      _stdHoursPerDay.text = org.standardHoursPerDay % 1 == 0
          ? org.standardHoursPerDay.toInt().toString()
          : org.standardHoursPerDay.toString();
      _stdHoursPerWeek.text = org.standardHoursPerWeek % 1 == 0
          ? org.standardHoursPerWeek.toInt().toString()
          : org.standardHoursPerWeek.toString();
      if (!mounted) return;
      setState(() {
        _org = org;
        _loading = false;
      });
    } catch (e) {
      if (!mounted) return;
      setState(() {
        _error = e.toString();
        _loading = false;
      });
    }
  }

  @override
  void dispose() {
    for (final c in [
      _currency, _quotePrefix, _invoicePrefix,
      _nextQuoteNumber, _nextInvoiceNumber, _paymentTerms, _dueDays,
      _stdHoursPerDay, _stdHoursPerWeek,
    ]) {
      c.dispose();
    }
    super.dispose();
  }

  Future<void> _save() async {
    final org = _org;
    if (org == null) return;
    org
      ..currency = _currency.text.trim().isEmpty ? '₹' : _currency.text.trim()
      ..bankDetails = _bankDetails
      ..quoteNumberPrefix = _quotePrefix.text.trim()
      ..invoiceNumberPrefix = _invoicePrefix.text.trim()
      ..nextQuoteNumber = int.tryParse(_nextQuoteNumber.text.trim()) ?? org.nextQuoteNumber
      ..nextInvoiceNumber = int.tryParse(_nextInvoiceNumber.text.trim()) ?? org.nextInvoiceNumber
      ..defaultPaymentTerms = _paymentTerms.text.trim()
      ..defaultDueDays = int.tryParse(_dueDays.text.trim()) ?? org.defaultDueDays
      ..standardHoursPerDay = double.tryParse(_stdHoursPerDay.text.trim()) ?? org.standardHoursPerDay
      ..standardHoursPerWeek = double.tryParse(_stdHoursPerWeek.text.trim()) ?? org.standardHoursPerWeek;
    setState(() => _saving = true);
    try {
      final saved = await Database.saveOrganization(org);
      if (!mounted) return;
      setState(() {
        _org = saved;
        _saving = false;
      });
      showSnack(context, 'General preferences updated');
    } catch (e) {
      if (!mounted) return;
      setState(() => _saving = false);
      showSnack(context, 'Error: $e');
    }
  }

  @override
  Widget build(BuildContext context) {
    if (_loading) return const Center(child: CircularProgressIndicator());
    if (_error != null) return Center(child: Text('Error: $_error', style: TextStyle(color: AppTheme.danger)));
    final org = _org!;
    return ModulePage(
      title: 'General Preferences',
      subtitle: 'Defaults applied to every new quote and invoice unless overridden.',
      actions: [
        ElevatedButton(
          onPressed: _saving ? null : _save,
          child: Text(_saving ? 'Saving…' : 'Save changes'),
        ),
      ],
      body: SectionCard(
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            _section('Financial'),
            Row(children: [
              Expanded(
                child: TField(label: 'Currency symbol', controller: _currency, hint: 'e.g. ₹, \$, AED, Rs.'),
              ),
              const SizedBox(width: 12),
              Expanded(
                child: TField(
                  label: 'Default due days',
                  controller: _dueDays,
                  keyboard: TextInputType.number,
                  hint: 'e.g. 15',
                ),
              ),
            ]),
            const SizedBox(height: 12),
            BankDetailsField(
              value: _bankDetails,
              onChanged: (v) => _bankDetails = v,
            ),
            const SizedBox(height: 12),
            TField(
              label: 'Default payment terms',
              controller: _paymentTerms,
              lines: 2,
              hint: 'e.g. "Net 30" or "50% advance, 50% on delivery"',
            ),
            const SizedBox(height: 20),
            _section('Document numbering'),
            Row(children: [
              Expanded(child: TField(label: 'Quote number prefix', controller: _quotePrefix, hint: 'e.g. Q-')),
              const SizedBox(width: 12),
              Expanded(
                child: TField(
                  label: 'Next quote number',
                  controller: _nextQuoteNumber,
                  keyboard: TextInputType.number,
                ),
              ),
            ]),
            const SizedBox(height: 12),
            Row(children: [
              Expanded(child: TField(label: 'Invoice number prefix', controller: _invoicePrefix, hint: 'e.g. INV-')),
              const SizedBox(width: 12),
              Expanded(
                child: TField(
                  label: 'Next invoice number',
                  controller: _nextInvoiceNumber,
                  keyboard: TextInputType.number,
                ),
              ),
            ]),
            const SizedBox(height: 20),
            _section('Fiscal year'),
            Labeled(
              label: 'Fiscal year start month',
              child: DropdownButtonFormField<int>(
                initialValue: org.fiscalYearStartMonth,
                items: [
                  for (int m = 1; m <= 12; m++) DropdownMenuItem(value: m, child: Text(_months[m - 1])),
                ],
                onChanged: (v) => setState(() => org.fiscalYearStartMonth = v ?? 1),
              ),
            ),
            const SizedBox(height: 20),
            _section('Workforce & Timesheets'),
            Row(children: [
              Expanded(
                child: TField(
                  label: 'Standard hours per day',
                  controller: _stdHoursPerDay,
                  keyboard: const TextInputType.numberWithOptions(decimal: true),
                  hint: 'e.g. 8.0',
                  suffix: const Padding(
                    padding: EdgeInsets.only(right: 8),
                    child: Center(widthFactor: 1, child: Text('hrs/day', style: TextStyle(fontSize: 12, color: Colors.grey))),
                  ),
                ),
              ),
              const SizedBox(width: 12),
              Expanded(
                child: TField(
                  label: 'Standard hours per week',
                  controller: _stdHoursPerWeek,
                  keyboard: const TextInputType.numberWithOptions(decimal: true),
                  hint: 'e.g. 40.0',
                  suffix: const Padding(
                    padding: EdgeInsets.only(right: 8),
                    child: Center(widthFactor: 1, child: Text('hrs/week', style: TextStyle(fontSize: 12, color: Colors.grey))),
                  ),
                ),
              ),
            ]),
            const SizedBox(height: 6),
            Text(
              'Daily hours logged beyond this threshold automatically calculate as Overtime (e.g. 9 hours logged = 8 regular + 1 overtime).',
              style: TextStyle(fontSize: 11.5, color: AppTheme.muted),
            ),
          ],
        ),
      ),
    );
  }

  Widget _section(String title) => Padding(
        padding: const EdgeInsets.only(bottom: 12),
        child: Text(title.toUpperCase(),
            style: TextStyle(fontSize: 11, fontWeight: FontWeight.w700, letterSpacing: 0.8, color: AppTheme.muted)),
      );
}
