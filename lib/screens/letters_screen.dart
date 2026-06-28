import 'package:flutter/material.dart';
import '../models/models.dart';
import '../services/database.dart';
import '../services/pdf_saver.dart';
import '../services/pdf_service.dart';
import '../widgets/common.dart';

class LettersScreen extends StatefulWidget {
  const LettersScreen({super.key});
  @override
  State<LettersScreen> createState() => _LettersScreenState();
}

class _LettersScreenState extends State<LettersScreen> {
  LetterType _type = LetterType.experience;

  final _employee = TextEditingController();
  final _position = TextEditingController();
  final _company = TextEditingController();
  final _hr = TextEditingController();
  final _details = TextEditingController();
  final _newSalary = TextEditingController();
  final _newRole = TextEditingController();
  DateTime _joiningDate = DateTime.now().subtract(const Duration(days: 365));
  DateTime _lastDay = DateTime.now();
  DateTime _issueDate = DateTime.now();
  Organization? _org;
  bool _busy = false;

  @override
  void initState() {
    super.initState();
    _loadOrg();
  }

  Future<void> _loadOrg() async {
    try {
      final org = await Database.getOrganization();
      if (!mounted || org == null) return;
      setState(() {
        _org = org;
        if (_company.text.isEmpty) _company.text = org.name;
      });
    } catch (_) {
    }
  }

  @override
  void dispose() {
    for (final c in [
      _employee,
      _position,
      _company,
      _hr,
      _details,
      _newSalary,
      _newRole
    ]) {
      c.dispose();
    }
    super.dispose();
  }

  bool get _showEmploymentDates => {
        LetterType.experience,
        LetterType.relieving,
        LetterType.termination,
      }.contains(_type);

  bool get _showSalary => _type == LetterType.salaryRevision;
  bool get _showNewRole => _type == LetterType.promotion;

  String get _detailsLabel => switch (_type) {
        LetterType.warning => 'Reason for warning',
        LetterType.termination => 'Reason for termination',
        LetterType.appreciation => 'What they did exceptionally well',
        LetterType.recommendation => 'Context / strengths to highlight',
        LetterType.promotion => 'Context / reason for promotion',
        LetterType.salaryRevision => 'Context / reason for revision',
        _ => 'Additional notes (optional)',
      };

  @override
  Widget build(BuildContext context) {
    return ModulePage(
      title: 'Letter Generator',
      subtitle: 'Generate any common business letter as a PDF.',
      body: Column(
        children: [
          SectionCard(
            title: 'Letter type',
            child: DropdownButtonFormField<LetterType>(
              value: _type,
              isExpanded: true,
              items: [
                for (final t in LetterType.values)
                  DropdownMenuItem(value: t, child: Text(t.label)),
              ],
              onChanged: (v) => setState(() => _type = v ?? _type),
            ),
          ),
          const SizedBox(height: 16),
          SectionCard(
            title: 'Recipient',
            child: Column(
              children: [
                Row(
                  children: [
                    Expanded(
                      child: TField(
                          label: 'Employee name',
                          controller: _employee),
                    ),
                    const SizedBox(width: 12),
                    Expanded(
                      child: TField(
                          label: 'Position', controller: _position),
                    ),
                  ],
                ),
                if (_showEmploymentDates) ...[
                  const SizedBox(height: 12),
                  Row(
                    children: [
                      Expanded(
                        child: DateField(
                          label: 'Joining date',
                          value: _joiningDate,
                          onChanged: (d) =>
                              setState(() => _joiningDate = d),
                        ),
                      ),
                      const SizedBox(width: 12),
                      Expanded(
                        child: DateField(
                          label: 'Last working day',
                          value: _lastDay,
                          onChanged: (d) => setState(() => _lastDay = d),
                        ),
                      ),
                    ],
                  ),
                ],
                if (_showNewRole) ...[
                  const SizedBox(height: 12),
                  TField(label: 'New role / title', controller: _newRole),
                ],
                if (_showSalary) ...[
                  const SizedBox(height: 12),
                  TField(
                      label: 'New annual salary',
                      controller: _newSalary,
                      keyboard: TextInputType.number),
                ],
              ],
            ),
          ),
          const SizedBox(height: 16),
          SectionCard(
            title: 'Details',
            child: Column(
              children: [
                TField(
                    label: _detailsLabel,
                    controller: _details,
                    lines: 4),
                const SizedBox(height: 12),
                Row(
                  children: [
                    Expanded(
                      child: DateField(
                        label: 'Issue date',
                        value: _issueDate,
                        onChanged: (d) =>
                            setState(() => _issueDate = d),
                      ),
                    ),
                    const SizedBox(width: 12),
                    Expanded(
                      child: TField(
                          label: 'Company name', controller: _company),
                    ),
                  ],
                ),
                const SizedBox(height: 12),
                TField(
                    label: 'HR / signatory name', controller: _hr),
              ],
            ),
          ),
          const SizedBox(height: 24),
          Align(
            alignment: Alignment.centerRight,
            child: SizedBox(
              width: 220,
              child: ElevatedButton.icon(
                onPressed: _busy ? null : _generate,
                icon: _busy
                    ? const SizedBox(
                        width: 16,
                        height: 16,
                        child: CircularProgressIndicator(
                            strokeWidth: 2, color: Colors.white))
                    : const Icon(Icons.picture_as_pdf_outlined, size: 18),
                label: Text(_busy ? 'Generating…' : 'Generate PDF'),
              ),
            ),
          ),
        ],
      ),
    );
  }

  Future<void> _generate() async {
    setState(() => _busy = true);
    try {
      final data = <String, dynamic>{
        'employee_name': _employee.text,
        'position': _position.text,
        'company_name': _company.text,
        'hr_name': _hr.text,
        'details': _details.text,
        'issue_date': _issueDate.toIso8601String(),
        if (_showEmploymentDates) ...{
          'joining_date': _joiningDate.toIso8601String(),
          'last_working_day': _lastDay.toIso8601String(),
        },
        if (_showNewRole) 'new_role': _newRole.text,
        if (_showSalary)
          'new_salary': double.tryParse(_newSalary.text) ?? 0,
      };
      final org = _org ?? Organization(name: _company.text);
      final bytes = await PdfService.letter(org, _type, data);
      final safe = _employee.text.isEmpty
          ? 'letter'
          : _employee.text.replaceAll(RegExp(r'\s+'), '_');
      final path = await PdfSaver.saveAndOpen(
          bytes, '${_type.name}_$safe.pdf');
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
