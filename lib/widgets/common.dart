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
                    Text(title,
                        style: Theme.of(context).textTheme.headlineSmall),
                    if (subtitle != null) ...[
                      const SizedBox(height: 4),
                      Text(subtitle!,
                          style: Theme.of(context).textTheme.bodySmall),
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
        Text(label,
            style: TextStyle(
                fontSize: 12,
                fontWeight: FontWeight.w500,
                color: AppTheme.muted)),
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
                child: Text(DateFormat.yMMMd().format(value),
                    style: const TextStyle(fontSize: 14)),
              ),
              Icon(Icons.calendar_today_outlined,
                  size: 16, color: AppTheme.muted),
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
  late final TextEditingController _desc =
      TextEditingController(text: widget.item.description);
  late final TextEditingController _qty = TextEditingController(
      text: widget.item.quantity == 0 ? '' : widget.item.quantity.toString());
  late final TextEditingController _price = TextEditingController(
      text:
          widget.item.unitPrice == 0 ? '' : widget.item.unitPrice.toString());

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
                contentPadding: EdgeInsets.symmetric(horizontal: 10, vertical: 10),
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
                  hintText: widget.item.type == LineItemType.flatFee ? 'Amount' : 'Unit price',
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
            color: widget.onRemove == null
                ? AppTheme.border
                : AppTheme.muted,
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
  });

  @override
  Widget build(BuildContext context) {
    final money = NumberFormat.currency(symbol: currencySymbol);
    return SectionCard(
      title: 'Summary',
      child: Column(
        children: [
          _row('Subtotal', money.format(subtotal)),
          if (taxPercent > 0)
            _row('Tax (${taxPercent.toStringAsFixed(1)}%)', money.format(tax)),
          if (retentionPercent > 0) ...[
            const Divider(height: 16),
            _row('Gross Total', money.format(total), bold: true),
            _row('Retention (${retentionPercent.toStringAsFixed(0)}%)', '-${money.format(retentionAmount)}'),
            if (retentionReleaseDate != null)
              Padding(
                padding: const EdgeInsets.only(bottom: 4),
                child: Row(
                  mainAxisAlignment: MainAxisAlignment.spaceBetween,
                  children: [
                    Text('Release Date', style: TextStyle(fontSize: 12, color: AppTheme.muted)),
                    Text(DateFormat('yyyy-MM-dd').format(retentionReleaseDate!), style: TextStyle(fontSize: 12, color: AppTheme.muted)),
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
                          strokeWidth: 2, color: Colors.white))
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
        children: [Text(l, style: s), Text(v, style: s)],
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
  const BankDetailsField({super.key, required this.value, required this.onChanged});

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
      rows.add(idx == -1
          ? _BankRow('', line.trim())
          : _BankRow(line.substring(0, idx).trim(), line.substring(idx + 1).trim()));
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
        Row(children: [
          Text('Bank details',
              style: TextStyle(fontSize: 12, fontWeight: FontWeight.w500, color: AppTheme.muted)),
          const Spacer(),
          InkWell(
            borderRadius: BorderRadius.circular(6),
            onTap: () => setState(() => _revealed = !_revealed),
            child: Padding(
              padding: const EdgeInsets.symmetric(horizontal: 4, vertical: 2),
              child: Row(mainAxisSize: MainAxisSize.min, children: [
                Icon(_revealed ? Icons.visibility_off_outlined : Icons.visibility_outlined,
                    size: 15, color: AppTheme.muted),
                const SizedBox(width: 5),
                Text(_revealed ? 'Hide' : 'Show', style: TextStyle(fontSize: 12, color: AppTheme.muted)),
              ]),
            ),
          ),
        ]),
        const SizedBox(height: 8),
        for (int i = 0; i < _rows.length; i++)
          Padding(
            padding: const EdgeInsets.only(bottom: 8),
            child: Row(children: [
              Expanded(
                flex: 2,
                child: TextField(
                  controller: _rows[i].label,
                  decoration: const InputDecoration(hintText: 'Field (e.g. IBAN)'),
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
            ]),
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

  const CustomTableEditor({
    super.key,
    required this.table,
    required this.onChanged,
  });

  @override
  State<CustomTableEditor> createState() => _CustomTableEditorState();
}

class _CustomTableEditorState extends State<CustomTableEditor> {
  final List<TextEditingController> _headerControllers = [];
  final List<List<TextEditingController>> _cellControllers = [];

  @override
  void initState() {
    super.initState();
    _syncControllers();
  }

  @override
  void dispose() {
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

  @override
  Widget build(BuildContext context) {
    final colCount = widget.table.headers.length;
    
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        // Column Configuration / Settings
        Row(
          mainAxisAlignment: MainAxisAlignment.spaceBetween,
          children: [
            Text('Custom Table Layout', style: TextStyle(fontWeight: FontWeight.bold, color: AppTheme.text)),
            Row(
              children: [
                const Text('Amount Column: ', style: TextStyle(fontSize: 12.5)),
                DropdownButton<int?>(
                  value: widget.table.amountColumnIndex,
                  style: TextStyle(color: AppTheme.text, fontSize: 13),
                  dropdownColor: AppTheme.surface,
                  items: [
                    const DropdownMenuItem(value: null, child: Text('None (Sum: 0)')),
                    for (int i = 0; i < colCount; i++)
                      DropdownMenuItem(
                        value: i,
                        child: Text(widget.table.headers[i].isNotEmpty ? widget.table.headers[i] : 'Col ${i + 1}'),
                      ),
                  ],
                  onChanged: (v) {
                    setState(() {
                      widget.table.amountColumnIndex = v;
                    });
                    widget.onChanged();
                  },
                ),
              ],
            ),
          ],
        ),
        const SizedBox(height: 12),
        
        // Table Grid
        SingleChildScrollView(
          scrollDirection: Axis.horizontal,
          child: Table(
            defaultColumnWidth: const FixedColumnWidth(150),
            columnWidths: {
              colCount: const FixedColumnWidth(50), // Delete button column
            },
            border: TableBorder.all(color: AppTheme.border, width: 1),
            children: [
              // Header Row (editable text fields for headers)
              TableRow(
                decoration: BoxDecoration(color: AppTheme.subtle),
                children: [
                  for (int i = 0; i < colCount; i++)
                    Padding(
                      padding: const EdgeInsets.all(4.0),
                      child: Row(
                        children: [
                          Expanded(
                            child: TextField(
                              controller: _headerControllers[i],
                              style: const TextStyle(fontSize: 12.5, fontWeight: FontWeight.bold),
                              decoration: const InputDecoration(
                                hintText: 'Col Header',
                                border: InputBorder.none,
                                enabledBorder: InputBorder.none,
                                focusedBorder: InputBorder.none,
                                filled: false,
                                contentPadding: EdgeInsets.zero,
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
                            icon: const Icon(Icons.remove_circle, size: 14, color: Colors.red),
                            onPressed: colCount > 1
                                ? () {
                                    setState(() {
                                      widget.table.headers.removeAt(i);
                                      for (final row in widget.table.rows) {
                                        if (i < row.length) {
                                          row.removeAt(i);
                                        }
                                      }
                                      if (widget.table.amountColumnIndex == i) {
                                        widget.table.amountColumnIndex = null;
                                      } else if (widget.table.amountColumnIndex != null && widget.table.amountColumnIndex! > i) {
                                        widget.table.amountColumnIndex = widget.table.amountColumnIndex! - 1;
                                      }
                                      _syncControllers();
                                    });
                                    widget.onChanged();
                                  }
                                : null,
                          ),
                        ],
                      ),
                    ),
                  // Empty space in header for the row delete button
                  const SizedBox(),
                ],
              ),
              
              // Data Rows
              for (int rowIdx = 0; rowIdx < widget.table.rows.length; rowIdx++)
                TableRow(
                  children: [
                    for (int colIdx = 0; colIdx < colCount; colIdx++)
                      Padding(
                        padding: const EdgeInsets.all(4.0),
                        child: Row(
                          children: [
                            Expanded(
                              child: widget.table.rows[rowIdx][colIdx] == '<<'
                                  ? const Text(
                                      'Merged with left',
                                      style: TextStyle(
                                        fontSize: 12.5,
                                        fontStyle: FontStyle.italic,
                                        color: Colors.grey,
                                      ),
                                    )
                                  : (widget.table.rows[rowIdx][colIdx] == '^^'
                                      ? const Text(
                                          'Merged with top',
                                          style: TextStyle(
                                            fontSize: 12.5,
                                            fontStyle: FontStyle.italic,
                                            color: Colors.grey,
                                          ),
                                        )
                                      : TextField(
                                          controller: _cellControllers[rowIdx][colIdx],
                                          style: const TextStyle(fontSize: 12.5),
                                          decoration: const InputDecoration(
                                            border: InputBorder.none,
                                            enabledBorder: InputBorder.none,
                                            focusedBorder: InputBorder.none,
                                            filled: false,
                                            contentPadding: EdgeInsets.zero,
                                          ),
                                          onChanged: (v) {
                                            widget.table.rows[rowIdx][colIdx] = v;
                                            widget.onChanged();
                                          },
                                        )),
                            ),
                            if (colIdx > 0 && widget.table.rows[rowIdx][colIdx] != '^^')
                              IconButton(
                                padding: EdgeInsets.zero,
                                constraints: const BoxConstraints(),
                                icon: widget.table.rows[rowIdx][colIdx] == '<<'
                                    ? const Icon(Icons.link_off, size: 14, color: Colors.blue)
                                    : const Icon(Icons.link, size: 14, color: Colors.grey),
                                tooltip: widget.table.rows[rowIdx][colIdx] == '<<'
                                    ? 'Split cell'
                                    : 'Merge with left cell',
                                onPressed: () {
                                  setState(() {
                                    if (widget.table.rows[rowIdx][colIdx] == '<<') {
                                      widget.table.rows[rowIdx][colIdx] = '';
                                    } else {
                                      widget.table.rows[rowIdx][colIdx] = '<<';
                                    }
                                    _syncControllers();
                                  });
                                  widget.onChanged();
                                },
                              ),
                            if (rowIdx > 0 && widget.table.rows[rowIdx][colIdx] != '<<') ...[
                              if (colIdx > 0 && widget.table.rows[rowIdx][colIdx] != '^^')
                                const SizedBox(width: 4),
                              IconButton(
                                padding: EdgeInsets.zero,
                                constraints: const BoxConstraints(),
                                icon: widget.table.rows[rowIdx][colIdx] == '^^'
                                    ? const RotatedBox(
                                        quarterTurns: 1,
                                        child: Icon(Icons.link_off, size: 14, color: Colors.blue),
                                      )
                                    : const RotatedBox(
                                        quarterTurns: 1,
                                        child: Icon(Icons.link, size: 14, color: Colors.grey),
                                      ),
                                tooltip: widget.table.rows[rowIdx][colIdx] == '^^'
                                    ? 'Split cell'
                                    : 'Merge with top cell',
                                onPressed: () {
                                  setState(() {
                                    if (widget.table.rows[rowIdx][colIdx] == '^^') {
                                      widget.table.rows[rowIdx][colIdx] = '';
                                    } else {
                                      widget.table.rows[rowIdx][colIdx] = '^^';
                                    }
                                    _syncControllers();
                                  });
                                  widget.onChanged();
                                },
                              ),
                            ],
                          ],
                        ),
                      ),
                    // Delete Row Button
                    IconButton(
                      padding: EdgeInsets.zero,
                      constraints: const BoxConstraints(),
                      icon: const Icon(Icons.close, size: 16, color: Colors.grey),
                      onPressed: widget.table.rows.length > 1
                          ? () {
                              setState(() {
                                widget.table.rows.removeAt(rowIdx);
                                _syncControllers();
                              });
                              widget.onChanged();
                            }
                          : null,
                    ),
                  ],
                ),
            ],
          ),
        ),
        const SizedBox(height: 12),
        
        // Add Buttons
        Row(
          children: [
            TextButton.icon(
              onPressed: () {
                setState(() {
                  widget.table.rows.add(List.generate(colCount, (_) => ''));
                  _syncControllers();
                });
                widget.onChanged();
              },
              icon: const Icon(Icons.add, size: 16),
              label: const Text('Add Row', style: TextStyle(fontSize: 12.5)),
            ),
            const SizedBox(width: 12),
            TextButton.icon(
              onPressed: () {
                setState(() {
                  widget.table.headers.add('Col ${colCount + 1}');
                  for (final row in widget.table.rows) {
                    row.add('');
                  }
                  _syncControllers();
                });
                widget.onChanged();
              },
              icon: const Icon(Icons.add_box, size: 16),
              label: const Text('Add Column', style: TextStyle(fontSize: 12.5)),
            ),
          ],
        ),
      ],
    );
  }
}

