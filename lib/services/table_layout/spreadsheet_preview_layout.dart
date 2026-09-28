import 'dart:math' as math;

import '../../models/models.dart';

class SpreadsheetPreviewCell {
  const SpreadsheetPreviewCell(
    this.row,
    this.column,
    this.rowSpan,
    this.columnSpan,
    this.text,
  );
  final int row, column, rowSpan, columnSpan;
  final String text;
  bool get isMerged => rowSpan > 1 || columnSpan > 1;
}

/// Indexes merge anchors by every row they cover, so a viewport can find a
/// visible merge even when its anchor is thousands of rows above the viewport.
class SpreadsheetPreviewLayout {
  SpreadsheetPreviewLayout(this.table) {
    // Keep small identifier/quantity columns compact; long descriptions can
    // use more space. Sampling avoids measuring the complete sheet on scroll.
    columnOffsets = [0];
    for (var c = 0; c < table.headers.length; c++) {
      var characters = table.headers[c]
          .split('\n')
          .fold<int>(0, (n, line) => math.max(n, line.length));
      for (final row in table.rows.take(50)) {
        if (c >= row.length || row[c] == '<<' || row[c] == '^^') continue;
        for (final line in row[c].split('\n')) {
          characters = math.max(characters, line.length);
        }
      }
      columnOffsets.add(
        columnOffsets.last + (characters * 7.0 + 16).clamp(72, 240),
      );
    }
    cellsByRow = List.generate(
      table.rows.length,
      (_) => <SpreadsheetPreviewCell>[],
    );
    for (var r = 0; r < table.rows.length; r++) {
      for (var c = 0; c < table.headers.length; c++) {
        final text = c < table.rows[r].length ? table.rows[r][c] : '';
        if (text == '<<' || text == '^^') continue;
        final endColumn = table.horizontalMergeSpan(r, c).$2;
        final endRow = table.verticalMergeSpan(r, c).$2;
        final cell = SpreadsheetPreviewCell(
          r,
          c,
          endRow - r + 1,
          endColumn - c + 1,
          text,
        );
        if (cell.isMerged) mergedRanges++;
        for (var coveredRow = r; coveredRow <= endRow; coveredRow++) {
          cellsByRow[coveredRow].add(cell);
        }
      }
    }
  }

  final CustomTable table;
  late final List<double> columnOffsets;
  double columnWidth(int column) =>
      columnOffsets[column + 1] - columnOffsets[column];
  double spanWidth(int column, int span) =>
      columnOffsets[column + span] - columnOffsets[column];
  late final List<List<SpreadsheetPreviewCell>> cellsByRow;
  int mergedRanges = 0;

  Iterable<SpreadsheetPreviewCell> visibleCells(int firstRow, int lastRow) {
    final visible = <SpreadsheetPreviewCell>{};
    for (var row = firstRow; row <= lastRow && row < cellsByRow.length; row++) {
      visible.addAll(cellsByRow[row]);
    }
    return visible;
  }

  static String columnName(int column) {
    var name = '';
    for (var n = column + 1; n > 0; n = (n - 1) ~/ 26) {
      name = '${String.fromCharCode(65 + (n - 1) % 26)}$name';
    }
    return name;
  }
}
