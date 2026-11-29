import 'dart:math' as math;
import 'package:pdf/pdf.dart';
import 'package:pdf/widgets.dart' as pw;
import '../../models/models.dart';
import 'font_measurer.dart';
import 'resolved_table_layout.dart';

/// Testable, font-aware layout engine that resolves table column widths, line breaks,
/// typography, and page orientation as the single source of truth for screen and PDF.
class LayoutResolver {
  static const double minFontFloor = 6.5;
  static const double portraitPrintableWidth =
      535.0; // A4 (595.28) minus 30pt margins on both sides
  static const double landscapePrintableWidth =
      781.89; // A4 landscape (841.89) minus 30pt margins on both sides

  /// Resolves table layout deterministically with font-aware measurement and fallback guardrails.
  static ResolvedTableLayout resolve({
    required CustomTable table,
    PdfPageFormat? targetPageFormat,
    double? preferredAvailableWidth,
    bool forceLandscape = false,
  }) {
    final colCount = table.headers.length;
    if (colCount == 0) {
      final defaultFormat = targetPageFormat ?? PdfPageFormat.a4;
      return ResolvedTableLayout(
        columns: const [],
        totalWidth: 0,
        availableWidth: portraitPrintableWidth,
        fontSize: 9.5,
        horizontalPadding: 5.0,
        verticalPadding: 5.0,
        pageFormat: defaultFormat,
        isLandscape: defaultFormat.width > defaultFormat.height,
      );
    }

    // 1. Canonical normalization of header strings (e.g. '/n' -> '\n', '\n' literal -> '\n')
    final canonicalHeaders = table.headers.map(normalizeCanonical).toList();

    // 2. Determine initial typography tier
    double fontSize =
        (table.fontSize != null && table.fontSize! >= minFontFloor)
        ? table.fontSize!
        : (colCount >= 10 ? 7.5 : (colCount >= 7 ? 8.5 : 9.5));

    double hPadding =
        table.cellPadding ??
        (fontSize <= 7.5 ? 2.5 : (fontSize <= 8.5 ? 3.5 : 5.0));
    double vPadding =
        table.cellPadding ??
        (fontSize <= 7.5 ? 3.0 : (fontSize <= 8.5 ? 4.0 : 5.0));

    // 3. Real font metrics measurement (Helvetica-Bold for headers, Helvetica for data)
    var headerMeasurer = FontMeasurer.helveticaBold(fontSize);
    final dataMeasurer = FontMeasurer.helvetica(fontSize);

    // Measure required minimum width for each column:
    // A column must be at least as wide as its widest unbreakable word across headers and data cells.
    final minColWidths = List<double>.filled(colCount, 0.0);
    final resolvedHeaderLines = List<List<String>>.filled(colCount, const []);

    for (int i = 0; i < colCount; i++) {
      final header = canonicalHeaders[i];
      final lines = header.split('\n');
      resolvedHeaderLines[i] = lines;

      // Header max word width
      double maxWordW = 0.0;
      double maxLineW = 0.0;
      for (final line in lines) {
        final lineW = headerMeasurer.measureLineWidth(line);
        if (lineW > maxLineW) maxLineW = lineW;
        final wordW = headerMeasurer.measureMaxWordWidth(line);
        if (wordW > maxWordW) maxWordW = wordW;
      }

      // Sample data rows (up to first 50 rows) for unbreakable tokens (SKUs, IDs, numbers)
      for (int r = 0; r < table.rows.length && r < 50; r++) {
        if (i < table.rows[r].length) {
          final row = table.rows[r];
          // Skip full banner / write-up rows spanning the table
          final isBannerRow =
              row.length > 1 && row.sublist(1).every((c) => c == '<<');
          if (isBannerRow) continue;

          // Skip cells that are merged horizontally to the right
          final isMergedRight = (i + 1 < row.length) && row[i + 1] == '<<';
          if (isMergedRight) continue;

          final cellVal = row[i];
          if (cellVal != '<<' && cellVal != '^^' && cellVal.isNotEmpty) {
            for (final line in cellVal.split('\n')) {
              final cellWordW = dataMeasurer.measureMaxWordWidth(line);
              if (cellWordW > maxWordW) maxWordW = cellWordW;
            }
          }
        }
      }

      // If header is multi-line, the minimum width is the longest line.
      // If header is single-line, minimum width is the single line (if it fits), or max word.
      final minContentW = lines.length > 1 ? maxLineW : maxWordW;
      minColWidths[i] =
          minContentW + (hPadding * 2) + 2.0; // 2.0pt safety margin

      if (_isSerialHeader(canonicalHeaders[i], i)) {
        minColWidths[i] = minColWidths[i].clamp(32.0, 42.0);
      }
    }

    // 4. Orientation resolution:
    // Portrait A4 is the standard invoice layout default unless user explicitly chose landscape
    // or the target preview/print page format is already landscape.
    bool isLandscape;
    if (forceLandscape) {
      isLandscape = true;
    } else if (table.orientation == 'landscape') {
      isLandscape = true;
    } else if (table.orientation == 'portrait') {
      isLandscape = false;
    } else if (targetPageFormat != null) {
      isLandscape = targetPageFormat.width > targetPageFormat.height;
    } else {
      isLandscape = false;
    }

    final pageFormat = isLandscape
        ? PdfPageFormat.a4.landscape
        : PdfPageFormat.a4;
    final availableWidth =
        preferredAvailableWidth ??
        (isLandscape ? landscapePrintableWidth : portraitPrintableWidth);

    // Resolve typography before fitting widths so the PDF table and merged
    // groups never independently shrink the same columns by different amounts.
    final minimumWidth = minColWidths.fold<double>(0, (sum, w) => sum + w);
    if (minimumWidth > availableWidth && fontSize > minFontFloor) {
      final paddingWidth = hPadding * 2 + 2.0;
      final contentWidth = minimumWidth - colCount * paddingWidth;
      final fitScale =
          (availableWidth - colCount * paddingWidth) / contentWidth;
      final fittedFontSize = math.max(minFontFloor, fontSize * fitScale);
      for (var i = 0; i < colCount; i++) {
        minColWidths[i] =
            (minColWidths[i] - paddingWidth) * fittedFontSize / fontSize +
            paddingWidth;
      }
      fontSize = fittedFontSize;
      headerMeasurer = FontMeasurer.helveticaBold(fontSize);
    }

    // 5. Width Allocation & Clamping:
    final userWidths = table.columnWidths;
    final allocatedWidths = _allocateWidths(
      colCount: colCount,
      minWidths: minColWidths,
      userWidths: userWidths,
      availableWidth: availableWidth,
      canonicalHeaders: canonicalHeaders,
      measurer: headerMeasurer,
    );

    // 6. Inspect header wrapping after width allocation:
    // Preserve explicit newlines, wrapping each line at spaces where necessary.
    for (int i = 0; i < colCount; i++) {
      final usableColW = allocatedWidths[i] - (hPadding * 2);
      resolvedHeaderLines[i] = [
        for (final line in resolvedHeaderLines[i])
          ..._wrapTextAtWordBoundaries(line, usableColW, headerMeasurer),
      ];
    }

    final totalAllocated = allocatedWidths.fold<double>(0.0, (a, b) => a + b);
    final warnings = <LayoutWarning>[];
    if (totalAllocated > availableWidth + 2.0) {
      warnings.add(LayoutWarning.horizontalOverflow);
    }
    if (fontSize <= minFontFloor) {
      warnings.add(LayoutWarning.fontAtMinimumFloor);
    }

    final resolvedColumns = [
      for (int i = 0; i < colCount; i++)
        ResolvedColumnLayout(
          index: i,
          id: 'col_$i',
          width: allocatedWidths[i],
          headerLines: resolvedHeaderLines[i],
          alignment: _resolveAlignment(table, i, canonicalHeaders[i]),
        ),
    ];

    return ResolvedTableLayout(
      columns: resolvedColumns,
      totalWidth: totalAllocated,
      availableWidth: availableWidth,
      fontSize: fontSize,
      horizontalPadding: hPadding,
      verticalPadding: vPadding,
      pageFormat: pageFormat,
      isLandscape: isLandscape,
      warnings: warnings,
    );
  }

