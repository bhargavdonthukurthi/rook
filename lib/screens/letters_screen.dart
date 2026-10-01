import 'dart:convert';
import 'package:flutter/material.dart';
import 'package:intl/intl.dart';
import '../models/models.dart';
import '../services/database.dart';
import '../services/pdf_saver.dart';
import '../services/pdf_service.dart';
import '../services/session.dart';
import '../theme/app_theme.dart';
import '../theme/tokens.dart';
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
  final _clientName = TextEditingController();
  final _project = TextEditingController();
  final _poBox = TextEditingController();
  final _attn = TextEditingController();
  final Set<int> _selectedWorkerIds = {};

  DateTime _joiningDate = DateTime.now().subtract(const Duration(days: 365));
  DateTime _lastDay = DateTime.now();
  DateTime _issueDate = DateTime.now();
  Organization? _org;
  String _pdfLayout = 'letterhead';
  bool _busy = false;

  List<Employee> _employees = [];
  Employee? _selectedEmployee;
  bool _showHistory = false;

  @override
  void initState() {
    super.initState();
    _loadOrg();
    _loadEmployees();
  }

  Future<void> _loadEmployees() async {
    try {
      final list = await Database.listEmployees();
      if (!mounted) return;
      setState(() {
        _employees = list;
        // Auto-select all employees with valid IDs by default for convenience
        _selectedWorkerIds.addAll(list.where((e) => e.id != null).map((e) => e.id!));
      });
    } catch (_) {}
  }

  Future<void> _loadOrg() async {
    try {
      final org = await Database.getOrganization();
      if (!mounted || org == null) return;
      setState(() {
        _org = org;
        if (org.defaultPdfTemplate.isNotEmpty) {
          _pdfLayout = org.defaultPdfTemplate;
        }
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
      _newRole,
      _clientName,
      _project,
      _poBox,
      _attn,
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
    final isWide = MediaQuery.of(context).size.width >= AppMobile.mediumMax;
    return ModulePage(
      title: 'Letter Generator',
      subtitle: 'Generate any common business letter as a PDF.',
      body: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Row(
            children: [
              ChoiceChip(
                label: const Text('Generator'),
                selected: !_showHistory,
                onSelected: (val) => setState(() => _showHistory = false),
              ),
              const SizedBox(width: 8),
              ChoiceChip(
                label: const Text('History'),
                selected: _showHistory,
                onSelected: (val) => setState(() => _showHistory = true),
              ),
            ],
          ),
          const SizedBox(height: 20),
          if (_showHistory)
            FutureBuilder<List<LetterRecord>>(
              future: Database.listLetters(),
              builder: (context, snap) {
                if (snap.connectionState != ConnectionState.done) {
                  return const Center(
                    child: Padding(
                      padding: EdgeInsets.all(40.0),
                      child: CircularProgressIndicator(),
                    ),
                  );
                }
                final list = snap.data ?? [];
                if (list.isEmpty) {
                  return SectionCard(
                    child: Padding(
                      padding: const EdgeInsets.all(40.0),
                      child: Center(
                        child: Text(
                          'No letter history found.',
                          style: TextStyle(color: AppTheme.muted),
                        ),
                      ),
                    ),
                  );
                }
                return ListView.builder(
                  shrinkWrap: true,
                  physics: const NeverScrollableScrollPhysics(),
                  itemCount: list.length,
                  itemBuilder: (context, index) {
                    final item = list[index];
                    return Padding(
                      padding: const EdgeInsets.only(bottom: 12),
                      child: SectionCard(
                        child: ListTile(
                          dense: true,
                          contentPadding: EdgeInsets.zero,
                          leading: Icon(
                            item.letterType == 'offer'
                                ? Icons.mail_rounded
                                : Icons.article_rounded,
                            size: 20,
                          ),
                          title: Text('${item.candidateName} — ${item.subject}'),
                          subtitle: Text(
                              'Issued on ${DateFormat.yMMMd().format(item.issueDate)} by ${item.signatoryName}'),
                          trailing: Row(
                            mainAxisSize: MainAxisSize.min,
                            children: [
                              if (item.storageKey != null)
                                IconButton(
                                  icon: const Icon(Icons.download_rounded, size: 18),
                                  tooltip: 'Download / View PDF',
                                  onPressed: () async {
                                    try {
                                      final bytes = await Database.downloadLetterPdf(item.id!);
                                      final path = await PdfSaver.saveAndOpen(
                                          bytes, '${item.letterType}_${item.id}.pdf');
                                      if (context.mounted) {
                                        showSnack(context, 'Opened PDF: $path');
                                      }
                                    } catch (e) {
                                      if (context.mounted) {
                                        showSnack(context, 'Error loading PDF: $e');
                                      }
                                    }
                                  },
                                ),
                              IconButton(
                                icon: Icon(Icons.delete_outline_rounded, color: AppTheme.danger, size: 18),
                                onPressed: () async {
                                  try {
                                    await Database.deleteLetter(item.id!);
                                    setState(() {});
                                    if (context.mounted) {
                                      showSnack(context, 'Letter record deleted');
                                    }
                                  } catch (e) {
                                    if (context.mounted) {
                                      showSnack(context, 'Error deleting record: $e');
                                    }
                                  }
                                },
                              ),
                            ],
                          ),
                        ),
                      ),
                    );
                  },
                );
              },
            )
          else ...[
            SectionCard(
              title: 'Letter type',
              child: DropdownButtonFormField<LetterType>(
                initialValue: _type,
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
              title: 'Template / Letterhead',
              subtitle: 'Select company letterhead or modern minimal layout',
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  SegmentedButton<String>(
                    segments: const [
                      ButtonSegment(
                        value: 'letterhead',
                        icon: Icon(Icons.branding_watermark_outlined, size: 16),
                        label: Text('Official Letterhead'),
                      ),
                      ButtonSegment(
                        value: 'modern',
                        icon: Icon(Icons.article_outlined, size: 16),
                        label: Text('Modern Clean'),
                      ),
                    ],
                    selected: {_pdfLayout},
                    onSelectionChanged: (val) => setState(() => _pdfLayout = val.first),
                  ),
                  if (_pdfLayout == 'letterhead' && (_org?.letterheadUrl.isEmpty ?? true)) ...[
                    const SizedBox(height: 8),
                    Text(
                      'No letterhead image uploaded in Organization Settings. It will use the company branding header.',
                      style: TextStyle(fontSize: 12, color: AppTheme.muted),
                    ),
                  ],
                ],
              ),
            ),
            const SizedBox(height: 16),
          if (_type == LetterType.undertaking) ...[
            const SizedBox(height: 16),
            SectionCard(
              title: 'Undertaking Details',
              child: Column(
                children: [
                  TField(
                    label: 'Client / Contractor Name (To M/S)',
                    controller: _clientName,
                  ),
                  const SizedBox(height: 12),
                  pairedFields(
                    isWide,
                    TField(
                      label: 'Project Name',
                      controller: _project,
                    ),
                    TField(
                      label: 'P.O. Box No',
                      controller: _poBox,
                    ),
                  ),
                  const SizedBox(height: 12),
                  pairedFields(
                    isWide,
                    TField(
                      label: 'Attention (e.g. Safety Manager)',
                      controller: _attn,
                    ),
                    DateField(
                      label: 'Letter Date',
                      value: _issueDate,
                      onChanged: (d) => setState(() => _issueDate = d),
                    ),
                  ),
                ],
              ),
            ),
            const SizedBox(height: 16),
            SectionCard(
              title: 'Select Workers (${_selectedWorkerIds.length} Selected)',
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Row(
                    mainAxisAlignment: MainAxisAlignment.end,
                    children: [
                      TextButton(
                        onPressed: () {
                          setState(() {
                            _selectedWorkerIds.addAll(_employees.where((e) => e.id != null).map((e) => e.id!));
                          });
                        },
                        child: const Text('Select All'),
                      ),
                      TextButton(
                        onPressed: () {
                          setState(() {
                            _selectedWorkerIds.clear();
                          });
                        },
                        child: const Text('Clear All'),
                      ),
                    ],
                  ),
                  const SizedBox(height: 8),
                  if (_employees.isEmpty)
                    const Padding(
                      padding: EdgeInsets.all(16.0),
                      child: Text('No employees found. Please go to Employees tab to import or add workers.'),
                    )
                  else
                    ..._employees.map((emp) {
                      final isSelected = emp.id != null && _selectedWorkerIds.contains(emp.id);
                      return CheckboxListTile(
                        dense: true,
                        value: isSelected,
                        title: Text('${emp.name} (${emp.role})'),
                        subtitle: Text(
                          'EID/Passport: ${emp.passportNumber.isNotEmpty ? emp.passportNumber : emp.nationalId} • Nationality: ${emp.nationality}',
                        ),
                        onChanged: (val) {
                          if (emp.id == null) return;
                          setState(() {
                            if (val == true) {
                              _selectedWorkerIds.add(emp.id!);
                            } else {
                              _selectedWorkerIds.remove(emp.id!);
                            }
                          });
                        },
                      );
                    }),
                ],
              ),
            ),
          ] else ...[
            const SizedBox(height: 16),
            SectionCard(
              title: 'Recipient',
              child: Column(
                children: [
                  DropdownButtonFormField<Employee?>(
                    initialValue: _selectedEmployee,
                    decoration: const InputDecoration(
                      labelText: 'Select existing employee profile (optional)',
                      isDense: true,
                    ),
                    items: [
                      const DropdownMenuItem<Employee?>(
                        value: null,
                        child: Text('Custom recipient / Enter details manually'),
                      ),
                      ..._employees.map((e) => DropdownMenuItem<Employee?>(
                            value: e,
                            child: Text('${e.name} (${e.role})'),
                          )),
                    ],
                    onChanged: (e) {
                      setState(() {
                        _selectedEmployee = e;
                        if (e != null) {
                          _employee.text = e.name;
                          _position.text = e.role;
                          _joiningDate = e.joiningDate;
                        }
                      });
                    },
                  ),
                  const SizedBox(height: 16),
                  pairedFields(
                    isWide,
                    TField(
                        label: 'Employee name',
                        controller: _employee,
                        onChanged: (v) {
                          if (_selectedEmployee != null && _selectedEmployee!.name != v) {
                            setState(() => _selectedEmployee = null);
                          }
                        }),
                    TField(
                        label: 'Position',
                        controller: _position,
                        onChanged: (v) {
                          if (_selectedEmployee != null && _selectedEmployee!.role != v) {
                            setState(() => _selectedEmployee = null);
                          }
                        }),
                  ),
                  if (_showEmploymentDates) ...[
                    const SizedBox(height: 12),
                    pairedFields(
                      isWide,
                      DateField(
                        label: 'Joining date',
                        value: _joiningDate,
                        onChanged: (d) =>
                            setState(() => _joiningDate = d),
                      ),
                      DateField(
                        label: 'Last working day',
                        value: _lastDay,
                        onChanged: (d) => setState(() => _lastDay = d),
                      ),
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
                  pairedFields(
                    isWide,
                    DateField(
                      label: 'Issue date',
                      value: _issueDate,
                      onChanged: (d) =>
                          setState(() => _issueDate = d),
                    ),
                    TField(
                        label: 'Company name', controller: _company),
                  ),
                  const SizedBox(height: 12),
                  TField(
                      label: 'HR / signatory name', controller: _hr),
                ],
              ),
            ),
          ],
          const SizedBox(height: 24),
          primaryActionButton(
            isWide,
            ElevatedButton.icon(
              onPressed: _busy ? null : _generate,
              icon: _busy
                  ? const SizedBox(
                      width: 16,
                      height: 16,
                      child: CircularProgressIndicator(
                          strokeWidth: 2, color: Colors.white))
                  : const Icon(Icons.picture_as_pdf_rounded, size: 18),
              label: Text(_busy ? 'Generating…' : 'Generate PDF'),
            ),
          ),
          ]
        ],
      ),
    );
  }

  Future<void> _generate() async {
    if (_type == LetterType.undertaking) {
      if (_clientName.text.trim().isEmpty) {
        showSnack(context, 'Contractor / Client name (To M/S) is required');
        return;
      }
      final selectedList = _employees.where((e) => e.id != null && _selectedWorkerIds.contains(e.id)).toList();
      if (selectedList.isEmpty) {
        showSnack(context, 'Please select at least one worker');
        return;
      }
      setState(() => _busy = true);
      try {
        // The list may hold masked records; letters must carry the real numbers (or leave them blank, never a placeholder).
        final printable = await Database.revealForDocuments(selectedList);
        final withoutId = printable.where((e) => e.piiHidden).length;
        if (withoutId > 0 && mounted) {
          final go = await showDialog<bool>(
            context: context,
            builder: (ctx) => AlertDialog(
              title: const Text('ID numbers are hidden'),
              content: Text('For your role the ID / passport number of $withoutId worker(s) is hidden, so it will be left blank on '
                  'this letter. Ask an owner or admin to generate it if the numbers are needed.'),
              actions: [
                TextButton(onPressed: () => Navigator.pop(ctx, false), child: const Text('Cancel')),
                FilledButton(onPressed: () => Navigator.pop(ctx, true), child: const Text('Generate anyway')),
              ],
            ),
          );
          if (go != true) {
            if (mounted) setState(() => _busy = false);
            return;
          }
        }
        final org = _org ?? Organization(name: _company.text);
        final undertaking = UndertakingLetter(
          clientName: _clientName.text.trim(),
          project: _project.text.trim(),
          poBox: _poBox.text.trim(),
          attn: _attn.text.trim(),
          issueDate: _issueDate,
          selectedEmployees: printable,
          companyName: org.name,
          hrName: _hr.text,
        );

        final bytes = await PdfService.undertakingLetter(org, undertaking, pdfLayout: _pdfLayout);
        final safe = _clientName.text.replaceAll(RegExp(r'[^a-zA-Z0-9_\-]'), '_');
        final letter = LetterRecord(
          orgId: Session.requireOrgId(),
          candidateName: _clientName.text,
          letterType: _type.name,
          issueDate: _issueDate,
          subject: 'Undertaking Letter',
          signatoryName: _hr.text,
          signatoryTitle: 'Management',
          details: 'Undertaking for ${selectedList.length} workers - Project: ${_project.text}',
          metaJson: jsonEncode({
            'client_name': _clientName.text,
            'project': _project.text,
            'po_box': _poBox.text,
            'attn': _attn.text,
            'worker_count': selectedList.length,
            'pdf_layout': _pdfLayout,
          }),
        );
        await Database.uploadLetter(
          letter: letter, pdfBytes: bytes, filename: 'undertaking_$safe.pdf',
        );
        final path = await PdfSaver.saveAndOpen(bytes, 'undertaking_$safe.pdf');
        if (!mounted) return;
        showSnack(context, 'Undertaking Letter generated & saved to $path');
      } catch (e) {
        if (!mounted) return;
        showSnack(context, 'Error: $e');
      } finally {
        if (mounted) setState(() => _busy = false);
      }
      return;
    }
    if (_employee.text.trim().isEmpty) {
      showSnack(context, 'Employee name is required');
      return;
    }
    setState(() => _busy = true);
    try {
      final data = <String, dynamic>{
        'employee_name': _employee.text,
        'position': _position.text,
        'company_name': _company.text,
        'hr_name': _hr.text,
        'details': _details.text,
        'issue_date': _issueDate.toIso8601String(),
        'pdf_layout': _pdfLayout,
        if (_showEmploymentDates) ...{
          'joining_date': _joiningDate.toIso8601String(),
          'last_working_day': _lastDay.toIso8601String(),
        },
        if (_showNewRole) 'new_role': _newRole.text,
        if (_showSalary)
          'new_salary': double.tryParse(_newSalary.text) ?? 0,
      };
      // 1. Generate PDF bytes
      final org = _org ?? Organization(name: _company.text);
      final bytes = await PdfService.letter(org, _type, data, pdfLayout: _pdfLayout);
      
      // 2. Archive the rendered PDF through the authenticated API.
      final safe = _employee.text.replaceAll(RegExp(r'[^a-zA-Z0-9_\-]'), '_');

      // 3. Save LetterRecord and optional employee attachment atomically.
      final letter = LetterRecord(
        orgId: Session.requireOrgId(),
        employeeId: _selectedEmployee?.id,
        candidateName: _employee.text,
        letterType: _type.name,
        issueDate: _issueDate,
        subject: PdfService.subjectFor(_type),
        signatoryName: _hr.text,
        signatoryTitle: 'Human Resources',
        details: _details.text,
        metaJson: jsonEncode(data),
      );
      await Database.uploadLetter(
        letter: letter, pdfBytes: bytes, filename: '${_type.name}_$safe.pdf',
      );

      // 4. Save and open locally
      final path = await PdfSaver.saveAndOpen(bytes, '${_type.name}_$safe.pdf');
      if (!mounted) return;
      showSnack(context, 'Letter generated, saved in history & saved to $path');
    } catch (e) {
      if (!mounted) return;
      showSnack(context, 'Error: $e');
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }
}
