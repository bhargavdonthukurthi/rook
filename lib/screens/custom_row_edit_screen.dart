import 'package:flutter/material.dart';
import 'package:intl/intl.dart';
import '../models/models.dart';
import '../theme/app_theme.dart';
import '../theme/tokens.dart';
import '../widgets/common.dart';

/// Dedicated dialog/screen for adding or editing a single row in a [CustomTable].
/// Uses [ResponsiveDialogShell] to present as a centered modal dialog on desktop
/// and a full-screen form on mobile.
class CustomRowEditScreen extends StatefulWidget {
  final CustomTable table;
  final int? rowIndex;
  final List<String>? initialValues;
  final String currencySymbol;

  const CustomRowEditScreen({
    super.key,
    required this.table,
    this.rowIndex,
    this.initialValues,
    this.currencySymbol = '₹',
  });

  @override
  State<CustomRowEditScreen> createState() => _CustomRowEditScreenState();
}

class _CustomRowEditScreenState extends State<CustomRowEditScreen> {
  final _formKey = GlobalKey<FormState>();
  late final List<TextEditingController> _controllers;

  @override
  void initState() {
    super.initState();
    final headers = widget.table.headers;
    final initial = widget.initialValues;

    _controllers = List.generate(headers.length, (i) {
      if (initial != null && i < initial.length) {
        return TextEditingController(text: initial[i]);
      }
      // If creating new row and this is the first column '#', pre-fill with next row number
      if (i == 0 && headers.isNotEmpty && headers[0].trim() == '#') {
        return TextEditingController(text: '${widget.table.rows.length + 1}');
      }
      return TextEditingController();
    });
  }

  @override
  void dispose() {
    for (final c in _controllers) {
      c.dispose();
    }
    super.dispose();
  }

  double _getNumericValue(int? colIndex) {
    if (colIndex == null || colIndex < 0 || colIndex >= _controllers.length) return 0;
    final raw = _controllers[colIndex].text.replaceAll(RegExp(r'[^0-9.-]'), '');
    return double.tryParse(raw) ?? 0;
  }

  double get _computedAmount {
    if (widget.table.hasAutoAmount) {
      final qty = _getNumericValue(widget.table.quantityColumnIndex);
      final rate = _getNumericValue(widget.table.rateColumnIndex);
      return qty * rate;
    }
    return _getNumericValue(widget.table.amountColumnIndex);
  }

  void _save() {
    if (!_formKey.currentState!.validate()) return;

    if (widget.rowIndex != null && widget.table.isHeaderRow(widget.rowIndex!)) {
      final headerVal = _controllers.isNotEmpty ? _controllers[0].text.trim() : '';
      final values = List.generate(widget.table.headers.length, (i) => i == 0 ? headerVal : '<<');
      Navigator.pop(context, values);
      return;
    }

    final values = _controllers.map((c) => c.text.trim()).toList();

    // If table has auto-amount, write the computed amount into the amount column
    if (widget.table.hasAutoAmount && widget.table.amountColumnIndex != null) {
      final amtIdx = widget.table.amountColumnIndex!;
      if (amtIdx < values.length) {
        values[amtIdx] = _computedAmount.toStringAsFixed(2);
      }
    }

    Navigator.pop(context, values);
  }

