import 'package:flutter/material.dart';
import '../../models/models.dart';
import '../../services/database.dart';
import '../../theme/app_theme.dart';
import '../../widgets/common.dart';

/// Reusable named tax rate presets (e.g. "VAT 5%") so quotes/invoices pick a
/// preset instead of retyping a raw percentage each time.
class TaxesSection extends StatefulWidget {
  const TaxesSection({super.key});
  @override
  State<TaxesSection> createState() => _TaxesSectionState();
}

class _TaxesSectionState extends State<TaxesSection> {
  Future<List<TaxRate>>? _future;

  @override
  void initState() {
    super.initState();
    _reload();
  }

  void _reload() => setState(() {
        _future = Database.listTaxRates();
      });

  Future<void> _addOrEdit([TaxRate? existing]) async {
    final result = await showDialog<TaxRate>(
      context: context,
      builder: (_) => _TaxRateDialog(existing: existing),
    );
    if (result == null) return;
    try {
      await Database.saveTaxRate(result);
      _reload();
      if (mounted) showSnack(context, existing == null ? 'Tax rate added' : 'Tax rate updated');
    } catch (e) {
      if (mounted) showSnack(context, 'Error: $e');
    }
  }

  Future<void> _delete(TaxRate rate) async {
    final ok = await showDialog<bool>(
      context: context,
      builder: (_) => AlertDialog(
        title: const Text('Delete tax rate?'),
        content: Text('Remove "${rate.name}" (${rate.percent.toStringAsFixed(1)}%)? This cannot be undone.'),
        actions: [
          TextButton(onPressed: () => Navigator.pop(context, false), child: const Text('Cancel')),
          ElevatedButton(onPressed: () => Navigator.pop(context, true), child: const Text('Delete')),
        ],
      ),
    );
    if (ok != true) return;
    try {
      await Database.deleteTaxRate(rate.id!);
      _reload();
      if (mounted) showSnack(context, 'Tax rate deleted');
    } catch (e) {
      if (mounted) showSnack(context, 'Error: $e');
    }
  }

  @override
  Widget build(BuildContext context) {
    return ModulePage(
      title: 'Taxes',
      subtitle: 'Named tax rate presets your team can pick on quotes and invoices.',
      actions: [
        ElevatedButton.icon(
          onPressed: () => _addOrEdit(),
          icon: const Icon(Icons.add, size: 18),
          label: const Text('Add tax rate'),
        ),
      ],
      body: FutureBuilder<List<TaxRate>>(
        future: _future,
        builder: (_, snap) {
          if (snap.connectionState != ConnectionState.done) {
            return const Padding(
              padding: EdgeInsets.all(80),
              child: Center(child: CircularProgressIndicator()),
            );
          }
          if (snap.hasError) {
            return Center(child: Text('Error: ${snap.error}', style: TextStyle(color: AppTheme.danger)));
          }
          final rates = snap.data ?? [];
          if (rates.isEmpty) {
            return Padding(
              padding: const EdgeInsets.all(60),
              child: Center(
                child: Column(
                  mainAxisSize: MainAxisSize.min,
                  children: [
                    Icon(Icons.percent_outlined, size: 48, color: AppTheme.muted),
                    const SizedBox(height: 12),
                    Text('No tax rates yet', style: TextStyle(fontSize: 16, color: AppTheme.muted)),
                  ],
                ),
              ),
            );
          }
          return Container(
            decoration: BoxDecoration(
              color: AppTheme.surface,
              borderRadius: BorderRadius.circular(12),
              border: Border.all(color: AppTheme.border),
            ),
            child: ListView.separated(
              shrinkWrap: true,
              physics: const NeverScrollableScrollPhysics(),
              itemCount: rates.length,
              separatorBuilder: (_, __) => Divider(height: 1, color: AppTheme.border),
              itemBuilder: (context, i) {
                final rate = rates[i];
                return ListTile(
                  contentPadding: const EdgeInsets.symmetric(horizontal: 20, vertical: 8),
                  title: Row(children: [
                    Text(rate.name, style: TextStyle(fontWeight: FontWeight.w700, fontSize: 14.5, color: AppTheme.text)),
                    if (rate.isDefault) ...[
                      const SizedBox(width: 10),
                      Container(
                        padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 2),
                        decoration: BoxDecoration(
                          color: AppTheme.successSoft,
                          borderRadius: BorderRadius.circular(6),
                          border: Border.all(color: AppTheme.success.withValues(alpha: 0.4)),
                        ),
                        child: Text('DEFAULT',
                            style: TextStyle(fontSize: 10.5, fontWeight: FontWeight.bold, color: AppTheme.success)),
                      ),
                    ],
                  ]),
                  subtitle: Text('${rate.percent.toStringAsFixed(1)}%', style: TextStyle(color: AppTheme.muted, fontSize: 13)),
                  trailing: PopupMenuButton<String>(
                    icon: const Icon(Icons.more_vert),
                    onSelected: (val) {
                      if (val == 'edit') _addOrEdit(rate);
                      if (val == 'delete') _delete(rate);
                    },
                    itemBuilder: (ctx) => [
                      const PopupMenuItem(
                        value: 'edit',
                        child: Row(children: [
                          Icon(Icons.edit_outlined, size: 18),
                          SizedBox(width: 8),
                          Text('Edit'),
                        ]),
                      ),
                      PopupMenuItem(
                        value: 'delete',
                        child: Row(children: [
                          Icon(Icons.delete_outline, size: 18, color: AppTheme.danger),
                          const SizedBox(width: 8),
                          Text('Delete', style: TextStyle(color: AppTheme.danger)),
                        ]),
                      ),
                    ],
                  ),
                );
              },
            ),
          );
        },
      ),
    );
  }
}

