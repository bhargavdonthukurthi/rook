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
        color: Colors.white,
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
            style: const TextStyle(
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
  const TField({
    super.key,
    required this.label,
    required this.controller,
    this.lines = 1,
    this.keyboard,
    this.hint,
    this.onChanged,
  });

  @override
  Widget build(BuildContext context) {
    return Labeled(
      label: label,
      child: TextField(
        controller: controller,
        maxLines: lines,
        keyboardType: keyboard,
        decoration: InputDecoration(hintText: hint),
        onChanged: onChanged,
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
              const Icon(Icons.calendar_today_outlined,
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
            flex: 5,
            child: TextField(
              controller: _desc,
              decoration: const InputDecoration(hintText: 'Description'),
              onChanged: (v) => widget.item.description = v,
            ),
          ),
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
          const SizedBox(width: 8),
          Expanded(
            flex: 2,
            child: TextField(
              controller: _price,
              decoration: const InputDecoration(hintText: 'Unit price'),
              keyboardType: TextInputType.number,
              onChanged: (v) {
                widget.item.unitPrice = double.tryParse(v) ?? 0;
                widget.onChanged();
              },
            ),
          ),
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
  final bool busy;
  final String buttonLabel;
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
  });

  @override
  Widget build(BuildContext context) {
    final money = NumberFormat.currency(symbol: '\$');
    return SectionCard(
      title: 'Summary',
      child: Column(
        children: [
          _row('Subtotal', money.format(subtotal)),
          _row('Tax (${taxPercent.toStringAsFixed(1)}%)',
              money.format(tax)),
          const Divider(height: 24),
          _row('Total', money.format(total), bold: true),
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

Future<void> showSnack(BuildContext ctx, String msg) async {
  ScaffoldMessenger.of(ctx).showSnackBar(SnackBar(content: Text(msg)));
}

