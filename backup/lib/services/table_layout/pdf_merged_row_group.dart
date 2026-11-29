import 'dart:math' as math;
import 'package:pdf/pdf.dart';
import 'package:pdf/widgets.dart' as pw;

/// A cell rendered once across its complete rectangular merge region.
class PdfMergedCell {
  PdfMergedCell(
    this.row,
    this.column,
    this.rowSpan,
    this.columnSpan,
    this.child,
  );
  final int row, column, rowSpan, columnSpan;
  final pw.Widget child;
}

/// An indivisible group of rows connected by vertical merges. Measures text
/// first, then centers cells against the actual combined row heights.
class PdfMergedRowGroup extends pw.Widget {
  PdfMergedRowGroup({
    required this.widths,
    required this.minimumHeights,
    required this.cells,
  });

  final List<double> widths;
  final List<double> minimumHeights;
  final List<PdfMergedCell> cells;
  late pw.Widget _body;

  @override
  void layout(
    pw.Context context,
    pw.BoxConstraints constraints, {
    bool parentUsesSize = false,
  }) {
    final heights = List<double>.of(minimumHeights);
    double widthOf(PdfMergedCell cell) => widths
        .skip(cell.column)
        .take(cell.columnSpan)
        .fold(0.0, (a, b) => a + b);
    // Single-row cells establish natural row heights before spanning cells.
    final ordered = [...cells]..sort((a, b) => a.rowSpan.compareTo(b.rowSpan));
    for (final cell in ordered) {
      final width = widthOf(cell);
      cell.child.layout(
        context,
        pw.BoxConstraints(minWidth: width, maxWidth: width),
      );
      final existing = heights
          .skip(cell.row)
          .take(cell.rowSpan)
          .fold(0.0, (a, b) => a + b);
      final extra =
          math.max(0.0, cell.child.box!.height - existing) / cell.rowSpan;
      for (var r = cell.row; r < cell.row + cell.rowSpan; r++) {
        heights[r] += extra;
      }
    }
    double prefix(List<double> values, int end) =>
        values.take(end).fold(0.0, (a, b) => a + b);
    final width = prefix(widths, widths.length);
    final height = prefix(heights, heights.length);
    _body = pw.SizedBox(
      width: width,
      height: height,
      child: pw.Stack(
        children: [
          for (final cell in cells)
            pw.Positioned(
              left: prefix(widths, cell.column),
              top: prefix(heights, cell.row),
              right: width - prefix(widths, cell.column) - widthOf(cell),
              bottom: height - prefix(heights, cell.row + cell.rowSpan),
              child: cell.child,
            ),
        ],
      ),
    );
    // Preserve the natural height so MultiPage can move this group to the next page.
    _body.layout(context, pw.BoxConstraints(minWidth: width, maxWidth: width));
    box = PdfRect(0, 0, width, height);
  }

  @override
  void paint(pw.Context context) {
    super.paint(context);
    _body.box = box;
    _body.paint(context);
  }
}
