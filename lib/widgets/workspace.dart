import 'package:flutter/material.dart';

import '../theme/app_theme.dart';
import '../theme/tokens.dart';

/// Shared building blocks for workspace screens.
///
/// Rules these widgets encode (so screens don't re-decide them):
///  * One page title per screen, sentence-case description underneath.
///  * Exactly one filled (accent) button per page header: the page's primary
///    action. Secondary actions are outlined or text buttons.
///  * Framed regions are 1px-bordered panels with [AppRadius.panel] corners
///    and no shadows.
///  * Status is communicated with [ToneBadge] using semantic [AppTone]s --
///    never with the brand accent, which is reserved for actions/selection.

// ─────────────────────────────────────────────────────────────────────────
//  Page header
// ─────────────────────────────────────────────────────────────────────────

class PageHeader extends StatelessWidget {
  final String title;
  final String? description;
  final VoidCallback? onBack;

  /// Right-aligned on wide layouts, wrapped beneath the title on narrow ones.
  final List<Widget> actions;

  const PageHeader({
    super.key,
    required this.title,
    this.description,
    this.onBack,
    this.actions = const [],
  });

  @override
  Widget build(BuildContext context) {
    final titleText = Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      mainAxisSize: MainAxisSize.min,
      children: [
        Semantics(
          header: true,
          child: Text(title, style: AppTextStyles.pageTitle(AppTheme.text)),
        ),
        if (description != null) ...[
          const SizedBox(height: AppSpace.xs),
          Text(
            description!,
            style: TextStyle(fontSize: 13, height: 1.45, color: AppTheme.muted),
          ),
        ],
      ],
    );

    final titleBlock = onBack == null
        ? titleText
        : Row(
            crossAxisAlignment: CrossAxisAlignment.center,
            mainAxisSize: MainAxisSize.min,
            children: [
              IconButton(
                icon: const Icon(Icons.arrow_back_rounded, size: 20),
                tooltip: 'Back',
                padding: EdgeInsets.zero,
                constraints: const BoxConstraints(minWidth: 36, minHeight: 36),
                onPressed: onBack,
              ),
              const SizedBox(width: AppSpace.sm),
              Flexible(child: titleText),
            ],
          );

    if (actions.isEmpty) return titleBlock;

    return LayoutBuilder(builder: (context, c) {
      final stacked = c.maxWidth < 560;
      final actionRow = Wrap(
        spacing: AppSpace.sm,
        runSpacing: AppSpace.sm,
        crossAxisAlignment: WrapCrossAlignment.center,
        children: actions,
      );
      if (stacked) {
        return Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [titleBlock, const SizedBox(height: AppSpace.md), actionRow],
        );
      }
      return Row(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Expanded(child: titleBlock),
          const SizedBox(width: AppSpace.lg),
          actionRow,
        ],
      );
    });
  }
}

// ─────────────────────────────────────────────────────────────────────────
//  Panel
// ─────────────────────────────────────────────────────────────────────────

/// Bordered, shadow-free framed region (tables, toolbars, metric strips).
class WorkspacePanel extends StatelessWidget {
  final Widget child;
  final EdgeInsetsGeometry padding;
  final Color? color;

  const WorkspacePanel({
    super.key,
    required this.child,
    this.padding = EdgeInsets.zero,
    this.color,
  });

  @override
  Widget build(BuildContext context) {
    return DecoratedBox(
      decoration: BoxDecoration(
        color: color ?? AppTheme.surface,
        borderRadius: BorderRadius.circular(AppRadius.panel),
        border: Border.all(color: AppTheme.border),
      ),
      child: ClipRRect(
        borderRadius: BorderRadius.circular(AppRadius.panel - 1),
        child: Padding(padding: padding, child: child),
      ),
    );
  }
}

// ─────────────────────────────────────────────────────────────────────────
//  Metric strip
// ─────────────────────────────────────────────────────────────────────────

class MetricItem {
  final String label;
  final String value;