  /// Normalizes explicit line-break conventions ('/n', literal '\n', real '\n') to canonical '\n'.
  static String normalizeCanonical(String raw) {
    return raw
        .replaceAll('/n', '\n')
        .replaceAll(r'\n', '\n')
        .split('\n')
        .map((s) => s.trim())
        .join('\n');
  }

  static List<String> _wrapTextAtWordBoundaries(
    String text,
    double maxWidth,
    FontMeasurer measurer,
  ) {
    final words = text.split(RegExp(r'\s+'));
    if (words.length <= 1) return [text];

    final lines = <String>[];
    String current = '';

    for (final word in words) {
      final test = current.isEmpty ? word : '$current $word';
      if (measurer.measureLineWidth(test) <= maxWidth) {
        current = test;
      } else {
        if (current.isNotEmpty) lines.add(current);
        current = word;
      }
    }
    if (current.isNotEmpty) lines.add(current);
    return lines.isNotEmpty ? lines : [text];
  }

  static List<double> _allocateWidths({
    required int colCount,
    required List<double> minWidths,
    required List<double>? userWidths,
    required double availableWidth,
    required List<String> canonicalHeaders,
    required FontMeasurer measurer,
  }) {
    final minSum = minWidths.fold<double>(0.0, (a, b) => a + b);
    if (minSum >= availableWidth) {
      // Extremely dense tables still have to stay inside the page. Text may
      // wrap at the font floor, but the amount column must not be clipped.
      return [for (final width in minWidths) width * availableWidth / minSum];
    }

    // A. User dragged custom widths
    if (userWidths != null &&
        userWidths.length == colCount &&
        userWidths.every((width) => width.isFinite && width > 0)) {
      final userSum = userWidths.fold<double>(0.0, (a, b) => a + b);
      final fitted = List<double>.filled(colCount, 0);
      final flexible = {for (var i = 0; i < colCount; i++) i};
      var remainingWidth = availableWidth;
      var remainingWeight = userSum;
      while (flexible.isNotEmpty) {
        final pinned = [
          for (final i in flexible)
            if (remainingWidth * userWidths[i] / remainingWeight < minWidths[i])
              i,
        ];
        if (pinned.isEmpty) {
          for (final i in flexible) {
            fitted[i] = remainingWidth * userWidths[i] / remainingWeight;
          }
          break;
        }
        // Reserve minimum widths, then redistribute the remaining page width.
        // Clamping each scaled width independently used to exceed the page.
        for (final i in pinned) {
          fitted[i] = minWidths[i];
          remainingWidth -= fitted[i];
          remainingWeight -= userWidths[i];
          flexible.remove(i);
        }
      }
      return fitted;
    }

    // B. Proportional auto-distribution
    // Give each column at least its minimum required width + distribute remaining space
    if (minSum < availableWidth) {
      final surplus = availableWidth - minSum;
      // Distribute surplus proportionally based on header text length, but keep
      // serial number columns (#, SL.NO.) capped so they do not absorb page surplus.
      final hasSerial = _isSerialHeader(canonicalHeaders[0], 0);
      final weights = [
        for (int i = 0; i < colCount; i++)
          if (i == 0 && hasSerial)
            0.0
          else
            math.max(
              1.0,
              measurer.measureLineWidth(
                canonicalHeaders[i].replaceAll('\n', ' '),
              ) * (_isDescriptionHeader(canonicalHeaders[i]) ? 3.0 : 1.0),
            ),
      ];
      final totalWeight = weights.fold<double>(0.0, (a, b) => a + b);

      if (totalWeight <= 0) {
        return minWidths;
      }

      return [
        for (int i = 0; i < colCount; i++)
          minWidths[i] + (surplus * (weights[i] / totalWeight)),
      ];
    }

    return minWidths;
  }

