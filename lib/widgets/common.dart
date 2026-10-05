import 'package:flutter/material.dart';
import 'package:intl/intl.dart';
import '../models/models.dart';
import '../utils/error_sanitizer.dart';
import 'sheet_cells.dart';
import '../theme/app_theme.dart';
import '../theme/tokens.dart';
import '../screens/line_item_edit_screen.dart';
import '../screens/custom_row_edit_screen.dart';
import '../screens/custom_table_config_screen.dart';
import '../services/excel_import_service.dart';
import '../services/table_layout/layout_resolver.dart';

/// Rounded white card with subtle border — the main container for form groups.
class SectionCard extends StatelessWidget {
  final String? title;
  final String? subtitle;
  final IconData? icon;
  final Widget? trailing;
  final Widget child;
  final EdgeInsets padding;

  const SectionCard({
    super.key,
    this.title,
    this.subtitle,
    this.icon,
    this.trailing,
    required this.child,
    this.padding = const EdgeInsets.all(20),
  });

  @override
  Widget build(BuildContext context) {
    return Container(
      decoration: BoxDecoration(
        color: AppTheme.surface,
        borderRadius: BorderRadius.circular(AppRadius.card),
        border: Border.all(color: AppTheme.border),
        boxShadow: AppShadows.subtle(themeNotifier.isDark),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          if (title != null) ...[
            Padding(
              padding: const EdgeInsets.fromLTRB(20, 16, 20, 14),
              child: Row(
                children: [
                  if (icon != null) ...[
                    Container(
                      padding: const EdgeInsets.all(6),
                      decoration: BoxDecoration(
                        color: AppTheme.accent.withOpacity(0.08),
                        borderRadius: BorderRadius.circular(6),
                      ),
                      child: Icon(icon, size: 16, color: AppTheme.accent),
                    ),
                    const SizedBox(width: 10),
                  ],
                  Expanded(
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        Text(
                          title!,
                          style: TextStyle(
                            fontSize: 14.5,
                            fontWeight: FontWeight.w700,
                            color: AppTheme.text,
                            letterSpacing: -0.2,
                          ),
                        ),
                        if (subtitle != null) ...[
                          const SizedBox(height: 2),
                          Text(
                            subtitle!,
                            style: TextStyle(fontSize: 12, color: AppTheme.muted),
                          ),
                        ],
                      ],
                    ),
                  ),
                  if (trailing != null) trailing!,
                ],
              ),
            ),
            const Divider(height: 1),
          ],
          Padding(
            padding: padding,
            child: child,
          ),
        ],
      ),
    );
  }
}

/// Standard page layout — title, subtitle, optional actions, and scrollable body.
/// Supports a dedicated [mobileBody] and [floatingActionButton] for responsive mobile views.
class ModulePage extends StatelessWidget {
  final String title;
  final String? subtitle;
  final List<Widget>? actions;
  final Widget body;
  final Widget? mobileBody;
  final Widget? floatingActionButton;
  final bool showMobileHeader;

  const ModulePage({
    super.key,
    required this.title,
    this.subtitle,
    this.actions,
    required this.body,
    this.mobileBody,
    this.floatingActionButton,
    this.showMobileHeader = false,
  });

  @override
  Widget build(BuildContext context) {
    return LayoutBuilder(builder: (context, constraints) {
      final isPhone = constraints.maxWidth < AppMobile.compactMax;

      if (isPhone && mobileBody != null) {
        return Scaffold(
          backgroundColor: Colors.transparent,
          floatingActionButton: floatingActionButton,
          body: mobileBody!,
        );
      }

      final titleBlock = Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        mainAxisSize: MainAxisSize.min,
        children: [
          Text(title, style: Theme.of(context).textTheme.headlineSmall),
          if (subtitle != null) ...[
            const SizedBox(height: 4),
            Text(subtitle!, style: Theme.of(context).textTheme.bodySmall),
          ],
        ],
      );

      final validActions = actions?.where((w) {
        if (w is SizedBox && (w.height == null || w.height == 0)) return false;
        return true;
      }).toList();

      final header = isPhone
          ? (showMobileHeader
              ? Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    titleBlock,
                    if (validActions != null && validActions.isNotEmpty) ...[
                      const SizedBox(height: AppSpace.md),
                      for (final action in validActions) ...[
                        SizedBox(width: double.infinity, child: action),
                        if (action != validActions.last) const SizedBox(height: AppSpace.sm),
                      ],
                    ],
                  ],
                )
              : const SizedBox.shrink())
          : Row(
              children: [
                Expanded(child: titleBlock),
                if (actions != null) ...actions!,
              ],
            );

      final content = SingleChildScrollView(
        padding: EdgeInsets.all(isPhone ? AppSpace.lg : 32),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            header,
            if (!isPhone || showMobileHeader) const SizedBox(height: 24),
            body,
            if (isPhone) const SizedBox(height: AppMobile.scrollBottomClearanceWithFab),
          ],
        ),
      );

      if (isPhone && floatingActionButton != null) {
        return Scaffold(
          backgroundColor: Colors.transparent,
          floatingActionButton: floatingActionButton,
          body: content,
        );
      }

      return content;
    });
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
            fontWeight: FontWeight.w600,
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
  final Widget? prefix;
  final Widget? suffix;
  final bool readOnly;
  final VoidCallback? onTap;

  const TField({
    super.key,
    required this.label,
    required this.controller,
    this.lines = 1,
    this.keyboard,
    this.hint,
    this.onChanged,
    this.validator,
    this.prefix,
    this.suffix,
    this.readOnly = false,
    this.onTap,
  });

  @override
  Widget build(BuildContext context) {
    return Labeled(
      label: label,
      child: TextFormField(
        controller: controller,
        readOnly: readOnly,
        onTap: onTap,
        maxLines: lines > 1 ? null : lines,
        minLines: lines,
        keyboardType: lines > 1 ? TextInputType.multiline : keyboard,
        decoration: InputDecoration(
          hintText: hint,
          prefixIcon: prefix,
          suffixIcon: suffix,
          isDense: true,
          contentPadding: const EdgeInsets.symmetric(horizontal: 14, vertical: 12),
        ),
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
          decoration: const InputDecoration(
            contentPadding: EdgeInsets.symmetric(horizontal: 14, vertical: 12),
            isDense: true,
          ),
          child: Row(
            children: [
              Expanded(
                child: Text(
                  DateFormat.yMMMd().format(value),
                  style: TextStyle(
                    fontSize: 13.5,
                    fontWeight: FontWeight.w500,
                    color: AppTheme.text,
                    fontFeatures: const [FontFeature.tabularFigures()],
                  ),
                ),
              ),
              Icon(Icons.calendar_today_outlined, size: 16, color: AppTheme.muted),
            ],
          ),
        ),
      ),
    );
  }
}

/// Modern dropdown field that matches [TField] and [DateField] styling.
class AppDropdownField<T> extends StatelessWidget {
  final String label;
  final T? value;
  final List<DropdownMenuItem<T>> items;
  final ValueChanged<T?>? onChanged;
  final String? hint;
  final Widget? prefixIcon;
  final FormFieldValidator<T>? validator;

  const AppDropdownField({
    super.key,
    required this.label,
    required this.value,
    required this.items,
    this.onChanged,
    this.hint,
    this.prefixIcon,
    this.validator,
  });

