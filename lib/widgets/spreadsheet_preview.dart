import 'dart:math' as math;

import 'package:flutter/material.dart';

import '../models/models.dart';
import '../theme/app_theme.dart';

/// Bounded, read-only preview using the same merge markers as the table editor.
class SpreadsheetPreview extends StatelessWidget {
  final CustomTable table;
  const SpreadsheetPreview({super.key, required this.table});

  @override
  Widget build(BuildContext context) {
    const columnWidth = 140.0;
    const padding = 8.0;
    final rows = table.rows.take(5).toList();
    final preview = CustomTable(headers: table.headers, rows: rows);
    final grid = [table.headers, ...rows];
    final heights = List.filled(grid.length, 44.0);
    final cells =
        <({int row, int column, int rowSpan, int columnSpan, String text})>[];
    for (var r = 0; r < grid.length; r++) {
      for (var c = 0; c < table.headers.length; c++) {
        final text = grid[r][c];
        if (r > 0 && (text == '<<' || text == '^^')) continue;
        final columns = r == 0
            ? 1
            : preview.horizontalMergeSpan(r - 1, c).$2 - c + 1;
        final rowSpan = r == 0
            ? 1
            : preview.verticalMergeSpan(r - 1, c).$2 - (r - 1) + 1;
        cells.add((
          row: r,
          column: c,
          rowSpan: rowSpan,
          columnSpan: columns,
          text: text,
        ));
        final painter = TextPainter(
          text: TextSpan(
            text: text,
            style: TextStyle(
              fontSize: 12,
              fontWeight: r == 0 ? FontWeight.w700 : FontWeight.normal,
            ),
          ),
          textDirection: Directionality.of(context),
          textScaler: MediaQuery.textScalerOf(context),
          maxLines: 4,
          ellipsis: '…',
        )..layout(maxWidth: columns * columnWidth - padding * 2);
        final available = heights
            .skip(r)
            .take(rowSpan)
            .fold<double>(0, (sum, h) => sum + h);
        final extra =
            math.max(0.0, painter.height + padding * 2 - available) / rowSpan;
        for (var i = r; i < r + rowSpan; i++) {
          heights[i] += extra;
        }
        painter.dispose();
      }
    }
    final offsets = <double>[0];
    for (final height in heights) {
      offsets.add(offsets.last + height);
    }
    return SingleChildScrollView(
      scrollDirection: Axis.horizontal,
      child: SizedBox(
        width: table.headers.length * columnWidth,
        height: offsets.last,
        child: Stack(
          children: [
            for (final cell in cells)
              Positioned(
                left: cell.column * columnWidth,
                top: offsets[cell.row],
                width: cell.columnSpan * columnWidth,
                height: offsets[cell.row + cell.rowSpan] - offsets[cell.row],
                child: Container(
                  key: ValueKey('preview_${cell.row}_${cell.column}'),
                  alignment: cell.rowSpan > 1 || cell.columnSpan > 1
                      ? Alignment.center
                      : Alignment.centerLeft,
                  padding: const EdgeInsets.all(padding),
                  decoration: BoxDecoration(
                    color: cell.row == 0 ? AppTheme.subtle : AppTheme.surface,
                    border: Border.all(color: AppTheme.border, width: 0.5),
                  ),
                  child: Text(
                    cell.text.isEmpty ? '—' : cell.text,
                    maxLines: 4,
                    overflow: TextOverflow.ellipsis,
                    textAlign: cell.rowSpan > 1 || cell.columnSpan > 1
                        ? TextAlign.center
                        : TextAlign.left,
                    style: TextStyle(
                      fontSize: 12,
                      fontWeight: cell.row == 0
                          ? FontWeight.w700
                          : FontWeight.normal,
                    ),
                  ),
                ),
              ),
          ],
        ),
      ),
    );
  }
}
