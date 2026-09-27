import 'package:pdf/pdf.dart';
import 'package:pdf/widgets.dart' as pw;

enum LayoutWarning {
  horizontalOverflow,
  fontAtMinimumFloor,
}

/// Resolved parameters for a single column in the table layout.
class ResolvedColumnLayout {
  final int index;
  final String id;
  final double width;
  final List<String> headerLines;
  final pw.Alignment alignment;

  const ResolvedColumnLayout({
    required this.index,
    required this.id,
    required this.width,
    required this.headerLines,
    required this.alignment,
  });
}

/// The single source of truth shared by both screen and PDF rendering.
class ResolvedTableLayout {
  final List<ResolvedColumnLayout> columns;
  final double totalWidth;
  final double availableWidth;
  final double fontSize;
  final double horizontalPadding;
  final double verticalPadding;
  final PdfPageFormat pageFormat;
  final bool isLandscape;
  final List<LayoutWarning> warnings;

  const ResolvedTableLayout({
    required this.columns,
    required this.totalWidth,
    required this.availableWidth,
    required this.fontSize,
    required this.horizontalPadding,
    required this.verticalPadding,
    required this.pageFormat,
    required this.isLandscape,
    this.warnings = const [],
  });

  Map<int, pw.TableColumnWidth> get pwColumnWidths => {
    for (final col in columns) col.index: pw.FixedColumnWidth(col.width),
  };

  double columnWidth(int index) {
    if (index >= 0 && index < columns.length) {
      return columns[index].width;
    }
    return 60.0;
  }

  List<String> headerLines(int index) {
    if (index >= 0 && index < columns.length) {
      return columns[index].headerLines;
    }
    return const [];
  }
}