  @override
  Widget build(BuildContext context) {
    return Labeled(
      label: label,
      child: DropdownButtonFormField<T>(
        value: value,
        items: items,
        onChanged: onChanged,
        validator: validator,
        isExpanded: true,
        icon: Icon(Icons.keyboard_arrow_down, size: 18, color: AppTheme.muted),
        dropdownColor: AppTheme.surface,
        borderRadius: BorderRadius.circular(10),
        decoration: InputDecoration(
          hintText: hint,
          prefixIcon: prefixIcon,
          contentPadding: const EdgeInsets.symmetric(horizontal: 14, vertical: 12),
          isDense: true,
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
        crossAxisAlignment: CrossAxisAlignment.start,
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
              maxLines: null,
              minLines: 1,
              keyboardType: TextInputType.multiline,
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
  final bool showActionButton;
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
  final bool showSubtotal;
  final ValueChanged<bool>? onShowSubtotalChanged;

  const TotalsPanel({
    super.key,
    required this.subtotal,
    required this.tax,
    required this.total,
    required this.taxPercent,
    required this.busy,
    required this.onGenerate,
    this.buttonLabel = 'Save',
    this.showActionButton = true,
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
    this.showSubtotal = true,
    this.onShowSubtotalChanged,
  });

  @override
  Widget build(BuildContext context) {
    final money = NumberFormat.currency(symbol: currencySymbol);
    return SectionCard(
      title: 'Summary',
      trailing: onShowSubtotalChanged != null
          ? Row(
              mainAxisSize: MainAxisSize.min,
              children: [
                Text(
                  'Show Totals',
                  style: TextStyle(
                    fontSize: 12,
                    fontWeight: FontWeight.w500,
                    color: showSubtotal ? AppTheme.text : AppTheme.muted,
                  ),
                ),
                const SizedBox(width: 6),
                SizedBox(
                  height: 24,
                  child: FittedBox(
                    fit: BoxFit.contain,
                    child: Switch(
                      value: showSubtotal,
                      onChanged: onShowSubtotalChanged,
                    ),
                  ),
                ),
              ],
            )
          : null,
      child: Column(
        children: [
          if (!showSubtotal)
            Padding(
              padding: const EdgeInsets.symmetric(vertical: 8),
              child: Container(
                padding: const EdgeInsets.all(12),
                decoration: BoxDecoration(
                  color: AppTheme.surface,
                  borderRadius: BorderRadius.circular(8),
                  border: Border.all(color: AppTheme.border),
                ),
                child: Row(
                  children: [
                    Icon(Icons.visibility_off_outlined, size: 16, color: AppTheme.muted),
                    const SizedBox(width: 8),
                    Expanded(
                      child: Text(
                        'Subtotal & Total are hidden on the generated quotation PDF.',
                        style: TextStyle(fontSize: 12, color: AppTheme.muted),
                      ),
                    ),
                  ],
                ),
              ),
            )
          else ...[
            _row('Subtotal', money.format(subtotal)),
            if (discountController != null)
              Padding(
                padding: const EdgeInsets.symmetric(vertical: 4),
                child: Row(
                  children: [
                    Expanded(
                      child: Text('Discount',
                          style: TextStyle(fontWeight: FontWeight.w500, fontSize: 14, color: AppTheme.text)),
                    ),
                    SizedBox(
                      width: 90,
                      child: TextFormField(
                        controller: discountController,
                        textAlign: TextAlign.right,
                        keyboardType: const TextInputType.numberWithOptions(decimal: true),
                        decoration: const InputDecoration(
                            isDense: true, contentPadding: EdgeInsets.symmetric(horizontal: 8, vertical: 8)),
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
                            isDense: true, contentPadding: EdgeInsets.symmetric(horizontal: 8, vertical: 8)),
                        items: [
                          const DropdownMenuItem(value: true, child: Text('%')),
                          DropdownMenuItem(value: false, child: Text(currencySymbol)),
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
              _editableRow('Shipping Charges', shippingController!, onShippingChanged),
            if (adjustmentController != null)
              _editableRow('Adjustment', adjustmentController!, onAdjustmentChanged, signed: true),
            if (roundOffController != null)
              _editableRow('Round Off', roundOffController!, onRoundOffChanged, signed: true),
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
          ],
          if (showActionButton) ...[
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
                    : const Icon(Icons.check, size: 18),
                label: Text(busy ? 'Saving…' : buttonLabel),
              ),
            ),
          ],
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

  Widget _editableRow(String label, TextEditingController controller, ValueChanged<String>? onChanged,
      {bool signed = false}) {
    return Padding(
      padding: const EdgeInsets.symmetric(vertical: 4),
      child: Row(
        children: [
          Expanded(
            child: Text(label, style: TextStyle(fontWeight: FontWeight.w500, fontSize: 14, color: AppTheme.text)),
          ),
          SizedBox(
            width: 110,
            child: TextFormField(
              controller: controller,
              textAlign: TextAlign.right,
              keyboardType: TextInputType.numberWithOptions(decimal: true, signed: signed),
              decoration: const InputDecoration(
                  isDense: true, contentPadding: EdgeInsets.symmetric(horizontal: 8, vertical: 8)),
              onChanged: onChanged,
            ),
          ),
        ],
      ),
    );
  }
}

/// Compact pill-shaped status badge for documents.
class StatusBadge extends StatelessWidget {
  final DocumentStatus status;
  const StatusBadge({super.key, required this.status});

  Color get _bg => switch (status) {
        DocumentStatus.draft => AppTheme.subtle,
        DocumentStatus.open => AppTheme.accentSoft,
        DocumentStatus.pendingApproval => AppTheme.warningSoft,
        DocumentStatus.overdue => AppTheme.dangerSoft,
        DocumentStatus.partiallyPaid => AppTheme.warningSoft,
        DocumentStatus.approved => AppTheme.successSoft,
        DocumentStatus.paid => AppTheme.successSoft,
        DocumentStatus.paidRetention => const Color(0xFFF5F3FF),
        DocumentStatus.voided => AppTheme.subtle,
        DocumentStatus.rejected => AppTheme.dangerSoft,
      };

  Color get _fg => switch (status) {
        DocumentStatus.draft => AppTheme.muted,
        DocumentStatus.open => AppTheme.accent,
        DocumentStatus.pendingApproval => AppTheme.warning,
        DocumentStatus.overdue => AppTheme.danger,
        DocumentStatus.partiallyPaid => AppTheme.warning,
        DocumentStatus.approved => AppTheme.success,
        DocumentStatus.paid => AppTheme.success,
        DocumentStatus.paidRetention => const Color(0xFF7C3AED),
        DocumentStatus.voided => AppTheme.muted,
        DocumentStatus.rejected => AppTheme.danger,
      };

  @override
  Widget build(BuildContext context) {
    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 2.5),
      decoration: BoxDecoration(
        color: _bg,
        borderRadius: BorderRadius.circular(12),
        border: Border.all(color: _fg.withValues(alpha: 0.3)),
      ),
      child: Text(
        status.label.toUpperCase(),
        style: TextStyle(
          fontSize: 10,
          fontWeight: FontWeight.w700,
          letterSpacing: 0.4,
          color: _fg,
        ),
      ),
    );
  }
}

/// Compact pill-shaped status selector used in a document form's AppBar.
/// `statuses` is the set of values this document kind can move through --
/// quotes and invoices have different lifecycles, so each screen passes its
/// own list rather than this widget assuming one.
class StatusDropdown extends StatelessWidget {
  final DocumentStatus value;
  final List<DocumentStatus> statuses;
  final ValueChanged<DocumentStatus>? onChanged;
  const StatusDropdown({super.key, required this.value, required this.statuses, this.onChanged});

  Color get _bg => switch (value) {
        DocumentStatus.draft => AppTheme.subtle,
        DocumentStatus.open => AppTheme.accentSoft,
        DocumentStatus.pendingApproval => AppTheme.warningSoft,
        DocumentStatus.overdue => AppTheme.dangerSoft,
        DocumentStatus.partiallyPaid => AppTheme.warningSoft,
        DocumentStatus.approved => AppTheme.successSoft,
        DocumentStatus.paid => AppTheme.successSoft,
        DocumentStatus.paidRetention => const Color(0xFFF5F3FF),
        DocumentStatus.voided => AppTheme.subtle,
        DocumentStatus.rejected => AppTheme.dangerSoft,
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
        DocumentStatus.voided => AppTheme.muted,
        DocumentStatus.rejected => AppTheme.danger,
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
              .map((s) => DropdownMenuItem(
                    value: s,
                    child: Padding(
                      padding: const EdgeInsets.symmetric(vertical: 4),
                      child: Text(
                        s.label.toUpperCase(),
                        style: const TextStyle(fontSize: 11.5, fontWeight: FontWeight.w600),
                      ),
                    ),
                  ))
              .toList(),
          onChanged: onChanged == null ? null : (s) => onChanged!(s!),
        ),
      ),
    );
  }
}

/// Shared bottom bar for invoice/quote form and detail screens on phone
/// width, where their previous single AppBar Row (Total/Status text +
/// Preview/Save/Generate-PDF or Edit/Record-Payment buttons) overflowed.
/// Deliberately generic -- a leading info widget plus a row of actions --
/// since the form and detail screens put different things in each slot;
/// callers decide what's a full button vs. an icon-only one.
class DocumentActionBar extends StatelessWidget {
  final Widget? leading;
  final List<Widget> actions;
  const DocumentActionBar({super.key, this.leading, required this.actions});

  @override
  Widget build(BuildContext context) {
    return BottomAppBar(
      color: AppTheme.surface,
      padding: const EdgeInsets.symmetric(horizontal: AppSpace.lg, vertical: AppSpace.sm),
      child: Row(
        children: [
          if (leading != null) Expanded(child: leading!) else const Spacer(),
          for (final action in actions) ...[
            action,
            if (action != actions.last) const SizedBox(width: AppSpace.sm),
          ],
        ],
      ),
    );
  }
}

/// Chrome for a form/detail dialog that's too tall or field-heavy for a
/// phone-width `AlertDialog`: a centered [Dialog] on screens >=
/// [AppMobile.mediumMax], or a full-screen [Scaffold] route below it (so the
/// keyboard and bottom nav don't fight a floating card for space). The
/// close/back affordance is owned here, not by [title], so it can move from
/// an inline button (dialog) to the AppBar's leading slot (phone) without
/// [title] knowing which chrome it ended up in. Pair with
/// [showResponsiveDialog].
class ResponsiveDialogShell extends StatelessWidget {
  final Widget title;
  /// Shown directly under the header in both chrome variants (as the
  /// [AppBar.bottom] on phone). Only needed by dialogs with a `TabBarView`
  /// body -- omit for a plain scrolling form/detail body.
  final PreferredSizeWidget? tabBar;
  final Widget body;
  /// False when [body] manages its own scrolling/flex (a `TabBarView`, a
  /// `ListView`) and must not be nested inside a [SingleChildScrollView],
  /// which would hand it an unbounded height.
  final bool scrollableBody;
  final Widget footer;
  const ResponsiveDialogShell({
    super.key,
    required this.title,
    this.tabBar,
    required this.body,
    this.scrollableBody = true,
    required this.footer,
  });

  @override
  Widget build(BuildContext context) {
    final isWide = MediaQuery.of(context).size.width >= AppMobile.mediumMax;
    final content = scrollableBody
        ? SingleChildScrollView(
            padding: const EdgeInsets.fromLTRB(24, 20, 24, 20),
            child: body,
          )
        : body;
    if (isWide) {
      return Dialog(
        shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(12)),
        child: ConstrainedBox(
          constraints: const BoxConstraints(maxWidth: 600, maxHeight: 760),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              Padding(
                padding: const EdgeInsets.fromLTRB(24, 24, 24, 16),
                child: Row(children: [
                  Expanded(child: title),
                  IconButton(
                    onPressed: () => Navigator.pop(context),
                    icon: const Icon(Icons.close, size: 20),
                    color: AppTheme.muted,
                  ),
                ]),
              ),
              const Divider(height: 1),
              if (tabBar != null) tabBar!,
              if (tabBar != null) const Divider(height: 1),
              Flexible(child: content),
              const Divider(height: 1),
              Padding(padding: const EdgeInsets.all(20), child: footer),
            ],
          ),
        ),
      );
    }
    return Scaffold(
      appBar: AppBar(
        leading: IconButton(
          onPressed: () => Navigator.pop(context),
          icon: const Icon(Icons.close),
        ),
        title: title,
        bottom: tabBar,
      ),
      body: content,
      bottomNavigationBar: DocumentActionBar(actions: [footer]),
    );
  }
}

/// Side by side on wide screens; stacked full-width on phone. A `Row` of two
/// `Expanded` fields never overflows, but it does cram two labeled inputs
/// into a width neither can comfortably use once the row goes below phone
/// width -- this is the fix for that, not for a crash.
Widget pairedFields(bool isWide, Widget left, Widget right, {double gap = 12}) {
  if (isWide) {
    return Row(children: [
      Expanded(child: left),
      SizedBox(width: gap),
      Expanded(child: right),
    ]);
  }
  return Column(children: [
    left,
    SizedBox(height: gap),
    right,
  ]);
}

/// Wraps a primary-action button: right-aligned at a fixed width on wide
/// screens (matching the desktop convention of not stretching buttons to
/// fill the page), full-width on phone (the standard mobile CTA shape).
Widget primaryActionButton(bool isWide, Widget button, {double wideWidth = 220}) {
  if (isWide) {
    return Align(
      alignment: Alignment.centerRight,
      child: SizedBox(width: wideWidth, child: button),
    );
  }
  return SizedBox(width: double.infinity, child: button);
}

/// Presents [builder] via [ResponsiveDialogShell]'s own rule: `showDialog` on
/// wide screens, a full-screen route on phone width. [builder] must return a
/// [ResponsiveDialogShell] (or something that also branches on the same
/// breakpoint) since the presentation mechanism alone doesn't change how the
/// content is framed.
Future<T?> showResponsiveDialog<T>(BuildContext context, WidgetBuilder builder) {
  final isWide = MediaQuery.of(context).size.width >= AppMobile.mediumMax;
  if (isWide) return showDialog<T>(context: context, builder: builder);
  return Navigator.push<T>(
    context,
    MaterialPageRoute(fullscreenDialog: true, builder: builder),
  );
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
  final clean = ErrorSanitizer.format(msg);
  ScaffoldMessenger.of(ctx).showSnackBar(SnackBar(content: Text(clean)));
}

Future<void> showErrorSnack(BuildContext ctx, dynamic error, {String? prefix}) async {
  final clean = ErrorSanitizer.format(error);
  final fullMsg = prefix != null ? '$prefix: $clean' : clean;
  ScaffoldMessenger.of(ctx).showSnackBar(
    SnackBar(
      content: Row(
        children: [
          const Icon(Icons.error_outline_rounded, color: Colors.white, size: 18),
          const SizedBox(width: 8),
          Expanded(child: Text(fullMsg)),
        ],
      ),
      backgroundColor: const Color(0xFFB42318),
      behavior: SnackBarBehavior.floating,
    ),
  );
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

  // Per-column/per-cell action icons (remove column, merge cell) only show
  // on hover -- always-visible icons on every single header and cell made
  // the grid read as cluttered even when nobody was trying to use them.
  int? _hoveredHeaderCol;
  (int, int)? _hoveredCell;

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
    final w = (current != null && current.length == n) ? current : List.generate(n, (j) => _colWidth(j));
    w[i] = (w[i] + dx).clamp(_minColWidth, 2000.0);
    setState(() => widget.table.columnWidths = w);
    widget.onChanged();
  }

  void _resizeRow(int r, double dy) {
    final n = widget.table.rows.length;
    final current = widget.table.rowHeights;
    final h = (current != null && current.length == n) ? current : List.generate(n, (j) => _rowMinHeight(j) ?? _defaultRowHeight);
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
      } else if (widget.table.amountColumnIndex != null && widget.table.amountColumnIndex! > i) {
        widget.table.amountColumnIndex = widget.table.amountColumnIndex! - 1;
      }
      if (widget.table.quantityColumnIndex == i) {
        widget.table.quantityColumnIndex = null;
      } else if (widget.table.quantityColumnIndex != null && widget.table.quantityColumnIndex! > i) {
        widget.table.quantityColumnIndex = widget.table.quantityColumnIndex! - 1;
      }
      if (widget.table.rateColumnIndex == i) {
        widget.table.rateColumnIndex = null;
      } else if (widget.table.rateColumnIndex != null && widget.table.rateColumnIndex! > i) {
        widget.table.rateColumnIndex = widget.table.rateColumnIndex! - 1;
      }
      if (widget.table.columnWidths != null && i < widget.table.columnWidths!.length) {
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
      if (widget.table.rowHeights != null && rowIdx < widget.table.rowHeights!.length) {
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
      if (oldIndex < newIndex) {
        newIndex -= 1;
      }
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
      widget.table.rows[rowIdx][colIdx] = widget.table.rows[rowIdx][colIdx] == '<<' ? '' : '<<';
      _syncControllers();
    });
    widget.onChanged();
  }

  void _toggleMergeTop(int rowIdx, int colIdx) {
    setState(() {
      widget.table.rows[rowIdx][colIdx] = widget.table.rows[rowIdx][colIdx] == '^^' ? '' : '^^';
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
                  hintStyle: Theme.of(context).textTheme.titleMedium?.copyWith(color: AppTheme.muted),
                ),
                onChanged: (v) {
                  widget.table.label = v.isEmpty ? null : v;
                  widget.onChanged();
                },
              ),
            ),
            const SizedBox(width: 12),
            Text('Amount Column: ', style: TextStyle(fontSize: 12.5, color: AppTheme.muted)),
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
                icon: Icon(Icons.delete_outline, size: 18, color: AppTheme.danger),
                onPressed: widget.onRemoveTable,
              ),
            ],
          ],
        ),
        const SizedBox(height: 4),
        Wrap(
          spacing: 8,
          runSpacing: 4,
          crossAxisAlignment: WrapCrossAlignment.center,
          children: [
            Text('Quantity Column: ', style: TextStyle(fontSize: 12.5, color: AppTheme.muted)),
            DropdownButton<int?>(
              value: widget.table.quantityColumnIndex,
              style: TextStyle(color: AppTheme.text, fontSize: 13),
              dropdownColor: AppTheme.surface,
              items: [
                const DropdownMenuItem(value: null, child: Text('None')),
                for (int i = 0; i < colCount; i++)
                  DropdownMenuItem(
                    value: i,
                    child: Text(widget.table.headers[i].isNotEmpty ? widget.table.headers[i] : 'Col ${i + 1}'),
                  ),
              ],
              onChanged: (v) {
                setState(() => widget.table.quantityColumnIndex = v);
                widget.onChanged();
              },
            ),
            const SizedBox(width: 16),
            Text('Rate Column: ', style: TextStyle(fontSize: 12.5, color: AppTheme.muted)),
            DropdownButton<int?>(
              value: widget.table.rateColumnIndex,
              style: TextStyle(color: AppTheme.text, fontSize: 13),
              dropdownColor: AppTheme.surface,
              items: [
                const DropdownMenuItem(value: null, child: Text('None')),
                for (int i = 0; i < colCount; i++)
                  DropdownMenuItem(
                    value: i,
                    child: Text(widget.table.headers[i].isNotEmpty ? widget.table.headers[i] : 'Col ${i + 1}'),
                  ),
              ],
              onChanged: (v) {
                setState(() => widget.table.rateColumnIndex = v);
                widget.onChanged();
              },
            ),
            if (widget.table.hasAutoAmount) ...[
              const SizedBox(width: 10),
              Icon(Icons.bolt, size: 14, color: AppTheme.accent),
              const SizedBox(width: 2),
              Text('Amount auto-calculates', style: TextStyle(fontSize: 11.5, fontStyle: FontStyle.italic, color: AppTheme.muted)),
            ],
          ],
        ),
        const SizedBox(height: 4),
        Row(children: [
          Icon(Icons.open_with, size: 13, color: AppTheme.muted),
          const SizedBox(width: 5),
          Expanded(
            child: Text('Drag the thin lines between columns or rows to resize them',
                style: TextStyle(fontSize: 11.5, color: AppTheme.muted)),
          ),
        ]),
        const SizedBox(height: 6),
        Wrap(
          spacing: 16,
          runSpacing: 8,
          crossAxisAlignment: WrapCrossAlignment.center,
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
              _buildToggleCheckbox(
                label: 'Show total (sums all tables)',
                value: widget.table.showTotal,
                onChanged: (v) {
                  setState(() => widget.table.showTotal = v ?? true);
                  widget.onChanged();
                },
              ),
              if (widget.table.showTotal) ...[
                _buildToggleCheckbox(
                  label: 'Show total in a box',
                  value: widget.table.boxedTotal,
                  onChanged: (v) {
                    setState(() => widget.table.boxedTotal = v ?? false);
                    widget.onChanged();
                  },
                ),
              ],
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
                    onReorder: _reorderRow,
                    children: [
                      for (int rowIdx = 0; rowIdx < widget.table.rows.length; rowIdx++)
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
          const SizedBox(width: 32), // aligns with each row's drag-handle column
          for (int i = 0; i < colCount; i++) ...[
            SizedBox(
              width: _colWidth(i),
              child: MouseRegion(
                onEnter: (_) => setState(() => _hoveredHeaderCol = i),
                onExit: (_) => setState(() => _hoveredHeaderCol = null),
                child: Padding(
                padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 6),
                child: Row(
                  children: [
                    Expanded(
                      child: TextField(
                        controller: _headerControllers[i],
                        style: const TextStyle(fontSize: 12.5, fontWeight: FontWeight.w700),
                        decoration: _cellDecoration.copyWith(hintText: 'Col Header'),
                        // Touch has no hover -- tapping into a header field
                        // (which a touch user must do anyway to rename it)
                        // is the touch-equivalent reveal trigger for the
                        // remove-column icon, alongside mouse hover.
                        onTap: () => setState(() => _hoveredHeaderCol = i),
                        onChanged: (v) {
                          widget.table.headers[i] = v;
                          widget.onChanged();
                        },
                      ),
                    ),
                    Visibility(
                      visible: _hoveredHeaderCol == i,
                      maintainSize: true,
                      maintainAnimation: true,
                      maintainState: true,
                      child: IconButton(
                        padding: EdgeInsets.zero,
                        constraints: const BoxConstraints(),
                        icon: Icon(Icons.remove_circle_outline, size: 14, color: colCount > 1 ? AppTheme.danger : AppTheme.border),
                        onPressed: colCount > 1 ? () => _removeColumn(i) : null,
                      ),
                    ),
                  ],
                ),
                ),
              ),
            ),
            _ResizeHandle(vertical: true, onDrag: (dx) => _resizeColumn(i, dx)),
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
                    child: Icon(Icons.drag_indicator, size: 18, color: AppTheme.muted),
                  ),
                ),
              ),
            ),
            for (int colIdx = 0; colIdx < colCount; colIdx++) ...[
              SizedBox(
                width: _colWidth(colIdx),
                child: Padding(
                  padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 6),
                  child: _buildCell(rowIdx, colIdx),
                ),
              ),
              SizedBox(
                width: 8,
                child: Center(child: Container(width: 1.5, height: double.infinity, color: AppTheme.border)),
              ),
            ],
            SizedBox(
              width: 40,
              child: Center(
                child: IconButton(
                  padding: EdgeInsets.zero,
                  constraints: const BoxConstraints(),
                  icon: Icon(Icons.close, size: 16, color: widget.table.rows.length > 1 ? AppTheme.muted : AppTheme.border),
                  onPressed: widget.table.rows.length > 1 ? () => _removeRow(rowIdx) : null,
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
      decoration: BoxDecoration(
        border: Border(top: BorderSide(color: AppTheme.border, width: 1.5)),
      ),
      child: IntrinsicWidth(
        child: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            rowContent,
            _ResizeHandle(vertical: false, onDrag: (dy) => _resizeRow(rowIdx, dy)),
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
    final isAutoAmount = widget.table.hasAutoAmount && colIdx == widget.table.amountColumnIndex;

    final isHovered = _hoveredCell == (rowIdx, colIdx);

    return MouseRegion(
      onEnter: (_) => setState(() => _hoveredCell = (rowIdx, colIdx)),
      onExit: (_) => setState(() => _hoveredCell = null),
      child: Row(
      children: [
        Expanded(
          // Touch has no hover -- tapping the cell (a merged-cell label, or
          // the cell itself before editing) is the touch-equivalent reveal
          // trigger for the merge/split icons, alongside mouse hover.
          child: isMergedLeft
              ? GestureDetector(
                  behavior: HitTestBehavior.opaque,
                  onTap: () => setState(() => _hoveredCell = (rowIdx, colIdx)),
                  child: Text('Merged with left', style: TextStyle(fontSize: 12.5, fontStyle: FontStyle.italic, color: AppTheme.muted)),
                )
              : isMergedTop
                  ? GestureDetector(
                      behavior: HitTestBehavior.opaque,
                      onTap: () => setState(() => _hoveredCell = (rowIdx, colIdx)),
                      child: Text('Merged with top', style: TextStyle(fontSize: 12.5, fontStyle: FontStyle.italic, color: AppTheme.muted)),
                    )
                  : isAutoAmount
                      ? Container(
                          padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 6),
                          decoration: BoxDecoration(
                            color: AppTheme.subtle,
                            borderRadius: BorderRadius.circular(6),
                          ),
                          child: Text(
                            widget.table.computedAmountForRow(rowIdx).toStringAsFixed(2),
                            style: TextStyle(fontSize: 12.5, color: AppTheme.muted),
                          ),
                        )
                      : TextField(
                          controller: _cellControllers[rowIdx][colIdx],
                          style: const TextStyle(fontSize: 12.5),
                          decoration: _cellDecoration,
                          maxLines: null,
                          minLines: 1,
                          keyboardType: TextInputType.multiline,
                          onTap: () => setState(() => _hoveredCell = (rowIdx, colIdx)),
                          onChanged: (v) {
                            widget.table.rows[rowIdx][colIdx] = v;
                            widget.onChanged();
                          },
                        ),
        ),
        if (colIdx > 0 && !isMergedTop && !isAutoAmount)
          Visibility(
            visible: isHovered,
            maintainSize: true,
            maintainAnimation: true,
            maintainState: true,
            child: IconButton(
              padding: EdgeInsets.zero,
              constraints: const BoxConstraints(),
              icon: Icon(isMergedLeft ? Icons.link_off : Icons.link, size: 14, color: isMergedLeft ? AppTheme.accent : AppTheme.muted),
              tooltip: isMergedLeft ? 'Split cell' : 'Merge with left cell',
              onPressed: () => _toggleMergeLeft(rowIdx, colIdx),
            ),
          ),
        if (rowIdx > 0 && !isMergedLeft && !isAutoAmount) ...[
          if (colIdx > 0 && !isMergedTop) const SizedBox(width: 4),
          Visibility(
            visible: isHovered,
            maintainSize: true,
            maintainAnimation: true,
            maintainState: true,
            child: IconButton(
              padding: EdgeInsets.zero,
              constraints: const BoxConstraints(),
              icon: RotatedBox(
                quarterTurns: 1,
                child: Icon(isMergedTop ? Icons.link_off : Icons.link, size: 14, color: isMergedTop ? AppTheme.accent : AppTheme.muted),
              ),
              tooltip: isMergedTop ? 'Split cell' : 'Merge with top cell',
              onPressed: () => _toggleMergeTop(rowIdx, colIdx),
            ),
          ),
        ],
      ],
      ),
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
      cursor: vertical ? SystemMouseCursors.resizeColumn : SystemMouseCursors.resizeRow,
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

/// Shared "Line items" card for the invoice/quote editors -- supports both
/// Standard Items (with a dedicated full-screen/modal editor per item) and
/// Custom Tables (with a dedicated vertical row editor per row).
class LineItemsSection extends StatelessWidget {
  final bool isCustomTable;
  final ValueChanged<bool> onModeChanged;
  final List<CustomTable> Function() getAllTables;
  final ValueChanged<List<CustomTable>> onTablesChanged;
  final List<LineItem> items;
  final VoidCallback onChanged;
  // Called instead of [onChanged] when a cell of the desktop custom table is edited. A caller that only needs to refresh
  // its totals can pass something much cheaper than rebuilding the whole screen; if null, [onChanged] is used.
  final VoidCallback? onCellsChanged;
  final String currencySymbol;
  final String? standardTableLabel;
  final ValueChanged<String>? onStandardTableLabelChanged;

  const LineItemsSection({
    super.key,
    required this.isCustomTable,
    required this.onModeChanged,
    required this.getAllTables,
    required this.onTablesChanged,
    required this.items,
    required this.onChanged,
    this.onCellsChanged,
    this.currencySymbol = '₹',
    this.standardTableLabel,
    this.onStandardTableLabelChanged,
  });

  @override
  Widget build(BuildContext context) {
    final tables = isCustomTable ? getAllTables() : const <CustomTable>[];

    return SectionCard(
      title: 'Line items',
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          LayoutBuilder(
            builder: (context, constraints) {
              final isNarrow = constraints.maxWidth < 440;
              final segmented = SegmentedButton<bool>(
                segments: const [
                  ButtonSegment(
                    value: false,
                    label: Text('Standard', style: TextStyle(fontSize: 12)),
                    icon: Icon(Icons.format_list_bulleted, size: 16),
                  ),
                  ButtonSegment(
                    value: true,
                    label: Text('Custom Table', style: TextStyle(fontSize: 12)),
                    icon: Icon(Icons.table_chart_outlined, size: 16),
                  ),
                ],
                selected: {isCustomTable},
                onSelectionChanged: (val) => onModeChanged(val.first),
              );

              if (isNarrow) {
                return Column(
                  crossAxisAlignment: CrossAxisAlignment.stretch,
                  children: [
                    segmented,
                    const SizedBox(height: 8),
                    Text(
                      isCustomTable ? 'Custom Multi-Column Table' : 'Standard Itemized List',
                      style: TextStyle(fontSize: 11.5, color: AppTheme.muted, fontWeight: FontWeight.w500),
                    ),
                  ],
                );
              }

              return Row(
                mainAxisAlignment: MainAxisAlignment.spaceBetween,
                children: [
                  Text(
                    isCustomTable ? 'Custom Multi-Column Table' : 'Standard Itemized List',
                    style: TextStyle(fontSize: 12, color: AppTheme.muted, fontWeight: FontWeight.w500),
                  ),
                  segmented,
                ],
              );
            },
          ),
          const SizedBox(height: 16),

          LayoutBuilder(
            builder: (context, constraints) {
              final isDesktop = constraints.maxWidth >= 640;

              if (isCustomTable) {
                if (isDesktop) {
                  return _WebCustomTablesView(
                    tables: tables,
                    currencySymbol: currencySymbol,
                    onChanged: onChanged,
                    onCellsChanged: onCellsChanged,
                    onTablesChanged: onTablesChanged,
                  );
                }
                return _MobileCustomTablesView(
                  tables: tables,
                  currencySymbol: currencySymbol,
                  onChanged: onChanged,
                  onTablesChanged: onTablesChanged,
                );
              } else {
                if (isDesktop) {
                  return _WebLineItemsTable(
                    items: items,
                    currencySymbol: currencySymbol,
                    onChanged: onChanged,
                    tableLabel: standardTableLabel,
                    onTableLabelChanged: onStandardTableLabelChanged,
                  );
                }
                return _MobileLineItemsView(
                  items: items,
                  currencySymbol: currencySymbol,
                  onChanged: onChanged,
                  tableLabel: standardTableLabel,
                  onTableLabelChanged: onStandardTableLabelChanged,
                );
              }
            },
          ),
        ],
      ),
    );
  }
}

class _MobileLineItemsView extends StatefulWidget {
  final List<LineItem> items;
  final String currencySymbol;
  final VoidCallback onChanged;
  final String? tableLabel;
  final ValueChanged<String>? onTableLabelChanged;

  const _MobileLineItemsView({
    required this.items,
    required this.currencySymbol,
    required this.onChanged,
    this.tableLabel,
    this.onTableLabelChanged,
  });

  @override
  State<_MobileLineItemsView> createState() => _MobileLineItemsViewState();
}

class _MobileLineItemsViewState extends State<_MobileLineItemsView> {
  late final TextEditingController _titleController;

  @override
  void initState() {
    super.initState();
    _titleController = TextEditingController(text: widget.tableLabel ?? '');
  }

  @override
  void didUpdateWidget(covariant _MobileLineItemsView oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (widget.tableLabel != _titleController.text) {
      _titleController.text = widget.tableLabel ?? '';
    }
  }

  @override
  void dispose() {
    _titleController.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final hasRealItems = widget.items.any((it) => it.description.trim().isNotEmpty || it.unitPrice > 0);

    final titleBar = Container(
      padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 8),
      margin: const EdgeInsets.only(bottom: 12),
      decoration: BoxDecoration(
        color: AppTheme.subtle,
        borderRadius: BorderRadius.circular(8),
        border: Border.all(color: AppTheme.border),
      ),
      child: Row(
        children: [
          Icon(Icons.edit_note_outlined, size: 18, color: AppTheme.accent),
          const SizedBox(width: 8),
          Expanded(
            child: TextField(
              controller: _titleController,
              decoration: InputDecoration(
                hintText: 'Line if required (e.g. Scope of Work, Deliverables)',
                hintStyle: TextStyle(fontSize: 12.5, fontWeight: FontWeight.w500, color: AppTheme.muted.withOpacity(0.7)),
                border: InputBorder.none,
                isDense: true,
                contentPadding: EdgeInsets.zero,
              ),
              style: const TextStyle(fontSize: 13.5, fontWeight: FontWeight.w700),
              onChanged: (v) => widget.onTableLabelChanged?.call(v.trim()),
            ),
          ),
        ],
      ),
    );

    if (!hasRealItems) {
      return Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          titleBar,
          Container(
            padding: const EdgeInsets.symmetric(vertical: 24, horizontal: 16),
            decoration: BoxDecoration(
              color: AppTheme.subtle,
              borderRadius: BorderRadius.circular(8),
              border: Border.all(color: AppTheme.border),
            ),
            child: Center(
              child: Column(
                children: [
                  Icon(Icons.playlist_add, size: 32, color: AppTheme.muted),
                  const SizedBox(height: 8),
                  Text('No line items added yet', style: TextStyle(fontSize: 13, fontWeight: FontWeight.w600, color: AppTheme.text)),
                  const SizedBox(height: 4),
                  Text(
                    'Tap "Add Line Item" below to add standard, flat fee, or text items.',
                    style: TextStyle(fontSize: 12, color: AppTheme.muted),
                    textAlign: TextAlign.center,
                  ),
                  const SizedBox(height: 12),
                  OutlinedButton.icon(
                    onPressed: () async {
                      final newItem = await showResponsiveDialog<LineItem>(
                        context,
                        (_) => LineItemEditScreen(
                          item: null,
                          currencySymbol: widget.currencySymbol,
                          isNew: true,
                        ),
                      );
                      if (newItem != null) {
                        if (widget.items.isNotEmpty && widget.items.first.description.trim().isEmpty && widget.items.first.unitPrice == 0) {
                          widget.items[0] = newItem;
                        } else {
                          widget.items.add(newItem);
                        }
                        widget.onChanged();
                      }
                    },
                    icon: const Icon(Icons.add, size: 16),
                    label: const Text('Add Line Item'),
                  ),
                ],
              ),
            ),
          ),
        ],
      );
    }

    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        titleBar,
        for (int i = 0; i < widget.items.length; i++) ...[
          if (i > 0) const SizedBox(height: 10),
          _LineItemCard(
            index: i + 1,
            item: widget.items[i],
            currencySymbol: widget.currencySymbol,
            onTap: () async {
              final updated = await showResponsiveDialog<LineItem>(
                context,
                (_) => LineItemEditScreen(
                  item: widget.items[i],
                  currencySymbol: widget.currencySymbol,
                  isNew: false,
                ),
              );
              if (updated != null) {
                widget.items[i] = updated;
                widget.onChanged();
              }
            },
            onDelete: () {
              widget.items.removeAt(i);
              widget.onChanged();
            },
          ),
        ],
        const SizedBox(height: 14),
        SizedBox(
          width: double.infinity,
          child: OutlinedButton.icon(
            onPressed: () async {
              final isSinglePlaceholder = widget.items.length == 1 &&
                  widget.items.first.description.trim().isEmpty &&
                  widget.items.first.unitPrice == 0;

              final newItem = await showResponsiveDialog<LineItem>(
                context,
                (_) => LineItemEditScreen(
                  item: isSinglePlaceholder ? widget.items.first : null,
                  currencySymbol: widget.currencySymbol,
                  isNew: true,
                ),
              );
              if (newItem != null) {
                if (isSinglePlaceholder) {
                  widget.items[0] = newItem;
                } else {
                  widget.items.add(newItem);
                }
                widget.onChanged();
              }
            },
            icon: const Icon(Icons.add, size: 18),
            label: const Text('Add Line Item', style: TextStyle(fontWeight: FontWeight.w600)),
            style: OutlinedButton.styleFrom(
              padding: const EdgeInsets.symmetric(vertical: 12),
              shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(8)),
            ),
          ),
        ),
      ],
    );
  }
}

