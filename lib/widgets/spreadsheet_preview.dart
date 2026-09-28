import 'dart:math' as math;

import 'package:flutter/gestures.dart';
import 'package:flutter/material.dart';

import '../models/models.dart';
import '../services/table_layout/spreadsheet_preview_layout.dart';
import '../theme/app_theme.dart';

/// Scrolls the entire imported sheet with frozen column headers and row numbers.
/// Only cells intersecting the viewport are built, including offscreen anchors
/// whose merged regions continue into the visible rows.
class SpreadsheetPreview extends StatefulWidget {
  final CustomTable table;
  final SpreadsheetPreviewLayout? layout;
  final int firstDataRow;
  const SpreadsheetPreview({
    super.key,
    required this.table,
    this.layout,
    this.firstDataRow = 2,
  });

  @override
  State<SpreadsheetPreview> createState() => _SpreadsheetPreviewState();
}

class _SpreadsheetPreviewState extends State<SpreadsheetPreview> {
  static const _rowHeight = 44.0;
  static const _gutterWidth = 48.0;
  final _horizontal = ScrollController();
  final _vertical = ScrollController();
  late SpreadsheetPreviewLayout _layout;

  @override
  void initState() {
    super.initState();
    _layout = widget.layout ?? SpreadsheetPreviewLayout(widget.table);
  }

  @override
  void didUpdateWidget(SpreadsheetPreview oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (oldWidget.table != widget.table || oldWidget.layout != widget.layout) {
      _layout = widget.layout ?? SpreadsheetPreviewLayout(widget.table);
      if (_horizontal.hasClients) _horizontal.jumpTo(0);
      if (_vertical.hasClients) _vertical.jumpTo(0);
    }
  }

  @override
  void dispose() {
    _horizontal.dispose();
    _vertical.dispose();
    super.dispose();
  }

