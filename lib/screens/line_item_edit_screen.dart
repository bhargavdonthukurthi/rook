import 'package:flutter/material.dart';
import 'package:intl/intl.dart';
import '../models/models.dart';
import '../theme/app_theme.dart';
import '../theme/tokens.dart';
import '../widgets/common.dart';

/// Dedicated dialog/screen for adding or editing a single invoice/quote line item.
/// Uses [ResponsiveDialogShell] to present as a centered modal dialog on desktop
/// and a full-screen form on mobile.
class LineItemEditScreen extends StatefulWidget {
  final LineItem? item;
  final String currencySymbol;
  final bool isNew;

  const LineItemEditScreen({
    super.key,
    this.item,
    this.currencySymbol = '₹',
    this.isNew = false,
  });

  @override
  State<LineItemEditScreen> createState() => _LineItemEditScreenState();
}

class _LineItemEditScreenState extends State<LineItemEditScreen> {
  final _formKey = GlobalKey<FormState>();

  late LineItemType _type;
  late final TextEditingController _descController;
  late final TextEditingController _qtyController;
  late final TextEditingController _priceController;

  bool get _isEditing => !widget.isNew && widget.item != null;

  @override
  void initState() {
    super.initState();
    final item = widget.item;
    _type = item?.type ?? LineItemType.standard;
    _descController = TextEditingController(text: item?.description ?? '');
    _qtyController = TextEditingController(
      text: item == null ? '1' : (item.quantity == 0 ? '1' : _formatNumber(item.quantity)),
    );
    _priceController = TextEditingController(
      text: item == null ? '' : (item.unitPrice == 0 ? '' : _formatNumber(item.unitPrice)),
    );
  }

  static String _formatNumber(double val) {
    if (val == val.roundToDouble()) {
      return val.toInt().toString();
    }
    return val.toString();
  }

  @override
  void dispose() {
    _descController.dispose();
    _qtyController.dispose();
    _priceController.dispose();
    super.dispose();
  }

  static double _cleanParse(String text) {
    final clean = text.replaceAll(RegExp(r'[^0-9.-]'), '');
    return double.tryParse(clean) ?? 0;
  }

  double get _qty => _cleanParse(_qtyController.text);
  double get _price => _cleanParse(_priceController.text);

  double get _calculatedTotal {
    switch (_type) {
      case LineItemType.descriptionOnly:
        return 0;
      case LineItemType.flatFee:
        return _price;
      case LineItemType.standard:
        return _qty * _price;
    }
  }

  void _save() {
    if (!_formKey.currentState!.validate()) return;

    final lineItem = widget.item ?? LineItem();
    lineItem.type = _type;
    lineItem.description = _descController.text.trim();
    lineItem.quantity = _type == LineItemType.standard ? _qty : (_type == LineItemType.flatFee ? 1 : 0);
    lineItem.unitPrice = _type == LineItemType.descriptionOnly ? 0 : _price;

    Navigator.pop(context, lineItem);
  }