class _WebLineItemsTable extends StatefulWidget {
  final List<LineItem> items;
  final String currencySymbol;
  final VoidCallback onChanged;
  final String? tableLabel;
  final ValueChanged<String>? onTableLabelChanged;

  const _WebLineItemsTable({
    required this.items,
    required this.currencySymbol,
    required this.onChanged,
    this.tableLabel,
    this.onTableLabelChanged,
  });

  @override
  State<_WebLineItemsTable> createState() => _WebLineItemsTableState();
}

class _WebLineItemsTableState extends State<_WebLineItemsTable> {
  late final TextEditingController _titleController;

  @override
  void initState() {
    super.initState();
    _titleController = TextEditingController(text: widget.tableLabel ?? '');
  }

  @override
  void didUpdateWidget(covariant _WebLineItemsTable oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (widget.tableLabel != _titleController.text) {
      _titleController.text = widget.tableLabel ?? '';
    }
  }

  @override
  void dispose() {
    _titleController.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final numFmt = NumberFormat.currency(symbol: widget.currencySymbol, decimalDigits: 2);
    final subtotal = widget.items.fold(0.0, (s, it) => s + it.total);

    return Container(
      decoration: BoxDecoration(
        color: AppTheme.surface,
        borderRadius: BorderRadius.circular(10),
        border: Border.all(color: AppTheme.border),
      ),
      clipBehavior: Clip.antiAlias,
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          // Table Title / Line if required
          Container(
            padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 8),
            decoration: BoxDecoration(
              color: AppTheme.subtle,
              border: Border(bottom: BorderSide(color: AppTheme.border)),
            ),
            child: Row(
              children: [
                Icon(Icons.edit_note_outlined, size: 18, color: AppTheme.accent),
                const SizedBox(width: 10),
                Expanded(
                  child: TextField(
                    controller: _titleController,
                    decoration: InputDecoration(
                      hintText: 'Line if required (e.g. Scope of Work, Deliverables)',
                      hintStyle: TextStyle(
                        fontSize: 13,
                        fontWeight: FontWeight.w500,
                        color: AppTheme.muted.withOpacity(0.7),
                      ),
                      border: InputBorder.none,
                      isDense: true,
                      contentPadding: const EdgeInsets.symmetric(vertical: 4),
                    ),
                    style: const TextStyle(fontSize: 14, fontWeight: FontWeight.w700),
                    onChanged: (v) => widget.onTableLabelChanged?.call(v.trim()),
                  ),
                ),
              ],
            ),
          ),

          // Table Header
          Container(
            padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 10),
            decoration: BoxDecoration(
              color: AppTheme.subtle,
              border: Border(bottom: BorderSide(color: AppTheme.border)),
            ),
            child: Row(
              children: [
                SizedBox(
                  width: 36,
                  child: Text('#', textAlign: TextAlign.center, style: _headerStyle),
                ),
                const SizedBox(width: 8),
                Expanded(
                  flex: 5,
                  child: Text('ITEM / DESCRIPTION', style: _headerStyle),
                ),
                const SizedBox(width: 8),
                SizedBox(
                  width: 90,
                  child: Text('TYPE', style: _headerStyle),
                ),
                const SizedBox(width: 8),
                SizedBox(
                  width: 75,
                  child: Text('QTY', textAlign: TextAlign.right, style: _headerStyle),
                ),
                const SizedBox(width: 8),
                SizedBox(
                  width: 100,
                  child: Text('RATE', textAlign: TextAlign.right, style: _headerStyle),
                ),
                const SizedBox(width: 8),
                SizedBox(
                  width: 105,
                  child: Text('AMOUNT', textAlign: TextAlign.right, style: _headerStyle),
                ),
                const SizedBox(width: 8),
                const SizedBox(width: 36),
              ],
            ),
          ),

          // Data Rows
          if (widget.items.isEmpty)
            Padding(
              padding: const EdgeInsets.symmetric(vertical: 24),
              child: Center(
                child: Text('No line items yet. Click "+ Add Line Item" below to begin.',
                    style: TextStyle(fontSize: 13, color: AppTheme.muted)),
              ),
            )
          else
            for (int i = 0; i < widget.items.length; i++) ...[
              if (i > 0) Divider(height: 1, thickness: 0.8, color: AppTheme.border.withOpacity(0.5)),
              _WebLineItemRow(
                key: ObjectKey(widget.items[i]),
                index: i + 1,
                item: widget.items[i],
                currencySymbol: widget.currencySymbol,
                onChanged: widget.onChanged,
                onDelete: () {
                  widget.items.removeAt(i);
                  widget.onChanged();
                },
              ),
            ],

          // Footer / Actions Bar
          Container(
            padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 8),
            decoration: BoxDecoration(
              color: AppTheme.subtle,
              border: Border(top: BorderSide(color: AppTheme.border)),
            ),
            child: Row(
              mainAxisAlignment: MainAxisAlignment.spaceBetween,
              children: [
                // Flexible, so the buttons wrap onto a second line instead of overflowing when the table is narrow.
                Flexible(
                  child: Wrap(
                  spacing: 8,
                  children: [
                    TextButton.icon(
                      onPressed: () {
                        widget.items.add(LineItem(description: '', quantity: 1, unitPrice: 0));
                        widget.onChanged();
                      },
                      icon: const Icon(Icons.add, size: 16),
                      label: const Text('Add Line Item', style: TextStyle(fontWeight: FontWeight.w600, fontSize: 13)),
                      style: TextButton.styleFrom(
                        foregroundColor: AppTheme.accent,
                        padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 8),
                      ),
                    ),
                    TextButton.icon(
                      onPressed: () {
                        widget.items.add(LineItem(description: '', type: LineItemType.descriptionOnly));
                        widget.onChanged();
                      },
                      icon: const Icon(Icons.title, size: 16),
                      label: const Text('Add Section Line', style: TextStyle(fontWeight: FontWeight.w500, fontSize: 13)),
                      style: TextButton.styleFrom(
                        foregroundColor: AppTheme.muted,
                        padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 8),
                      ),
                    ),
                  ],
                  ),
                ),
                const SizedBox(width: 12),
                Row(
                  mainAxisSize: MainAxisSize.min,
                  children: [
                    Text('Items Subtotal: ', style: TextStyle(fontSize: 12.5, color: AppTheme.muted, fontWeight: FontWeight.w500)),
                    Text(
                      numFmt.format(subtotal),
                      style: TextStyle(
                        fontSize: 14,
                        fontWeight: FontWeight.bold,
                        color: AppTheme.accent,
                        fontFeatures: const [FontFeature.tabularFigures()],
                      ),
                    ),
                  ],
                ),
              ],
            ),
          ),
        ],
      ),
    );
  }

  static TextStyle get _headerStyle => TextStyle(
        fontSize: 11,
        fontWeight: FontWeight.w700,
        color: AppTheme.muted,
        letterSpacing: 0.8,
      );
}

class _WebLineItemRow extends StatefulWidget {
  final int index;
  final LineItem item;
  final String currencySymbol;
  final VoidCallback onChanged;
  final VoidCallback onDelete;

  const _WebLineItemRow({
    super.key,
    required this.index,
    required this.item,
    required this.currencySymbol,
    required this.onChanged,
    required this.onDelete,
  });

  @override
  State<_WebLineItemRow> createState() => _WebLineItemRowState();
}

class _WebLineItemRowState extends State<_WebLineItemRow> {
  late final TextEditingController _descController;
  late final TextEditingController _qtyController;
  late final TextEditingController _rateController;

  @override
  void initState() {
    super.initState();
    _descController = TextEditingController(text: widget.item.description);
    _qtyController = TextEditingController(
      text: widget.item.quantity == 0
          ? ''
          : (widget.item.quantity % 1 == 0
              ? widget.item.quantity.toInt().toString()
              : widget.item.quantity.toString()),
    );
    _rateController = TextEditingController(
      text: widget.item.unitPrice == 0
          ? ''
          : (widget.item.unitPrice % 1 == 0
              ? widget.item.unitPrice.toInt().toString()
              : widget.item.unitPrice.toStringAsFixed(2)),
    );
  }

  @override
  void didUpdateWidget(covariant _WebLineItemRow oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (widget.item != oldWidget.item) {
      if (_descController.text != widget.item.description) {
        _descController.text = widget.item.description;
      }
      final qtyStr = widget.item.quantity == 0
          ? ''
          : (widget.item.quantity % 1 == 0
              ? widget.item.quantity.toInt().toString()
              : widget.item.quantity.toString());
      if (_qtyController.text != qtyStr) {
        _qtyController.text = qtyStr;
      }
      final rateStr = widget.item.unitPrice == 0
          ? ''
          : (widget.item.unitPrice % 1 == 0
              ? widget.item.unitPrice.toInt().toString()
              : widget.item.unitPrice.toStringAsFixed(2));
      if (_rateController.text != rateStr) {
        _rateController.text = rateStr;
      }
    }
  }

  @override
  void dispose() {
    _descController.dispose();
    _qtyController.dispose();
    _rateController.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final numFmt = NumberFormat.currency(symbol: widget.currencySymbol, decimalDigits: 2);
    final isTextOnly = widget.item.type == LineItemType.descriptionOnly;
    final isFlatFee = widget.item.type == LineItemType.flatFee;

    return Padding(
      padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 4),
      child: Row(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          // S.No
          SizedBox(
            width: 36,
            child: Padding(
              padding: const EdgeInsets.only(top: 8),
              child: Center(
                child: Text(
                  '${widget.index}',
                  style: TextStyle(
                    fontSize: 12,
                    fontWeight: FontWeight.w700,
                    color: AppTheme.muted,
                  ),
                ),
              ),
            ),
          ),
          const SizedBox(width: 8),

          // Description
          Expanded(
            flex: 5,
            child: TextField(
              controller: _descController,
              maxLines: null,
              minLines: 1,
              keyboardType: TextInputType.multiline,
              decoration: InputDecoration(
                hintText: 'Enter item description...',
                hintStyle: TextStyle(fontSize: 13, color: AppTheme.muted.withOpacity(0.7)),
                border: InputBorder.none,
                isDense: true,
                contentPadding: const EdgeInsets.symmetric(vertical: 8),
              ),
              style: TextStyle(fontSize: 13, color: AppTheme.text),
              onChanged: (v) {
                widget.item.description = v;
                widget.onChanged();
              },
            ),
          ),
          const SizedBox(width: 8),

          // Type dropdown
          SizedBox(
            width: 90,
            child: Padding(
              padding: const EdgeInsets.only(top: 3),
              child: DropdownButtonHideUnderline(
                child: DropdownButton<LineItemType>(
                  value: widget.item.type,
                  isDense: true,
                  isExpanded: true,
                  style: TextStyle(fontSize: 11.5, color: AppTheme.text),
                  items: const [
                    DropdownMenuItem(
                      value: LineItemType.standard,
                      child: Text('Standard', style: TextStyle(fontSize: 11.5)),
                    ),
                    DropdownMenuItem(
                      value: LineItemType.flatFee,
                      child: Text('Flat Fee', style: TextStyle(fontSize: 11.5)),
                    ),
                    DropdownMenuItem(
                      value: LineItemType.descriptionOnly,
                      child: Text('Text Only', style: TextStyle(fontSize: 11.5)),
                    ),
                  ],
                  onChanged: (v) {
                    if (v != null) {
                      setState(() => widget.item.type = v);
                      widget.onChanged();
                    }
                  },
                ),
              ),
            ),
          ),
          const SizedBox(width: 8),

          // Qty
          SizedBox(
            width: 75,
            child: isTextOnly || isFlatFee
                ? Padding(
                    padding: const EdgeInsets.only(top: 8),
                    child: Center(child: Text('—', style: TextStyle(color: AppTheme.muted, fontSize: 13))),
                  )
                : TextField(
                    controller: _qtyController,
                    textAlign: TextAlign.right,
                    keyboardType: const TextInputType.numberWithOptions(decimal: true),
                    decoration: InputDecoration(
                      hintText: '1',
                      hintStyle: TextStyle(fontSize: 13, color: AppTheme.muted.withOpacity(0.7)),
                      border: InputBorder.none,
                      isDense: true,
                      contentPadding: const EdgeInsets.symmetric(vertical: 8),
                    ),
                    style: TextStyle(
                      fontSize: 13,
                      color: AppTheme.text,
                      fontFeatures: const [FontFeature.tabularFigures()],
                    ),
                    onChanged: (v) {
                      widget.item.quantity = double.tryParse(v) ?? 0;
                      setState(() {});
                      widget.onChanged();
                    },
                  ),
          ),
          const SizedBox(width: 8),

          // Rate
          SizedBox(
            width: 100,
            child: isTextOnly
                ? Padding(
                    padding: const EdgeInsets.only(top: 8),
                    child: Center(child: Text('—', style: TextStyle(color: AppTheme.muted, fontSize: 13))),
                  )
                : TextField(
                    controller: _rateController,
                    textAlign: TextAlign.right,
                    keyboardType: const TextInputType.numberWithOptions(decimal: true),
                    decoration: InputDecoration(
                      hintText: '0.00',
                      hintStyle: TextStyle(fontSize: 13, color: AppTheme.muted.withOpacity(0.7)),
                      border: InputBorder.none,
                      isDense: true,
                      contentPadding: const EdgeInsets.symmetric(vertical: 8),
                    ),
                    style: TextStyle(
                      fontSize: 13,
                      color: AppTheme.text,
                      fontFeatures: const [FontFeature.tabularFigures()],
                    ),
                    onChanged: (v) {
                      widget.item.unitPrice = double.tryParse(v) ?? 0;
                      setState(() {});
                      widget.onChanged();
                    },
                  ),
          ),
          const SizedBox(width: 8),

          // Amount
          SizedBox(
            width: 105,
            child: Padding(
              padding: const EdgeInsets.only(top: 8),
              child: isTextOnly
                  ? Center(child: Text('—', style: TextStyle(color: AppTheme.muted, fontSize: 13)))
                  : Text(
                      numFmt.format(widget.item.total),
                      textAlign: TextAlign.right,
                      style: TextStyle(
                        fontSize: 13,
                        fontWeight: FontWeight.w600,
                        color: AppTheme.text,
                        fontFeatures: const [FontFeature.tabularFigures()],
                      ),
                    ),
            ),
          ),
          const SizedBox(width: 8),

          // Delete Action
          SizedBox(
            width: 36,
            child: Padding(
              padding: const EdgeInsets.only(top: 3),
              child: IconButton(
                icon: Icon(Icons.delete_outline, size: 17, color: AppTheme.danger.withOpacity(0.8)),
                padding: EdgeInsets.zero,
                constraints: const BoxConstraints(),
                tooltip: 'Delete item',
                onPressed: widget.onDelete,
              ),
            ),
          ),
        ],
      ),
    );
  }
}

class _MobileCustomTablesView extends StatelessWidget {
  final List<CustomTable> tables;
  final String currencySymbol;
  final VoidCallback onChanged;
  final ValueChanged<List<CustomTable>> onTablesChanged;

  const _MobileCustomTablesView({
    required this.tables,
    required this.currencySymbol,
    required this.onChanged,
    required this.onTablesChanged,
  });

  @override
  Widget build(BuildContext context) {
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        for (int tIdx = 0; tIdx < tables.length; tIdx++) ...[
          if (tIdx > 0) const SizedBox(height: 20),
          _CustomTableCard(
            table: tables[tIdx],
            tableIndex: tIdx + 1,
            currencySymbol: currencySymbol,
            onChanged: onChanged,
            onRemoveTable: tables.length > 1
                ? () => onTablesChanged([...tables]..removeAt(tIdx))
                : null,
          ),
        ],
        const SizedBox(height: 12),
        Wrap(
          spacing: 12,
          runSpacing: 8,
          children: [
            TextButton.icon(
              onPressed: () => onTablesChanged([...tables, CustomTable.defaultTable()]),
              icon: const Icon(Icons.add_circle_outline, size: 18),
              label: const Text('Add Another Table'),
            ),
            TextButton.icon(
              onPressed: () async {
                final picked = await ExcelImportService.pickSpreadsheetFile();
                if (picked == null || !context.mounted) return;
                final imported = await showDialog<CustomTable>(
                  context: context,
                  builder: (_) => ExcelImportDialog(
                    fileName: picked.name,
                    fileBytes: picked.bytes,
                  ),
                );
                if (imported != null) {
                  onTablesChanged([...tables, imported]);
                }
              },
              icon: const Icon(Icons.upload_file_outlined, size: 18),
              label: const Text('Import Table from Excel'),
            ),
          ],
        ),
      ],
    );
  }
}

