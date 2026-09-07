import 'package:flutter/material.dart';
import 'package:intl/intl.dart';
import '../models/models.dart';
import '../theme/app_theme.dart';

/// Rounded white card with subtle border — the main container for form groups.
class SectionCard extends StatelessWidget {
  final String? title;
  final Widget child;
  final EdgeInsets padding;
  const SectionCard({
    super.key,
    this.title,
    required this.child,
    this.padding = const EdgeInsets.all(20),
  });

  @override
  Widget build(BuildContext context) {
    return Container(
      decoration: BoxDecoration(
        color: AppTheme.surface,
        borderRadius: BorderRadius.circular(12),
        border: Border.all(color: AppTheme.border),
      ),
      padding: padding,
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          if (title != null) ...[
            Text(title!, style: Theme.of(context).textTheme.titleMedium),
            const SizedBox(height: 14),
          ],
          child,
        ],
      ),
    );
  }
}

/// Standard page layout — title, subtitle, optional actions, and scrollable body.
class ModulePage extends StatelessWidget {
  final String title;
  final String? subtitle;
  final List<Widget>? actions;
  final Widget body;
  const ModulePage({
    super.key,
    required this.title,
    this.subtitle,
    this.actions,
    required this.body,
  });

  @override
  Widget build(BuildContext context) {
    return SingleChildScrollView(
      padding: const EdgeInsets.all(32),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Row(
            children: [
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text(
                      title,
                      style: Theme.of(context).textTheme.headlineSmall,
                    ),
                    if (subtitle != null) ...[
                      const SizedBox(height: 4),
                      Text(
                        subtitle!,
                        style: Theme.of(context).textTheme.bodySmall,
                      ),
                    ],
                  ],
                ),
              ),
              if (actions != null) ...actions!,
            ],
          ),
          const SizedBox(height: 24),
          body,
        ],
      ),
    );
  }
}

class Labeled extends StatelessWidget {
  final String label;
  final Widget child;
  const Labeled({super.key, required this.label, required this.child});

  @override
  Widget build(BuildContext context) {
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Text(
          label,
          style: TextStyle(
            fontSize: 12,
            fontWeight: FontWeight.w500,
            color: AppTheme.muted,
          ),
        ),
        const SizedBox(height: 6),
        child,
      ],
    );
  }
}

/// Inline labeled text field — uses a controller so values persist across rebuilds.
class TField extends StatelessWidget {
  final String label;
  final TextEditingController controller;
  final int lines;
  final TextInputType? keyboard;
  final String? hint;
  final ValueChanged<String>? onChanged;
  final FormFieldValidator<String>? validator;
  const TField({
    super.key,
    required this.label,
    required this.controller,
    this.lines = 1,
    this.keyboard,
    this.hint,
    this.onChanged,
    this.validator,
  });

  @override
  Widget build(BuildContext context) {
    return Labeled(
      label: label,
      child: TextFormField(
        controller: controller,
        maxLines: lines,
        keyboardType: keyboard,
        decoration: InputDecoration(hintText: hint),
        onChanged: onChanged,
        validator: validator,
      ),
    );
  }
}

/// Date picker field — shows a formatted date, opens calendar on tap.
class DateField extends StatelessWidget {
  final String label;
  final DateTime value;
  final ValueChanged<DateTime> onChanged;
  const DateField({
    super.key,
    required this.label,
    required this.value,
    required this.onChanged,
  });

  @override
  Widget build(BuildContext context) {
    return Labeled(
      label: label,
      child: InkWell(
        borderRadius: BorderRadius.circular(8),
        onTap: () async {
          final picked = await showDatePicker(
            context: context,
            initialDate: value,
            firstDate: DateTime(2000),
            lastDate: DateTime(2100),
          );
          if (picked != null) onChanged(picked);
        },
        child: InputDecorator(
          decoration: const InputDecoration(),
          child: Row(
            children: [
              Expanded(
                child: Text(
                  DateFormat.yMMMd().format(value),
                  style: const TextStyle(fontSize: 14),
                ),
              ),
              Icon(
                Icons.calendar_today_outlined,
                size: 16,
                color: AppTheme.muted,
              ),
            ],
          ),
        ),
      ),
    );
  }
}

/// Editable row for a single line item (description / qty / unit price).
/// Keeps its own controllers so the cursor doesn't jump on parent rebuilds.
class LineItemRow extends StatefulWidget {
  final LineItem item;
  final VoidCallback onChanged;
  final VoidCallback? onRemove;
  const LineItemRow({
    super.key,
    required this.item,
    required this.onChanged,
    this.onRemove,
  });
  @override
  State<LineItemRow> createState() => _LineItemRowState();
}

class _LineItemRowState extends State<LineItemRow> {
  late final TextEditingController _desc = TextEditingController(
    text: widget.item.description,
  );
  late final TextEditingController _qty = TextEditingController(
    text: widget.item.quantity == 0 ? '' : widget.item.quantity.toString(),
  );
  late final TextEditingController _price = TextEditingController(
    text: widget.item.unitPrice == 0 ? '' : widget.item.unitPrice.toString(),
  );