  /// Optional unit rendered smaller next to the value (e.g. "h").
  final String? unit;
  final AppTone? tone;
  final String? caption;
  final String? semanticsLabel;

  const MetricItem({
    required this.label,
    required this.value,
    this.unit,
    this.tone,
    this.caption,
    this.semanticsLabel,
  });
}

/// A single framed row of summary figures separated by 1px rules.
/// Reflows to a two-column grid when there isn't room for one row.
class MetricStrip extends StatelessWidget {
  final List<MetricItem> items;

  /// Minimum comfortable width of one metric cell before the strip reflows.
  final double minCellWidth;

  const MetricStrip({super.key, required this.items, this.minCellWidth = 150});

  @override
  Widget build(BuildContext context) {
    return WorkspacePanel(
      child: LayoutBuilder(builder: (context, c) {
        final perRow = (c.maxWidth / minCellWidth).floor().clamp(1, items.length);
        final columns = perRow >= items.length ? items.length : (perRow >= 2 ? 2 : 1);
        final rows = <List<MetricItem>>[];
        for (var i = 0; i < items.length; i += columns) {
          rows.add(items.sublist(i, (i + columns).clamp(0, items.length)));
        }
        return Column(
          children: [
            for (var r = 0; r < rows.length; r++) ...[
              if (r > 0) Divider(height: 1, color: AppTheme.border),
              IntrinsicHeight(
                child: Row(
                  crossAxisAlignment: CrossAxisAlignment.stretch,
                  children: [
                    for (var i = 0; i < columns; i++) ...[
                      if (i > 0) VerticalDivider(width: 1, color: AppTheme.border),
                      Expanded(
                        child: i < rows[r].length ? _MetricCell(item: rows[r][i]) : const SizedBox(),
                      ),
                    ],
                  ],
                ),
              ),
            ],
          ],
        );
      }),
    );
  }
}

class _MetricCell extends StatelessWidget {
  final MetricItem item;
  const _MetricCell({required this.item});

  @override
  Widget build(BuildContext context) {
    final valueColor = item.tone == null ? AppTheme.text : AppTheme.toneColor(item.tone!);
    return Semantics(
      container: true,
      label: item.semanticsLabel ?? '${item.label}: ${item.value}${item.unit ?? ''}',
      excludeSemantics: true,
      child: Padding(
        padding: const EdgeInsets.symmetric(horizontal: AppSpace.lg, vertical: AppSpace.md),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          mainAxisSize: MainAxisSize.min,
          children: [
            Text(
              item.label,
              maxLines: 1,
              overflow: TextOverflow.ellipsis,
              style: AppTextStyles.columnLabel(AppTheme.muted),
            ),
            const SizedBox(height: AppSpace.xs),
            FittedBox(
              fit: BoxFit.scaleDown,
              alignment: Alignment.centerLeft,
              child: Text.rich(
                TextSpan(children: [
                  TextSpan(text: item.value, style: AppTextStyles.metricValue(valueColor)),
                  if (item.unit != null)
                    TextSpan(
                      text: ' ${item.unit}',
                      style: TextStyle(fontSize: 13, fontWeight: FontWeight.w500, color: AppTheme.muted),
                    ),
                ]),
                maxLines: 1,
              ),
            ),
            if (item.caption != null) ...[
              const SizedBox(height: 2),
              Text(
                item.caption!,
                maxLines: 1,
                overflow: TextOverflow.ellipsis,
                style: TextStyle(fontSize: 11.5, color: AppTheme.muted),
              ),
            ],
          ],
        ),
      ),
    );
  }
}

// ─────────────────────────────────────────────────────────────────────────
//  Badges
// ─────────────────────────────────────────────────────────────────────────

/// Restrained status badge: tinted background, semantic text colour,
/// leading dot (or icon) so state isn't conveyed by colour alone.
class ToneBadge extends StatelessWidget {
  final String label;
  final AppTone tone;
  final IconData? icon;

  const ToneBadge({super.key, required this.label, required this.tone, this.icon});

