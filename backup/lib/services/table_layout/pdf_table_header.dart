import 'package:pdf/pdf.dart';
import 'package:pdf/widgets.dart' as pw;

/// Shared header for standalone merged tables and ordinary paginated tables.
class PdfTableHeader extends pw.TableRow {
  PdfTableHeader({
    required List<List<String>> lines,
    required pw.TextStyle style,
    required pw.BorderSide borderSide,
    required double horizontalPadding,
    required double verticalPadding,
    PdfColor? background,
  }) : super(
         verticalAlignment: pw.TableCellVerticalAlignment.full,
         decoration: pw.BoxDecoration(color: background),
         children: [
           for (var i = 0; i < lines.length; i++)
             pw.Container(
               padding: pw.EdgeInsets.symmetric(
                 horizontal: horizontalPadding,
                 vertical: verticalPadding,
               ),
               alignment: pw.Alignment.center,
               decoration: pw.BoxDecoration(
                 border: pw.Border(
                   left: i == 0 ? borderSide : pw.BorderSide.none,
                   right: borderSide,
                   top: borderSide,
                   bottom: borderSide,
                 ),
               ),
               child: pw.Column(
                 mainAxisSize: pw.MainAxisSize.min,
                 crossAxisAlignment: pw.CrossAxisAlignment.center,
                 children: [
                   for (final line in lines[i])
                     pw.Text(
                       line,
                       textAlign: pw.TextAlign.center,
                       style: style,
                     ),
                 ],
               ),
             ),
         ],
       );
}