  @override
  void dispose() {
    _desc.dispose();
    _qty.dispose();
    _price.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    return Padding(
      padding: const EdgeInsets.only(bottom: 10),
      child: Row(
        children: [
          Expanded(
            flex: 2,
            child: DropdownButtonFormField<LineItemType>(
              initialValue: widget.item.type,
              decoration: const InputDecoration(
                contentPadding: EdgeInsets.symmetric(
                  horizontal: 10,
                  vertical: 10,
                ),
              ),
              items: const [
                DropdownMenuItem(
                  value: LineItemType.standard,
                  child: Text('Standard', style: TextStyle(fontSize: 13)),
                ),
                DropdownMenuItem(
                  value: LineItemType.flatFee,
                  child: Text('Flat Fee', style: TextStyle(fontSize: 13)),
                ),
                DropdownMenuItem(
                  value: LineItemType.descriptionOnly,
                  child: Text('Text Only', style: TextStyle(fontSize: 13)),
                ),
              ],
              onChanged: (v) {
                if (v == null) return;
                setState(() {
                  widget.item.type = v;
                  if (v == LineItemType.descriptionOnly) {
                    widget.item.quantity = 0;
                    widget.item.unitPrice = 0;
                    _qty.text = '';
                    _price.text = '';
                  } else if (v == LineItemType.flatFee) {
                    widget.item.quantity = 1;
                    _qty.text = '1';
                  }
                });
                widget.onChanged();
              },
            ),
          ),
          const SizedBox(width: 8),
          Expanded(
            flex: 5,
            child: TextField(
              controller: _desc,
              decoration: const InputDecoration(hintText: 'Description'),
              onChanged: (v) => widget.item.description = v,
            ),
          ),
          if (widget.item.type == LineItemType.standard) ...[
            const SizedBox(width: 8),
            Expanded(
              flex: 1,
              child: TextField(
                controller: _qty,
                decoration: const InputDecoration(hintText: 'Qty'),
                keyboardType: TextInputType.number,
                onChanged: (v) {
                  widget.item.quantity = double.tryParse(v) ?? 0;
                  widget.onChanged();
                },
              ),
            ),
          ],
          if (widget.item.type != LineItemType.descriptionOnly) ...[
            const SizedBox(width: 8),
            Expanded(
              flex: 2,
              child: TextField(
                controller: _price,
                decoration: InputDecoration(
                  hintText: widget.item.type == LineItemType.flatFee
                      ? 'Amount'
                      : 'Unit price',
                ),
                keyboardType: TextInputType.number,
                onChanged: (v) {
                  widget.item.unitPrice = double.tryParse(v) ?? 0;
                  widget.onChanged();
                },
              ),
            ),
          ],
          IconButton(
            onPressed: widget.onRemove,
            icon: const Icon(Icons.close, size: 18),
            color: widget.onRemove == null ? AppTheme.border : AppTheme.muted,
            tooltip: 'Remove item',
          ),
        ],
      ),
    );
  }
}

/// Summary box on the right of quote/invoice screens.
class TotalsPanel extends StatelessWidget {
  final double subtotal, tax, total, taxPercent;
  final double retentionPercent;
  final double retentionAmount;
  final double balanceDue;
  final DateTime? retentionReleaseDate;
  final bool busy;
  final String buttonLabel;
  final String currencySymbol;
  final VoidCallback? onGenerate;
  // Nullable/optional so a caller that doesn't wire these up (there is one
  // confirmed-dead, unrouted call site left untouched on purpose) keeps
  // compiling and rendering exactly as it did before these fields existed.
  final TextEditingController? taxPercentController;
  final ValueChanged<String>? onTaxPercentChanged;
  final TextEditingController? discountController;
  final bool discountIsPercent;
  final ValueChanged<bool>? onDiscountTypeChanged;
  final ValueChanged<String>? onDiscountChanged;
  final TextEditingController? shippingController;
  final ValueChanged<String>? onShippingChanged;
  final TextEditingController? adjustmentController;
  final ValueChanged<String>? onAdjustmentChanged;
  final TextEditingController? roundOffController;
  final ValueChanged<String>? onRoundOffChanged;

  const TotalsPanel({
    super.key,
    required this.subtotal,
    required this.tax,
    required this.total,
    required this.taxPercent,
    required this.busy,
    required this.onGenerate,
    this.buttonLabel = 'Generate PDF',
    this.retentionPercent = 0,
    this.retentionAmount = 0,
    this.balanceDue = 0,
    this.retentionReleaseDate,
    this.currencySymbol = '₹',
    this.taxPercentController,
    this.onTaxPercentChanged,
    this.discountController,
    this.discountIsPercent = true,
    this.onDiscountTypeChanged,
    this.onDiscountChanged,
    this.shippingController,
    this.onShippingChanged,
    this.adjustmentController,
    this.onAdjustmentChanged,
    this.roundOffController,
    this.onRoundOffChanged,
  });

  @override
  Widget build(BuildContext context) {
    final money = NumberFormat.currency(symbol: currencySymbol);
    return SectionCard(
      title: 'Summary',
      child: Column(
        children: [
          _row('Subtotal', money.format(subtotal)),
          if (discountController != null)
            Padding(
              padding: const EdgeInsets.symmetric(vertical: 4),
              child: Row(
                children: [
                  Expanded(
                    child: Text(
                      'Discount',
                      style: TextStyle(
                        fontWeight: FontWeight.w500,
                        fontSize: 14,
                        color: AppTheme.text,
                      ),
                    ),
                  ),
                  SizedBox(
                    width: 90,
                    child: TextFormField(
                      controller: discountController,
                      textAlign: TextAlign.right,
                      keyboardType: const TextInputType.numberWithOptions(
                        decimal: true,
                      ),
                      decoration: const InputDecoration(
                        isDense: true,
                        contentPadding: EdgeInsets.symmetric(
                          horizontal: 8,
                          vertical: 8,
                        ),
                      ),
                      onChanged: onDiscountChanged,
                    ),
                  ),
                  const SizedBox(width: 6),
                  SizedBox(
                    width: 64,
                    child: DropdownButtonFormField<bool>(
                      initialValue: discountIsPercent,
                      isDense: true,
                      decoration: const InputDecoration(
                        isDense: true,
                        contentPadding: EdgeInsets.symmetric(
                          horizontal: 8,
                          vertical: 8,
                        ),
                      ),
                      items: [
                        const DropdownMenuItem(value: true, child: Text('%')),
                        DropdownMenuItem(
                          value: false,
                          child: Text(currencySymbol),
                        ),
                      ],
                      onChanged: (v) {
                        if (v != null) onDiscountTypeChanged?.call(v);
                      },
                    ),
                  ),
                ],
              ),
            ),
          if (taxPercentController != null)
            _editableRow('Tax %', taxPercentController!, onTaxPercentChanged)
          else if (taxPercent > 0)
            _row('Tax (${taxPercent.toStringAsFixed(1)}%)', money.format(tax)),
          if (shippingController != null)
            _editableRow(
              'Shipping Charges',
              shippingController!,
              onShippingChanged,
            ),
          if (adjustmentController != null)
            _editableRow(
              'Adjustment',
              adjustmentController!,
              onAdjustmentChanged,
              signed: true,
            ),
          if (roundOffController != null)
            _editableRow(
              'Round Off',
              roundOffController!,
              onRoundOffChanged,
              signed: true,
            ),
          if (retentionPercent > 0) ...[
            const Divider(height: 16),
            _row('Gross Total', money.format(total), bold: true),
            _row(
              'Retention (${retentionPercent.toStringAsFixed(0)}%)',
              '-${money.format(retentionAmount)}',
            ),
            if (retentionReleaseDate != null)
              Padding(
                padding: const EdgeInsets.only(bottom: 4),
                child: Row(
                  mainAxisAlignment: MainAxisAlignment.spaceBetween,
                  children: [
                    Text(
                      'Release Date',
                      style: TextStyle(fontSize: 12, color: AppTheme.muted),
                    ),
                    Text(
                      DateFormat('yyyy-MM-dd').format(retentionReleaseDate!),
                      style: TextStyle(fontSize: 12, color: AppTheme.muted),
                    ),
                  ],
                ),
              ),
            const Divider(height: 24),
            _row('Balance Due Now', money.format(balanceDue), bold: true),
          ] else ...[
            const Divider(height: 24),
            _row('Total', money.format(total), bold: true),
          ],
          const SizedBox(height: 20),
          SizedBox(
            width: double.infinity,
            child: ElevatedButton.icon(
              onPressed: busy ? null : onGenerate,
              icon: busy
                  ? const SizedBox(
                      width: 16,
                      height: 16,
                      child: CircularProgressIndicator(
                        strokeWidth: 2,
                        color: Colors.white,
                      ),
                    )
                  : const Icon(Icons.picture_as_pdf_outlined, size: 18),
              label: Text(busy ? 'Generating…' : buttonLabel),
            ),
          ),
        ],
      ),
    );
  }