  @override
  Widget build(BuildContext context) {
    final fg = AppTheme.toneColor(tone);
    return Container(
      height: 22,
      padding: const EdgeInsets.symmetric(horizontal: AppSpace.sm),
      decoration: BoxDecoration(
        color: AppTheme.toneSoft(tone),
        borderRadius: BorderRadius.circular(AppRadius.badge),
      ),
      child: Row(
        mainAxisSize: MainAxisSize.min,
        children: [
          if (icon != null)
            Icon(icon, size: AppIconSize.xs, color: fg)
          else
            Container(width: 6, height: 6, decoration: BoxDecoration(color: fg, shape: BoxShape.circle)),
          const SizedBox(width: 6),
          Text(
            label,
            maxLines: 1,
            style: TextStyle(fontSize: 12, fontWeight: FontWeight.w600, color: fg, height: 1),
          ),
        ],
      ),
    );
  }
}

// ─────────────────────────────────────────────────────────────────────────
//  Segmented filter
// ─────────────────────────────────────────────────────────────────────────

class FilterOption<T> {
  final T value;
  final String label;
  final int? count;
  const FilterOption({required this.value, required this.label, this.count});
}

/// Compact single-select filter group. Options wrap instead of clipping and
/// each one is a keyboard-focusable button with a visible focus ring.
class SegmentedFilter<T> extends StatelessWidget {
  final List<FilterOption<T>> options;
  final T selected;
  final ValueChanged<T> onChanged;
  final String semanticLabel;

  const SegmentedFilter({
    super.key,
    required this.options,
    required this.selected,
    required this.onChanged,
    required this.semanticLabel,
  });

  @override
  Widget build(BuildContext context) {
    return Semantics(
      container: true,
      label: semanticLabel,
      child: Wrap(
        spacing: AppSpace.xs,
        runSpacing: AppSpace.xs,
        children: [
          for (final o in options)
            _FilterPill(
              label: o.label,
              count: o.count,
              selected: o.value == selected,
              onTap: () => onChanged(o.value),
            ),
        ],
      ),
    );
  }
}

class _FilterPill extends StatefulWidget {
  final String label;
  final int? count;
  final bool selected;
  final VoidCallback onTap;
  const _FilterPill({required this.label, required this.count, required this.selected, required this.onTap});

  @override
  State<_FilterPill> createState() => _FilterPillState();
}

class _FilterPillState extends State<_FilterPill> {
  bool _focused = false;
  bool _hovered = false;

  @override
  Widget build(BuildContext context) {
    final accent = AppTheme.accent;
    final selected = widget.selected;
    final fg = selected ? accent : AppTheme.muted;
    final bg = selected
        ? accent.withValues(alpha: themeNotifier.isDark ? 0.16 : 0.08)
        : (_hovered ? AppTheme.hover : Colors.transparent);
    final borderColor = _focused ? accent : (selected ? accent.withValues(alpha: 0.35) : Colors.transparent);

    return Semantics(
      button: true,
      selected: selected,
      label: widget.count == null ? widget.label : '${widget.label}, ${widget.count}',
      excludeSemantics: true,
      child: InkWell(
        onTap: widget.onTap,
        onFocusChange: (f) => setState(() => _focused = f),
        onHover: (h) => setState(() => _hovered = h),
        borderRadius: BorderRadius.circular(AppRadius.control),
        focusColor: Colors.transparent,
        hoverColor: Colors.transparent,
        child: Container(
          height: AppControl.sm,
          padding: const EdgeInsets.symmetric(horizontal: 10),
          decoration: BoxDecoration(
            color: bg,
            borderRadius: BorderRadius.circular(AppRadius.control),
            border: Border.all(color: borderColor, width: _focused ? 2 : 1),
          ),
          child: Row(
            mainAxisSize: MainAxisSize.min,
            children: [
              Text(
                widget.label,
                style: TextStyle(
                  fontSize: 12.5,
                  fontWeight: selected ? FontWeight.w600 : FontWeight.w500,
                  color: selected ? accent : AppTheme.text,
                ),
              ),
              if (widget.count != null) ...[
                const SizedBox(width: 6),
                Text(
                  '${widget.count}',
                  style: AppTextStyles.tabular(fg, fontSize: 12, fontWeight: FontWeight.w500),
                ),
              ],
            ],
          ),
        ),
      ),
    );
  }
}