class _WebCustomTablesView extends StatelessWidget {
  final List<CustomTable> tables;
  final String currencySymbol;
  final VoidCallback onChanged;
  final VoidCallback? onCellsChanged;
  final ValueChanged<List<CustomTable>> onTablesChanged;

  const _WebCustomTablesView({
    required this.tables,
    required this.currencySymbol,
    required this.onChanged,
    this.onCellsChanged,
    required this.onTablesChanged,
  });

  @override
  Widget build(BuildContext context) {
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        for (int tIdx = 0; tIdx < tables.length; tIdx++) ...[
          if (tIdx > 0) const SizedBox(height: 20),
          _WebCustomTableCard(
            table: tables[tIdx],
            tableIndex: tIdx + 1,
            currencySymbol: currencySymbol,
            onChanged: onChanged,
            onCellsChanged: onCellsChanged,
            onRemoveTable: tables.length > 1
                ? () => onTablesChanged([...tables]..removeAt(tIdx))
                : null,
          ),
        ],
        const SizedBox(height: 12),
        Wrap(
          spacing: 12,
          runSpacing: 8,
          children: [
            TextButton.icon(
              onPressed: () => onTablesChanged([...tables, CustomTable.defaultTable()]),
              icon: const Icon(Icons.add_circle_outline, size: 18),
              label: const Text('Add Another Table'),
            ),
            TextButton.icon(
              onPressed: () async {
                final picked = await ExcelImportService.pickSpreadsheetFile();
                if (picked == null || !context.mounted) return;
                final imported = await showDialog<CustomTable>(
                  context: context,
                  builder: (_) => ExcelImportDialog(
                    fileName: picked.name,
                    fileBytes: picked.bytes,
                  ),
                );
                if (imported != null) {
                  onTablesChanged([...tables, imported]);
                }
              },
              icon: const Icon(Icons.upload_file_outlined, size: 18),
              label: const Text('Import Table from Excel'),
            ),
          ],
        ),
      ],
    );
  }
}

class _WebCustomTableCard extends StatefulWidget {
  final CustomTable table;
  final int tableIndex;
  final String currencySymbol;
  final VoidCallback onChanged;
  final VoidCallback? onCellsChanged;
  final VoidCallback? onRemoveTable;

  const _WebCustomTableCard({
    required this.table,
    required this.tableIndex,
    required this.currencySymbol,
    required this.onChanged,
    this.onCellsChanged,
    this.onRemoveTable,
  });

  static int columnFlex(String header) {
    final h = header.trim().toLowerCase();
    if (h == '#' || h == 's.n' || h == 's.no') return 1;
    if (h == 'qty' || h == 'quantity') return 2;
    if (h.contains('rate') || h.contains('price')) return 2;
    if (h.contains('total') || h.contains('amount')) return 2;
    if (h.contains('desc') || h.contains('item') || h.contains('scope')) return 5;
    return 3;
  }

  static TextAlign columnAlignment(CustomTable table, int colIdx) {
    if (table.amountColumnIndex == colIdx || table.rateColumnIndex == colIdx) {
      return TextAlign.right;
    }
    final h = table.headers[colIdx].trim().toLowerCase();
    if (h == '#' || h == 's.n' || h == 's.no' || h == 'qty' || h == 'quantity') {
      return TextAlign.center;
    }
    return TextAlign.left;
  }

  @override
  State<_WebCustomTableCard> createState() => _WebCustomTableCardState();
}

class _WebCustomTableCardState extends State<_WebCustomTableCard> {
  late final TextEditingController _titleController;
  static const double _actionColWidth = 110.0;
  // Past this many rows the body is built lazily inside a scroll area instead of all at once.
  static const int _virtualizeAfterRows = 30;
  // Bumped on every cell edit so only the subtotal in the footer repaints, not the whole table.
  final ValueNotifier<int> _edits = ValueNotifier<int>(0);
  late final SheetController _sheet = SheetController(widget.table);
  final ScrollController _bodyScroll = ScrollController();

  void _cellEdited() {
    _edits.value++;
    (widget.onCellsChanged ?? widget.onChanged)();
  }

  double _viewportHeight(BuildContext context) => (MediaQuery.sizeOf(context).height * 0.65).clamp(360.0, 900.0);

  Widget _rowAt(int rIdx, List<double> colWidths, double totalColsWidth) => _WebCustomTableRow(
        key: ObjectKey(widget.table.rows[rIdx]),
        rowIndex: rIdx,
        table: widget.table,
        colWidths: colWidths,
        totalColsWidth: totalColsWidth,
        actionColWidth: _actionColWidth,
        currencySymbol: widget.currencySymbol,
        onChanged: _cellEdited,
        onDelete: () => _deleteRow(rIdx),
        onConvertToHeaderRow: () => _convertToHeaderRow(rIdx),
        onSplitHeaderRow: () => _splitHeaderRow(rIdx),
        onToggleMergeLeft: (c) => _toggleMergeLeft(rIdx, c),
        onToggleMergeTop: (c) => _toggleMergeTop(rIdx, c),
        sheet: _sheet,
        onInsertAbove: () => _insertRow(rIdx),
        onInsertBelow: () => _insertRow(rIdx + 1),
        onDuplicate: () => _duplicateRow(rIdx),
        onMoveUp: () => _moveRow(rIdx, -1),
        onMoveDown: () => _moveRow(rIdx, 1),
      );

  @override
  void initState() {
    super.initState();
    _titleController = TextEditingController(text: widget.table.label ?? '');
    _sheet.addRow = _addRowFromKeyboard;
    _sheet.structureChanged = () {
      setState(() {});
      _edits.value++;
      widget.onChanged();
    };
  }

  @override
  void didUpdateWidget(covariant _WebCustomTableCard oldWidget) {
    super.didUpdateWidget(oldWidget);
    _sheet.table = widget.table;
    if (widget.table.label != _titleController.text) {
      _titleController.text = widget.table.label ?? '';
    }
  }

  @override
  void dispose() {
    _titleController.dispose();
    _edits.dispose();
    _sheet.dispose();
    _bodyScroll.dispose();
    super.dispose();
  }

  List<double> _getEffectiveColumnWidths(double totalAvailableWidth) {
    final colCount = widget.table.headers.length;
    if (colCount == 0) return [];

    if (widget.table.columnWidths != null && widget.table.columnWidths!.length == colCount) {
      return List<double>.from(widget.table.columnWidths!);
    }

    final netAvailable = (totalAvailableWidth - _actionColWidth).clamp(200.0, 5000.0);
    int totalFlex = 0;
    for (int i = 0; i < colCount; i++) {
      totalFlex += _WebCustomTableCard.columnFlex(widget.table.headers[i]);
    }
    if (totalFlex <= 0) totalFlex = colCount;

    final widths = <double>[];
    for (int i = 0; i < colCount; i++) {
      final flex = _WebCustomTableCard.columnFlex(widget.table.headers[i]);
      final w = (flex / totalFlex) * netAvailable;
      final h = widget.table.headers[i].trim().toLowerCase();
      final minW = (h == '#' || h == 's.n' || h == 's.no') ? 45.0 : 75.0;
      widths.add(w.clamp(minW, 2000.0));
    }
    return widths;
  }

  void _resizeColumn(int colIdx, double dx, double availableWidth) {
    final colCount = widget.table.headers.length;
    if (widget.table.columnWidths == null || widget.table.columnWidths!.length != colCount) {
      widget.table.columnWidths = _getEffectiveColumnWidths(availableWidth);
    }
    final w = widget.table.columnWidths!;
    final h = widget.table.headers[colIdx].trim().toLowerCase();
    final minW = (h == '#' || h == 's.n' || h == 's.no') ? 40.0 : 60.0;
    w[colIdx] = (w[colIdx] + dx).clamp(minW, 2000.0);
    setState(() {});
    widget.onChanged();
  }

  void _addRow() {
    setState(() {
      widget.table.rows.add(List.filled(widget.table.headers.length, ''));
    });
    widget.onChanged();
  }

  // Enter / Tab on the last cell: add a row and keep typing. A long (scrolling) table jumps to its end so the new row is built.
  void _addRowFromKeyboard() {
    _addRow();
    if (widget.table.rows.length > _virtualizeAfterRows) {
      WidgetsBinding.instance.addPostFrameCallback((_) {
        if (_bodyScroll.hasClients) _bodyScroll.jumpTo(_bodyScroll.position.maxScrollExtent);
      });
    }
  }

  void _insertRow(int at) {
    _sheet.deactivate();
    setState(() {
      widget.table.rows.insert(at.clamp(0, widget.table.rows.length), List.filled(widget.table.headers.length, ''));
    });
    widget.onChanged();
  }

  void _duplicateRow(int index) {
    _sheet.deactivate();
    setState(() {
      // A copy of a cell that was merged into the row above ("^^") would point at the wrong row, so it becomes empty.
      final copy = [for (final v in widget.table.rows[index]) v == '^^' ? '' : v];
      widget.table.rows.insert(index + 1, copy);
    });
    widget.onChanged();
  }

  void _moveRow(int index, int delta) {
    final target = index + delta;
    if (target < 0 || target >= widget.table.rows.length) return;
    _sheet.deactivate();
    setState(() {
      final rows = widget.table.rows;
      final moved = rows.removeAt(index);
      rows.insert(target, moved);
    });
    widget.onChanged();
  }

  void _addHeaderRow() {
    setState(() {
      widget.table.addHeaderRow();
    });
    widget.onChanged();
  }

  void _deleteRow(int rIdx) {
    _sheet.deactivate();
    setState(() {
      widget.table.rows.removeAt(rIdx);
    });
    widget.onChanged();
  }

  void _convertToHeaderRow(int rIdx) {
    _sheet.deactivate();
    setState(() {
      widget.table.convertToHeaderRow(rIdx);
    });
    widget.onChanged();
  }

  void _splitHeaderRow(int rIdx) {
    setState(() {
      widget.table.splitHeaderRow(rIdx);
    });
    widget.onChanged();
  }

  void _toggleMergeLeft(int rIdx, int cIdx) {
    setState(() {
      final row = widget.table.rows[rIdx];
      while (row.length <= cIdx) {
        row.add('');
      }
      row[cIdx] = row[cIdx] == '<<' ? '' : '<<';
    });
    widget.onChanged();
  }

  void _toggleMergeTop(int rIdx, int cIdx) {
    setState(() {
      final row = widget.table.rows[rIdx];
      while (row.length <= cIdx) {
        row.add('');
      }
      row[cIdx] = row[cIdx] == '^^' ? '' : '^^';
    });
    widget.onChanged();
  }

  Future<void> _importFromExcel() async {
    final picked = await ExcelImportService.pickSpreadsheetFile();
    if (picked == null || !mounted) return;

    final imported = await showDialog<CustomTable>(
      context: context,
      builder: (_) => ExcelImportDialog(
        fileName: picked.name,
        fileBytes: picked.bytes,
        currentTable: widget.table,
      ),
    );

    if (imported != null && mounted) {
      setState(() {
        widget.table.headers = imported.headers;
        widget.table.rows = imported.rows;
        widget.table.amountColumnIndex = imported.amountColumnIndex;
        widget.table.quantityColumnIndex = imported.quantityColumnIndex;
        widget.table.rateColumnIndex = imported.rateColumnIndex;
        widget.table.label = imported.label;
        widget.table.columnWidths = null;
        _titleController.text = imported.label ?? '';
      });
      widget.onChanged();
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(
          content: Text('Imported ${imported.rows.length} rows from ${picked.name}'),
          backgroundColor: AppTheme.success,
        ),
      );
    }
  }

  @override
  Widget build(BuildContext context) {
    final numFmt = NumberFormat.currency(symbol: widget.currencySymbol, decimalDigits: 2);
    final colCount = widget.table.headers.length;

    return Container(
      decoration: BoxDecoration(
        color: AppTheme.surface,
        borderRadius: BorderRadius.circular(10),
        border: Border.all(color: AppTheme.border),
      ),
      clipBehavior: Clip.antiAlias,
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          // Table Title Bar (editable line before table)
          Container(
            padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 8),
            decoration: BoxDecoration(
              color: AppTheme.subtle,
              border: Border(bottom: BorderSide(color: AppTheme.border)),
            ),
            child: Row(
              children: [
                Icon(Icons.table_chart_outlined, size: 16, color: AppTheme.accent),
                const SizedBox(width: 10),
                Expanded(
                  child: TextField(
                    controller: _titleController,
                    decoration: InputDecoration(
                      hintText: 'Line if required (e.g. Scope of Work, Deliverables, Phase #${widget.tableIndex})',
                      hintStyle: TextStyle(
                        fontSize: 13,
                        fontWeight: FontWeight.w500,
                        color: AppTheme.muted.withValues(alpha: 0.7),
                      ),
                      border: InputBorder.none,
                      isDense: true,
                      contentPadding: const EdgeInsets.symmetric(vertical: 4),
                    ),
                    style: const TextStyle(fontSize: 14, fontWeight: FontWeight.w700),
                    onChanged: (v) {
                      widget.table.label = v.trim().isEmpty ? null : v.trim();
                      widget.onChanged();
                    },
                  ),
                ),
                TextButton.icon(
                  onPressed: _importFromExcel,
                  icon: const Icon(Icons.upload_file_outlined, size: 16),
                  label: const Text('Import Excel', style: TextStyle(fontSize: 12.5)),
                ),
                const SizedBox(width: 4),
                TextButton.icon(
                  onPressed: () async {
                    final updated = await showResponsiveDialog<CustomTable>(
                      context,
                      (_) => CustomTableConfigScreen(
                        table: widget.table,
                        tableIndex: widget.tableIndex,
                      ),
                    );
                    if (updated != null) {
                      _titleController.text = widget.table.label ?? '';
                      widget.onChanged();
                    }
                  },
                  icon: const Icon(Icons.tune, size: 16),
                  label: const Text('Columns & Settings', style: TextStyle(fontSize: 12.5)),
                ),
                const SizedBox(width: 4),
                IconButton(
                  icon: Icon(
                    widget.table.centerMergedCells ? Icons.format_align_center : Icons.format_align_left,
                    size: 18,
                    color: widget.table.centerMergedCells ? AppTheme.accent : AppTheme.muted,
                  ),
                  tooltip: widget.table.centerMergedCells
                      ? 'Merged cell values are centered (Click to align left)'
                      : 'Merged cell values aligned to origin (Click to center)',
                  onPressed: () {
                    setState(() {
                      widget.table.centerMergedCells = !widget.table.centerMergedCells;
                    });
                    widget.onChanged();
                  },
                ),
                if (widget.onRemoveTable != null) ...[
                  const SizedBox(width: 6),
                  IconButton(
                    icon: const Icon(Icons.delete_outline, size: 18, color: Colors.red),
                    tooltip: 'Remove table',
                    onPressed: widget.onRemoveTable,
                  ),
                ],
              ],
            ),
          ),

          // Table Grid
          LayoutBuilder(
            builder: (context, constraints) {
              final availableWidth = constraints.maxWidth;
              final colWidths = _getEffectiveColumnWidths(availableWidth);
              final totalColsWidth = colWidths.fold<double>(0.0, (sum, w) => sum + w);
              final totalGridWidth = totalColsWidth + _actionColWidth;

              return SingleChildScrollView(
                scrollDirection: Axis.horizontal,
                child: SizedBox(
                  width: totalGridWidth < availableWidth ? availableWidth : totalGridWidth,
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.stretch,
                    children: [
                      // Header Row
                      Container(
                        decoration: BoxDecoration(
                          color: Theme.of(context).colorScheme.surfaceContainerHighest.withValues(alpha: 0.35),
                          border: Border(bottom: BorderSide(color: AppTheme.border, width: 1.2)),
                        ),
                        child: Row(
                          children: [
                            for (int cIdx = 0; cIdx < colCount; cIdx++) ...[
                              SizedBox(
                                width: colWidths[cIdx],
                                child: Stack(
                                  clipBehavior: Clip.none,
                                  children: [
                                    Container(
                                      width: double.infinity,
                                      padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 9),
                                      decoration: BoxDecoration(
                                        border: Border(right: BorderSide(color: AppTheme.border, width: 1)),
                                      ),
                                      child: Text(
                                        LayoutResolver.normalizeCanonical(widget.table.headers[cIdx]).toUpperCase(),
                                        textAlign: _WebCustomTableCard.columnAlignment(widget.table, cIdx),
                                        style: TextStyle(
                                          fontSize: 11,
                                          fontWeight: FontWeight.w700,
                                          color: AppTheme.muted,
                                          letterSpacing: 0.6,
                                        ),
                                      ),
                                    ),
                                    Positioned(
                                      top: 0,
                                      bottom: 0,
                                      right: -4,
                                      width: 9,
                                      child: MouseRegion(
                                        cursor: SystemMouseCursors.resizeColumn,
                                        child: GestureDetector(
                                          behavior: HitTestBehavior.translucent,
                                          onHorizontalDragUpdate: (d) => _resizeColumn(cIdx, d.delta.dx, availableWidth),
                                          onDoubleTap: () {
                                            setState(() => widget.table.columnWidths = null);
                                            widget.onChanged();
                                          },
                                          child: const SizedBox.expand(),
                                        ),
                                      ),
                                    ),
                                  ],
                                ),
                              ),
                            ],
                            SizedBox(
                              width: _actionColWidth,
                              child: Center(
                                child: Text(
                                  'ACTION',
                                  style: TextStyle(
                                    fontSize: 10,
                                    fontWeight: FontWeight.w700,
                                    color: AppTheme.muted,
                                    letterSpacing: 0.5,
                                  ),
                                ),
                              ),
                            ),
                          ],
                        ),
                      ),

                      // Data Rows
                      if (widget.table.rows.isEmpty)
                        Padding(
                          padding: const EdgeInsets.symmetric(vertical: 24),
                          child: Center(
                            child: Text(
                              'No rows added yet. Click "+ Add Row" or "+ Add Write-up / Header Line" below.',
                              style: TextStyle(fontSize: 13, color: AppTheme.muted),
                            ),
                          ),
                        )
                      else if (widget.table.rows.length > _virtualizeAfterRows)
                        // A big table: only the rows near the visible part are built, so typing and scrolling stay fast.
                        SizedBox(
                          height: _viewportHeight(context),
                          child: ListView.builder(
                            controller: _bodyScroll,
                            itemCount: widget.table.rows.length,
                            addAutomaticKeepAlives: false,
                            itemBuilder: (context, rIdx) => _rowAt(rIdx, colWidths, totalColsWidth),
                          ),
                        )
                      else
                        for (int rIdx = 0; rIdx < widget.table.rows.length; rIdx++) _rowAt(rIdx, colWidths, totalColsWidth),
                    ],
                  ),
                ),
              );
            },
          ),

          // Footer
          Container(
            padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 8),
            decoration: BoxDecoration(
              color: AppTheme.subtle,
              border: Border(top: BorderSide(color: AppTheme.border)),
            ),
            child: LayoutBuilder(
              builder: (context, constraints) {
                final isNarrow = constraints.maxWidth < 600;
                final actionButtons = Wrap(
                  spacing: 12,
                  runSpacing: 6,
                  crossAxisAlignment: WrapCrossAlignment.center,
                  children: [
                    TextButton.icon(
                      onPressed: _addRow,
                      icon: const Icon(Icons.add, size: 16),
                      label: const Text('Add Row', style: TextStyle(fontWeight: FontWeight.w600, fontSize: 13)),
                      style: TextButton.styleFrom(foregroundColor: AppTheme.accent),
                    ),
                    TextButton.icon(
                      onPressed: _addHeaderRow,
                      icon: const Icon(Icons.title, size: 16),
                      label: const Text('Add Write-up / Header Line', style: TextStyle(fontWeight: FontWeight.w600, fontSize: 13)),
                      style: TextButton.styleFrom(foregroundColor: AppTheme.text),
                    ),
                  ],
                );

                final subtotalRow = Row(
                  mainAxisSize: MainAxisSize.min,
                  children: [
                    Text('Table Subtotal: ', style: TextStyle(fontSize: 12.5, color: AppTheme.muted, fontWeight: FontWeight.w500)),
                    ValueListenableBuilder<int>(
                      valueListenable: _edits,
                      builder: (context, _, __) => Text(
                        numFmt.format(widget.table.subtotal),
                        style: TextStyle(
                          fontSize: 14,
                          fontWeight: FontWeight.bold,
                          color: AppTheme.accent,
                          fontFeatures: const [FontFeature.tabularFigures()],
                        ),
                      ),
                    ),
                  ],
                );

                if (isNarrow) {
                  return Column(
                    crossAxisAlignment: CrossAxisAlignment.stretch,
                    children: [
                      actionButtons,
                      const SizedBox(height: 8),
                      Align(
                        alignment: Alignment.centerRight,
                        child: subtotalRow,
                      ),
                    ],
                  );
                }

                return Row(
                  mainAxisAlignment: MainAxisAlignment.spaceBetween,
                  children: [
                    Expanded(child: actionButtons),
                    subtotalRow,
                  ],
                );
              },
            ),
          ),
        ],
      ),
    );
  }
}