  Widget _row(String l, String v, {bool bold = false}) {
    final s = TextStyle(
      fontWeight: bold ? FontWeight.w700 : FontWeight.w500,
      fontSize: bold ? 16 : 14,
      color: AppTheme.text,
    );
    return Padding(
      padding: const EdgeInsets.symmetric(vertical: 4),
      child: Row(
        mainAxisAlignment: MainAxisAlignment.spaceBetween,
        children: [
          Text(l, style: s),
          Text(v, style: s),
        ],
      ),
    );
  }

  Widget _editableRow(
    String label,
    TextEditingController controller,
    ValueChanged<String>? onChanged, {
    bool signed = false,
  }) {
    return Padding(
      padding: const EdgeInsets.symmetric(vertical: 4),
      child: Row(
        children: [
          Expanded(
            child: Text(
              label,
              style: TextStyle(
                fontWeight: FontWeight.w500,
                fontSize: 14,
                color: AppTheme.text,
              ),
            ),
          ),
          SizedBox(
            width: 110,
            child: TextFormField(
              controller: controller,
              textAlign: TextAlign.right,
              keyboardType: TextInputType.numberWithOptions(
                decimal: true,
                signed: signed,
              ),
              decoration: const InputDecoration(
                isDense: true,
                contentPadding: EdgeInsets.symmetric(
                  horizontal: 8,
                  vertical: 8,
                ),
              ),
              onChanged: onChanged,
            ),
          ),
        ],
      ),
    );
  }
}

/// Structured bank-details editor -- freeform label/value rows serialized as
/// "Label: Value" lines (the same format PdfService's `_buildBankTable`
/// already parses for the PDF, so no storage format change is needed).
/// Values are masked by default since account numbers/IBANs are sensitive
/// enough that they shouldn't sit in plaintext on screen.
class BankDetailsField extends StatefulWidget {
  final String value;
  final ValueChanged<String> onChanged;
  const BankDetailsField({
    super.key,
    required this.value,
    required this.onChanged,
  });

  @override
  State<BankDetailsField> createState() => _BankDetailsFieldState();
}

class _BankRow {
  final TextEditingController label;
  final TextEditingController value;
  _BankRow(String label, String value)
    : label = TextEditingController(text: label),
      value = TextEditingController(text: value);
  void dispose() {
    label.dispose();
    value.dispose();
  }
}

class _BankDetailsFieldState extends State<BankDetailsField> {
  late final List<_BankRow> _rows = _parse(widget.value);
  bool _revealed = false;

  static List<_BankRow> _parse(String raw) {
    final rows = <_BankRow>[];
    for (final line in raw.split('\n')) {
      if (line.trim().isEmpty) continue;
      final idx = line.indexOf(':');
      rows.add(
        idx == -1
            ? _BankRow('', line.trim())
            : _BankRow(
                line.substring(0, idx).trim(),
                line.substring(idx + 1).trim(),
              ),
      );
    }
    if (rows.isEmpty) rows.add(_BankRow('', ''));
    return rows;
  }

  @override
  void dispose() {
    for (final r in _rows) {
      r.dispose();
    }
    super.dispose();
  }

  void _emit() {
    final lines = <String>[];
    for (final r in _rows) {
      final label = r.label.text.trim();
      final value = r.value.text.trim();
      if (label.isEmpty && value.isEmpty) continue;
      lines.add(label.isEmpty ? value : '$label: $value');
    }
    widget.onChanged(lines.join('\n'));
  }

  void _addRow() => setState(() => _rows.add(_BankRow('', '')));

  void _removeRow(int i) {
    setState(() => _rows.removeAt(i).dispose());
    _emit();
  }

  @override
  Widget build(BuildContext context) {
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        Row(
          children: [
            Text(
              'Bank details',
              style: TextStyle(
                fontSize: 12,
                fontWeight: FontWeight.w500,
                color: AppTheme.muted,
              ),
            ),
            const Spacer(),
            InkWell(
              borderRadius: BorderRadius.circular(6),
              onTap: () => setState(() => _revealed = !_revealed),
              child: Padding(
                padding: const EdgeInsets.symmetric(horizontal: 4, vertical: 2),
                child: Row(
                  mainAxisSize: MainAxisSize.min,
                  children: [
                    Icon(
                      _revealed
                          ? Icons.visibility_off_outlined
                          : Icons.visibility_outlined,
                      size: 15,
                      color: AppTheme.muted,
                    ),
                    const SizedBox(width: 5),
                    Text(
                      _revealed ? 'Hide' : 'Show',
                      style: TextStyle(fontSize: 12, color: AppTheme.muted),
                    ),
                  ],
                ),
              ),
            ),
          ],
        ),
        const SizedBox(height: 8),
        for (int i = 0; i < _rows.length; i++)
          Padding(
            padding: const EdgeInsets.only(bottom: 8),
            child: Row(
              children: [
                Expanded(
                  flex: 2,
                  child: TextField(
                    controller: _rows[i].label,
                    decoration: const InputDecoration(
                      hintText: 'Field (e.g. IBAN)',
                    ),
                    onChanged: (_) => _emit(),
                  ),
                ),
                const SizedBox(width: 8),
                Expanded(
                  flex: 3,
                  child: TextField(
                    controller: _rows[i].value,
                    obscureText: !_revealed,
                    obscuringCharacter: '•',
                    decoration: const InputDecoration(hintText: 'Value'),
                    onChanged: (_) => _emit(),
                  ),
                ),
                IconButton(
                  onPressed: _rows.length == 1 ? null : () => _removeRow(i),
                  icon: const Icon(Icons.close, size: 18),
                  color: _rows.length == 1 ? AppTheme.border : AppTheme.muted,
                  tooltip: 'Remove field',
                ),
              ],
            ),
          ),
        Align(
          alignment: Alignment.centerLeft,
          child: TextButton.icon(
            onPressed: _addRow,
            icon: const Icon(Icons.add, size: 16),
            label: const Text('Add field'),
          ),
        ),
      ],
    );
  }
}

