import 'dart:convert';
import 'dart:typed_data';

import 'package:excel/excel.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:xml/xml.dart';
import 'package:business_saas/models/models.dart';
import 'package:business_saas/services/excel_import_service.dart';
import 'package:business_saas/services/pdf_service.dart';

import 'helpers/spreadsheet_fixture.dart';

List<List<String>> parseCsv(String text) =>
    ExcelImportService.parseSpreadsheetBytes(
      'items.csv',
      Uint8List.fromList(utf8.encode(text)),
    )['Sheet1']!;
List<List<String>> parseExcel(Uint8List bytes) =>
    ExcelImportService.parseSpreadsheetBytes('items.xlsx', bytes)['Sheet1']!;
CustomTable tableFrom(List<List<String>> rows, {bool headers = true}) =>
    ExcelImportService.buildCustomTable(
      rawRows: rows,
      firstRowIsHeader: headers,
    );

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  test('preserves imported amounts instead of recalculating discounts', () {
    final table = tableFrom([
      ['Item', 'Quantity', 'Unit Rate', 'Amount'],
      ['Discounted item', '2', '100', '180'],
    ]);
    expect(table.hasAutoAmount, isFalse);
    expect(table.amountColumnIndex, 3);
    expect(table.subtotal, 180);
  });

  test(
    'detects aliases without mistaking discount or internet for financial columns',
    () {
      final columns = ExcelImportService.detectColumns([
        'Internet',
        'Discount',
        'Qty',
        'Unit Rate',
        'Net Total',
      ]);
      expect(columns, (amountIndex: 4, quantityIndex: 2, rateIndex: 3));
      final table = tableFrom([
        ['Item', 'Reference'],
        ['Work', '2026-0042'],
      ]);
      expect(table.amountColumnIndex, isNull);
      expect(table.subtotal, 0);
    },
  );

  test(
    'preserves horizontal, vertical and rectangular merges through conversion',
    () {
      final rows = parseExcel(mergedWorkbookBytes());
      final table = tableFrom(rows);
      expect(table.rows, [
        ['Rectangle', '<<', '10'],
        ['^^', '<<', '20'],
        ['Horizontal', '<<', '30'],
        ['Vertical', 'Row A', '40'],
        ['^^', 'Row B', '50'],
      ]);
      expect(table.horizontalMergeSpan(0, 0), (0, 1));
      expect(table.verticalMergeSpan(0, 0), (0, 1));
      expect(table.verticalMergeSpan(3, 0), (3, 4));
      expect(table.subtotal, 150);
    },
  );

  test(
    'retains trailing merge rows and columns even when they have no cell values',
    () {
      final bytes = workbookBytes((book) {
        final sheet = book['Sheet1'];
        sheet.cell(CellIndex.indexByString('A1')).value = TextCellValue(
          'Heading',
        );
        sheet.merge(
          CellIndex.indexByString('A1'),
          CellIndex.indexByString('C3'),
        );
      });
      final rows = parseExcel(bytes);
      expect(rows, [
        ['Heading', '<<', '<<'],
        ['^^', '<<', '<<'],
        ['^^', '<<', '<<'],
      ]);
      expect(ExcelImportService.hasMergedFirstRow(rows), isTrue);
      expect(() => tableFrom(rows), throwsFormatException);
      expect(tableFrom(rows, headers: false).rows, rows);
    },
  );

  test('does not infer merges from ordinary blank cells', () {
    final bytes = workbookBytes((book) {
      book['Sheet1'].appendRow([TextCellValue('A'), null, TextCellValue('B')]);
      book['Sheet1'].appendRow([null, TextCellValue('C'), null]);
    });
    expect(parseExcel(bytes), [
      ['A', '', 'B'],
      ['', 'C', ''],
    ]);
  });

  test('prevents vertical merges from crossing the header/body boundary', () {
    final rows = [
      ['Item', 'Amount'],
      ['^^', '100'],
    ];
    expect(ExcelImportService.hasMergedFirstRow(rows), isTrue);
    expect(() => tableFrom(rows), throwsFormatException);
  });

  test(
    'append preserves merge positions without mutating the existing table',
    () {
      final existing = CustomTable(
        headers: ['Description', 'Detail', 'Amount'],
        rows: [
          ['Old', '', '5'],
        ],
        amountColumnIndex: 2,
      );
      final table = ExcelImportService.buildCustomTable(
        rawRows: parseExcel(mergedWorkbookBytes()),
        firstRowIsHeader: true,
        existingTable: existing,
        appendOnly: true,
        label: 'Updated',
      );
      expect(existing.rows, [
        ['Old', '', '5'],
      ]);
      expect(table.verticalMergeSpan(1, 0), (1, 2));
      expect(table.subtotal, 155);
      expect(table.label, 'Updated');
      table.rows[0][0] = 'Changed';
      expect(existing.rows[0][0], 'Old');
    },
  );

  test(
    'append rejects reordered, extra or missing columns and automatic totals',
    () {
      final existing = CustomTable(
        headers: ['Item', 'Amount'],
        rows: [
          ['Old', '5'],
        ],
      );
      for (final headers in [
        ['Amount', 'Item'],
        ['Item'],
        ['Item', 'Amount', 'Extra'],
      ]) {
        expect(
          () => ExcelImportService.buildCustomTable(
            rawRows: [headers, List.filled(headers.length, 'value')],
            firstRowIsHeader: true,
            existingTable: existing,
            appendOnly: true,
          ),
          throwsFormatException,
        );
      }
      expect(
        () => ExcelImportService.buildCustomTable(
          rawRows: [
            ['Item', 'Amount'],
            ['New', '10'],
          ],
          firstRowIsHeader: true,
          existingTable: existing
            ..quantityColumnIndex = 0
            ..rateColumnIndex = 1,
          appendOnly: true,
        ),
        throwsFormatException,
      );
    },
  );

  test(
    'uses cached numeric and string formula results, never formula text',
    () {
      final bytes = workbookBytes((book) {
        book['Sheet1'].appendRow([
          TextCellValue('Item'),
          TextCellValue('Amount'),
        ]);
        book['Sheet1'].appendRow([
          FormulaCellValue('CONCAT("Work"," item")'),
          FormulaCellValue('SUM(B3:B4)'),
        ]);
      });
      final cached = patchWorksheet(bytes, (document) {
        for (final cell
            in document
                .findAllElements('c')
                .where((cell) => cell.getElement('f') != null)) {
          final string = cell.getAttribute('r') == 'A2';
          cell.setAttribute('t', string ? 'str' : 'n');
          cell.children.removeWhere(
            (node) => node is XmlElement && node.name.local == 'v',
          );
          cell.children.add(
            XmlElement(XmlName('v'), [], [
              XmlText(string ? 'Work item' : '180'),
            ]),
          );
        }
      });
      final table = tableFrom(parseExcel(cached));
      expect(table.rows, [
        ['Work item', '180'],
      ]);
      expect(table.subtotal, 180);
      expect(() => parseExcel(bytes), throwsFormatException);
    },
  );

  test('rejects Excel error cells and malformed or legacy workbooks', () {
    final bytes = workbookBytes(
      (book) => book['Sheet1'].appendRow([IntCellValue(1)]),
    );
    final error = patchWorksheet(
      bytes,
      (document) => document.findAllElements('c').first.setAttribute('t', 'e'),
    );
    expect(() => parseExcel(error), throwsFormatException);
    expect(
      () => parseExcel(Uint8List.fromList([1, 2, 3])),
      throwsFormatException,
    );
    expect(
      () => ExcelImportService.parseSpreadsheetBytes('legacy.xls', bytes),
      throwsFormatException,
    );
  });

  test(
    'preserves rich text, precision, small numbers and date/time values',
    () {
      final bytes = workbookBytes((book) {
        book['Sheet1'].appendRow([
          TextCellValue.span(
            TextSpan(
              children: [
                TextSpan(text: 'Rich '),
                TextSpan(text: 'text'),
              ],
            ),
          ),
          DoubleCellValue(0.123456789),
          DoubleCellValue(1e-7),
          DateTimeCellValue(
            year: 2026,
            month: 9,
            day: 28,
            hour: 13,
            minute: 14,
            second: 15,
          ),
        ]);
      });
      expect(parseExcel(bytes).first, [
        'Rich text',
        '0.123456789',
        '0.0000001',
        '2026-09-28 13:14:15',
      ]);
    },
  );

  test(
    'CSV handles quoted newlines, escaped quotes, BOM and semicolons in comma CSV',
    () {
      final rows = parseCsv(
        '\uFEFFItem,Amount\r\n"First line\nSecond ""quoted"" line; note",100\r\n',
      );
      expect(rows, [
        ['Item', 'Amount'],
        ['First line\nSecond "quoted" line; note', '100'],
      ]);
    },
  );

  test('CSV selects one delimiter and normalizes semicolon decimal values', () {
    expect(tableFrom(parseCsv('Item;Amount\nWidget;12,50')).subtotal, 12.5);
    expect(parseCsv('Item\tAmount\nWidget\t5'), [
      ['Item', 'Amount'],
      ['Widget', '5'],
    ]);
    expect(() => parseCsv('Item,Amount\n"unclosed,10'), throwsFormatException);
    expect(
      () => parseCsv('Item,Amount\n"closed"junk,10'),
      throwsFormatException,
    );
  });

  test('short first rows do not silently truncate wider data rows', () {
    final table = tableFrom(parseCsv('Title\nWidget,10,20'));
    expect(table.headers, ['Title', 'Column 2', 'Column 3']);
    expect(table.rows.single, ['Widget', '10', '20']);
  });

  test('rejects files over the limits and reserved literal merge markers', () {
    expect(
      () => parseExcel(Uint8List(10 * 1024 * 1024 + 1)),
      throwsFormatException,
    );
    expect(() => parseCsv('Item,Amount\n<<,10'), throwsFormatException);
    final large = workbookBytes(
      (book) => book['Sheet1'].cell(CellIndex.indexByString('A10001')).value =
          IntCellValue(1),
    );
    expect(() => parseExcel(large), throwsFormatException);
    expect(() => tableFrom([]), throwsFormatException);
    expect(
      () => tableFrom([
        ['Item', 'Amount'],
      ]),
      throwsFormatException,
    );
  });

  test('imports multiple sheets independently', () {
    final bytes = workbookBytes((book) {
      book['Sheet1'].appendRow([TextCellValue('One')]);
      book['Other'].appendRow([TextCellValue('Two')]);
    });
    final sheets = ExcelImportService.parseSpreadsheetBytes(
      'multiple.xlsx',
      bytes,
    );
    expect(sheets.keys, containsAll(['Sheet1', 'Other']));
    expect(sheets['Other'], [
      ['Two'],
    ]);
  });

  test(
    'exports an imported merged workbook to PDF with the correct subtotal',
    () async {
      final table = tableFrom(parseExcel(mergedWorkbookBytes()));
      final quote = Quote(isCustomTable: true, customTable: table);
      expect(quote.subtotal, 150);
      final pdf = await PdfService.quote(
        Organization(name: 'Import test', currency: 'USD'),
        quote,
      );
      expect(ascii.decode(pdf.take(5).toList()), '%PDF-');
    },
  );
}