  @override
  Widget build(BuildContext context) {
    final isEditing = widget.rowIndex != null;
    final isHeaderRow = isEditing && widget.table.isHeaderRow(widget.rowIndex!);
    final headers = widget.table.headers;
    final numFmt = NumberFormat.currency(symbol: widget.currencySymbol, decimalDigits: 2);

    return ResponsiveDialogShell(
      title: Row(
        children: [
          Container(
            padding: const EdgeInsets.all(8),
            decoration: BoxDecoration(
              color: AppTheme.accent.withValues(alpha: 0.1),
              borderRadius: BorderRadius.circular(8),
            ),
            child: Icon(
              isHeaderRow ? Icons.title : Icons.table_rows_outlined,
              size: 20,
              color: AppTheme.accent,
            ),
          ),
          const SizedBox(width: 12),
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              mainAxisSize: MainAxisSize.min,
              children: [
                Text(
                  isHeaderRow
                      ? 'Edit Write-up / Section Line #${widget.rowIndex! + 1}'
                      : (isEditing ? 'Edit Table Row #${widget.rowIndex! + 1}' : 'Add Table Row'),
                  style: TextStyle(
                    fontSize: 16,
                    fontWeight: FontWeight.w700,
                    color: AppTheme.text,
                  ),
                  overflow: TextOverflow.ellipsis,
                ),
                if (widget.table.label != null && widget.table.label!.trim().isNotEmpty) ...[
                  const SizedBox(height: 2),
                  Text(
                    widget.table.label!,
                    style: TextStyle(fontSize: 12, color: AppTheme.muted),
                    overflow: TextOverflow.ellipsis,
                  ),
                ],
              ],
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
            label: Text(isEditing ? 'Update Row' : 'Add Row to Table'),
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
            // Table Label / Context Banner if configured
            if (widget.table.label != null && widget.table.label!.trim().isNotEmpty) ...[
              Container(
                padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 10),
                decoration: BoxDecoration(
                  color: AppTheme.accent.withValues(alpha: 0.08),
                  borderRadius: BorderRadius.circular(8),
                  border: Border.all(color: AppTheme.accent.withValues(alpha: 0.2)),
                ),
                child: Row(
                  children: [
                    Icon(Icons.table_chart_outlined, size: 18, color: AppTheme.accent),
                    const SizedBox(width: 10),
                    Expanded(
                      child: Text(
                        widget.table.label!,
                        style: TextStyle(
                          fontSize: 13,
                          fontWeight: FontWeight.bold,
                          color: AppTheme.accent,
                        ),
                      ),
                    ),
                  ],
                ),
              ),
              const SizedBox(height: 14),
            ],

            // Column Fields Container
            Container(
              decoration: BoxDecoration(
                color: AppTheme.surface,
                borderRadius: BorderRadius.circular(10),
                border: Border.all(color: AppTheme.border),
              ),
              padding: const EdgeInsets.all(AppSpace.md),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.stretch,
                children: [
                  ..._buildFormFields(headers),

                  const SizedBox(height: 16),
                  const Divider(height: 1),
                  const SizedBox(height: 12),

                  // Live Calculated Row Total
                  Row(
                    mainAxisAlignment: MainAxisAlignment.spaceBetween,
                    children: [
                      Text(
                        'ROW AMOUNT',
                        style: TextStyle(
                          fontSize: 11,
                          fontWeight: FontWeight.w700,
                          letterSpacing: 0.8,
                          color: AppTheme.muted,
                        ),
                      ),
                      Text(
                        numFmt.format(_computedAmount),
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
        ),
      ),
    );
  }

  List<Widget> _buildFormFields(List<String> headers) {
    if (widget.rowIndex != null && widget.table.isHeaderRow(widget.rowIndex!)) {
      return [
        Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Row(
              children: [
                Icon(Icons.title, size: 16, color: AppTheme.accent),
                const SizedBox(width: 8),
                Text(
                  'WRITE-UP / SECTION TEXT',
                  style: TextStyle(fontSize: 11, fontWeight: FontWeight.w700, color: AppTheme.accent, letterSpacing: 0.5),
                ),
              ],
            ),
            const SizedBox(height: 8),
            TextFormField(
              controller: _controllers.isNotEmpty ? _controllers[0] : TextEditingController(),
              maxLines: 4,
              minLines: 2,
              decoration: InputDecoration(
                hintText: 'Enter section notes, scope details, or terms...',
                border: OutlineInputBorder(borderRadius: BorderRadius.circular(8)),
              ),
            ),
          ],
        ),
      ];
    }

    if (headers.isEmpty) {
      return [
        Padding(
          padding: const EdgeInsets.symmetric(vertical: 24),
          child: Center(
            child: Text(
              'This table has no columns yet.',
              style: TextStyle(fontSize: 13, color: AppTheme.muted),
            ),
          ),
        ),
      ];
    }

    final widgets = <Widget>[];
    final processed = <int>{};

    // Check if first column is '#' and second is description/item
    if (headers[0].trim() == '#' && headers.length > 1) {
      final isDesc = headers[1].toLowerCase().contains('desc') || headers[1].toLowerCase().contains('item');
      if (isDesc) {
        widgets.add(
          Row(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Expanded(
                flex: 1,
                child: _buildColumnField(0, headers[0]),
              ),
              const SizedBox(width: 12),
              Expanded(
                flex: 3,
                child: _buildColumnField(1, headers[1]),
              ),
            ],
          ),
        );
        processed.add(0);
        processed.add(1);
      }
    }

    // Check if quantity and rate can be paired side-by-side
    final qtyIdx = widget.table.quantityColumnIndex;
    final rateIdx = widget.table.rateColumnIndex;
    final pairQtyRate = qtyIdx != null &&
        rateIdx != null &&
        qtyIdx != rateIdx &&
        qtyIdx < headers.length &&
        rateIdx < headers.length &&
        !processed.contains(qtyIdx) &&
        !processed.contains(rateIdx);

    for (int i = 0; i < headers.length; i++) {
      if (processed.contains(i)) continue;

      if (pairQtyRate && (i == qtyIdx || i == rateIdx)) {
        widgets.add(
          Row(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Expanded(child: _buildColumnField(qtyIdx, headers[qtyIdx])),
              const SizedBox(width: 12),
              Expanded(child: _buildColumnField(rateIdx, headers[rateIdx])),
            ],
          ),
        );
        processed.add(qtyIdx);
        processed.add(rateIdx);
        continue;
      }

      widgets.add(_buildColumnField(i, headers[i]));
      processed.add(i);
    }

    final spacedWidgets = <Widget>[];
    for (int i = 0; i < widgets.length; i++) {
      if (i > 0) spacedWidgets.add(const SizedBox(height: 14));
      spacedWidgets.add(widgets[i]);
    }
    return spacedWidgets;
  }