  void _inspect(
    int row,
    int column,
    String text, {
    int rowSpan = 1,
    int columnSpan = 1,
    bool header = false,
  }) {
    final start =
        '${SpreadsheetPreviewLayout.columnName(column)}${row + widget.firstDataRow}';
    final end =
        '${SpreadsheetPreviewLayout.columnName(column + columnSpan - 1)}${row + widget.firstDataRow + rowSpan - 1}';
    showDialog<void>(
      context: context,
      builder: (context) => AlertDialog(
        title: Text(
          header
              ? 'Column ${SpreadsheetPreviewLayout.columnName(column)}'
              : (start == end ? start : '$start:$end'),
        ),
        scrollable: true,
        content: SizedBox(
          width: 560,
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              if (!header) ...[
                Text(
                  widget.table.headers[column],
                  style: TextStyle(fontSize: 12, color: AppTheme.muted),
                ),
                const SizedBox(height: 12),
              ],
              SelectableText(text.isEmpty ? '(Empty cell)' : text),
              if (rowSpan > 1 || columnSpan > 1) ...[
                const SizedBox(height: 16),
                Text(
                  'Merged across $rowSpan rows × $columnSpan columns',
                  style: TextStyle(color: AppTheme.muted, fontSize: 12),
                ),
              ],
            ],
          ),
        ),
        actions: [
          TextButton(
            onPressed: () => Navigator.pop(context),
            child: const Text('Close'),
          ),
        ],
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    if (widget.table.headers.isEmpty || widget.table.rows.isEmpty) {
      return const Center(child: Text('No data rows to preview.'));
    }
    final textScaler = MediaQuery.textScalerOf(context);
    // Keep short and wrapped column labels in one shared, frozen header row.
    var headerHeight = 64.0;
    for (var c = 0; c < widget.table.headers.length; c++) {
      final header = widget.table.headers[c];
      final painter = TextPainter(
        text: TextSpan(
          text: header,
          style: const TextStyle(fontSize: 12, fontWeight: FontWeight.w700),
        ),
        textDirection: Directionality.of(context),
        textScaler: textScaler,
        maxLines: 4,
        ellipsis: '…',
      )..layout(maxWidth: _layout.columnWidth(c) - 16);
      headerHeight = math.max(headerHeight, painter.height + 36);
      painter.dispose();
    }
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        Expanded(
          child: DecoratedBox(
            decoration: BoxDecoration(
              border: Border.all(color: AppTheme.border),
            ),
            child: ScrollConfiguration(
              behavior: ScrollConfiguration.of(context).copyWith(
                scrollbars: false,
                dragDevices: PointerDeviceKind.values.toSet(),
              ),
              child: Scrollbar(
                controller: _vertical,
                thumbVisibility: true,
                trackVisibility: true,
                interactive: true,
                scrollbarOrientation: ScrollbarOrientation.right,
                notificationPredicate: (notification) =>
                    notification.metrics.axis == Axis.vertical,
                child: Scrollbar(
                  controller: _horizontal,
                  thumbVisibility: true,
                  trackVisibility: true,
                  interactive: true,
                  scrollbarOrientation: ScrollbarOrientation.bottom,
                  notificationPredicate: (notification) =>
                      notification.metrics.axis == Axis.horizontal,
                  child: Padding(
                    padding: const EdgeInsets.only(right: 12, bottom: 12),
                    child: LayoutBuilder(
                      builder: (context, bounds) {
                        final width = math.max(
                          bounds.maxWidth,
                          _gutterWidth + _layout.columnOffsets.last,
                        );
                        return SingleChildScrollView(
                          key: const ValueKey('spreadsheet_horizontal_scroll'),
                          controller: _horizontal,
                          scrollDirection: Axis.horizontal,
                          child: SizedBox(
                            width: width,
                            height: bounds.maxHeight,
                            child: Column(
                              children: [
                                SizedBox(
                                  height: math.min(
                                    headerHeight,
                                    bounds.maxHeight * 0.45,
                                  ),
                                  child: AnimatedBuilder(
                                    animation: _horizontal,
                                    builder: (context, _) => Stack(
                                      children: [
                                        for (
                                          var c = 0;
                                          c < widget.table.headers.length;
                                          c++
                                        )
                                          Positioned(
                                            left:
                                                _gutterWidth +
                                                _layout.columnOffsets[c],
                                            top: 0,
                                            bottom: 0,
                                            width: _layout.columnWidth(c),
                                            child: _PreviewCell(
                                              key: ValueKey(
                                                'preview_header_$c',
                                              ),
                                              text: widget.table.headers[c],
                                              label:
                                                  SpreadsheetPreviewLayout.columnName(
                                                    c,
                                                  ),
                                              header: true,
                                              onTap: () => _inspect(
                                                0,
                                                c,
                                                widget.table.headers[c],
                                                header: true,
                                              ),
                                            ),
                                          ),
                                        Positioned(
                                          left: _horizontal.hasClients
                                              ? _horizontal.offset
                                              : 0,
                                          top: 0,
                                          bottom: 0,
                                          width: _gutterWidth,
                                          child: _rowNumber('Row'),
                                        ),
                                      ],
                                    ),
                                  ),
                                ),
                                Expanded(
                                  child: LayoutBuilder(
                                    builder: (context, viewport) {
                                      return SingleChildScrollView(
                                        key: const ValueKey(
                                          'spreadsheet_vertical_scroll',
                                        ),
                                        controller: _vertical,
                                        child: SizedBox(
                                          width: width,
                                          height:
                                              widget.table.rows.length *
                                              _rowHeight,
                                          child: AnimatedBuilder(
                                            animation: Listenable.merge([
                                              _vertical,
                                              _horizontal,
                                            ]),
                                            builder: (context, _) {
                                              final y = _vertical.hasClients
                                                  ? _vertical.offset
                                                  : 0.0;
                                              final x = _horizontal.hasClients
                                                  ? _horizontal.offset
                                                  : 0.0;
                                              final first = math.max(
                                                0,
                                                (y / _rowHeight).floor(),
                                              );
                                              final last = math.min(
                                                widget.table.rows.length - 1,
                                                ((y + viewport.maxHeight) /
                                                        _rowHeight)
                                                    .floor(),
                                              );
                                              return Stack(
                                                children: [
                                                  for (final cell
                                                      in _layout.visibleCells(
                                                        first,
                                                        last,
                                                      ))
                                                    if (_gutterWidth +
                                                                _layout
                                                                    .columnOffsets[cell
                                                                        .column +
                                                                    cell.columnSpan] >
                                                            x + _gutterWidth &&
                                                        _gutterWidth +
                                                                _layout
                                                                    .columnOffsets[cell
                                                                    .column] <
                                                            x + bounds.maxWidth)
                                                      Positioned(
                                                        left:
                                                            _gutterWidth +
                                                            _layout
                                                                .columnOffsets[cell
                                                                .column],
                                                        top:
                                                            cell.row *
                                                            _rowHeight,
                                                        width: _layout
                                                            .spanWidth(
                                                              cell.column,
                                                              cell.columnSpan,
                                                            ),
                                                        height:
                                                            cell.rowSpan *
                                                            _rowHeight,
                                                        child: _PreviewCell(
                                                          key: ValueKey(
                                                            'preview_${cell.row + 1}_${cell.column}',
                                                          ),
                                                          text: cell.text,
                                                          merged: cell.isMerged,
                                                          numeric:
                                                              cell.column ==
                                                              widget
                                                                  .table
                                                                  .amountColumnIndex,
                                                          onTap: () => _inspect(
                                                            cell.row,
                                                            cell.column,
                                                            cell.text,
                                                            rowSpan:
                                                                cell.rowSpan,
                                                            columnSpan:
                                                                cell.columnSpan,
                                                          ),
                                                        ),
                                                      ),
                                                  for (
                                                    var r = first;
                                                    r <= last;
                                                    r++
                                                  )
                                                    Positioned(
                                                      left: x,
                                                      top: r * _rowHeight,
                                                      width: _gutterWidth,
                                                      height: _rowHeight,
                                                      child: _rowNumber(
                                                        '${r + widget.firstDataRow}',
                                                      ),
                                                    ),
                                                ],
                                              );
                                            },
                                          ),
                                        ),
                                      );
                                    },
                                  ),
                                ),
                              ],
                            ),
                          ),
                        );
                      },
                    ),
                  ),
                ),
              ),
            ),
          ),
        ),
        SizedBox(
          height: 40,
          child: Row(
            children: [
              const SizedBox(width: 8),
              Expanded(
                child: Text(
                  'Scroll ↕ ↔ · Tap a cell for full text',
                  style: TextStyle(fontSize: 12, color: AppTheme.muted),
                ),
              ),
              IconButton(
                tooltip: 'Go to first row',
                icon: const Icon(Icons.vertical_align_top, size: 18),
                onPressed: () {
                  if (_vertical.hasClients) _vertical.jumpTo(0);
                },
              ),
              IconButton(
                tooltip: 'Go to last row',
                icon: const Icon(Icons.vertical_align_bottom, size: 18),
                onPressed: () {
                  if (_vertical.hasClients) {
                    _vertical.jumpTo(_vertical.position.maxScrollExtent);
                  }
                },
              ),
            ],
          ),
        ),
      ],
    );
  }

  Widget _rowNumber(String label) => Container(
    alignment: Alignment.center,
    decoration: BoxDecoration(
      color: AppTheme.subtle,
      border: Border.all(color: AppTheme.border, width: 0.5),
    ),
    child: Text(label, style: TextStyle(fontSize: 11, color: AppTheme.muted)),
  );
}