class _WebCustomTableRow extends StatefulWidget {
  final int rowIndex;
  final CustomTable table;
  final List<double> colWidths;
  final double totalColsWidth;
  final double actionColWidth;
  final String currencySymbol;
  final VoidCallback onChanged;
  final VoidCallback onDelete;
  final VoidCallback onConvertToHeaderRow;
  final VoidCallback onSplitHeaderRow;
  final void Function(int colIdx) onToggleMergeLeft;
  final void Function(int colIdx) onToggleMergeTop;
  final SheetController sheet;
  final VoidCallback onInsertAbove;
  final VoidCallback onInsertBelow;
  final VoidCallback onDuplicate;
  final VoidCallback onMoveUp;
  final VoidCallback onMoveDown;

  const _WebCustomTableRow({
    super.key,
    required this.rowIndex,
    required this.table,
    required this.colWidths,
    required this.totalColsWidth,
    required this.actionColWidth,
    required this.currencySymbol,
    required this.onChanged,
    required this.onDelete,
    required this.onConvertToHeaderRow,
    required this.onSplitHeaderRow,
    required this.onToggleMergeLeft,
    required this.onToggleMergeTop,
    required this.sheet,
    required this.onInsertAbove,
    required this.onInsertBelow,
    required this.onDuplicate,
    required this.onMoveUp,
    required this.onMoveDown,
  });

  @override
  State<_WebCustomTableRow> createState() => _WebCustomTableRowState();
}

class _WebCustomTableRowState extends State<_WebCustomTableRow> {
  // Only a write-up (header) line keeps a text controller. Ordinary cells are edited through the sheet, one at a time.
  TextEditingController? _header;
  int? _hoveredCol;

  String _headerValue() {
    final line = widget.table.rows[widget.rowIndex];
    final raw = line.isNotEmpty ? line[0] : '';
    return (raw == '<<' || raw == '^^') ? '' : raw;
  }

  TextEditingController get _headerController => _header ??= TextEditingController(text: _headerValue());

  @override
  void didUpdateWidget(covariant _WebCustomTableRow oldWidget) {
    super.didUpdateWidget(oldWidget);
    final h = _header;
    if (h != null && h.text != _headerValue()) h.text = _headerValue();
  }

  @override
  void dispose() {
    _header?.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final row = widget.table.rows[widget.rowIndex];
    final isHeader = widget.table.isHeaderRow(widget.rowIndex);

    if (isHeader) {
      return Container(
        decoration: BoxDecoration(
          color: Theme.of(context).colorScheme.surfaceContainerHighest.withValues(alpha: 0.22),
          border: Border(bottom: BorderSide(color: AppTheme.border, width: 1)),
        ),
        child: Row(
          children: [
            SizedBox(
              width: widget.totalColsWidth,
              child: Padding(
                padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 8),
                child: Row(
                  children: [
                    Icon(Icons.title, size: 16, color: AppTheme.accent),
                    const SizedBox(width: 8),
                    Container(
                      padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 2),
                      decoration: BoxDecoration(
                        color: AppTheme.accent.withValues(alpha: 0.12),
                        borderRadius: BorderRadius.circular(4),
                      ),
                      child: Text(
                        'WRITE-UP LINE',
                        style: TextStyle(
                          fontSize: 9.5,
                          fontWeight: FontWeight.w700,
                          color: AppTheme.accent,
                          letterSpacing: 0.5,
                        ),
                      ),
                    ),
                    const SizedBox(width: 10),
                    Expanded(
                      child: TextField(
                        controller: _headerController,
                        maxLines: null,
                        minLines: 1,
                        keyboardType: TextInputType.multiline,
                        decoration: InputDecoration(
                          hintText: 'Enter section write-up, scope notes, or deliverables (press Enter for new line)...',
                          hintStyle: TextStyle(
                            fontSize: 12.5,
                            fontWeight: FontWeight.normal,
                            color: AppTheme.muted.withValues(alpha: 0.6),
                          ),
                          border: InputBorder.none,
                          isDense: true,
                          contentPadding: EdgeInsets.zero,
                        ),
                        style: TextStyle(
                          fontSize: 13,
                          fontWeight: FontWeight.w600,
                          color: AppTheme.text,
                        ),
                        onChanged: (v) {
                          while (row.isEmpty) {
                            row.add('');
                          }
                          row[0] = v;
                          widget.onChanged();
                        },
                      ),
                    ),
                  ],
                ),
              ),
            ),
            SizedBox(
              width: widget.actionColWidth,
              child: Container(
                decoration: BoxDecoration(
                  border: Border(left: BorderSide(color: AppTheme.border, width: 1)),
                ),
                child: Row(
                  mainAxisAlignment: MainAxisAlignment.center,
                  children: [
                    IconButton(
                      icon: const Icon(Icons.splitscreen, size: 15),
                      tooltip: 'Split back into columns',
                      padding: EdgeInsets.zero,
                      constraints: const BoxConstraints(minWidth: 26, minHeight: 26),
                      visualDensity: VisualDensity.compact,
                      onPressed: widget.onSplitHeaderRow,
                    ),
                    const SizedBox(width: 2),
                    IconButton(
                      icon: Icon(Icons.delete_outline, size: 16, color: AppTheme.danger.withValues(alpha: 0.8)),
                      tooltip: 'Delete row',
                      padding: EdgeInsets.zero,
                      constraints: const BoxConstraints(minWidth: 26, minHeight: 26),
                      visualDensity: VisualDensity.compact,
                      onPressed: widget.onDelete,
                    ),
                  ],
                ),
              ),
            ),
          ],
        ),
      );
    }

    final hasAuto = widget.table.hasAutoAmount;
    final autoAmtCol = widget.table.amountColumnIndex;
    final colCount = widget.table.headers.length;

    final cellWidgets = <Widget>[];
    int cIdx = 0;
    while (cIdx < colCount) {
      final int col = cIdx;
      // Determine horizontal span: count consecutive '<<' starting after col
      int span = 1;
      while (col + span < colCount &&
          col + span < row.length &&
          row[col + span] == '<<') {
        span++;
      }

      // Sum column widths for span
      double colW = 0.0;
      for (int k = 0; k < span; k++) {
        final c = col + k;
        colW += c < widget.colWidths.length ? widget.colWidths[c] : 100.0;
      }

      final (startRow, endRow) = widget.table.verticalMergeSpan(widget.rowIndex, col);
      final int vSpanLen = endRow - startRow + 1;
      final bool isVMerged = vSpanLen > 1;
      final bool isMergedBottom = widget.rowIndex < endRow;
      final bool isHMerged = span > 1;
      final bool isAnyMerged = isVMerged || isHMerged;

      final int targetRow = (isVMerged && widget.table.centerMergedCells)
          ? (startRow + (vSpanLen - 1) ~/ 2)
          : startRow;

      final bool isContentRow = (widget.rowIndex == targetRow);
      final isHovered = _hoveredCol == col;
      final isAutoAmt = hasAuto && col == autoAmtCol;

      final cellBorder = Border(
        right: BorderSide(color: AppTheme.border, width: 1),
        bottom: isMergedBottom ? BorderSide.none : BorderSide(color: AppTheme.border, width: 1),
      );

      final TextAlign textAlign = (isAnyMerged && widget.table.centerMergedCells)
          ? TextAlign.center
          : _WebCustomTableCard.columnAlignment(widget.table, col);

      final Alignment cellAlignment = (isAnyMerged && widget.table.centerMergedCells)
          ? Alignment.center
          : ((textAlign == TextAlign.right) ? Alignment.centerRight : Alignment.centerLeft);

      cellWidgets.add(
        MouseRegion(
          key: ValueKey('cell_${widget.rowIndex}_$col'),
          onEnter: (_) => setState(() => _hoveredCol = col),
          onExit: (_) => setState(() => _hoveredCol = null),
          child: Container(
            width: colW,
            decoration: BoxDecoration(
              color: isAnyMerged ? AppTheme.accent.withValues(alpha: 0.02) : null,
              border: cellBorder,
            ),
            padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 6),
            child: Row(
              crossAxisAlignment: (isAnyMerged && widget.table.centerMergedCells)
                  ? CrossAxisAlignment.center
                  : CrossAxisAlignment.start,
              children: [
                Expanded(
                  child: !isContentRow
                      ? const SizedBox.shrink()
                      : (isAutoAmt
                          ? Padding(
                              padding: const EdgeInsets.symmetric(vertical: 4),
                              child: Text(
                                widget.table.computedAmountForRow(widget.rowIndex).toStringAsFixed(2),
                                textAlign: TextAlign.right,
                                style: TextStyle(
                                  fontSize: 13,
                                  fontWeight: FontWeight.w600,
                                  color: AppTheme.text,
                                  fontFeatures: const [FontFeature.tabularFigures()],
                                ),
                              ),
                            )
                          : SheetCell(
                              sheet: widget.sheet,
                              row: widget.rowIndex,
                              col: col,
                              dataRow: startRow,
                              textAlign: textAlign,
                              alignment: cellAlignment,
                              hint: widget.table.headers[col],
                              onEdited: () {
                                setState(() {});
                                widget.onChanged();
                              },
                            )),
                ),
                if (isHovered && !isAutoAmt) ...[
                  if (isHMerged) ...[
                    IconButton(
                      icon: Icon(Icons.link_off, size: 14, color: AppTheme.accent),
                      tooltip: 'Split horizontal merge',
                      padding: EdgeInsets.zero,
                      constraints: const BoxConstraints(),
                      onPressed: () {
                        for (int k = 1; k < span; k++) {
                          final c = col + k;
                          if (c < row.length && row[c] == '<<') {
                            row[c] = '';
                          }
                        }
                        widget.onChanged();
                      },
                    ),
                  ] else if (col > 0) ...[
                    IconButton(
                      icon: Icon(Icons.link, size: 13, color: AppTheme.muted.withValues(alpha: 0.6)),
                      tooltip: 'Merge with left cell',
                      padding: EdgeInsets.zero,
                      constraints: const BoxConstraints(),
                      onPressed: () => widget.onToggleMergeLeft(col),
                    ),
                  ],
                  if (isVMerged) ...[
                    const SizedBox(width: 2),
                    IconButton(
                      icon: RotatedBox(
                        quarterTurns: 1,
                        child: Icon(Icons.link_off, size: 14, color: AppTheme.accent),
                      ),
                      tooltip: 'Split vertical merge',
                      padding: EdgeInsets.zero,
                      constraints: const BoxConstraints(),
                      onPressed: () {
                        for (int r = startRow + 1; r <= endRow; r++) {
                          if (col < widget.table.rows[r].length && widget.table.rows[r][col] == '^^') {
                            widget.table.rows[r][col] = '';
                          }
                        }
                        widget.onChanged();
                      },
                    ),
                  ] else if (widget.rowIndex > 0) ...[
                    const SizedBox(width: 2),
                    IconButton(
                      icon: RotatedBox(
                        quarterTurns: 1,
                        child: Icon(Icons.link, size: 13, color: AppTheme.muted.withValues(alpha: 0.6)),
                      ),
                      tooltip: 'Merge with top cell',
                      padding: EdgeInsets.zero,
                      constraints: const BoxConstraints(),
                      onPressed: () => widget.onToggleMergeTop(col),
                    ),
                  ],
                ],
              ],
            ),
          ),
        ),
      );

      cIdx += span;
    }

    return IntrinsicHeight(
      child: Row(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          ...cellWidgets,
          SizedBox(
            width: widget.actionColWidth,
            child: Container(
              decoration: BoxDecoration(
                border: Border(
                  left: BorderSide(color: AppTheme.border, width: 1),
                  bottom: BorderSide(color: AppTheme.border, width: 1),
                ),
              ),
              child: Row(
                mainAxisAlignment: MainAxisAlignment.center,
                children: [
                  IconButton(
                    icon: Icon(Icons.table_rows_outlined, size: 15, color: AppTheme.muted),
                    tooltip: 'Merge row as Header / Write-up Line',
                    padding: EdgeInsets.zero,
                    constraints: const BoxConstraints(minWidth: 26, minHeight: 26),
                    visualDensity: VisualDensity.compact,
                    onPressed: widget.onConvertToHeaderRow,
                  ),
                  SizedBox(
                    width: 26,
                    height: 26,
                    child: PopupMenuButton<String>(
                      tooltip: 'Row options',
                      padding: EdgeInsets.zero,
                      iconSize: 16,
                      icon: Icon(Icons.more_vert, size: 16, color: AppTheme.muted),
                      constraints: const BoxConstraints(minWidth: 170),
                      onSelected: (value) {
                        switch (value) {
                          case 'above':
                            widget.onInsertAbove();
                          case 'below':
                            widget.onInsertBelow();
                          case 'duplicate':
                            widget.onDuplicate();
                          case 'up':
                            widget.onMoveUp();
                          case 'down':
                            widget.onMoveDown();
                        }
                      },
                      itemBuilder: (context) => [
                        const PopupMenuItem(value: 'above', child: Text('Insert row above')),
                        const PopupMenuItem(value: 'below', child: Text('Insert row below')),
                        const PopupMenuItem(value: 'duplicate', child: Text('Duplicate row')),
                        PopupMenuItem(value: 'up', enabled: widget.rowIndex > 0, child: const Text('Move up')),
                        PopupMenuItem(value: 'down', enabled: widget.rowIndex < widget.table.rows.length - 1, child: const Text('Move down')),
                      ],
                    ),
                  ),
                  const SizedBox(width: 2),
                  IconButton(
                    icon: Icon(Icons.delete_outline, size: 16, color: AppTheme.danger.withValues(alpha: 0.8)),
                    tooltip: 'Delete row',
                    padding: EdgeInsets.zero,
                    constraints: const BoxConstraints(minWidth: 26, minHeight: 26),
                    visualDensity: VisualDensity.compact,
                    onPressed: widget.onDelete,
                  ),
                ],
              ),
            ),
          ),
        ],
      ),
    );
  }
}

class _LineItemCard extends StatelessWidget {
  final int index;
  final LineItem item;
  final String currencySymbol;
  final VoidCallback onTap;
  final VoidCallback onDelete;

  const _LineItemCard({
    required this.index,
    required this.item,
    required this.currencySymbol,
    required this.onTap,
    required this.onDelete,
  });

  @override
  Widget build(BuildContext context) {
    final numFmt = NumberFormat.currency(symbol: currencySymbol, decimalDigits: 2);
    final isTextOnly = item.type == LineItemType.descriptionOnly;
    final isFlatFee = item.type == LineItemType.flatFee;

    return Container(
      decoration: BoxDecoration(
        color: AppTheme.surface,
        borderRadius: BorderRadius.circular(10),
        border: Border.all(color: AppTheme.border),
      ),
      child: InkWell(
        onTap: onTap,
        borderRadius: BorderRadius.circular(10),
        child: Padding(
          padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 12),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Row(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Container(
                    padding: const EdgeInsets.symmetric(horizontal: 7, vertical: 3),
                    decoration: BoxDecoration(
                      color: AppTheme.accent.withOpacity(0.08),
                      borderRadius: BorderRadius.circular(5),
                    ),
                    child: Text(
                      '#$index',
                      style: TextStyle(
                        fontSize: 11,
                        fontWeight: FontWeight.w700,
                        color: AppTheme.accent,
                      ),
                    ),
                  ),
                  const SizedBox(width: 10),
                  Expanded(
                    child: Text(
                      item.description.isNotEmpty ? item.description : 'Untitled Item',
                      style: TextStyle(
                        fontSize: 13.5,
                        fontWeight: FontWeight.w600,
                        color: AppTheme.text,
                      ),
                      maxLines: 2,
                      overflow: TextOverflow.ellipsis,
                    ),
                  ),
                  const SizedBox(width: 8),
                  IconButton(
                    icon: Icon(Icons.delete_outline, size: 17, color: AppTheme.danger),
                    padding: EdgeInsets.zero,
                    constraints: const BoxConstraints(),
                    tooltip: 'Delete item',
                    onPressed: onDelete,
                  ),
                ],
              ),
              const SizedBox(height: 10),
              Row(
                mainAxisAlignment: MainAxisAlignment.spaceBetween,
                children: [
                  if (isTextOnly)
                    Container(
                      padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 2),
                      decoration: BoxDecoration(
                        color: AppTheme.subtle,
                        borderRadius: BorderRadius.circular(4),
                      ),
                      child: Text('Text Only', style: TextStyle(fontSize: 11, fontWeight: FontWeight.w500, color: AppTheme.muted)),
                    )
                  else if (isFlatFee)
                    Container(
                      padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 2),
                      decoration: BoxDecoration(
                        color: AppTheme.subtle,
                        borderRadius: BorderRadius.circular(4),
                      ),
                      child: Text('Flat Fee', style: TextStyle(fontSize: 11, fontWeight: FontWeight.w500, color: AppTheme.muted)),
                    )
                  else
                    Text(
                      'Qty: ${item.quantity == item.quantity.roundToDouble() ? item.quantity.toInt() : item.quantity} × ${numFmt.format(item.unitPrice)}',
                      style: TextStyle(
                        fontSize: 12,
                        color: AppTheme.muted,
                        fontFeatures: const [FontFeature.tabularFigures()],
                      ),
                    ),
                  if (!isTextOnly)
                    Text(
                      numFmt.format(item.total),
                      style: TextStyle(
                        fontSize: 14,
                        fontWeight: FontWeight.w800,
                        color: AppTheme.text,
                        fontFeatures: const [FontFeature.tabularFigures()],
                      ),
                    ),
                ],
              ),
            ],
          ),
        ),
      ),
    );
  }
}

class _CustomTableCard extends StatefulWidget {
  final CustomTable table;
  final int tableIndex;
  final String currencySymbol;
  final VoidCallback onChanged;
  final VoidCallback? onRemoveTable;

  const _CustomTableCard({
    required this.table,
    required this.tableIndex,
    required this.currencySymbol,
    required this.onChanged,
    this.onRemoveTable,
  });

  @override
  State<_CustomTableCard> createState() => _CustomTableCardState();
}

class _CustomTableCardState extends State<_CustomTableCard> {
  late final TextEditingController _titleController;

  @override
  void initState() {
    super.initState();
    _titleController = TextEditingController(text: widget.table.label ?? '');
  }

  @override
  void didUpdateWidget(covariant _CustomTableCard oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (widget.table.label != _titleController.text) {
      _titleController.text = widget.table.label ?? '';
    }
  }

  String? _viewMode;
  final ScrollController _horizontalScrollController = ScrollController();

  @override
  void dispose() {
    _titleController.dispose();
    _horizontalScrollController.dispose();
    super.dispose();
  }