class _TaxRateDialog extends StatefulWidget {
  final TaxRate? existing;
  const _TaxRateDialog({this.existing});
  @override
  State<_TaxRateDialog> createState() => _TaxRateDialogState();
}

class _TaxRateDialogState extends State<_TaxRateDialog> {
  final _formKey = GlobalKey<FormState>();
  late final TextEditingController _name = TextEditingController(text: widget.existing?.name ?? '');
  late final TextEditingController _percent =
      TextEditingController(text: widget.existing == null ? '' : widget.existing!.percent.toString());
  late bool _isDefault = widget.existing?.isDefault ?? false;

  @override
  void dispose() {
    _name.dispose();
    _percent.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final isEdit = widget.existing != null;
    return AlertDialog(
      title: Text(isEdit ? 'Edit tax rate' : 'Add tax rate'),
      content: ConstrainedBox(
        constraints: const BoxConstraints(maxWidth: 380),
        child: Form(
          key: _formKey,
          child: Column(
            mainAxisSize: MainAxisSize.min,
            children: [
              TField(
                label: 'Name *',
                controller: _name,
                hint: 'e.g. VAT 5%, Zero-rated',
                validator: (v) => v == null || v.trim().isEmpty ? 'Required' : null,
              ),
              const SizedBox(height: 12),
              TField(
                label: 'Percent *',
                controller: _percent,
                keyboard: TextInputType.number,
                validator: (v) {
                  final parsed = double.tryParse(v ?? '');
                  if (parsed == null || parsed < 0 || parsed > 100) return 'Must be between 0 and 100';
                  return null;
                },
              ),
              const SizedBox(height: 4),
              CheckboxListTile(
                value: _isDefault,
                onChanged: (v) => setState(() => _isDefault = v ?? false),
                title: const Text('Default rate'),
                subtitle: const Text('Pre-selected on new quotes and invoices', style: TextStyle(fontSize: 12)),
                contentPadding: EdgeInsets.zero,
                controlAffinity: ListTileControlAffinity.leading,
              ),
            ],
          ),
        ),
      ),
      actions: [
        TextButton(onPressed: () => Navigator.pop(context), child: const Text('Cancel')),
        ElevatedButton(
          onPressed: () {
            if (_formKey.currentState!.validate()) {
              Navigator.pop(
                context,
                TaxRate(
                  id: widget.existing?.id,
                  name: _name.text.trim(),
                  percent: double.parse(_percent.text.trim()),
                  isDefault: _isDefault,
                ),
              );
            }
          },
          child: Text(isEdit ? 'Save' : 'Create'),
        ),
      ],
    );
  }
}
