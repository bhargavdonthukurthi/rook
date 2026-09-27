import 'package:flutter_test/flutter_test.dart';
import 'package:pdf/pdf.dart';
import 'package:pdf/widgets.dart' as pw;
import 'package:business_saas/services/table_layout/pdf_merged_row_group.dart';

void main() {
  test('centers a rectangular merge across unequal row heights', () async {
    final text = pw.Text('Merged content');
    final merged = pw.Container(alignment: pw.Alignment.center, child: text);
    final group = PdfMergedRowGroup(
      widths: [80, 120, 60],
      minimumHeights: [30, 90],
      cells: [
        PdfMergedCell(0, 0, 2, 2, merged),
        PdfMergedCell(0, 2, 1, 1, pw.Text('A')),
        PdfMergedCell(1, 2, 1, 1, pw.Text('B')),
      ],
    );
    final document = pw.Document();
    document.addPage(pw.Page(build: (_) => group));
    await document.save();
    expect(group.box!.height, 120);
    expect(merged.box!.width, 200);
    expect(merged.box!.height, 120);
    expect(text.box!.left + text.box!.width / 2, closeTo(100, 0.01));
    expect(text.box!.bottom + text.box!.height / 2, closeTo(60, 0.01));
  });

  test('wrapped spanning text grows rows and groups paginate intact', () async {
    final text = pw.Text(List.filled(30, 'wrapped').join(' '));
    final merged = pw.Container(
      padding: const pw.EdgeInsets.all(4),
      alignment: pw.Alignment.center,
      child: text,
    );
    final group = PdfMergedRowGroup(
      widths: [100, 100],
      minimumHeights: [20, 20],
      cells: [PdfMergedCell(0, 0, 2, 2, merged)],
    );
    final document = pw.Document();
    document.addPage(
      pw.MultiPage(
        pageFormat: const PdfPageFormat(300, 300, marginAll: 20),
        build: (_) => [pw.SizedBox(height: 230), group],
      ),
    );
    await document.save();
    expect(document.document.pdfPageList.pages.length, 2);
    expect(group.box!.height, greaterThan(40));
    expect(
      text.box!.bottom + text.box!.height / 2,
      closeTo((group.box!.height - 8) / 2, 0.01),
    );
  });
}