  Widget _buildColumnField(int colIndex, String header) {
    final isAutoAmount = widget.table.hasAutoAmount && colIndex == widget.table.amountColumnIndex;
    final isQty = colIndex == widget.table.quantityColumnIndex;
    final isRate = colIndex == widget.table.rateColumnIndex;
    final cleanHeader = header.replaceAll('\n', ' ').replaceAll('/n', ' ').trim();
    final isPercentOrTax = cleanHeader.contains('%') ||
        cleanHeader.toLowerCase().contains('tax') ||
        cleanHeader.toLowerCase().contains('discount');
    final isNumeric = isQty || isRate || colIndex == widget.table.amountColumnIndex || isPercentOrTax;

    if (isAutoAmount) {
      final numFmt = NumberFormat.currency(symbol: widget.currencySymbol, decimalDigits: 2);
      return Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Row(
            mainAxisAlignment: MainAxisAlignment.spaceBetween,
            children: [
              Flexible(
                child: Text(
                  cleanHeader.toUpperCase(),
                  style: TextStyle(fontSize: 11, fontWeight: FontWeight.w700, color: AppTheme.muted),
                  overflow: TextOverflow.ellipsis,
                ),
              ),
              const SizedBox(width: 8),
              Container(
                padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 2),
                decoration: BoxDecoration(
                  color: AppTheme.accent.withValues(alpha: 0.1),
                  borderRadius: BorderRadius.circular(4),
                ),
                child: Text(
                  'Auto-computed (Qty × Rate)',
                  style: TextStyle(fontSize: 10, fontWeight: FontWeight.w600, color: AppTheme.accent),
                ),
              ),
            ],
          ),
          const SizedBox(height: 6),
          Container(
            width: double.infinity,
            padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 12),
            decoration: BoxDecoration(
              color: AppTheme.subtle,
              borderRadius: BorderRadius.circular(8),
              border: Border.all(color: AppTheme.border),
            ),
            child: Text(
              numFmt.format(_computedAmount),
              style: TextStyle(fontSize: 14, fontWeight: FontWeight.bold, color: AppTheme.text),
            ),
          ),
        ],
      );
    }

    final val = _controllers[colIndex].text;
    final isHMerged = val == '<<';
    final isVMerged = val == '^^';

    if (isHMerged || isVMerged) {
      return Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Text(
            cleanHeader.toUpperCase(),
            style: TextStyle(fontSize: 11, fontWeight: FontWeight.w700, color: AppTheme.muted),
          ),
          const SizedBox(height: 6),
          Container(
            padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 8),
            decoration: BoxDecoration(
              color: AppTheme.subtle,
              borderRadius: BorderRadius.circular(8),
              border: Border.all(color: AppTheme.border),
            ),
            child: Row(
              children: [
                Icon(
                  isHMerged ? Icons.keyboard_double_arrow_left : Icons.keyboard_double_arrow_up,
                  size: 16,
                  color: AppTheme.accent,
                ),
                const SizedBox(width: 8),
                Expanded(
                  child: Text(
                    isHMerged ? 'Merged with left column' : 'Merged with row above',
                    style: TextStyle(fontSize: 12.5, fontWeight: FontWeight.w600, color: AppTheme.text),
                  ),
                ),
                TextButton.icon(
                  icon: const Icon(Icons.link_off, size: 14),
                  label: const Text('Unmerge', style: TextStyle(fontSize: 11.5)),
                  style: TextButton.styleFrom(
                    visualDensity: VisualDensity.compact,
                    padding: const EdgeInsets.symmetric(horizontal: 8),
                  ),
                  onPressed: () {
                    setState(() {
                      _controllers[colIndex].text = '';
                    });
                  },
                ),
              ],
            ),
          ),
        ],
      );
    }

    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Row(
          mainAxisAlignment: MainAxisAlignment.spaceBetween,
          children: [
            Expanded(
              child: Text(
                cleanHeader.toUpperCase(),
                style: TextStyle(fontSize: 11, fontWeight: FontWeight.w700, color: AppTheme.muted),
                overflow: TextOverflow.ellipsis,
              ),
            ),
            Row(
              mainAxisSize: MainAxisSize.min,
              children: [
                if (colIndex > 0)
                  InkWell(
                    onTap: () {
                      setState(() {
                        _controllers[colIndex].text = '<<';
                      });
                    },
                    borderRadius: BorderRadius.circular(4),
                    child: Padding(
                      padding: const EdgeInsets.symmetric(horizontal: 4, vertical: 2),
                      child: Row(
                        children: [
                          Icon(Icons.keyboard_double_arrow_left, size: 12, color: AppTheme.accent),
                          const SizedBox(width: 2),
                          Text('Merge left', style: TextStyle(fontSize: 10, color: AppTheme.accent, fontWeight: FontWeight.w600)),
                        ],
                      ),
                    ),
                  ),
                if (widget.rowIndex != null && widget.rowIndex! > 0) ...[
                  const SizedBox(width: 6),
                  InkWell(
                    onTap: () {
                      setState(() {
                        _controllers[colIndex].text = '^^';
                      });
                    },
                    borderRadius: BorderRadius.circular(4),
                    child: Padding(
                      padding: const EdgeInsets.symmetric(horizontal: 4, vertical: 2),
                      child: Row(
                        children: [
                          Icon(Icons.keyboard_double_arrow_up, size: 12, color: AppTheme.accent),
                          const SizedBox(width: 2),
                          Text('Merge above', style: TextStyle(fontSize: 10, color: AppTheme.accent, fontWeight: FontWeight.w600)),
                        ],
                      ),
                    ),
                  ),
                ],
              ],
            ),
          ],
        ),
        const SizedBox(height: 6),
        TextFormField(
          controller: _controllers[colIndex],
          keyboardType: isNumeric
              ? const TextInputType.numberWithOptions(decimal: true)
              : TextInputType.multiline,
          maxLines: isNumeric ? 1 : null,
          minLines: isNumeric
              ? 1
              : (header.toLowerCase().contains('desc') ||
                      header.toLowerCase().contains('scope') ||
                      header.toLowerCase().contains('item')
                  ? 2
                  : 1),
          decoration: InputDecoration(
            hintText: 'Enter $cleanHeader',
            isDense: true,
            contentPadding: const EdgeInsets.symmetric(horizontal: 12, vertical: 12),
            border: OutlineInputBorder(
              borderRadius: BorderRadius.circular(8),
              borderSide: BorderSide(color: AppTheme.border),
            ),
            enabledBorder: OutlineInputBorder(
              borderRadius: BorderRadius.circular(8),
              borderSide: BorderSide(color: AppTheme.border),
            ),
          ),
          onChanged: (_) {
            if (isQty || isRate) {
              setState(() {});
            }
          },
        ),
      ],
    );
  }
}
