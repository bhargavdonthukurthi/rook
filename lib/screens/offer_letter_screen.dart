import 'dart:convert';
import 'package:flutter/material.dart';
import '../models/models.dart';
import '../services/database.dart';
import '../services/oci_storage.dart';
import '../services/pdf_saver.dart';
import '../services/pdf_service.dart';
import '../services/session.dart';
import '../services/turso_client.dart';
import '../widgets/common.dart';

class OfferLetterScreen extends StatefulWidget {
  const OfferLetterScreen({super.key});
  @override
  State<OfferLetterScreen> createState() => _OfferLetterScreenState();
}

class _OfferLetterScreenState extends State<OfferLetterScreen> {
  final _o = OfferLetter();
  final _candidate = TextEditingController();
  final _candAddr = TextEditingController();
  final _position = TextEditingController();
  final _dept = TextEditingController();
  final _reportingTo = TextEditingController();
  final _company = TextEditingController();
  final _companyAddr = TextEditingController();
  final _hr = TextEditingController();
  final _salary = TextEditingController();
  Organization? _org;
  bool _busy = false;

  List<Employee> _employees = [];
  Employee? _selectedEmployee;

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
      setState(() => _employees = list);
    } catch (_) {}
  }

  Future<void> _loadOrg() async {
    try {
      final org = await Database.getOrganization();
      if (!mounted || org == null) return;
      setState(() {
        _org = org;
        if (_company.text.isEmpty) {
          _company.text = org.name;
          _o.companyName = org.name;
        }
        if (_companyAddr.text.isEmpty) {
          _companyAddr.text = org.address;
          _o.companyAddress = org.address;
        }
      });
    } catch (_) {
    }
  }

  @override
  void dispose() {
    for (final c in [
      _candidate,
      _candAddr,
      _position,
      _dept,
      _reportingTo,
      _company,
      _companyAddr,
      _hr,
      _salary
    ]) {
      c.dispose();
    }
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    return ModulePage(
      title: 'Offer Letter',
      subtitle: 'Generate a formal job offer letter as a PDF.',
      body: Column(
        children: [
          SectionCard(
            title: 'Candidate / Employee',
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
                      child: Text('New candidate / Enter details manually'),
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
                        _candidate.text = e.name;
                        _o.candidateName = e.name;
                        
                        _position.text = e.role;
                        _o.position = e.role;
                        
                        _dept.text = e.department;
                        _o.department = e.department;
                        
                        _salary.text = e.salary.toString();
                        _o.salary = e.salary;
                      }
                    });
                  },
                ),
                const SizedBox(height: 16),
                TField(
                    label: 'Full name',
                    controller: _candidate,
                    onChanged: (v) {
                      _o.candidateName = v;
                      if (_selectedEmployee != null && _selectedEmployee!.name != v) {
                        setState(() => _selectedEmployee = null);
                      }
                    }),
                const SizedBox(height: 12),
                TField(
                    label: 'Address',
                    controller: _candAddr,
                    lines: 2,
                    onChanged: (v) => _o.candidateAddress = v),
              ],
            ),
          ),
          const SizedBox(height: 16),
          SectionCard(
            title: 'Role & compensation',
            child: Column(
              children: [
                Row(
                  children: [
                    Expanded(
                      child: TField(
                          label: 'Position',
                          controller: _position,
                          onChanged: (v) => _o.position = v),
                    ),
                    const SizedBox(width: 12),
                    Expanded(
                      child: TField(
                          label: 'Department',
                          controller: _dept,
                          onChanged: (v) => _o.department = v),
                    ),
                  ],
                ),
                const SizedBox(height: 12),
                Row(
                  children: [
                    Expanded(
                      child: TField(
                          label: 'Reporting to',
                          controller: _reportingTo,
                          onChanged: (v) => _o.reportingTo = v),
                    ),
                    const SizedBox(width: 12),
                    Expanded(
                      child: DateField(
                          label: 'Start date',
                          value: _o.startDate,
                          onChanged: (d) =>
                              setState(() => _o.startDate = d)),
                    ),
                  ],
                ),
                const SizedBox(height: 12),
                TField(
                    label: 'Annual salary',
                    controller: _salary,
                    keyboard: TextInputType.number,
                    onChanged: (v) =>
                        _o.salary = double.tryParse(v) ?? 0),
              ],
            ),
          ),
          const SizedBox(height: 16),
          SectionCard(
            title: 'Company',
            child: Column(
              children: [
                TField(
                    label: 'Company name',
                    controller: _company,
                    onChanged: (v) => _o.companyName = v),
                const SizedBox(height: 12),
                TField(
                    label: 'Company address',
                    controller: _companyAddr,
                    lines: 2,
                    onChanged: (v) => _o.companyAddress = v),
                const SizedBox(height: 12),
                TField(
                    label: 'HR / signatory name',
                    controller: _hr,
                    onChanged: (v) => _o.hrName = v),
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
                label:
                    Text(_busy ? 'Generating…' : 'Generate PDF'),
              ),
            ),
          ),
        ],
      ),
    );
  }

  Future<void> _generate() async {
    if (_o.candidateName.trim().isEmpty) {
      showSnack(context, 'Candidate name is required');
      return;
    }
    setState(() => _busy = true);
    try {
      // 1. Generate PDF bytes
      final org = _org ??
          Organization(name: _o.companyName, address: _o.companyAddress);
      final bytes = await PdfService.offerLetter(org, _o);
      
      // 2. Upload to OCI Storage
      final safe = _o.candidateName.replaceAll(RegExp(r'[^a-zA-Z0-9_\-]'), '_');
      final timestamp = DateTime.now().millisecondsSinceEpoch;
      final ociKey = '${Session.requireOrgId()}/letters/offer_${safe}_$timestamp.pdf';
      await OciStorage.upload(key: ociKey, bytes: bytes);
      
      // 3. Save LetterRecord to Database
      final letter = LetterRecord(
        orgId: Session.requireOrgId(),
        employeeId: _selectedEmployee?.id,
        candidateName: _o.candidateName,
        letterType: 'offer',
        issueDate: DateTime.now(),
        subject: 'Offer of Employment',
        signatoryName: _o.hrName,
        signatoryTitle: 'Human Resources',
        details: 'Position: ${_o.position}, Department: ${_o.department}, Salary: ${_o.salary}',
        metaJson: jsonEncode({
          'candidateAddress': _o.candidateAddress,
          'position': _o.position,
          'department': _o.department,
          'reportingTo': _o.reportingTo,
          'startDate': _o.startDate.toIso8601String(),
          'salary': _o.salary,
        }),
        storageKey: ociKey,
      );
      await Database.createLetter(letter);

      // 4. Also add it as attachment to employee if selected
      if (_selectedEmployee != null && _selectedEmployee!.id != null) {
        await TursoClient.execute('''
          INSERT INTO attachments (org_id, owner_type, owner_id, filename, mime_type, size_bytes, bytes)
          VALUES (?, 'employee', ?, ?, 'application/pdf', ?, ?)
        ''', [Session.requireOrgId(), _selectedEmployee!.id, 'offer_$safe.pdf', bytes.length, bytes]);
      }

      // 5. Save and open locally
      final path = await PdfSaver.saveAndOpen(bytes, 'offer_$safe.pdf');
      if (!mounted) return;
      showSnack(context, 'Offer letter generated, saved in history & saved to $path');
    } catch (e) {
      if (!mounted) return;
      showSnack(context, 'Error: $e');
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }
}
