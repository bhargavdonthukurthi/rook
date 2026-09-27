import 'dart:convert';
// ignore: implementation_imports
import 'package:pdf/src/pdf/font/type1_fonts.dart';

/// Font-aware text measurer using standard PostScript Type1 character widths.
/// Computes exact sub-point widths in pure Dart without needing Flutter canvas or context.
class FontMeasurer {
  final List<double> widths;
  final double fontSize;

  FontMeasurer({
    required this.widths,
    required this.fontSize,
  });

  factory FontMeasurer.helveticaBold(double fontSize) =>
      FontMeasurer(widths: helveticaBoldWidths, fontSize: fontSize);

  factory FontMeasurer.helvetica(double fontSize) =>
      FontMeasurer(widths: helveticaWidths, fontSize: fontSize);

  /// Measure width in PDF points for a single line of text.
  double measureLineWidth(String line, {double letterSpacing = 0}) {
    if (line.isEmpty) return 0.0;
    try {
      final latinChars = latin1.encode(line);
      double width = 0.0;
      for (final code in latinChars) {
        if (code < widths.length) {
          width += widths[code];
        } else {
          width += 0.55;
        }
      }
      return (width * fontSize) + (line.length > 1 ? (line.length - 1) * letterSpacing : 0.0);
    } catch (_) {
      // Fallback for non-Latin characters
      return line.length * (fontSize * 0.55);
    }
  }

  /// Measure the maximum width among individual words in a string.
  double measureMaxWordWidth(String text) {
    final words = text.split(RegExp(r'\s+'));
    double maxW = 0.0;
    for (final w in words) {
      final wW = measureLineWidth(w);
      if (wW > maxW) maxW = wW;
    }
    return maxW;
  }
}