  Future<void> _editRow(int rIdx) async {
    if (widget.table.isHeaderRow(rIdx)) {
      return _editHeaderRow(rIdx);
    }
    final updatedRow = await showResponsiveDialog<List<String>>(
      context,
      (_) => CustomRowEditScreen(
        table: widget.table,
        rowIndex: rIdx,
        initialValues: widget.table.rows[rIdx],
        currencySymbol: widget.currencySymbol,
      ),
    );
    if (updatedRow != null) {
      widget.table.rows[rIdx] = updatedRow;
      widget.onChanged();
    }
  }

  Future<void> _editHeaderRow(int rIdx) async {
    final currentText = widget.table.rows[rIdx].isNotEmpty ? widget.table.rows[rIdx][0] : '';
    final ctrl = TextEditingController(text: currentText);
    final newText = await showDialog<String>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: const Row(
          children: [
            Icon(Icons.title, size: 20),
            SizedBox(width: 8),
            Text('Header / Write-up Line', style: TextStyle(fontSize: 16, fontWeight: FontWeight.bold)),
          ],
        ),
        content: TextField(
          controller: ctrl,
          autofocus: true,
          maxLines: 4,
          minLines: 2,
          decoration: const InputDecoration(
            labelText: 'Write-up Content',
            hintText: 'Enter section notes, scope details, or terms...',
            border: OutlineInputBorder(),
          ),
        ),
        actions: [
          TextButton(onPressed: () => Navigator.pop(ctx), child: const Text('Cancel')),
          FilledButton(
            onPressed: () => Navigator.pop(ctx, ctrl.text),
            child: const Text('Save'),
          ),
        ],
      ),
    );
    if (newText != null) {
      setState(() {
        widget.table.convertToHeaderRow(rIdx, newText);
      });
      widget.onChanged();
    }
  }

  void _addHeaderRow() {
    setState(() {
      widget.table.addHeaderRow();
    });
    widget.onChanged();
  }

  void _convertToHeaderRow(int rIdx) {
    setState(() {
      widget.table.convertToHeaderRow(rIdx);
    });
    widget.onChanged();
  }

  void _splitHeaderRow(int rIdx) {
    setState(() {
      widget.table.splitHeaderRow(rIdx);
    });
    widget.onChanged();
  }

  void _duplicateRow(int rIdx) {
    final copy = List<String>.from(widget.table.rows[rIdx]);
    setState(() {
      widget.table.rows.insert(rIdx + 1, copy);
    });
    widget.onChanged();
  }

  void _deleteRow(int rIdx) {
    setState(() {
      widget.table.rows.removeAt(rIdx);
    });
    widget.onChanged();
  }

  Future<void> _importFromExcel() async {
    final picked = await ExcelImportService.pickSpreadsheetFile();
    if (picked == null || !mounted) return;

    final imported = await showDialog<CustomTable>(
      context: context,
      builder: (_) => ExcelImportDialog(
        fileName: picked.name,
        fileBytes: picked.bytes,
        currentTable: widget.table,
      ),
    );

    if (imported != null && mounted) {
      setState(() {
        widget.table.headers = imported.headers;
        widget.table.rows = imported.rows;
        widget.table.amountColumnIndex = imported.amountColumnIndex;
        widget.table.quantityColumnIndex = imported.quantityColumnIndex;
        widget.table.rateColumnIndex = imported.rateColumnIndex;
        widget.table.label = imported.label;
        widget.table.columnWidths = null;
        _titleController.text = imported.label ?? '';
      });
      widget.onChanged();
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(
          content: Text('Imported ${imported.rows.length} rows from ${picked.name}'),
          backgroundColor: AppTheme.success,
        ),
      );
    }
  }

  Future<void> _quickAddColumn() async {
    final colNameCtrl = TextEditingController();
    final name = await showDialog<String>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: const Text('Add Column', style: TextStyle(fontSize: 16, fontWeight: FontWeight.bold)),
        content: TextField(
          controller: colNameCtrl,
          autofocus: true,
          decoration: const InputDecoration(
            labelText: 'Column Name',
            hintText: 'e.g. Unit, Dimensions, Remarks',
          ),
        ),
        actions: [
          TextButton(onPressed: () => Navigator.pop(ctx), child: const Text('Cancel')),
          FilledButton(
            onPressed: () => Navigator.pop(ctx, colNameCtrl.text.trim()),
            child: const Text('Add'),
          ),
        ],
      ),
    );
    if (name != null && name.isNotEmpty) {
      setState(() {
        widget.table.headers.add(name);
        for (final r in widget.table.rows) {
          r.add('');
        }
      });
      widget.onChanged();
    }
  }

  Future<void> _showQuickEditBottomSheet({
    required BuildContext context,
    required int rowIndex,
    required int colIndex,
  }) async {
    final table = widget.table;
    if (rowIndex < 0 || rowIndex >= table.rows.length) return;
    if (table.isHeaderRow(rowIndex)) {
      return _editHeaderRow(rowIndex);
    }

    final headers = table.headers;
    final row = table.rows[rowIndex];
    while (row.length < headers.length) {
      row.add('');
    }
    if (colIndex < 0 || colIndex >= headers.length) return;

    final headerRaw = headers[colIndex];
    final cleanHeader = headerRaw.replaceAll('\n', ' ').replaceAll('/n', ' ').trim();

    // Check if auto computed amount
    final isAutoAmount = table.hasAutoAmount && colIndex == table.amountColumnIndex;
    if (isAutoAmount) {
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(
          content: Text('$cleanHeader is automatically computed (Qty × Rate). Edit Qty or Rate instead.'),
          duration: const Duration(seconds: 2),
        ),
      );
      return;
    }

    final isQty = colIndex == table.quantityColumnIndex;
    final isRate = colIndex == table.rateColumnIndex;
    final isNumeric = isQty ||
        isRate ||
        colIndex == table.amountColumnIndex ||
        headerRaw.contains('%') ||
        headerRaw.toLowerCase().contains('discount') ||
        headerRaw.toLowerCase().contains('tax');

    final currentValue = colIndex < row.length ? row[colIndex] : '';
    final controller = TextEditingController(text: currentValue);

    // Primary item name for context
    String itemName = '';
    for (int i = 0; i < row.length; i++) {
      if (i != table.amountColumnIndex && row[i].trim().isNotEmpty) {
        itemName = row[i].trim();
        break;
      }
    }
    if (itemName.isEmpty) itemName = 'Row #${rowIndex + 1}';

    await showModalBottomSheet(
      context: context,
      isScrollControlled: true,
      backgroundColor: AppTheme.surface,
      shape: const RoundedRectangleBorder(
        borderRadius: BorderRadius.vertical(top: Radius.circular(16)),
      ),
      builder: (ctx) {
        return StatefulBuilder(
          builder: (bottomSheetCtx, setSheetState) {
            double computeLiveSubtotal() {
              final tempRow = List<String>.from(row);
              tempRow[colIndex] = controller.text.trim();
              if (table.hasAutoAmount && table.amountColumnIndex != null) {
                final q = table.quantityColumnIndex != null && table.quantityColumnIndex! < tempRow.length
                    ? double.tryParse(tempRow[table.quantityColumnIndex!].replaceAll(',', '')) ?? 0.0
                    : 0.0;
                final r = table.rateColumnIndex != null && table.rateColumnIndex! < tempRow.length
                    ? double.tryParse(tempRow[table.rateColumnIndex!].replaceAll(',', '')) ?? 0.0
                    : 0.0;
                return q * r;
              }
              if (table.amountColumnIndex != null && table.amountColumnIndex! < tempRow.length) {
                return double.tryParse(tempRow[table.amountColumnIndex!].replaceAll(',', '')) ?? 0.0;
              }
              return 0.0;
            }

            final numFmt = NumberFormat.currency(symbol: widget.currencySymbol, decimalDigits: 2);
            final liveAmt = computeLiveSubtotal();

            return Padding(
              padding: EdgeInsets.only(
                left: 16,
                right: 16,
                top: 12,
                bottom: MediaQuery.of(ctx).viewInsets.bottom + 16,
              ),
              child: SingleChildScrollView(
                child: Column(
                  mainAxisSize: MainAxisSize.min,
                  crossAxisAlignment: CrossAxisAlignment.stretch,
                  children: [
                    Center(
                      child: Container(
                        width: 36,
                        height: 4,
                        decoration: BoxDecoration(
                          color: AppTheme.border,
                          borderRadius: BorderRadius.circular(2),
                        ),
                      ),
                    ),
                    const SizedBox(height: 12),
                    Row(
                      mainAxisAlignment: MainAxisAlignment.spaceBetween,
                      crossAxisAlignment: CrossAxisAlignment.center,
                      children: [
                        Expanded(
                          child: Column(
                            crossAxisAlignment: CrossAxisAlignment.start,
                            children: [
                              Text(
                                cleanHeader.toUpperCase(),
                                style: TextStyle(
                                  fontSize: 11,
                                  fontWeight: FontWeight.w700,
                                  color: AppTheme.accent,
                                  letterSpacing: 0.5,
                                ),
                              ),
                              const SizedBox(height: 2),
                              Text(
                                itemName,
                                style: const TextStyle(fontSize: 14, fontWeight: FontWeight.bold),
                                maxLines: 1,
                                overflow: TextOverflow.ellipsis,
                              ),
                            ],
                          ),
                        ),
                        IconButton(
                          icon: const Icon(Icons.close, size: 20),
                          padding: EdgeInsets.zero,
                          constraints: const BoxConstraints(minWidth: 32, minHeight: 32),
                          onPressed: () => Navigator.pop(ctx),
                        ),
                      ],
                    ),
                    const SizedBox(height: 14),
                    if (controller.text == '<<' || controller.text == '^^') ...[
                      Container(
                        padding: const EdgeInsets.all(12),
                        decoration: BoxDecoration(
                          color: AppTheme.accent.withValues(alpha: 0.08),
                          borderRadius: BorderRadius.circular(8),
                          border: Border.all(color: AppTheme.accent.withValues(alpha: 0.2)),
                        ),
                        child: Row(
                          children: [
                            Icon(
                              controller.text == '<<' ? Icons.keyboard_double_arrow_left : Icons.keyboard_double_arrow_up,
                              color: AppTheme.accent,
                              size: 20,
                            ),
                            const SizedBox(width: 10),
                            Expanded(
                              child: Column(
                                crossAxisAlignment: CrossAxisAlignment.start,
                                children: [
                                  Text(
                                    controller.text == '<<' ? 'Merged with Left Cell' : 'Merged with Row Above',
                                    style: TextStyle(fontWeight: FontWeight.bold, fontSize: 13, color: AppTheme.accent),
                                  ),
                                  const SizedBox(height: 2),
                                  Text(
                                    'This cell combines with its neighbor to display continuous content.',
                                    style: TextStyle(fontSize: 11, color: AppTheme.muted),
                                  ),
                                ],
                              ),
                            ),
                            FilledButton.tonalIcon(
                              icon: const Icon(Icons.link_off, size: 16),
                              label: const Text('Unmerge', style: TextStyle(fontSize: 11.5)),
                              onPressed: () {
                                controller.text = '';
                                setSheetState(() {});
                              },
                            ),
                          ],
                        ),
                      ),
                    ] else ...[
                      TextField(
                        controller: controller,
                        autofocus: true,
                        keyboardType: isNumeric
                            ? const TextInputType.numberWithOptions(decimal: true)
                            : TextInputType.text,
                        maxLines: isNumeric ? 1 : 3,
                        minLines: 1,
                        style: TextStyle(
                          fontSize: isNumeric ? 20 : 14,
                          fontWeight: isNumeric ? FontWeight.w700 : FontWeight.normal,
                          color: AppTheme.text,
                        ),
                        decoration: InputDecoration(
                          labelText: cleanHeader,
                          hintText: isNumeric ? '0.00' : 'Enter $cleanHeader...',
                          border: const OutlineInputBorder(),
                          contentPadding: const EdgeInsets.symmetric(horizontal: 14, vertical: 12),
                          suffixIcon: isNumeric && controller.text.isNotEmpty
                              ? IconButton(
                                  icon: const Icon(Icons.clear, size: 18),
                                  onPressed: () {
                                    controller.clear();
                                    setSheetState(() {});
                                  },
                                )
                              : null,
                        ),
                        onChanged: (_) => setSheetState(() {}),
                      ),
                      const SizedBox(height: 8),
                      Wrap(
                        spacing: 8,
                        children: [
                          if (colIndex > 0)
                            ActionChip(
                              avatar: const Icon(Icons.keyboard_double_arrow_left, size: 14),
                              label: const Text('Merge with Left', style: TextStyle(fontSize: 11)),
                              onPressed: () {
                                controller.text = '<<';
                                setSheetState(() {});
                              },
                            ),
                          if (rowIndex > 0)
                            ActionChip(
                              avatar: const Icon(Icons.keyboard_double_arrow_up, size: 14),
                              label: const Text('Merge with Above', style: TextStyle(fontSize: 11)),
                              onPressed: () {
                                controller.text = '^^';
                                setSheetState(() {});
                              },
                            ),
                        ],
                      ),
                    ],
                    if (isNumeric) ...[
                      const SizedBox(height: 10),
                      Row(
                        mainAxisAlignment: MainAxisAlignment.center,
                        children: [
                          IconButton.filledTonal(
                            icon: const Icon(Icons.remove, size: 18),
                            tooltip: '-1',
                            onPressed: () {
                              final cur = double.tryParse(controller.text.replaceAll(',', '')) ?? 0.0;
                              final next = (cur - 1.0).clamp(0.0, 9999999.0);
                              controller.text = next == next.roundToDouble() ? next.toInt().toString() : next.toStringAsFixed(2);
                              setSheetState(() {});
                            },
                          ),
                          const SizedBox(width: 8),
                          Wrap(
                            spacing: 6,
                            children: [
                              for (final delta in [1, 5, 10])
                                ActionChip(
                                  label: Text('+$delta', style: const TextStyle(fontSize: 11.5, fontWeight: FontWeight.w600)),
                                  padding: const EdgeInsets.symmetric(horizontal: 4),
                                  visualDensity: VisualDensity.compact,
                                  onPressed: () {
                                    final cur = double.tryParse(controller.text.replaceAll(',', '')) ?? 0.0;
                                    final next = cur + delta;
                                    controller.text = next == next.roundToDouble() ? next.toInt().toString() : next.toStringAsFixed(2);
                                    setSheetState(() {});
                                  },
                                ),
                            ],
                          ),
                          const SizedBox(width: 8),
                          IconButton.filledTonal(
                            icon: const Icon(Icons.add, size: 18),
                            tooltip: '+1',
                            onPressed: () {
                              final cur = double.tryParse(controller.text.replaceAll(',', '')) ?? 0.0;
                              final next = cur + 1.0;
                              controller.text = next == next.roundToDouble() ? next.toInt().toString() : next.toStringAsFixed(2);
                              setSheetState(() {});
                            },
                          ),
                        ],
                      ),
                    ],
                    const SizedBox(height: 12),
                    Container(
                      padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 8),
                      decoration: BoxDecoration(
                        color: AppTheme.subtle,
                        borderRadius: BorderRadius.circular(8),
                      ),
                      child: Row(
                        mainAxisAlignment: MainAxisAlignment.spaceBetween,
                        children: [
                          Text('Row Amount Preview', style: TextStyle(fontSize: 12, color: AppTheme.muted)),
                          Text(
                            numFmt.format(liveAmt),
                            style: TextStyle(
                              fontSize: 14,
                              fontWeight: FontWeight.bold,
                              color: AppTheme.accent,
                              fontFeatures: const [FontFeature.tabularFigures()],
                            ),
                          ),
                        ],
                      ),
                    ),
                    const SizedBox(height: 14),
                    Row(
                      children: [
                        Expanded(
                          child: OutlinedButton(
                            onPressed: () => Navigator.pop(ctx),
                            style: OutlinedButton.styleFrom(
                              padding: const EdgeInsets.symmetric(vertical: 12),
                              shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(8)),
                            ),
                            child: const Text('Cancel'),
                          ),
                        ),
                        const SizedBox(width: 10),
                        Expanded(
                          flex: 2,
                          child: FilledButton.icon(
                            icon: const Icon(Icons.check, size: 18),
                            label: const Text('Update'),
                            style: FilledButton.styleFrom(
                              backgroundColor: AppTheme.accent,
                              padding: const EdgeInsets.symmetric(vertical: 12),
                              shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(8)),
                            ),
                            onPressed: () {
                              setState(() {
                                widget.table.rows[rowIndex][colIndex] = controller.text.trim();
                              });
                              widget.onChanged();
                              Navigator.pop(ctx);
                            },
                          ),
                        ),
                      ],
                    ),
                  ],
                ),
              ),
            );
          },
        );
      },
    );
  }

  @override
  Widget build(BuildContext context) {
    final numFmt = NumberFormat.currency(symbol: widget.currencySymbol, decimalDigits: 2);
    final activeMode = _viewMode ?? (MediaQuery.of(context).size.width < 600 ? 'cards' : 'grid');

    return Container(
      decoration: BoxDecoration(
        color: AppTheme.surface,
        borderRadius: BorderRadius.circular(10),
        border: Border.all(color: AppTheme.border),
      ),
      padding: const EdgeInsets.all(14),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Row(
            crossAxisAlignment: CrossAxisAlignment.center,
            children: [
              Container(
                padding: const EdgeInsets.all(6),
                decoration: BoxDecoration(
                  color: AppTheme.accent.withOpacity(0.1),
                  borderRadius: BorderRadius.circular(6),
                ),
                child: Icon(Icons.table_chart_outlined, size: 16, color: AppTheme.accent),
              ),
              const SizedBox(width: 10),
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    TextField(
                      controller: _titleController,
                      decoration: InputDecoration(
                        hintText: 'Table Title (e.g. Scope, Phase #${widget.tableIndex})',
                        hintStyle: TextStyle(fontSize: 13, fontWeight: FontWeight.w500, color: AppTheme.muted.withOpacity(0.7)),
                        border: InputBorder.none,
                        isDense: true,
                        contentPadding: EdgeInsets.zero,
                      ),
                      style: const TextStyle(fontSize: 14, fontWeight: FontWeight.w700),
                      onChanged: (v) {
                        widget.table.label = v.trim().isEmpty ? null : v.trim();
                        widget.onChanged();
                      },
                    ),
                    const SizedBox(height: 2),
                    Text(
                      '${widget.table.rows.length} rows · ${widget.table.headers.length} columns (${widget.table.headers.join(", ")})',
                      style: TextStyle(fontSize: 11.5, color: AppTheme.muted),
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                    ),
                  ],
                ),
              ),
              const SizedBox(width: 6),
              IconButton(
                icon: Icon(
                  widget.table.centerMergedCells ? Icons.format_align_center : Icons.format_align_left,
                  size: 18,
                  color: widget.table.centerMergedCells ? AppTheme.accent : AppTheme.muted,
                ),
                tooltip: widget.table.centerMergedCells
                    ? 'Merged cell values are centered (Click to align left)'
                    : 'Merged cell values aligned to origin (Click to center)',
                padding: EdgeInsets.zero,
                constraints: const BoxConstraints(minWidth: 32, minHeight: 32),
                onPressed: () {
                  setState(() {
                    widget.table.centerMergedCells = !widget.table.centerMergedCells;
                  });
                  widget.onChanged();
                },
              ),
              IconButton(
                icon: const Icon(Icons.upload_file_outlined, size: 18),
                tooltip: 'Import from Excel',
                padding: EdgeInsets.zero,
                constraints: const BoxConstraints(minWidth: 32, minHeight: 32),
                onPressed: _importFromExcel,
              ),
              IconButton(
                icon: const Icon(Icons.tune, size: 18),
                tooltip: 'Table title, columns & layout',
                padding: EdgeInsets.zero,
                constraints: const BoxConstraints(minWidth: 32, minHeight: 32),
                onPressed: () async {
                  final updated = await showResponsiveDialog<CustomTable>(
                    context,
                    (_) => CustomTableConfigScreen(
                      table: widget.table,
                      tableIndex: widget.tableIndex,
                    ),
                  );
                  if (updated != null) {
                    _titleController.text = widget.table.label ?? '';
                    widget.onChanged();
                  }
                },
              ),
              if (widget.onRemoveTable != null) ...[
                const SizedBox(width: 4),
                IconButton(
                  icon: const Icon(Icons.delete_outline, size: 18, color: Colors.red),
                  padding: EdgeInsets.zero,
                  constraints: const BoxConstraints(minWidth: 32, minHeight: 32),
                  tooltip: 'Remove table',
                  onPressed: widget.onRemoveTable,
                ),
              ],
            ],
          ),

          // View Mode Selector Toolbar (Cards vs Freeze Grid)
          if (widget.table.rows.isNotEmpty) ...[
            const SizedBox(height: 10),
            Wrap(
              spacing: 8,
              runSpacing: 6,
              crossAxisAlignment: WrapCrossAlignment.center,
              alignment: WrapAlignment.spaceBetween,
              children: [
                SegmentedButton<String>(
                  style: const ButtonStyle(
                    visualDensity: VisualDensity.compact,
                    tapTargetSize: MaterialTapTargetSize.shrinkWrap,
                  ),
                  segments: const [
                    ButtonSegment(
                      value: 'cards',
                      icon: Icon(Icons.view_agenda_outlined, size: 14),
                      label: Text('Cards', style: TextStyle(fontSize: 11.5)),
                    ),
                    ButtonSegment(
                      value: 'grid',
                      icon: Icon(Icons.table_chart_outlined, size: 14),
                      label: Text('Freeze Grid', style: TextStyle(fontSize: 11.5)),
                    ),
                  ],
                  selected: {activeMode},
                  onSelectionChanged: (val) {
                    setState(() => _viewMode = val.first);
                  },
                ),
                if (widget.table.orientation == 'landscape')
                  Container(
                    padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 2),
                    decoration: BoxDecoration(
                      color: AppTheme.accent.withValues(alpha: 0.1),
                      borderRadius: BorderRadius.circular(4),
                    ),
                    child: Row(
                      mainAxisSize: MainAxisSize.min,
                      children: [
                        Icon(Icons.landscape, size: 12, color: AppTheme.accent),
                        const SizedBox(width: 4),
                        Text(
                          'Landscape',
                          style: TextStyle(fontSize: 10, fontWeight: FontWeight.w600, color: AppTheme.accent),
                        ),
                      ],
                    ),
                  ),
              ],
            ),
          ],
          const SizedBox(height: 10),

          if (widget.table.rows.isEmpty)
            Container(
              padding: const EdgeInsets.symmetric(vertical: 16),
              alignment: Alignment.center,
              child: Text('No rows added yet', style: TextStyle(fontSize: 12.5, color: AppTheme.muted)),
            )
          else if (activeMode == 'grid')
            _buildFreezeGridView(numFmt)
          else
            for (int rIdx = 0; rIdx < widget.table.rows.length; rIdx++) ...[
              if (rIdx > 0) const SizedBox(height: 8),
              _SmartTableRowCard(
                table: widget.table,
                rowIndex: rIdx,
                currencySymbol: widget.currencySymbol,
                onTap: () => _editRow(rIdx),
                onQuickEdit: (colIdx) => _showQuickEditBottomSheet(
                  context: context,
                  rowIndex: rIdx,
                  colIndex: colIdx,
                ),
                onDuplicate: () => _duplicateRow(rIdx),
                onDelete: () => _deleteRow(rIdx),
                onSplit: () => _splitHeaderRow(rIdx),
                onConvertToHeader: () => _convertToHeaderRow(rIdx),
              ),
            ],

          const SizedBox(height: 12),
          LayoutBuilder(
            builder: (context, constraints) {
              final isCompact = constraints.maxWidth < 580;
              final addRowBtn = OutlinedButton.icon(
                onPressed: () async {
                  final newRow = await showResponsiveDialog<List<String>>(
                    context,
                    (_) => CustomRowEditScreen(
                      table: widget.table,
                      currencySymbol: widget.currencySymbol,
                    ),
                  );
                  if (newRow != null) {
                    widget.table.rows.add(newRow);
                    widget.onChanged();
                  }
                },
                icon: const Icon(Icons.add, size: 16),
                label: const Text('Add Row'),
                style: OutlinedButton.styleFrom(
                  shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(8)),
                ),
              );

              final addHeaderBtn = OutlinedButton.icon(
                onPressed: _addHeaderRow,
                icon: const Icon(Icons.title, size: 15),
                label: const Text('Add Write-up'),
                style: OutlinedButton.styleFrom(
                  shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(8)),
                ),
              );

              final addColBtn = OutlinedButton.icon(
                onPressed: _quickAddColumn,
                icon: const Icon(Icons.view_column_outlined, size: 15),
                label: const Text('Add Col'),
                style: OutlinedButton.styleFrom(
                  shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(8)),
                ),
              );

              final configBtn = TextButton.icon(
                onPressed: () async {
                  final updated = await showResponsiveDialog<CustomTable>(
                    context,
                    (_) => CustomTableConfigScreen(
                      table: widget.table,
                      tableIndex: widget.tableIndex,
                    ),
                  );
                  if (updated != null) {
                    widget.onChanged();
                  }
                },
                icon: const Icon(Icons.tune, size: 15),
                label: const Text('Columns', style: TextStyle(fontSize: 12)),
              );

              final subtotalCol = Column(
                crossAxisAlignment: CrossAxisAlignment.end,
                children: [
                  Text('Table Subtotal', style: TextStyle(fontSize: 11, color: AppTheme.muted)),
                  Text(
                    numFmt.format(widget.table.subtotal),
                    style: TextStyle(
                      fontSize: 14,
                      fontWeight: FontWeight.bold,
                      color: AppTheme.accent,
                      fontFeatures: const [FontFeature.tabularFigures()],
                    ),
                  ),
                ],
              );

              if (isCompact) {
                return Column(
                  crossAxisAlignment: CrossAxisAlignment.stretch,
                  children: [
                    Row(
                      mainAxisAlignment: MainAxisAlignment.spaceBetween,
                      crossAxisAlignment: CrossAxisAlignment.center,
                      children: [
                        Expanded(
                          child: Wrap(
                            spacing: 6,
                            runSpacing: 6,
                            children: [addRowBtn, addHeaderBtn, addColBtn],
                          ),
                        ),
                        const SizedBox(width: 8),
                        subtotalCol,
                      ],
                    ),
                    const SizedBox(height: 6),
                    Align(
                      alignment: Alignment.centerLeft,
                      child: configBtn,
                    ),
                  ],
                );
              }

              return Row(
                mainAxisAlignment: MainAxisAlignment.spaceBetween,
                children: [
                  Expanded(
                    child: Wrap(
                      spacing: 8,
                      runSpacing: 4,
                      crossAxisAlignment: WrapCrossAlignment.center,
                      children: [
                        addRowBtn,
                        addHeaderBtn,
                        addColBtn,
                        configBtn,
                      ],
                    ),
                  ),
                  subtotalCol,
                ],
              );
            },
          ),
        ],
      ),
    );
  }

  Widget _buildFreezeGridView(NumberFormat numFmt) {
    final headers = widget.table.headers;
    final rows = widget.table.rows;
    if (headers.isEmpty) return const SizedBox.shrink();

    final hasMultiLine = headers.any((h) => h.contains('\n') || h.contains('/n'));
    final double headerHeight = hasMultiLine ? 50.0 : 40.0;
    const double rowHeight = 44.0;

    // Pinned Left Pane:
    // Determine whether column 0 is just a serial number (e.g. '#', 'S.N', 'S NO', 'SL NO')
    final bool firstColIsSerial = headers.isNotEmpty &&
        (headers[0].trim() == '#' ||
            headers[0].toLowerCase().contains('s.n') ||
            headers[0].toLowerCase().contains('s no') ||
            headers[0].toLowerCase().contains('sl no'));

    final int pinnedColIdx = (firstColIsSerial && headers.length > 1) ? 1 : 0;
    final int startRightColIdx = (firstColIsSerial && headers.length > 1) ? 2 : 1;

    const double numColWidth = 38.0;
    const double firstColWidth = 125.0;
    const double leftPaneWidth = numColWidth + firstColWidth;

    // Right Pane columns (headers[startRightColIdx..N-1]):
    final rightColWidths = <double>[];
    for (int c = startRightColIdx; c < headers.length; c++) {
      if (c == widget.table.amountColumnIndex) {
        rightColWidths.add(115.0);
      } else if (c == widget.table.rateColumnIndex) {
        rightColWidths.add(95.0);
      } else if (c == widget.table.quantityColumnIndex) {
        rightColWidths.add(80.0);
      } else {
        final hLen = headers[c].length;
        rightColWidths.add((hLen * 8.5 + 24.0).clamp(90.0, 160.0));
      }
    }
    const double actionsColWidth = 84.0;
    final double rightPaneTotalWidth = rightColWidths.fold<double>(0.0, (a, b) => a + b) + actionsColWidth;

    return Container(
      decoration: BoxDecoration(
        color: AppTheme.surface,
        borderRadius: BorderRadius.circular(8),
        border: Border.all(color: AppTheme.border),
      ),
      clipBehavior: Clip.antiAlias,
      child: Row(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          // 1. PINNED LEFT PANE (Col '#' & Col 'headers[pinnedColIdx]')
          SizedBox(
            width: leftPaneWidth,
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                Container(
                  height: headerHeight,
                  color: AppTheme.subtle,
                  padding: const EdgeInsets.symmetric(horizontal: 6),
                  child: Row(
                    children: [
                      SizedBox(
                        width: numColWidth - 6,
                        child: Text(
                          firstColIsSerial ? LayoutResolver.normalizeCanonical(headers[0]) : '#',
                          style: const TextStyle(fontWeight: FontWeight.bold, fontSize: 11.5),
                          textAlign: TextAlign.center,
                        ),
                      ),
                      const VerticalDivider(width: 8, thickness: 0.5),
                      Expanded(
                        child: Text(
                          LayoutResolver.normalizeCanonical(headers[pinnedColIdx]),
                          style: const TextStyle(fontWeight: FontWeight.bold, fontSize: 11.5),
                          maxLines: 2,
                          overflow: TextOverflow.ellipsis,
                        ),
                      ),
                    ],
                  ),
                ),
                for (int r = 0; r < rows.length; r++) ...[
                  Builder(builder: (context) {
                    final (sR, eR) = widget.table.verticalMergeSpan(r, pinnedColIdx);
                    final isVMerged = eR > sR;
                    final isBottomMerged = r < eR;
                    final targetRow = (isVMerged && widget.table.centerMergedCells)
                        ? (sR + (eR - sR) ~/ 2)
                        : sR;
                    final showContent = (r == targetRow);

                    String pinnedText = '';
                    if (showContent) {
                      if (sR < rows.length && pinnedColIdx < rows[sR].length) {
                        final raw = rows[sR][pinnedColIdx];
                        pinnedText = (raw == '<<' || raw == '^^') ? '' : raw;
                      }
                    }

                    return Container(
                      height: rowHeight,
                      color: widget.table.isHeaderRow(r)
                          ? AppTheme.accent.withValues(alpha: 0.08)
                          : (r.isEven ? Colors.transparent : AppTheme.subtle.withValues(alpha: 0.3)),
                      padding: const EdgeInsets.symmetric(horizontal: 6),
                      child: widget.table.isHeaderRow(r)
                          ? InkWell(
                              onTap: () => _editHeaderRow(r),
                              child: Row(
                                children: [
                                  Icon(Icons.title, size: 14, color: AppTheme.accent),
                                  const SizedBox(width: 6),
                                  Expanded(
                                    child: Text(
                                      rows[r].isNotEmpty ? rows[r][0] : '(write-up)',
                                      style: TextStyle(
                                        fontWeight: FontWeight.bold,
                                        fontSize: 11.5,
                                        color: AppTheme.accent,
                                      ),
                                      maxLines: 1,
                                      overflow: TextOverflow.ellipsis,
                                    ),
                                  ),
                                ],
                              ),
                            )
                          : Row(
                              children: [
                                Container(
                                  width: numColWidth - 6,
                                  decoration: BoxDecoration(
                                    border: Border(
                                      bottom: BorderSide(color: AppTheme.border.withValues(alpha: 0.5), width: 0.5),
                                    ),
                                  ),
                                  alignment: Alignment.center,
                                  child: Text(
                                    firstColIsSerial && rows[r].isNotEmpty && rows[r][0].isNotEmpty
                                        ? rows[r][0]
                                        : '${r + 1}',
                                    style: TextStyle(
                                      fontWeight: FontWeight.w600,
                                      color: AppTheme.accent,
                                      fontSize: 11.5,
                                    ),
                                    textAlign: TextAlign.center,
                                  ),
                                ),
                                const VerticalDivider(width: 8, thickness: 0.5),
                                Expanded(
                                  child: InkWell(
                                    onTap: () => _showQuickEditBottomSheet(
                                      context: context,
                                      rowIndex: sR,
                                      colIndex: pinnedColIdx,
                                    ),
                                    borderRadius: BorderRadius.circular(4),
                                    child: Container(
                                      alignment: (isVMerged && widget.table.centerMergedCells)
                                          ? Alignment.center
                                          : Alignment.centerLeft,
                                      decoration: BoxDecoration(
                                        border: Border(
                                          bottom: isBottomMerged
                                              ? BorderSide.none
                                              : BorderSide(color: AppTheme.border.withValues(alpha: 0.5), width: 0.5),
                                        ),
                                      ),
                                      padding: const EdgeInsets.symmetric(horizontal: 2),
                                      child: Text(
                                        pinnedText,
                                        style: const TextStyle(fontSize: 11.5),
                                        textAlign: (isVMerged && widget.table.centerMergedCells)
                                            ? TextAlign.center
                                            : TextAlign.left,
                                        maxLines: 2,
                                        overflow: TextOverflow.ellipsis,
                                      ),
                                    ),
                                  ),
                                ),
                              ],
                            ),
                    );
                  }),
                ],
              ],
            ),
          ),

          // Pinned Divider
          Container(
            width: 1.5,
            color: AppTheme.border,
          ),

          // 2. HORIZONTALLY SCROLLABLE RIGHT PANE
          Expanded(
            child: Scrollbar(
              controller: _horizontalScrollController,
              thumbVisibility: false,
              child: SingleChildScrollView(
                controller: _horizontalScrollController,
                scrollDirection: Axis.horizontal,
                child: SizedBox(
                  width: rightPaneTotalWidth,
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.stretch,
                    children: [
                      Container(
                        height: headerHeight,
                        color: AppTheme.subtle,
                        child: Row(
                          children: [
                            for (int c = startRightColIdx; c < headers.length; c++) ...[
                              SizedBox(
                                width: rightColWidths[c - startRightColIdx],
                                child: Padding(
                                  padding: const EdgeInsets.symmetric(horizontal: 8),
                                  child: Text(
                                    LayoutResolver.normalizeCanonical(headers[c]),
                                    style: const TextStyle(fontWeight: FontWeight.bold, fontSize: 11.5),
                                    textAlign: (c == widget.table.amountColumnIndex ||
                                            c == widget.table.rateColumnIndex ||
                                            c == widget.table.quantityColumnIndex)
                                        ? TextAlign.right
                                        : TextAlign.left,
                                    maxLines: 2,
                                    overflow: TextOverflow.ellipsis,
                                  ),
                                ),
                              ),
                            ],
                            SizedBox(
                              width: actionsColWidth,
                              child: const Padding(
                                padding: EdgeInsets.symmetric(horizontal: 6),
                                child: Text(
                                  'Actions',
                                  style: TextStyle(fontWeight: FontWeight.bold, fontSize: 11.5),
                                  textAlign: TextAlign.center,
                                ),
                              ),
                            ),
                          ],
                        ),
                      ),
                      for (int r = 0; r < rows.length; r++) ...[
                        Container(
                          height: rowHeight,
                          color: widget.table.isHeaderRow(r)
                              ? AppTheme.accent.withValues(alpha: 0.08)
                              : (r.isEven ? Colors.transparent : AppTheme.subtle.withValues(alpha: 0.3)),
                          child: Row(
                            children: [
                              if (widget.table.isHeaderRow(r))
                                SizedBox(
                                  width: rightColWidths.fold<double>(0.0, (a, b) => a + b),
                                  child: Container(
                                    decoration: BoxDecoration(
                                      border: Border(
                                        bottom: BorderSide(color: AppTheme.border.withValues(alpha: 0.5), width: 0.5),
                                      ),
                                    ),
                                    alignment: Alignment.centerLeft,
                                    padding: const EdgeInsets.symmetric(horizontal: 10),
                                    child: Text(
                                      '— Section Write-up —',
                                      style: TextStyle(
                                        color: AppTheme.muted.withValues(alpha: 0.6),
                                        fontSize: 11,
                                        fontStyle: FontStyle.italic,
                                      ),
                                    ),
                                  ),
                                )
                              else
                                ...(() {
                                  final cells = <Widget>[];
                                  int c = startRightColIdx;
                                  while (c < headers.length) {
                                    final (sCol, eCol) = widget.table.horizontalMergeSpan(r, c);
                                    final span = (eCol - c) + 1;
                                    final startK = sCol < startRightColIdx ? startRightColIdx : sCol;
                                    double combinedWidth = 0;
                                    for (int k = startK; k <= eCol && (k - startRightColIdx) < rightColWidths.length; k++) {
                                      final idx = k - startRightColIdx;
                                      if (idx >= 0 && idx < rightColWidths.length) {
                                        combinedWidth += rightColWidths[idx];
                                      }
                                    }
                                    if (combinedWidth <= 0 && (c - startRightColIdx) < rightColWidths.length) {
                                      combinedWidth = rightColWidths[c - startRightColIdx];
                                    }

                                    final (sRow, eRow) = widget.table.verticalMergeSpan(r, sCol);
                                    final isVMerged = eRow > sRow;
                                    final isHMerged = eCol > sCol;
                                    final isMerged = isVMerged || isHMerged;
                                    final isBottomMerged = r < eRow;
                                    final targetRow = (isVMerged && widget.table.centerMergedCells)
                                        ? (sRow + (eRow - sRow) ~/ 2)
                                        : sRow;
                                    final showContent = (r == targetRow);

                                    String cellText = '';
                                    if (showContent && sCol >= startRightColIdx) {
                                      if (widget.table.hasAutoAmount && sCol == widget.table.amountColumnIndex) {
                                        cellText = numFmt.format(widget.table.computedAmountForRow(r));
                                      } else if (sRow < rows.length && sCol < rows[sRow].length) {
                                        final raw = rows[sRow][sCol];
                                        cellText = (raw == '<<' || raw == '^^') ? '' : raw;
                                      }
                                    }

                                    final isNumeric = sCol == widget.table.amountColumnIndex ||
                                        sCol == widget.table.rateColumnIndex ||
                                        sCol == widget.table.quantityColumnIndex;

                                    cells.add(
                                      SizedBox(
                                        width: combinedWidth,
                                        child: InkWell(
                                          onTap: () => _showQuickEditBottomSheet(
                                            context: context,
                                            rowIndex: sRow,
                                            colIndex: sCol,
                                          ),
                                          borderRadius: BorderRadius.circular(4),
                                          child: Container(
                                            decoration: BoxDecoration(
                                              border: Border(
                                                bottom: isBottomMerged
                                                    ? BorderSide.none
                                                    : BorderSide(color: AppTheme.border.withValues(alpha: 0.5), width: 0.5),
                                                right: BorderSide(color: AppTheme.border.withValues(alpha: 0.25), width: 0.5),
                                              ),
                                            ),
                                            padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 2),
                                            alignment: (isMerged && widget.table.centerMergedCells)
                                                ? Alignment.center
                                                : (isNumeric ? Alignment.centerRight : Alignment.centerLeft),
                                            child: Text(
                                              cellText,
                                              style: TextStyle(
                                                fontSize: 11.5,
                                                color: AppTheme.text,
                                                fontFeatures: isNumeric ? const [FontFeature.tabularFigures()] : null,
                                              ),
                                              textAlign: (isMerged && widget.table.centerMergedCells)
                                                  ? TextAlign.center
                                                  : (isNumeric ? TextAlign.right : TextAlign.left),
                                              maxLines: 1,
                                              overflow: TextOverflow.ellipsis,
                                            ),
                                          ),
                                        ),
                                      ),
                                    );

                                    c += span;
                                  }
                                  return cells;
                                })(),
                              Container(
                                width: actionsColWidth,
                                decoration: BoxDecoration(
                                  border: Border(
                                    bottom: BorderSide(color: AppTheme.border.withValues(alpha: 0.5), width: 0.5),
                                  ),
                                ),
                                child: Row(
                                  mainAxisAlignment: MainAxisAlignment.center,
                                  mainAxisSize: MainAxisSize.min,
                                  children: [
                                    SizedBox(
                                      width: 32,
                                      height: 32,
                                      child: IconButton(
                                        icon: const Icon(Icons.edit_outlined, size: 15),
                                        padding: EdgeInsets.zero,
                                        visualDensity: VisualDensity.compact,
                                        tooltip: 'Edit Row',
                                        onPressed: () => _editRow(r),
                                      ),
                                    ),
                                    const SizedBox(width: 4),
                                    SizedBox(
                                      width: 32,
                                      height: 32,
                                      child: PopupMenuButton<String>(
                                        icon: const Icon(Icons.more_vert, size: 16),
                                        padding: EdgeInsets.zero,
                                        constraints: const BoxConstraints(minWidth: 26, minHeight: 26),
                                        itemBuilder: (ctx) => [
                                          if (widget.table.isHeaderRow(r))
                                            const PopupMenuItem(
                                              value: 'split',
                                              child: Row(
                                                children: [
                                                  Icon(Icons.splitscreen, size: 15),
                                                  SizedBox(width: 8),
                                                  Text('Convert to Data Row', style: TextStyle(fontSize: 12)),
                                                ],
                                              ),
                                            )
                                          else
                                            const PopupMenuItem(
                                              value: 'make_header',
                                              child: Row(
                                                children: [
                                                  Icon(Icons.title, size: 15),
                                                  SizedBox(width: 8),
                                                  Text('Convert to Write-up', style: TextStyle(fontSize: 12)),
                                                ],
                                              ),
                                            ),
                                          const PopupMenuItem(
                                            value: 'duplicate',
                                            child: Row(
                                              children: [
                                                Icon(Icons.copy_outlined, size: 15),
                                                SizedBox(width: 8),
                                                Text('Duplicate Row', style: TextStyle(fontSize: 12)),
                                              ],
                                            ),
                                          ),
                                          const PopupMenuItem(
                                            value: 'delete',
                                            child: Row(
                                              children: [
                                                Icon(Icons.delete_outline, size: 15, color: Colors.red),
                                                SizedBox(width: 8),
                                                Text('Delete Row', style: TextStyle(fontSize: 12, color: Colors.red)),
                                              ],
                                            ),
                                          ),
                                        ],
                                        onSelected: (action) {
                                          if (action == 'split') {
                                            _splitHeaderRow(r);
                                          } else if (action == 'make_header') {
                                            _convertToHeaderRow(r);
                                          } else if (action == 'duplicate') {
                                            _duplicateRow(r);
                                          } else if (action == 'delete') {
                                            _deleteRow(r);
                                          }
                                        },
                                      ),
                                    ),
                                  ],
                                ),
                              ),
                            ],
                          ),
                        ),
                      ],
                    ],
                  ),
                ),
              ),
            ),
          ),
        ],
      ),
    );
  }
}