Future<void> showSnack(BuildContext ctx, String msg) async {
  ScaffoldMessenger.of(ctx).showSnackBar(SnackBar(content: Text(msg)));
}

class CustomTableEditor extends StatefulWidget {
  final CustomTable table;
  final VoidCallback onChanged;
  // Whether this instance is positionally the last table in the document --
  // only the last table's "Show total" toggle has any effect on the rendered
  // output, so the checkbox itself is only offered here to avoid a control
  // that would silently do nothing.
  final bool isLastTable;
  // Null disables removal (e.g. this is the only table left).
  final VoidCallback? onRemoveTable;

  const CustomTableEditor({
    super.key,
    required this.table,
    required this.onChanged,
    this.isLastTable = true,
    this.onRemoveTable,
  });

  @override
  State<CustomTableEditor> createState() => _CustomTableEditorState();
}

class _CustomTableEditorState extends State<CustomTableEditor> {
  final List<TextEditingController> _headerControllers = [];
  final List<List<TextEditingController>> _cellControllers = [];
  late final TextEditingController _labelController;

  static const double _defaultColWidth = 150.0;
  static const double _minColWidth = 60.0;
  static const double _defaultRowHeight = 40.0;
  static const double _minRowHeight = 28.0;

  // Cells stay borderless deliberately: a dense grid of individually-boxed
  // inputs nested inside the outer rounded container would look noisy --
  // row/column dividers carry the structure instead, the way Material data
  // tables separate cells without giving each one its own input chrome.
  static const InputDecoration _cellDecoration = InputDecoration(
    border: InputBorder.none,
    enabledBorder: InputBorder.none,
    focusedBorder: InputBorder.none,
    filled: false,
    isDense: true,
    contentPadding: EdgeInsets.zero,
  );

  @override
  void initState() {
    super.initState();
    _labelController = TextEditingController(text: widget.table.label ?? '');
    _syncControllers();
  }

  @override
  void dispose() {
    _labelController.dispose();
    _disposeControllers();
    super.dispose();
  }

  void _disposeControllers() {
    for (final c in _headerControllers) {
      c.dispose();
    }
    _headerControllers.clear();
    for (final row in _cellControllers) {
      for (final c in row) {
        c.dispose();
      }
    }
    _cellControllers.clear();
  }

  void _syncControllers() {
    _disposeControllers();

    for (final h in widget.table.headers) {
      _headerControllers.add(TextEditingController(text: h));
    }

    for (final row in widget.table.rows) {
      final rowControllers = <TextEditingController>[];
      for (final cell in row) {
        rowControllers.add(TextEditingController(text: cell));
      }
      _cellControllers.add(rowControllers);
    }
  }

  double _colWidth(int i) {
    final w = widget.table.columnWidths;
    return (w != null && i < w.length) ? w[i] : _defaultColWidth;
  }

  double? _rowMinHeight(int r) {
    final h = widget.table.rowHeights;
    return (h != null && r < h.length) ? h[r] : null;
  }

  void _resizeColumn(int i, double dx) {
    final n = widget.table.headers.length;
    final current = widget.table.columnWidths;
    final w = (current != null && current.length == n)
        ? current
        : List.generate(n, (j) => _colWidth(j));
    w[i] = (w[i] + dx).clamp(_minColWidth, 2000.0);
    setState(() => widget.table.columnWidths = w);
    widget.onChanged();
  }

  void _resizeRow(int r, double dy) {
    final n = widget.table.rows.length;
    final current = widget.table.rowHeights;
    final h = (current != null && current.length == n)
        ? current
        : List.generate(n, (j) => _rowMinHeight(j) ?? _defaultRowHeight);
    h[r] = (h[r] + dy).clamp(_minRowHeight, 2000.0);
    setState(() => widget.table.rowHeights = h);
    widget.onChanged();
  }

  void _removeColumn(int i) {
    setState(() {
      widget.table.headers.removeAt(i);
      for (final row in widget.table.rows) {
        if (i < row.length) row.removeAt(i);
      }
      if (widget.table.amountColumnIndex == i) {
        widget.table.amountColumnIndex = null;
      } else if (widget.table.amountColumnIndex != null &&
          widget.table.amountColumnIndex! > i) {
        widget.table.amountColumnIndex = widget.table.amountColumnIndex! - 1;
      }
      if (widget.table.quantityColumnIndex == i) {
        widget.table.quantityColumnIndex = null;
      } else if (widget.table.quantityColumnIndex != null &&
          widget.table.quantityColumnIndex! > i) {
        widget.table.quantityColumnIndex =
            widget.table.quantityColumnIndex! - 1;
      }
      if (widget.table.rateColumnIndex == i) {
        widget.table.rateColumnIndex = null;
      } else if (widget.table.rateColumnIndex != null &&
          widget.table.rateColumnIndex! > i) {
        widget.table.rateColumnIndex = widget.table.rateColumnIndex! - 1;
      }
      if (widget.table.columnWidths != null &&
          i < widget.table.columnWidths!.length) {
        widget.table.columnWidths!.removeAt(i);
      }
      _syncControllers();
    });
    widget.onChanged();
  }

  void _addColumn() {
    final colCount = widget.table.headers.length;
    setState(() {
      widget.table.headers.add('Col ${colCount + 1}');
      for (final row in widget.table.rows) {
        row.add('');
      }
      widget.table.columnWidths?.add(_defaultColWidth);
      _syncControllers();
    });
    widget.onChanged();
  }

