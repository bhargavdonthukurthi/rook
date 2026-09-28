import 'package:business_saas/models/models.dart';
import 'package:business_saas/services/table_layout/layout_resolver.dart';
import 'package:business_saas/services/table_layout/pdf_merged_row_group.dart';
import 'package:business_saas/services/table_layout/pdf_table_header.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:pdf/pdf.dart';
import 'package:pdf/widgets.dart' as pw;

void main() {
  for (final isInvoice in [true, false]) {
    test(
      'mixed header heights and merged body align for ${isInvoice ? 'invoice' : 'quote'}',
      () async {
        final table = CustomTable(
          headers: ['SN', 'BOQ\nITEM', 'GROUND FLOOR\nSOG PIPING', 'AMOUNT'],
          rows: [],
          columnWidths: [200, 200, 20, 10],
        );
        final layout = LayoutResolver.resolve(
          table: table,
          preferredAvailableWidth: 300,
        );
        final headerRow = PdfTableHeader(
          lines: layout.columns.map((column) => column.headerLines).toList(),
          style: pw.TextStyle(
            font: pw.Font.helveticaBold(),
            fontSize: layout.fontSize,
            color: isInvoice ? PdfColors.black : PdfColors.white,
          ),
          borderSide: const pw.BorderSide(width: 0.8),
          horizontalPadding: layout.horizontalPadding,
          verticalPadding: layout.verticalPadding,
          background: isInvoice ? null : PdfColors.black,
        );
        final header = pw.Table(
          columnWidths: layout.pwColumnWidths,
          children: [headerRow],
        );
        final bodyCells = [
          for (var i = 0; i < table.headers.length; i++)
            pw.Container(alignment: pw.Alignment.center, child: pw.Text('$i')),
        ];
        final body = PdfMergedRowGroup(
          widths: layout.columns.map((column) => column.width).toList(),
          minimumHeights: [20, 20],
          cells: [
            for (var i = 0; i < bodyCells.length; i++)
              PdfMergedCell(0, i, 2, 1, bodyCells[i]),
          ],
        );
        final document = pw.Document();
        document.addPage(
          pw.MultiPage(
            pageFormat: const PdfPageFormat(340, 500, marginAll: 20),
            build: (_) => [header, body],
          ),
        );
        await document.save();

        expect(header.box!.width, closeTo(300, 0.001));
        expect(body.box!.width, closeTo(header.box!.width, 0.001));
        var bodyLeft = 0.0;
        for (var i = 0; i < bodyCells.length; i++) {
          final heading = headerRow.children[i].box!;
          final data = bodyCells[i].box!;
          expect(heading.height, closeTo(header.box!.height, 0.001));
          // Positioned body cells use their own local origin; accumulate the
          // measured widths to compare their column boundaries with the table.
          expect(heading.left, closeTo(bodyLeft, 0.001));
          expect(heading.width, closeTo(data.width, 0.001));
          bodyLeft += data.width;
        }
      },
    );
  }
}