// ─────────────────────────────────────────────────────────────────────────
//  State messages (empty / filtered-empty / error)
// ─────────────────────────────────────────────────────────────────────────

/// Compact, left-weighted message block meant to sit *inside* the panel
/// that would otherwise hold data -- so empty states stay connected to the
/// structure they replace instead of floating in a blank page.
class StateMessage extends StatelessWidget {
  final IconData icon;
  final String title;
  final String message;
  final List<Widget> actions;
  final AppTone tone;

  const StateMessage({
    super.key,
    required this.icon,
    required this.title,
    required this.message,
    this.actions = const [],
    this.tone = AppTone.neutral,
  });

  @override
  Widget build(BuildContext context) {
    final iconColor = tone == AppTone.neutral ? AppTheme.muted : AppTheme.toneColor(tone);
    return Padding(
      padding: const EdgeInsets.symmetric(horizontal: AppSpace.xxl, vertical: AppSpace.xxxl),
      child: Center(
        child: ConstrainedBox(
          constraints: const BoxConstraints(maxWidth: 440),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            children: [
              Container(
                width: 40,
                height: 40,
                decoration: BoxDecoration(
                  color: AppTheme.toneSoft(tone),
                  borderRadius: BorderRadius.circular(AppRadius.panel),
                  border: Border.all(color: AppTheme.border),
                ),
                child: Icon(icon, size: AppIconSize.xl, color: iconColor),
              ),
              const SizedBox(height: AppSpace.md),
              Text(
                title,
                textAlign: TextAlign.center,
                style: TextStyle(fontSize: 14.5, fontWeight: FontWeight.w600, color: AppTheme.text),
              ),
              const SizedBox(height: AppSpace.xs),
              Text(
                message,
                textAlign: TextAlign.center,
                style: TextStyle(fontSize: 13, height: 1.5, color: AppTheme.muted),
              ),
              if (actions.isNotEmpty) ...[
                const SizedBox(height: AppSpace.lg),
                Wrap(
                  spacing: AppSpace.sm,
                  runSpacing: AppSpace.sm,
                  alignment: WrapAlignment.center,
                  children: actions,
                ),
              ],
            ],
          ),
        ),
      ),
    );
  }
}

// ─────────────────────────────────────────────────────────────────────────
//  Loading skeleton
// ─────────────────────────────────────────────────────────────────────────

/// Static placeholder rows (no shimmer animation -- cheap to paint and
/// doesn't distract). Shown only on first load; refreshes keep data visible
/// under a thin progress bar instead.
class SkeletonRows extends StatelessWidget {
  final int count;
  final double rowHeight;
  const SkeletonRows({super.key, this.count = 5, this.rowHeight = 56});

  @override
  Widget build(BuildContext context) {
    final bar = AppTheme.subtle;
    return Semantics(
      label: 'Loading',
      child: Column(
        children: [
          for (var i = 0; i < count; i++) ...[
            if (i > 0) Divider(height: 1, color: AppTheme.border),
            SizedBox(
              height: rowHeight,
              child: Padding(
                padding: const EdgeInsets.symmetric(horizontal: AppSpace.lg),
                child: Row(children: [
                  _bar(bar, 160 - (i % 3) * 24.0),
                  const Spacer(),
                  _bar(bar, 48),
                  const SizedBox(width: AppSpace.xxl),
                  _bar(bar, 64),
                ]),
              ),
            ),
          ],
        ],
      ),
    );
  }

  Widget _bar(Color c, double w) => Container(
        width: w,
        height: 10,
        decoration: BoxDecoration(color: c, borderRadius: BorderRadius.circular(AppRadius.badge)),
      );
}