  void _removeRow(int rowIdx) {
    setState(() {
      widget.table.rows.removeAt(rowIdx);
      if (widget.table.rowHeights != null &&
          rowIdx < widget.table.rowHeights!.length) {
        widget.table.rowHeights!.removeAt(rowIdx);
      }
      _syncControllers();
    });
    widget.onChanged();
  }

  void _addRow() {
    final colCount = widget.table.headers.length;
    setState(() {
      widget.table.rows.add(List.generate(colCount, (_) => ''));
      widget.table.rowHeights?.add(_defaultRowHeight);
      _syncControllers();
    });
    widget.onChanged();
  }

  void _reorderRow(int oldIndex, int newIndex) {
    setState(() {
      final row = widget.table.rows.removeAt(oldIndex);
      widget.table.rows.insert(newIndex, row);
      final heights = widget.table.rowHeights;
      if (heights != null && oldIndex < heights.length) {
        final h = heights.removeAt(oldIndex);
        heights.insert(newIndex, h);
      }
      _syncControllers();
    });
    widget.onChanged();
  }

  // Every column's width plus its resize-handle spacer, plus the leading
  // drag-handle column and the trailing delete-row/delete-column column --
  // must match _buildHeaderRow/_buildDataRow's actual widths exactly, since
  // this becomes an explicit SizedBox width for the whole grid.
  double _totalTableWidth(int colCount) {
    double w = 32 + 40;
    for (int i = 0; i < colCount; i++) {
      w += _colWidth(i) + 8;
    }
    return w;
  }

  void _toggleMergeLeft(int rowIdx, int colIdx) {
    setState(() {
      widget.table.rows[rowIdx][colIdx] =
          widget.table.rows[rowIdx][colIdx] == '<<' ? '' : '<<';
      _syncControllers();
    });
    widget.onChanged();
  }

  void _toggleMergeTop(int rowIdx, int colIdx) {
    setState(() {
      widget.table.rows[rowIdx][colIdx] =
          widget.table.rows[rowIdx][colIdx] == '^^' ? '' : '^^';
      _syncControllers();
    });
    widget.onChanged();
  }