class _SmartTableRowCard extends StatefulWidget {
  final CustomTable table;
  final int rowIndex;
  final String currencySymbol;
  final VoidCallback onTap;
  final Function(int colIdx) onQuickEdit;
  final VoidCallback onDuplicate;
  final VoidCallback onDelete;
  final VoidCallback? onSplit;
  final VoidCallback? onConvertToHeader;

  const _SmartTableRowCard({
    required this.table,
    required this.rowIndex,
    required this.currencySymbol,
    required this.onTap,
    required this.onQuickEdit,
    required this.onDuplicate,
    required this.onDelete,
    this.onSplit,
    this.onConvertToHeader,
  });

  @override
  State<_SmartTableRowCard> createState() => _SmartTableRowCardState();
}

class _SmartTableRowCardState extends State<_SmartTableRowCard> {
  bool _isExpanded = false;

  @override
  Widget build(BuildContext context) {
    final table = widget.table;
    final rIdx = widget.rowIndex;
    final isHeader = table.isHeaderRow(rIdx);
    final row = table.rows[rIdx];
    final numFmt = NumberFormat.currency(symbol: widget.currencySymbol, decimalDigits: 2);

    if (isHeader) {
      final headerText = row.isNotEmpty ? row[0] : '';
      return Container(
        decoration: BoxDecoration(
          color: AppTheme.subtle,
          borderRadius: BorderRadius.circular(8),
          border: Border.all(color: AppTheme.border),
        ),
        padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 10),
        child: Row(
          children: [
            Container(
              padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 2),
              decoration: BoxDecoration(
                color: AppTheme.accent.withValues(alpha: 0.12),
                borderRadius: BorderRadius.circular(4),
              ),
              child: Row(
                mainAxisSize: MainAxisSize.min,
                children: [
                  Icon(Icons.title, size: 12, color: AppTheme.accent),
                  const SizedBox(width: 4),
                  Text(
                    'WRITE-UP',
                    style: TextStyle(
                      fontSize: 10,
                      fontWeight: FontWeight.w700,
                      color: AppTheme.accent,
                      letterSpacing: 0.5,
                    ),
                  ),
                ],
              ),
            ),
            const SizedBox(width: 10),
            Expanded(
              child: InkWell(
                onTap: widget.onTap,
                child: Text(
                  headerText.isNotEmpty ? headerText : '(Empty write-up / header line)',
                  style: TextStyle(
                    fontSize: 13,
                    fontWeight: FontWeight.w700,
                    color: headerText.isNotEmpty ? AppTheme.text : AppTheme.muted,
                  ),
                  maxLines: 2,
                  overflow: TextOverflow.ellipsis,
                ),
              ),
            ),
            IconButton(
              icon: const Icon(Icons.edit_outlined, size: 16),
              tooltip: 'Edit write-up',
              padding: EdgeInsets.zero,
              constraints: const BoxConstraints(minWidth: 28, minHeight: 28),
              onPressed: widget.onTap,
            ),
            PopupMenuButton<String>(
              icon: const Icon(Icons.more_vert, size: 16),
              padding: EdgeInsets.zero,
              constraints: const BoxConstraints(minWidth: 28, minHeight: 28),
              itemBuilder: (ctx) => [
                const PopupMenuItem(value: 'edit', child: Row(children: [Icon(Icons.edit_outlined, size: 15), SizedBox(width: 8), Text('Edit Write-up', style: TextStyle(fontSize: 12))])),
                const PopupMenuItem(value: 'split', child: Row(children: [Icon(Icons.splitscreen, size: 15), SizedBox(width: 8), Text('Convert to Data Row', style: TextStyle(fontSize: 12))])),
                const PopupMenuItem(value: 'duplicate', child: Row(children: [Icon(Icons.copy_outlined, size: 15), SizedBox(width: 8), Text('Duplicate', style: TextStyle(fontSize: 12))])),
                const PopupMenuItem(value: 'delete', child: Row(children: [Icon(Icons.delete_outline, size: 15, color: Colors.red), SizedBox(width: 8), Text('Delete', style: TextStyle(fontSize: 12, color: Colors.red))])),
              ],
              onSelected: (action) {
                if (action == 'edit') widget.onTap();
                if (action == 'split') widget.onSplit?.call();
                if (action == 'duplicate') widget.onDuplicate();
                if (action == 'delete') widget.onDelete();
              },
            ),
          ],
        ),
      );
    }

    final computedAmt = table.computedAmountForRow(rIdx);
    final headers = table.headers;
    final qtyIdx = table.quantityColumnIndex;
    final rateIdx = table.rateColumnIndex;
    final amtIdx = table.amountColumnIndex;

    int primaryColIdx = -1;
    String primaryTitle = '';

    // 1. Search for descriptive column
    for (int i = 0; i < headers.length; i++) {
      if (i == qtyIdx || i == rateIdx || i == amtIdx) continue;
      final h = headers[i].toLowerCase();
      if (h.contains('desc') ||
          h.contains('item') ||
          h.contains('name') ||
          h.contains('particular') ||
          h.contains('scope') ||
          h.contains('title') ||
          h.contains('work')) {
        if (i < row.length && row[i].trim().isNotEmpty) {
          final (startR, _) = table.verticalMergeSpan(rIdx, i);
          final (startC, _) = table.horizontalMergeSpan(startR, i);
          final raw = (startR < table.rows.length && startC < table.rows[startR].length)
              ? table.rows[startR][startC].trim()
              : '';
          if (raw.isNotEmpty && raw != '<<' && raw != '^^') {
            primaryColIdx = i;
            primaryTitle = (startR < rIdx) ? '$raw (cont.)' : raw;
            break;
          }
        }
      }
    }

    // 2. Fallback: first non-numeric/non-empty cell, skipping serial column if multi-column
    if (primaryTitle.isEmpty) {
      for (int i = 0; i < row.length && i < headers.length; i++) {
        if (i != amtIdx && i != qtyIdx && i != rateIdx && row[i].trim().isNotEmpty) {
          final isSerialHeader = i == 0 &&
              (headers[0].trim() == '#' ||
                  headers[0].toLowerCase().contains('s.n') ||
                  headers[0].toLowerCase().contains('sl'));
          if (isSerialHeader && row.length > 1 && row[1].trim().isNotEmpty) {
            continue;
          }
          final (startR, _) = table.verticalMergeSpan(rIdx, i);
          final (startC, _) = table.horizontalMergeSpan(startR, i);
          final raw = (startR < table.rows.length && startC < table.rows[startR].length)
              ? table.rows[startR][startC].trim()
              : '';
          if (raw.isNotEmpty && raw != '<<' && raw != '^^') {
            primaryColIdx = i;
            primaryTitle = (startR < rIdx) ? '$raw (cont.)' : raw;
            break;
          }
        }
      }
    }

    if (primaryTitle.isEmpty) {
      primaryTitle = 'Row #${rIdx + 1}';
      primaryColIdx = headers.isNotEmpty ? 0 : -1;
    }

    final secondaryColIndices = <int>[];
    for (int i = 0; i < headers.length; i++) {
      if (i != primaryColIdx && i != qtyIdx && i != rateIdx && i != amtIdx) {
        secondaryColIndices.add(i);
      }
    }

    return Container(
      decoration: BoxDecoration(
        color: AppTheme.subtle,
        borderRadius: BorderRadius.circular(8),
        border: Border.all(color: AppTheme.border),
      ),
      padding: const EdgeInsets.all(10),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Row(
            crossAxisAlignment: CrossAxisAlignment.center,
            children: [
              Container(
                padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 2),
                decoration: BoxDecoration(
                  color: AppTheme.accent.withValues(alpha: 0.08),
                  borderRadius: BorderRadius.circular(4),
                ),
                child: Text(
                  '#${rIdx + 1}',
                  style: TextStyle(
                    fontSize: 11,
                    fontWeight: FontWeight.w700,
                    color: AppTheme.accent,
                  ),
                ),
              ),
              const SizedBox(width: 8),
              Expanded(
                child: InkWell(
                  onTap: () => widget.onQuickEdit(primaryColIdx >= 0 ? primaryColIdx : 0),
                  child: Text(
                    primaryTitle,
                    style: TextStyle(
                      fontSize: 13.5,
                      fontWeight: FontWeight.w600,
                      color: AppTheme.text,
                    ),
                    maxLines: 2,
                    overflow: TextOverflow.ellipsis,
                  ),
                ),
              ),
              const SizedBox(width: 8),
              Text(
                numFmt.format(computedAmt),
                style: TextStyle(
                  fontSize: 14,
                  fontWeight: FontWeight.w800,
                  color: AppTheme.text,
                  fontFeatures: const [FontFeature.tabularFigures()],
                ),
              ),
              const SizedBox(width: 4),
              PopupMenuButton<String>(
                icon: const Icon(Icons.more_vert, size: 16),
                padding: EdgeInsets.zero,
                constraints: const BoxConstraints(minWidth: 28, minHeight: 28),
                itemBuilder: (ctx) => [
                  const PopupMenuItem(value: 'edit', child: Row(children: [Icon(Icons.edit_outlined, size: 15), SizedBox(width: 8), Text('Edit Full Row', style: TextStyle(fontSize: 12))])),
                  const PopupMenuItem(value: 'make_header', child: Row(children: [Icon(Icons.title, size: 15), SizedBox(width: 8), Text('Convert to Write-up', style: TextStyle(fontSize: 12))])),
                  const PopupMenuItem(value: 'duplicate', child: Row(children: [Icon(Icons.copy_outlined, size: 15), SizedBox(width: 8), Text('Duplicate', style: TextStyle(fontSize: 12))])),
                  const PopupMenuItem(value: 'delete', child: Row(children: [Icon(Icons.delete_outline, size: 15, color: Colors.red), SizedBox(width: 8), Text('Delete', style: TextStyle(fontSize: 12, color: Colors.red))])),
                ],
                onSelected: (action) {
                  if (action == 'edit') widget.onTap();
                  if (action == 'make_header') widget.onConvertToHeader?.call();
                  if (action == 'duplicate') widget.onDuplicate();
                  if (action == 'delete') widget.onDelete();
                },
              ),
            ],
          ),

          const SizedBox(height: 8),
          Wrap(
            spacing: 6,
            runSpacing: 6,
            crossAxisAlignment: WrapCrossAlignment.center,
            children: [
              if (qtyIdx != null && qtyIdx < headers.length) ...[
                _buildDriverPill(
                  icon: Icons.numbers,
                  label: headers[qtyIdx].replaceAll('\n', ' ').replaceAll('/n', ' ').trim(),
                  value: qtyIdx < row.length && row[qtyIdx].isNotEmpty ? row[qtyIdx] : '0',
                  onTap: () => widget.onQuickEdit(qtyIdx),
                ),
              ],
              if (rateIdx != null && rateIdx < headers.length) ...[
                _buildDriverPill(
                  icon: Icons.sell_outlined,
                  label: headers[rateIdx].replaceAll('\n', ' ').replaceAll('/n', ' ').trim(),
                  value: rateIdx < row.length && row[rateIdx].isNotEmpty
                      ? '${widget.currencySymbol}${row[rateIdx]}'
                      : '—',
                  onTap: () => widget.onQuickEdit(rateIdx),
                ),
              ],
              for (final c in secondaryColIndices) ...[
                if (headers[c].contains('%') || headers[c].toLowerCase().contains('tax') || headers[c].toLowerCase().contains('discount'))
                  _buildDriverPill(
                    icon: Icons.percent,
                    label: headers[c].replaceAll('\n', ' ').replaceAll('/n', ' ').trim(),
                    value: c < row.length && row[c].isNotEmpty ? row[c] : '—',
                    onTap: () => widget.onQuickEdit(c),
                  ),
              ],
              InkWell(
                onTap: widget.onTap,
                borderRadius: BorderRadius.circular(6),
                child: Container(
                  padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 4),
                  decoration: BoxDecoration(
                    color: AppTheme.surface,
                    borderRadius: BorderRadius.circular(6),
                    border: Border.all(color: AppTheme.border),
                  ),
                  child: Row(
                    mainAxisSize: MainAxisSize.min,
                    children: [
                      Icon(Icons.edit_note, size: 13, color: AppTheme.accent),
                      const SizedBox(width: 4),
                      Text('All fields', style: TextStyle(fontSize: 11, fontWeight: FontWeight.w600, color: AppTheme.accent)),
                    ],
                  ),
                ),
              ),
            ],
          ),

          if (secondaryColIndices.isNotEmpty) ...[
            const SizedBox(height: 6),
            InkWell(
              onTap: () => setState(() => _isExpanded = !_isExpanded),
              borderRadius: BorderRadius.circular(4),
              child: Padding(
                padding: const EdgeInsets.symmetric(vertical: 2),
                child: Row(
                  children: [
                    Icon(
                      _isExpanded ? Icons.keyboard_arrow_up : Icons.keyboard_arrow_down,
                      size: 14,
                      color: AppTheme.muted,
                    ),
                    const SizedBox(width: 4),
                    Expanded(
                      child: Text(
                        _isExpanded
                            ? 'Hide details'
                            : '${secondaryColIndices.length} more field${secondaryColIndices.length > 1 ? 's' : ''} (${secondaryColIndices.map((i) => headers[i].replaceAll('\n', ' ').replaceAll('/n', ' ').trim()).join(', ')})',
                        style: TextStyle(
                          fontSize: 11,
                          color: AppTheme.muted,
                          fontWeight: FontWeight.w500,
                        ),
                        maxLines: 1,
                        overflow: TextOverflow.ellipsis,
                      ),
                    ),
                  ],
                ),
              ),
            ),
            if (_isExpanded) ...[
              const SizedBox(height: 6),
              Container(
                decoration: BoxDecoration(
                  color: AppTheme.surface,
                  borderRadius: BorderRadius.circular(6),
                  border: Border.all(color: AppTheme.border.withValues(alpha: 0.6)),
                ),
                padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 8),
                child: Column(
                  children: [
                    for (int s = 0; s < secondaryColIndices.length; s++) ...[
                      if (s > 0) const Divider(height: 8, thickness: 0.5),
                      _buildSecondaryFieldRow(
                        colIdx: secondaryColIndices[s],
                        header: headers[secondaryColIndices[s]],
                        value: secondaryColIndices[s] < row.length
                            ? (row[secondaryColIndices[s]] == '<<' || row[secondaryColIndices[s]] == '^^'
                                ? '—'
                                : row[secondaryColIndices[s]])
                            : '',
                      ),
                    ],
                  ],
                ),
              ),
            ],
          ],
        ],
      ),
    );
  }

  Widget _buildDriverPill({
    required IconData icon,
    required String label,
    required String value,
    required VoidCallback onTap,
  }) {
    return InkWell(
      onTap: onTap,
      borderRadius: BorderRadius.circular(6),
      child: Container(
        padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 4),
        decoration: BoxDecoration(
          color: AppTheme.surface,
          borderRadius: BorderRadius.circular(6),
          border: Border.all(color: AppTheme.border),
        ),
        child: Row(
          mainAxisSize: MainAxisSize.min,
          children: [
            Icon(icon, size: 12, color: AppTheme.muted),
            const SizedBox(width: 4),
            Text(
              '$label: ',
              style: TextStyle(fontSize: 11, color: AppTheme.muted, fontWeight: FontWeight.w500),
            ),
            Text(
              (value == '<<' || value == '^^') ? '—' : value,
              style: TextStyle(fontSize: 11.5, fontWeight: FontWeight.w700, color: AppTheme.text),
            ),
            const SizedBox(width: 3),
            Icon(Icons.edit, size: 9, color: AppTheme.muted.withValues(alpha: 0.5)),
          ],
        ),
      ),
    );
  }

  Widget _buildSecondaryFieldRow({
    required int colIdx,
    required String header,
    required String value,
  }) {
    final cleanHeader = header.replaceAll('\n', ' ').replaceAll('/n', ' ').trim();
    return InkWell(
      onTap: () => widget.onQuickEdit(colIdx),
      borderRadius: BorderRadius.circular(4),
      child: Padding(
        padding: const EdgeInsets.symmetric(vertical: 2),
        child: Row(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            SizedBox(
              width: 90,
              child: Text(
                cleanHeader,
                style: TextStyle(fontSize: 11, fontWeight: FontWeight.w600, color: AppTheme.muted),
                overflow: TextOverflow.ellipsis,
              ),
            ),
            const SizedBox(width: 8),
            Expanded(
              child: Text(
                value.isNotEmpty ? value : '—',
                style: TextStyle(
                  fontSize: 11.5,
                  color: value.isNotEmpty ? AppTheme.text : AppTheme.muted.withValues(alpha: 0.6),
                ),
              ),
            ),
            Icon(Icons.edit, size: 11, color: AppTheme.muted.withValues(alpha: 0.4)),
          ],
        ),
      ),
    );
  }
}