  Widget _buildTypeOption({
    required LineItemType type,
    required String label,
    required IconData icon,
  }) {
    final isSelected = _type == type;
    return Material(
      color: isSelected ? AppTheme.accent.withOpacity(0.12) : AppTheme.subtle,
      borderRadius: BorderRadius.circular(8),
      child: InkWell(
        borderRadius: BorderRadius.circular(8),
        onTap: () {
          setState(() {
            _type = type;
            if (_type == LineItemType.flatFee && _qtyController.text.trim().isEmpty) {
              _qtyController.text = '1';
            }
          });
        },
        child: Container(
          padding: const EdgeInsets.symmetric(vertical: 10, horizontal: 8),
          decoration: BoxDecoration(
            borderRadius: BorderRadius.circular(8),
            border: Border.all(
              color: isSelected ? AppTheme.accent : AppTheme.border,
              width: isSelected ? 1.5 : 1,
            ),
          ),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            children: [
              Icon(
                icon,
                size: 20,
                color: isSelected ? AppTheme.accent : AppTheme.muted,
              ),
              const SizedBox(height: 5),
              Text(
                label,
                style: TextStyle(
                  fontSize: 12,
                  fontWeight: isSelected ? FontWeight.w700 : FontWeight.w500,
                  color: isSelected ? AppTheme.accent : AppTheme.text,
                ),
                maxLines: 1,
                overflow: TextOverflow.ellipsis,
                textAlign: TextAlign.center,
              ),
            ],
          ),
        ),
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    final numFmt = NumberFormat.currency(symbol: widget.currencySymbol, decimalDigits: 2);

    return ResponsiveDialogShell(
      title: Row(
        children: [
          Container(
            padding: const EdgeInsets.all(8),
            decoration: BoxDecoration(
              color: AppTheme.accent.withOpacity(0.1),
              borderRadius: BorderRadius.circular(8),
            ),
            child: Icon(
              _isEditing ? Icons.edit_note_outlined : Icons.add_circle_outline,
              size: 20,
              color: AppTheme.accent,
            ),
          ),
          const SizedBox(width: 12),
          Text(
            _isEditing ? 'Edit Line Item' : 'Add Line Item',
            style: TextStyle(
              fontSize: 16,
              fontWeight: FontWeight.w700,
              color: AppTheme.text,
            ),
          ),
        ],
      ),
      footer: Row(
        mainAxisAlignment: MainAxisAlignment.end,
        children: [
          OutlinedButton(
            onPressed: () => Navigator.pop(context),
            style: OutlinedButton.styleFrom(
              padding: const EdgeInsets.symmetric(horizontal: 18, vertical: 12),
              shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(8)),
            ),
            child: const Text('Cancel'),
          ),
          const SizedBox(width: 12),
          ElevatedButton.icon(
            onPressed: _save,
            icon: const Icon(Icons.check, size: 18),
            label: Text(_isEditing ? 'Update Line Item' : 'Add to Invoice'),
            style: ElevatedButton.styleFrom(
              backgroundColor: AppTheme.accent,
              foregroundColor: Colors.white,
              padding: const EdgeInsets.symmetric(horizontal: 20, vertical: 12),
              shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(8)),
            ),
          ),
        ],
      ),
      body: Form(
        key: _formKey,
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            // Item Type Selector
            Container(
              decoration: BoxDecoration(
                color: AppTheme.surface,
                borderRadius: BorderRadius.circular(10),
                border: Border.all(color: AppTheme.border),
              ),
              padding: const EdgeInsets.all(AppSpace.md),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text(
                    'ITEM TYPE',
                    style: TextStyle(
                      fontSize: 11,
                      fontWeight: FontWeight.w700,
                      letterSpacing: 0.8,
                      color: AppTheme.muted,
                    ),
                  ),
                  const SizedBox(height: 10),
                  Row(
                    children: [
                      Expanded(
                        child: _buildTypeOption(
                          type: LineItemType.standard,
                          label: 'Standard',
                          icon: Icons.calculate_outlined,
                        ),
                      ),
                      const SizedBox(width: 8),
                      Expanded(
                        child: _buildTypeOption(
                          type: LineItemType.flatFee,
                          label: 'Flat Fee',
                          icon: Icons.monetization_on_outlined,
                        ),
                      ),
                      const SizedBox(width: 8),
                      Expanded(
                        child: _buildTypeOption(
                          type: LineItemType.descriptionOnly,
                          label: 'Text Only',
                          icon: Icons.notes_outlined,
                        ),
                      ),
                    ],
                  ),
                ],
              ),
            ),
            const SizedBox(height: 14),