  @override
  Widget build(BuildContext context) {
    final colCount = widget.table.headers.length;

    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Row(
          crossAxisAlignment: CrossAxisAlignment.center,
          children: [
            Expanded(
              child: TextField(
                controller: _labelController,
                style: Theme.of(context).textTheme.titleMedium,
                decoration: InputDecoration(
                  border: InputBorder.none,
                  enabledBorder: InputBorder.none,
                  focusedBorder: InputBorder.none,
                  isDense: true,
                  contentPadding: EdgeInsets.zero,
                  hintText: 'Section title (optional)',
                  hintStyle: Theme.of(
                    context,
                  ).textTheme.titleMedium?.copyWith(color: AppTheme.muted),
                ),
                onChanged: (v) {
                  widget.table.label = v.isEmpty ? null : v;
                  widget.onChanged();
                },
              ),
            ),
            const SizedBox(width: 12),
            Text(
              'Amount Column: ',
              style: TextStyle(fontSize: 12.5, color: AppTheme.muted),
            ),
            DropdownButton<int?>(
              value: widget.table.amountColumnIndex,
              style: TextStyle(color: AppTheme.text, fontSize: 13),
              dropdownColor: AppTheme.surface,
              items: [
                const DropdownMenuItem(
                  value: null,
                  child: Text('None (Sum: 0)'),
                ),
                for (int i = 0; i < colCount; i++)
                  DropdownMenuItem(
                    value: i,
                    child: Text(
                      widget.table.headers[i].isNotEmpty
                          ? widget.table.headers[i]
                          : 'Col ${i + 1}',
                    ),
                  ),
              ],
              onChanged: (v) {
                setState(() => widget.table.amountColumnIndex = v);
                widget.onChanged();
              },
            ),
            if (widget.onRemoveTable != null) ...[
              const SizedBox(width: 4),
              IconButton(
                tooltip: 'Remove table',
                padding: EdgeInsets.zero,
                constraints: const BoxConstraints(minWidth: 32, minHeight: 32),
                icon: Icon(
                  Icons.delete_outline,
                  size: 18,
                  color: AppTheme.danger,
                ),
                onPressed: widget.onRemoveTable,
              ),
            ],
          ],
        ),
        const SizedBox(height: 6),
        Row(
          children: [
            Text(
              'Quantity Column: ',
              style: TextStyle(fontSize: 12.5, color: AppTheme.muted),
            ),
            DropdownButton<int?>(
              value: widget.table.quantityColumnIndex,
              style: TextStyle(color: AppTheme.text, fontSize: 13),
              dropdownColor: AppTheme.surface,
              items: [
                const DropdownMenuItem(value: null, child: Text('None')),
                for (int i = 0; i < colCount; i++)
                  DropdownMenuItem(
                    value: i,
                    child: Text(
                      widget.table.headers[i].isNotEmpty
                          ? widget.table.headers[i]
                          : 'Col ${i + 1}',
                    ),
                  ),
              ],
              onChanged: (v) {
                setState(() => widget.table.quantityColumnIndex = v);
                widget.onChanged();
              },
            ),
            const SizedBox(width: 16),
            Text(
              'Rate Column: ',
              style: TextStyle(fontSize: 12.5, color: AppTheme.muted),
            ),
            DropdownButton<int?>(
              value: widget.table.rateColumnIndex,
              style: TextStyle(color: AppTheme.text, fontSize: 13),
              dropdownColor: AppTheme.surface,
              items: [
                const DropdownMenuItem(value: null, child: Text('None')),
                for (int i = 0; i < colCount; i++)
                  DropdownMenuItem(
                    value: i,
                    child: Text(
                      widget.table.headers[i].isNotEmpty
                          ? widget.table.headers[i]
                          : 'Col ${i + 1}',
                    ),
                  ),
              ],
              onChanged: (v) {
                setState(() => widget.table.rateColumnIndex = v);
                widget.onChanged();
              },
            ),
            if (widget.table.hasAutoAmount) ...[
              const SizedBox(width: 8),
              Icon(Icons.bolt, size: 14, color: AppTheme.accent),
              const SizedBox(width: 2),
              Text(
                'Amount auto-calculates',
                style: TextStyle(fontSize: 11.5, color: AppTheme.accent),
              ),
            ],
          ],
        ),
        const SizedBox(height: 4),
        Row(
          children: [
            Icon(Icons.open_with, size: 13, color: AppTheme.muted),
            const SizedBox(width: 5),
            Text(
              'Drag the thin lines between columns or rows to resize them',
              style: TextStyle(fontSize: 11.5, color: AppTheme.muted),
            ),
          ],
        ),
        const SizedBox(height: 6),
        Row(
          children: [
            _buildToggleCheckbox(
              label: 'Show subtotal',
              value: widget.table.showSubtotal,
              onChanged: (v) {
                setState(() => widget.table.showSubtotal = v ?? true);
                widget.onChanged();
              },
            ),
            if (widget.isLastTable) ...[
              const SizedBox(width: 16),
              _buildToggleCheckbox(
                label: 'Show total (sums all tables)',
                value: widget.table.showTotal,
                onChanged: (v) {
                  setState(() => widget.table.showTotal = v ?? true);
                  widget.onChanged();
                },
              ),
            ],
          ],
        ),
        const SizedBox(height: 12),
        Container(
          decoration: BoxDecoration(
            color: AppTheme.surface,
            borderRadius: BorderRadius.circular(12),
            border: Border.all(color: AppTheme.border),
          ),
          clipBehavior: Clip.antiAlias,
          child: SingleChildScrollView(
            scrollDirection: Axis.horizontal,
            child: SizedBox(
              // Explicit, computed width -- gives ReorderableListView (which
              // needs a bounded cross-axis size) a real constraint, rather
              // than the unbounded width a horizontal SingleChildScrollView
              // would otherwise hand its child.
              width: _totalTableWidth(colCount),
              child: Column(
                mainAxisSize: MainAxisSize.min,
                children: [
                  _buildHeaderRow(colCount),
                  ReorderableListView(
                    shrinkWrap: true,
                    physics: const NeverScrollableScrollPhysics(),
                    buildDefaultDragHandles: false,
                    onReorderItem: _reorderRow,
                    children: [
                      for (
                        int rowIdx = 0;
                        rowIdx < widget.table.rows.length;
                        rowIdx++
                      )
                        KeyedSubtree(
                          key: ObjectKey(widget.table.rows[rowIdx]),
                          child: _buildDataRow(rowIdx, colCount),
                        ),
                    ],
                  ),
                ],
              ),
            ),
          ),
        ),
        const SizedBox(height: 12),
        Row(
          children: [
            TextButton.icon(
              onPressed: _addRow,
              icon: const Icon(Icons.add, size: 16),
              label: const Text('Add Row', style: TextStyle(fontSize: 12.5)),
            ),
            const SizedBox(width: 12),
            TextButton.icon(
              onPressed: _addColumn,
              icon: const Icon(Icons.add_box, size: 16),
              label: const Text('Add Column', style: TextStyle(fontSize: 12.5)),
            ),
          ],
        ),
      ],
    );
  }

  Widget _buildToggleCheckbox({
    required String label,
    required bool value,
    required ValueChanged<bool?> onChanged,
  }) {
    return Row(
      mainAxisSize: MainAxisSize.min,
      children: [
        SizedBox(
          width: 18,
          height: 18,
          child: Checkbox(
            value: value,
            visualDensity: VisualDensity.compact,
            materialTapTargetSize: MaterialTapTargetSize.shrinkWrap,
            onChanged: onChanged,
          ),
        ),
        const SizedBox(width: 6),
        Text(label, style: TextStyle(fontSize: 12.5, color: AppTheme.muted)),
      ],
    );
  }

  Widget _buildHeaderRow(int colCount) {
    return Container(
      color: AppTheme.subtle,
      child: IntrinsicHeight(
        child: Row(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            const SizedBox(
              width: 32,
            ), // aligns with each row's drag-handle column
            for (int i = 0; i < colCount; i++) ...[
              SizedBox(
                width: _colWidth(i),
                child: Padding(
                  padding: const EdgeInsets.symmetric(
                    horizontal: 8,
                    vertical: 6,
                  ),
                  child: Row(
                    children: [
                      Expanded(
                        child: TextField(
                          controller: _headerControllers[i],
                          style: const TextStyle(
                            fontSize: 12.5,
                            fontWeight: FontWeight.w700,
                          ),
                          decoration: _cellDecoration.copyWith(
                            hintText: 'Col Header',
                          ),
                          onChanged: (v) {
                            widget.table.headers[i] = v;
                            widget.onChanged();
                          },
                        ),
                      ),
                      IconButton(
                        padding: EdgeInsets.zero,
                        constraints: const BoxConstraints(),
                        icon: Icon(
                          Icons.remove_circle_outline,
                          size: 14,
                          color: colCount > 1
                              ? AppTheme.danger
                              : AppTheme.border,
                        ),
                        onPressed: colCount > 1 ? () => _removeColumn(i) : null,
                      ),
                    ],
                  ),
                ),
              ),
              _ResizeHandle(
                vertical: true,
                onDrag: (dx) => _resizeColumn(i, dx),
              ),
            ],
            const SizedBox(width: 40),
          ],
        ),
      ),
    );
  }

  Widget _buildDataRow(int rowIdx, int colCount) {
    final rowContent = IntrinsicHeight(
      child: ConstrainedBox(
        constraints: BoxConstraints(minHeight: _rowMinHeight(rowIdx) ?? 0),
        child: Row(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            SizedBox(
              width: 32,
              child: Center(
                child: MouseRegion(
                  cursor: SystemMouseCursors.grab,
                  child: ReorderableDragStartListener(
                    index: rowIdx,
                    child: Icon(
                      Icons.drag_indicator,
                      size: 18,
                      color: AppTheme.muted,
                    ),
                  ),
                ),
              ),
            ),
            for (int colIdx = 0; colIdx < colCount; colIdx++) ...[
              SizedBox(
                width: _colWidth(colIdx),
                child: Padding(
                  padding: const EdgeInsets.symmetric(
                    horizontal: 8,
                    vertical: 6,
                  ),
                  child: _buildCell(rowIdx, colIdx),
                ),
              ),
              const SizedBox(
                width: 8,
              ), // inert -- aligns with the header's interactive resize handle
            ],
            SizedBox(
              width: 40,
              child: Center(
                child: IconButton(
                  padding: EdgeInsets.zero,
                  constraints: const BoxConstraints(),
                  icon: Icon(
                    Icons.close,
                    size: 16,
                    color: widget.table.rows.length > 1
                        ? AppTheme.muted
                        : AppTheme.border,
                  ),
                  onPressed: widget.table.rows.length > 1
                      ? () => _removeRow(rowIdx)
                      : null,
                ),
              ),
            ),
          ],
        ),
      ),
    );
    // IntrinsicWidth first: this whole column sits inside a horizontally
    // SingleChildScrollView, which hands it an *unbounded* width -- stretching
    // the resize handle straight to that would crash with "BoxConstraints
    // forces an infinite width." IntrinsicWidth resolves a real, finite width
    // from rowContent's own content first, and *that* is safe to stretch to.
    return Container(
      // Replaces the Divider that used to sit between rows -- each reorderable
      // row is now its own independent list item, so the separator has to be
      // part of the row itself rather than a sibling widget.
      decoration: BoxDecoration(
        border: Border(top: BorderSide(color: AppTheme.border, width: 1.5)),
      ),
      child: IntrinsicWidth(
        child: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            rowContent,
            _ResizeHandle(
              vertical: false,
              onDrag: (dy) => _resizeRow(rowIdx, dy),
            ),
          ],
        ),
      ),
    );
  }

  Widget _buildCell(int rowIdx, int colIdx) {
    final row = widget.table.rows[rowIdx];
    final value = colIdx < row.length ? row[colIdx] : '';
    final isMergedLeft = value == '<<';
    final isMergedTop = value == '^^';
    final isAutoAmount =
        widget.table.hasAutoAmount && colIdx == widget.table.amountColumnIndex;

    return Row(
      children: [
        Expanded(
          child: isMergedLeft
              ? Text(
                  'Merged with left',
                  style: TextStyle(
                    fontSize: 12.5,
                    fontStyle: FontStyle.italic,
                    color: AppTheme.muted,
                  ),
                )
              : isMergedTop
              ? Text(
                  'Merged with top',
                  style: TextStyle(
                    fontSize: 12.5,
                    fontStyle: FontStyle.italic,
                    color: AppTheme.muted,
                  ),
                )
              : isAutoAmount
              ? Container(
                  padding: const EdgeInsets.symmetric(
                    horizontal: 6,
                    vertical: 6,
                  ),
                  decoration: BoxDecoration(
                    color: AppTheme.subtle,
                    borderRadius: BorderRadius.circular(4),
                  ),
                  child: Text(
                    NumberFormat.currency(
                      symbol: '',
                      decimalDigits: 2,
                    ).format(widget.table.computedAmountForRow(rowIdx)),
                    style: TextStyle(
                      fontSize: 12.5,
                      fontWeight: FontWeight.w600,
                      color: AppTheme.text,
                    ),
                  ),
                )
              : TextField(
                  controller: _cellControllers[rowIdx][colIdx],
                  style: const TextStyle(fontSize: 12.5),
                  decoration: _cellDecoration,
                  // Unset maxLines (rather than the TextField default of 1)
                  // so a cell grows to fit whatever text is typed into it --
                  // IntrinsicHeight on the row already sizes to its tallest
                  // cell, so this is the only change needed for the row
                  // itself to grow; the PDF and detail-preview renderers
                  // already wrap cell text with no line cap of their own.
                  maxLines: null,
                  minLines: 1,
                  keyboardType: TextInputType.multiline,
                  onChanged: (v) {
                    widget.table.rows[rowIdx][colIdx] = v;
                    widget.onChanged();
                  },
                ),
        ),
        if (colIdx > 0 && !isMergedTop)
          IconButton(
            padding: EdgeInsets.zero,
            constraints: const BoxConstraints(),
            icon: Icon(
              isMergedLeft ? Icons.link_off : Icons.link,
              size: 14,
              color: isMergedLeft ? AppTheme.accent : AppTheme.muted,
            ),
            tooltip: isMergedLeft ? 'Split cell' : 'Merge with left cell',
            onPressed: () => _toggleMergeLeft(rowIdx, colIdx),
          ),
        if (rowIdx > 0 && !isMergedLeft) ...[
          if (colIdx > 0 && !isMergedTop) const SizedBox(width: 4),
          IconButton(
            padding: EdgeInsets.zero,
            constraints: const BoxConstraints(),
            icon: RotatedBox(
              quarterTurns: 1,
              child: Icon(
                isMergedTop ? Icons.link_off : Icons.link,
                size: 14,
                color: isMergedTop ? AppTheme.accent : AppTheme.muted,
              ),
            ),
            tooltip: isMergedTop ? 'Split cell' : 'Merge with top cell',
            onPressed: () => _toggleMergeTop(rowIdx, colIdx),
          ),
        ],
      ],
    );
  }
}

