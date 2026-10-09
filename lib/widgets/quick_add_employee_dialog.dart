import 'package:flutter/material.dart';

import '../models/models.dart';
import '../services/session.dart';
import '../theme/app_theme.dart';
import 'common.dart';

/// Streamlined 6-field quick creation dialog for new employees & contractors.
/// Enables adding staff in under 15 seconds while offering an escape hatch to the
/// comprehensive multi-section form.
class QuickAddEmployeeDialog extends StatefulWidget {
  final VoidCallback? onOpenFullForm;

  const QuickAddEmployeeDialog({
    super.key,
    this.onOpenFullForm,
  });

  @override
  State<QuickAddEmployeeDialog> createState() => _QuickAddEmployeeDialogState();
}

class _QuickAddEmployeeDialogState extends State<QuickAddEmployeeDialog> {
  final _formKey = GlobalKey<FormState>();

  final _nameController = TextEditingController();
  final _emailController = TextEditingController();
  final _roleController = TextEditingController();
  final _deptController = TextEditingController();
  final _salaryController = TextEditingController();

  DateTime _joiningDate = DateTime.now();
  String _workerType = 'employee';
  late String _currency = Session.currency.isNotEmpty ? Session.currency : 'USD';

  final List<String> _currencyOptions = const [
    'USD', 'AED', 'EUR', 'GBP', 'INR', 'SAR', 'CAD', 'AUD', 'SGD', 'QAR',
  ];

  @override
  void dispose() {
    _nameController.dispose();
    _emailController.dispose();
    _roleController.dispose();
    _deptController.dispose();
    _salaryController.dispose();
    super.dispose();
  }

  void _submit() {
    final name = _nameController.text.trim();
    if (name.isEmpty) {
      showSnack(context, 'Full name is required');
      return;
    }

    final nameParts = name.split(RegExp(r'\s+'));
    final firstName = nameParts.first;
    final lastName = nameParts.length > 1 ? nameParts.sublist(1).join(' ') : '';
    final salaryVal = double.tryParse(_salaryController.text.trim()) ?? 0.0;

    final employee = Employee(
      name: name,
      firstName: firstName,
      lastName: lastName,
      email: _emailController.text.trim(),
      role: _roleController.text.trim(),
      department: _deptController.text.trim(),
      joiningDate: _joiningDate,
      salary: salaryVal,
      status: 'Active',
      workerType: _workerType,
      metaJson: {
        'first_name': firstName,
        'last_name': lastName,
        'worker_type': _workerType,
        'currency': _currency,
      },
    );

    Navigator.of(context).pop(employee);
  }

  @override
  Widget build(BuildContext context) {
    return ResponsiveDialogShell(
      title: Row(
        children: [
          Container(
            padding: const EdgeInsets.all(6),
            decoration: BoxDecoration(
              color: AppTheme.accent.withOpacity(0.1),
              borderRadius: BorderRadius.circular(6),
            ),
            child: Icon(Icons.flash_on_rounded, size: 18, color: AppTheme.accent),
          ),
          const SizedBox(width: 10),
          Text(
            'Quick Add Staff',
            style: Theme.of(context).textTheme.titleMedium?.copyWith(fontWeight: FontWeight.w700),
          ),
        ],
      ),
      footer: Row(
        mainAxisAlignment: MainAxisAlignment.spaceBetween,
        children: [
          if (widget.onOpenFullForm != null)
            TextButton.icon(
              onPressed: () {
                Navigator.of(context).pop();
                widget.onOpenFullForm!();
              },
              icon: const Icon(Icons.tune_rounded, size: 15),
              label: const Text('Open Detailed Form'),
            )
          else
            const SizedBox.shrink(),
          Row(
            children: [
              OutlinedButton(
                onPressed: () => Navigator.of(context).pop(),
                child: const Text('Cancel'),
              ),
              const SizedBox(width: 10),
              ElevatedButton.icon(
                onPressed: _submit,
                icon: const Icon(Icons.check_rounded, size: 16),
                label: const Text('Add Staff'),
              ),
            ],
          ),
        ],
      ),
      body: Form(
        key: _formKey,
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            // Worker Type Segmented Switch
            Labeled(
              label: 'Staff Category',
              child: SegmentedButton<String>(
                segments: const [
                  ButtonSegment<String>(
                    value: 'employee',
                    label: Text('Direct Employee'),
                    icon: Icon(Icons.badge_outlined, size: 16),
                  ),
                  ButtonSegment<String>(
                    value: 'contractor',
                    label: Text('Contractor / Freelancer'),
                    icon: Icon(Icons.handshake_outlined, size: 16),
                  ),
                ],
                selected: {_workerType},
                onSelectionChanged: (set) => setState(() => _workerType = set.first),
              ),
            ),
            const SizedBox(height: 16),

            // 1. Full Name (Required)
            TField(
              label: 'Full Name *',
              controller: _nameController,
              hint: 'e.g. Zaid Khan',
            ),
            const SizedBox(height: 12),

            // 2. Work Email
            TField(
              label: 'Work Email',
              controller: _emailController,
              hint: 'e.g. zaid@company.com',
              keyboard: TextInputType.emailAddress,
            ),
            const SizedBox(height: 12),

            // 3. Role & 4. Department
            Row(
              children: [
                Expanded(
                  child: TField(
                    label: 'Job Title / Role',
                    controller: _roleController,
                    hint: 'e.g. Senior Estimator',
                  ),
                ),
                const SizedBox(width: 12),
                Expanded(
                  child: TField(
                    label: 'Department',
                    controller: _deptController,
                    hint: 'e.g. Operations',
                  ),
                ),
              ],
            ),
            const SizedBox(height: 12),

            // 5. Joining Date
            DateField(
              label: 'Joining Date',
              value: _joiningDate,
              onChanged: (date) => setState(() => _joiningDate = date),
            ),
            const SizedBox(height: 12),

            // 6. Base Salary & Currency
            Row(
              crossAxisAlignment: CrossAxisAlignment.end,
              children: [
                Expanded(
                  flex: 3,
                  child: TField(
                    label: 'Base Salary / Rate',
                    controller: _salaryController,
                    hint: 'e.g. 5000',
                    keyboard: const TextInputType.numberWithOptions(decimal: true),
                  ),
                ),
                const SizedBox(width: 12),
                Expanded(
                  flex: 2,
                  child: Labeled(
                    label: 'Currency',
                    child: DropdownButtonFormField<String>(
                      value: _currencyOptions.contains(_currency) ? _currency : _currencyOptions.first,
                      decoration: const InputDecoration(isDense: true),
                      items: _currencyOptions
                          .map((c) => DropdownMenuItem(value: c, child: Text(c)))
                          .toList(),
                      onChanged: (val) {
                        if (val != null) setState(() => _currency = val);
                      },
                    ),
                  ),
                ),
              ],
            ),
            const SizedBox(height: 8),
            Text(
              'Additional fields (banking, documents, emergency contacts, probation) can be configured in employee profile.',
              style: TextStyle(fontSize: 11.5, color: AppTheme.muted),
            ),
          ],
        ),
      ),
    );
  }
}