            // Item Description Section
            Container(
              decoration: BoxDecoration(
                color: AppTheme.surface,
                borderRadius: BorderRadius.circular(10),
                border: Border.all(color: AppTheme.border),
              ),
              padding: const EdgeInsets.all(AppSpace.md),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text(
                    'DESCRIPTION & SPECIFICATION *',
                    style: TextStyle(
                      fontSize: 11,
                      fontWeight: FontWeight.w700,
                      letterSpacing: 0.8,
                      color: AppTheme.muted,
                    ),
                  ),
                  const SizedBox(height: 10),
                  TextFormField(
                    controller: _descController,
                    maxLines: null,
                    minLines: 2,
                    keyboardType: TextInputType.multiline,
                    decoration: InputDecoration(
                      hintText: 'e.g. Electrical conduits installation, Consulting hours...',
                      border: OutlineInputBorder(
                        borderRadius: BorderRadius.circular(8),
                        borderSide: BorderSide(color: AppTheme.border),
                      ),
                      enabledBorder: OutlineInputBorder(
                        borderRadius: BorderRadius.circular(8),
                        borderSide: BorderSide(color: AppTheme.border),
                      ),
                      filled: true,
                      fillColor: AppTheme.subtle,
                    ),
                    validator: (v) => (v == null || v.trim().isEmpty) ? 'Description is required' : null,
                  ),
                ],
              ),
            ),
            const SizedBox(height: 14),

            // Quantity & Pricing Section (only when not text-only)
            if (_type != LineItemType.descriptionOnly) ...[
              Container(
                decoration: BoxDecoration(
                  color: AppTheme.surface,
                  borderRadius: BorderRadius.circular(10),
                  border: Border.all(color: AppTheme.border),
                ),
                padding: const EdgeInsets.all(AppSpace.md),
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text(
                      _type == LineItemType.standard ? 'QUANTITY & RATE' : 'FIXED AMOUNT',
                      style: TextStyle(
                        fontSize: 11,
                        fontWeight: FontWeight.w700,
                        letterSpacing: 0.8,
                        color: AppTheme.muted,
                      ),
                    ),
                    const SizedBox(height: 12),
                    if (_type == LineItemType.standard) ...[
                      Row(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [
                          Expanded(
                            flex: 2,
                            child: Column(
                              crossAxisAlignment: CrossAxisAlignment.start,
                              children: [
                                Text('Quantity', style: TextStyle(fontSize: 12, color: AppTheme.muted)),
                                const SizedBox(height: 6),
                                TextFormField(
                                  controller: _qtyController,
                                  keyboardType: const TextInputType.numberWithOptions(decimal: true),
                                  decoration: InputDecoration(
                                    hintText: '1',
                                    isDense: true,
                                    border: OutlineInputBorder(
                                      borderRadius: BorderRadius.circular(8),
                                      borderSide: BorderSide(color: AppTheme.border),
                                    ),
                                    enabledBorder: OutlineInputBorder(
                                      borderRadius: BorderRadius.circular(8),
                                      borderSide: BorderSide(color: AppTheme.border),
                                    ),
                                  ),
                                  onChanged: (_) => setState(() {}),
                                  validator: (v) {
                                    if (v == null || v.trim().isEmpty) return 'Required';
                                    final clean = v.replaceAll(RegExp(r'[^0-9.-]'), '');
                                    final val = double.tryParse(clean);
                                    if (val == null) return 'Invalid';
                                    if (val <= 0) return '> 0';
                                    return null;
                                  },
                                ),
                              ],
                            ),
                          ),
                          const SizedBox(width: 12),
                          Expanded(
                            flex: 3,
                            child: Column(
                              crossAxisAlignment: CrossAxisAlignment.start,
                              children: [
                                Text('Unit Price (${widget.currencySymbol})', style: TextStyle(fontSize: 12, color: AppTheme.muted)),
                                const SizedBox(height: 6),
                                TextFormField(
                                  controller: _priceController,
                                  keyboardType: const TextInputType.numberWithOptions(decimal: true),
                                  decoration: InputDecoration(
                                    hintText: '0.00',
                                    prefixText: '${widget.currencySymbol} ',
                                    isDense: true,
                                    border: OutlineInputBorder(
                                      borderRadius: BorderRadius.circular(8),
                                      borderSide: BorderSide(color: AppTheme.border),
                                    ),
                                    enabledBorder: OutlineInputBorder(
                                      borderRadius: BorderRadius.circular(8),
                                      borderSide: BorderSide(color: AppTheme.border),
                                    ),
                                  ),
                                  onChanged: (_) => setState(() {}),
                                  validator: (v) {
                                    if (v == null || v.trim().isEmpty) return 'Required';
                                    final clean = v.replaceAll(RegExp(r'[^0-9.-]'), '');
                                    final val = double.tryParse(clean);
                                    if (val == null) return 'Invalid';
                                    if (val < 0) return '>= 0';
                                    return null;
                                  },
                                ),
                              ],
                            ),
                          ),
                        ],
                      ),
                    ] else ...[
                      Column(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [
                          Text('Flat Fee Amount (${widget.currencySymbol})', style: TextStyle(fontSize: 12, color: AppTheme.muted)),
                          const SizedBox(height: 6),
                          TextFormField(
                            controller: _priceController,
                            keyboardType: const TextInputType.numberWithOptions(decimal: true),
                            decoration: InputDecoration(
                              hintText: '0.00',
                              prefixText: '${widget.currencySymbol} ',
                              isDense: true,
                              border: OutlineInputBorder(
                                borderRadius: BorderRadius.circular(8),
                                borderSide: BorderSide(color: AppTheme.border),
                              ),
                              enabledBorder: OutlineInputBorder(
                                borderRadius: BorderRadius.circular(8),
                                borderSide: BorderSide(color: AppTheme.border),
                              ),
                            ),
                            onChanged: (_) => setState(() {}),
                            validator: (v) {
                              if (v == null || v.trim().isEmpty) return 'Required';
                              final clean = v.replaceAll(RegExp(r'[^0-9.-]'), '');
                              final val = double.tryParse(clean);
                              if (val == null) return 'Invalid';
                              if (val < 0) return '>= 0';
                              return null;
                            },
                          ),
                        ],
                      ),
                    ],

                    const SizedBox(height: 14),
                    const Divider(height: 1),
                    const SizedBox(height: 12),

                    // Live Calculation Banner
                    Row(
                      mainAxisAlignment: MainAxisAlignment.spaceBetween,
                      children: [
                        Column(
                          crossAxisAlignment: CrossAxisAlignment.start,
                          children: [
                            Text(
                              'LINE ITEM TOTAL',
                              style: TextStyle(
                                fontSize: 11,
                                fontWeight: FontWeight.w700,
                                letterSpacing: 0.8,
                                color: AppTheme.muted,
                              ),
                            ),
                            if (_type == LineItemType.standard && _qty > 0 && _price > 0)
                              Text(
                                '${_formatNumber(_qty)} × ${numFmt.format(_price)}',
                                style: TextStyle(fontSize: 11, color: AppTheme.muted),
                              ),
                          ],
                        ),
                        Text(
                          numFmt.format(_calculatedTotal),
                          style: TextStyle(
                            fontSize: 18,
                            fontWeight: FontWeight.w800,
                            color: AppTheme.accent,
                          ),
                        ),
                      ],
                    ),
                  ],
                ),
              ),
            ],
          ],
        ),
      ),
    );
  }
}