/// Thin draggable hairline used by [CustomTableEditor] to resize a column
/// (vertical hairline, drag horizontally) or a row (horizontal hairline,
/// drag vertically) -- the same LayoutBuilder-free GestureDetector.onPanUpdate
/// -> setState mechanic already used to drag-position the stamp/signature
/// overlay in doc_stamper_screen.dart, applied to a size instead of a position.
/// Thickens and turns accent-colored on hover/drag -- a bare 1px line in the
/// border color is too easy to miss to be the only signal that it's draggable.
class _ResizeHandle extends StatefulWidget {
  final bool vertical;
  final ValueChanged<double> onDrag;
  const _ResizeHandle({required this.vertical, required this.onDrag});

  @override
  State<_ResizeHandle> createState() => _ResizeHandleState();
}

class _ResizeHandleState extends State<_ResizeHandle> {
  bool _hovering = false;
  bool _dragging = false;

  @override
  Widget build(BuildContext context) {
    final active = _hovering || _dragging;
    final vertical = widget.vertical;
    // A childless Container with an unspecified (null) cross-axis dimension
    // collapses to zero in that axis -- `double.infinity` is what actually
    // makes it fill the available space (clamped by the parent's bound),
    // which is what turns this into a real full-height/-width table line
    // instead of an invisible, unclickable dot.
    final hairline = AnimatedContainer(
      duration: const Duration(milliseconds: 100),
      width: vertical ? (active ? 3.0 : 1.5) : double.infinity,
      height: vertical ? double.infinity : (active ? 3.0 : 1.5),
      color: active ? AppTheme.accent : AppTheme.border,
    );
    return MouseRegion(
      cursor: vertical
          ? SystemMouseCursors.resizeColumn
          : SystemMouseCursors.resizeRow,
      onEnter: (_) => setState(() => _hovering = true),
      onExit: (_) => setState(() => _hovering = false),
      child: GestureDetector(
        behavior: HitTestBehavior.opaque,
        onPanStart: (_) => setState(() => _dragging = true),
        onPanEnd: (_) => setState(() => _dragging = false),
        onPanCancel: () => setState(() => _dragging = false),
        onPanUpdate: (d) => widget.onDrag(vertical ? d.delta.dx : d.delta.dy),
        child: vertical
            ? SizedBox(width: 8, child: Center(child: hairline))
            : SizedBox(height: 8, child: Center(child: hairline)),
      ),
    );
  }
}