  static bool _isSerialHeader(String header, int colIdx) {
    if (colIdx != 0) return false;
    final clean = header.trim().toLowerCase().replaceAll(RegExp(r'[\s\.\-_/]+'), '');
    return clean == '#' ||
        clean == 'sn' ||
        clean == 'sno' ||
        clean == 'sl' ||
        clean == 'slno' ||
        clean == 'sr' ||
        clean == 'srno' ||
        clean == 'no';
  }

  static bool _isDescriptionHeader(String header) {
    final h = header.trim().toLowerCase();
    return h.contains('desc') ||
        h.contains('scope') ||
        h.contains('particular') ||
        h.contains('item') ||
        h.contains('detail');
  }

  static pw.Alignment _resolveAlignment(
    CustomTable table,
    int colIdx,
    String header,
  ) {
    if (colIdx == table.amountColumnIndex) {
      return pw.Alignment.centerRight;
    }
    final h = header.toLowerCase();
    if (h.contains('amount') ||
        h.contains('total') ||
        h.contains('price') ||
        h.contains('rate')) {
      return pw.Alignment.centerRight;
    }
    if (_isSerialHeader(header, colIdx)) {
      return pw.Alignment.center;
    }
    if (h.contains('qty') ||
        h.contains('quantity') ||
        h.contains('%') ||
        h.contains('unit')) {
      return pw.Alignment.center;
    }
    if (h.contains('desc') ||
        h.contains('scope') ||
        h.contains('particular') ||
        h.contains('item')) {
      return pw.Alignment.centerLeft;
    }
    return pw.Alignment.center;
  }
}