class _PreviewCell extends StatelessWidget {
  const _PreviewCell({
    super.key,
    required this.text,
    required this.onTap,
    this.header = false,
    this.merged = false,
    this.numeric = false,
    this.label,
  });
  final String text;
  final VoidCallback onTap;
  final bool header, merged, numeric;
  final String? label;

  @override
  Widget build(BuildContext context) => Material(
    color: header ? AppTheme.subtle : AppTheme.surface,
    child: InkWell(
      onTap: onTap,
      child: Container(
        alignment: merged
            ? Alignment.center
            : (numeric ? Alignment.centerRight : Alignment.centerLeft),
        padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 4),
        decoration: BoxDecoration(
          border: Border.all(color: AppTheme.border, width: 0.5),
        ),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            if (label != null)
              Text(
                label!,
                style: TextStyle(fontSize: 10, color: AppTheme.muted),
              ),
            Flexible(
              child: Text(
                text.isEmpty ? '—' : text,
                maxLines: header ? 4 : 2,
                overflow: TextOverflow.ellipsis,
                textAlign: merged
                    ? TextAlign.center
                    : (numeric ? TextAlign.right : TextAlign.left),
                style: TextStyle(
                  fontSize: 12,
                  fontWeight: header ? FontWeight.w700 : FontWeight.normal,
                ),
              ),
            ),
          ],
        ),
      ),
    ),
  );
}