/// Shared "Line items" card for the invoice/quote editors -- the Standard
/// Items / Custom Table toggle plus whichever editor is active. Replaces the
/// same ~30-line block that used to be pasted separately into each screen.
class LineItemsSection extends StatelessWidget {
  final bool isCustomTable;
  final ValueChanged<bool> onModeChanged;
  // Returns the document's tables in order (table 1 first). The caller owns
  // whatever storage split backs this list -- LineItemsSection only ever
  // works with a plain ordered list.
  final List<CustomTable> Function() getAllTables;
  final ValueChanged<List<CustomTable>> onTablesChanged;
  final List<LineItem> items;
  final VoidCallback onChanged;

  const LineItemsSection({
    super.key,
    required this.isCustomTable,
    required this.onModeChanged,
    required this.getAllTables,
    required this.onTablesChanged,
    required this.items,
    required this.onChanged,
  });

  @override
  Widget build(BuildContext context) {
    final tables = isCustomTable ? getAllTables() : const <CustomTable>[];
    return SectionCard(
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
                selected: {isCustomTable},
                onSelectionChanged: (val) => onModeChanged(val.first),
              ),
            ],
          ),
          const SizedBox(height: 16),
          if (isCustomTable) ...[
            for (int i = 0; i < tables.length; i++) ...[
              if (i > 0) const SizedBox(height: 20),
              CustomTableEditor(
                key: ValueKey(tables[i]),
                table: tables[i],
                isLastTable: i == tables.length - 1,
                onChanged: onChanged,
                onRemoveTable: tables.length > 1
                    ? () => onTablesChanged([...tables]..removeAt(i))
                    : null,
              ),
            ],
            const SizedBox(height: 12),
            Align(
              alignment: Alignment.centerLeft,
              child: TextButton.icon(
                onPressed: () =>
                    onTablesChanged([...tables, CustomTable.defaultTable()]),
                icon: const Icon(Icons.add, size: 18),
                label: const Text('Add table'),
              ),
            ),
          ] else ...[
            for (int i = 0; i < items.length; i++)
              LineItemRow(
                key: ValueKey(items[i]),
                item: items[i],
                onChanged: onChanged,
                onRemove: items.length > 1
                    ? () {
                        items.removeAt(i);
                        onChanged();
                      }
                    : null,
              ),
            Align(
              alignment: Alignment.centerLeft,
              child: TextButton.icon(
                onPressed: () {
                  items.add(LineItem());
                  onChanged();
                },
                icon: const Icon(Icons.add, size: 18),
                label: const Text('Add item'),
              ),
            ),
          ],
        ],
      ),
    );
  }
}

/// Pill-shaped status selector shared by the invoice and quote form screens --
/// `statuses` controls which subset of DocumentStatus this instance offers
/// (invoices and quotes have different valid status sets), while the color
/// mapping below covers the full enum since it's shared across both.
class StatusDropdown extends StatelessWidget {
  final DocumentStatus value;
  final List<DocumentStatus> statuses;
  final ValueChanged<DocumentStatus>? onChanged;
  const StatusDropdown({
    super.key,
    required this.value,
    required this.statuses,
    this.onChanged,
  });

  Color get _bg => switch (value) {
    DocumentStatus.draft => AppTheme.subtle,
    DocumentStatus.open => AppTheme.accentSoft,
    DocumentStatus.pendingApproval => AppTheme.warningSoft,
    DocumentStatus.overdue => AppTheme.dangerSoft,
    DocumentStatus.partiallyPaid => AppTheme.warningSoft,
    DocumentStatus.approved => AppTheme.successSoft,
    DocumentStatus.paid => AppTheme.successSoft,
    DocumentStatus.paidRetention => const Color(0xFFF5F3FF),
  };

  Color get _fg => switch (value) {
    DocumentStatus.draft => AppTheme.muted,
    DocumentStatus.open => AppTheme.accent,
    DocumentStatus.pendingApproval => AppTheme.warning,
    DocumentStatus.overdue => AppTheme.danger,
    DocumentStatus.partiallyPaid => AppTheme.warning,
    DocumentStatus.approved => AppTheme.success,
    DocumentStatus.paid => AppTheme.success,
    DocumentStatus.paidRetention => const Color(0xFF7C3AED),
  };

  @override
  Widget build(BuildContext context) {
    return Container(
      margin: const EdgeInsets.symmetric(vertical: 8),
      padding: const EdgeInsets.symmetric(horizontal: 10),
      decoration: BoxDecoration(
        color: _bg,
        borderRadius: BorderRadius.circular(20),
        border: Border.all(color: _fg.withValues(alpha: 0.3)),
      ),
      child: DropdownButtonHideUnderline(
        child: DropdownButton<DocumentStatus>(
          value: value,
          isDense: true,
          icon: Icon(Icons.arrow_drop_down, color: _fg, size: 18),
          dropdownColor: Colors.white,
          borderRadius: BorderRadius.circular(8),
          selectedItemBuilder: (context) {
            return statuses.map((s) {
              return Center(
                child: Text(
                  s.label.toUpperCase(),
                  style: TextStyle(
                    fontSize: 10.5,
                    fontWeight: FontWeight.bold,
                    color: _fg,
                  ),
                ),
              );
            }).toList();
          },
          items: statuses
              .map(
                (s) => DropdownMenuItem(
                  value: s,
                  child: Padding(
                    padding: const EdgeInsets.symmetric(vertical: 4),
                    child: Text(
                      s.label.toUpperCase(),
                      style: const TextStyle(
                        fontSize: 11.5,
                        fontWeight: FontWeight.w600,
                      ),
                    ),
                  ),
                ),
              )
              .toList(),
          onChanged: onChanged == null ? null : (s) => onChanged!(s!),
        ),
      ),
    );
  }
}
