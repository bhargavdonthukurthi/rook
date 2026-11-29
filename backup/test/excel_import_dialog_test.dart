import 'dart:convert';
import 'dart:typed_data';

import 'package:excel/excel.dart' as excel;
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:business_saas/models/models.dart';
import 'package:business_saas/screens/custom_table_config_screen.dart';
import 'package:business_saas/services/excel_import_service.dart';
import 'package:business_saas/widgets/spreadsheet_preview.dart';

import 'helpers/spreadsheet_fixture.dart';

Future<void> loadDialog(
  WidgetTester tester,
  Uint8List bytes, {
  CustomTable? current,
}) async {
  await tester.runAsync(() async {
    await tester.pumpWidget(
      MaterialApp(
        home: ExcelImportDialog(
          fileName: 'items.xlsx',
          fileBytes: bytes,
          currentTable: current,
        ),
      ),
    );
    for (var i = 0; i < 100; i++) {
      await Future<void>.delayed(const Duration(milliseconds: 20));
      await tester.pump();
      if (find.byKey(const ValueKey('import_loading')).evaluate().isEmpty) {
        return;
      }
    }
  });
  await tester.pumpAndSettle();
}

void main() {
  testWidgets('preview draws one cell over a rectangular merge', (
    tester,
  ) async {
    final rows = ExcelImportService.parseSpreadsheetBytes(
      'items.xlsx',
      mergedWorkbookBytes(),
    )['Sheet1']!;
    final table = ExcelImportService.buildCustomTable(
      rawRows: rows,
      firstRowIsHeader: true,
    );
    await tester.pumpWidget(
      MaterialApp(
        home: Scaffold(body: SpreadsheetPreview(table: table)),
      ),
    );
    expect(find.text('<<'), findsNothing);
    expect(find.text('^^'), findsNothing);
    expect(find.text('Rectangle'), findsOneWidget);
    expect(
      tester.getSize(find.byKey(const ValueKey('preview_1_0'))),
      Size(
        tester.getSize(find.byKey(const ValueKey('preview_header_0'))).width +
            tester
                .getSize(find.byKey(const ValueKey('preview_header_1')))
                .width,
        88,
      ),
    );
    expect(find.byKey(const ValueKey('preview_2_0')), findsNothing);
    expect(tester.takeException(), isNull);
  });

  for (final size in [
    const Size(320, 568),
    const Size(360, 640),
    const Size(640, 360),
    const Size(1440, 900),
  ]) {
    testWidgets('merged import loads and previews without overflow at $size', (
      tester,
    ) async {
      tester.view.physicalSize = size;
      tester.view.devicePixelRatio = 1;
      addTearDown(tester.view.resetPhysicalSize);
      addTearDown(tester.view.resetDevicePixelRatio);
      await loadDialog(tester, mergedWorkbookBytes());
      expect(find.byType(SpreadsheetPreview), findsOneWidget);
      expect(find.text('Rectangle'), findsOneWidget);
      expect(
        tester.widget<FilledButton>(find.byType(FilledButton)).onPressed,
        isNotNull,
      );
      expect(tester.takeException(), isNull);
    });
  }

  testWidgets(
    'merged heading defaults to body and cannot be cut off by header toggle',
    (tester) async {
      final bytes = workbookBytes((book) {
        final sheet = book['Sheet1'];
        sheet.appendRow([excel.TextCellValue('Merged heading'), null]);
        sheet.appendRow([excel.TextCellValue('Work'), excel.IntCellValue(10)]);
        sheet.merge(
          excel.CellIndex.indexByString('A1'),
          excel.CellIndex.indexByString('B1'),
        );
      });
      await loadDialog(tester, bytes);
      await tester.tap(find.text('Import options'));
      await tester.pumpAndSettle();
      expect(
        tester.widget<SwitchListTile>(find.byType(SwitchListTile)).value,
        isFalse,
      );
      expect(find.text('Merged heading'), findsOneWidget);
      await tester.tap(find.byType(SwitchListTile));
      await tester.pumpAndSettle();
      await tester.tap(find.byTooltip('Close options'));
      await tester.pumpAndSettle();
      expect(
        find.textContaining('Turn off the column headers option'),
        findsOneWidget,
      );
      expect(
        tester.widget<FilledButton>(find.byType(FilledButton)).onPressed,
        isNull,
      );
    },
  );

  testWidgets('bad workbook shows an error and disables import', (
    tester,
  ) async {
    await loadDialog(
      tester,
      Uint8List.fromList(utf8.encode('invalid workbook')),
    );
    expect(find.textContaining('could not be read'), findsOneWidget);
    expect(
      tester.widget<FilledButton>(find.byType(FilledButton)).onPressed,
      isNull,
    );
    expect(tester.takeException(), isNull);
  });

  testWidgets('cancel leaves existing table untouched', (tester) async {
    final existing = CustomTable(
      headers: ['Description', 'Detail', 'Amount'],
      rows: [
        ['Old', '', '5'],
      ],
      amountColumnIndex: 2,
    );
    await loadDialog(tester, mergedWorkbookBytes(), current: existing);
    await tester.tap(find.text('Import options'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Append to existing table'));
    await tester.pumpAndSettle();
    expect(existing.rows, [
      ['Old', '', '5'],
    ]);
    await tester.tap(find.byTooltip('Close options'));
    await tester.pumpAndSettle();
    await tester.tap(find.byTooltip('Cancel import'));
    await tester.pumpAndSettle();
    expect(existing.rows, [
      ['Old', '', '5'],
    ]);
  });

  testWidgets(
    'table configuration keeps a missing amount column unset on save',
    (tester) async {
      final table = CustomTable(
        headers: ['Item', 'Reference'],
        rows: [
          ['Work', '2026-0042'],
        ],
      );
      await tester.pumpWidget(
        MaterialApp(home: CustomTableConfigScreen(table: table)),
      );
      await tester.pumpAndSettle();
      await tester.tap(find.text('Apply Table Settings'));
      await tester.pumpAndSettle();
      expect(table.amountColumnIndex, isNull);
      expect(table.subtotal, 0);
    },
  );
  testWidgets(
    'summary exposes row counts, merges, amount mapping and subtotal',
    (tester) async {
      await loadDialog(tester, mergedWorkbookBytes());
      expect(
        find.textContaining('5 rows · 3 columns · 3 merged ranges'),
        findsOneWidget,
      );
      expect(find.textContaining('Imported subtotal: 150.00'), findsOneWidget);
      expect(find.text('Import 5 rows'), findsOneWidget);
    },
  );

  testWidgets(
    'append validation keeps the source data visible for inspection',
    (tester) async {
      final current = CustomTable(
        headers: ['Old', 'Different', 'Headers', 'Amount'],
        rows: [
          ['', '', '', ''],
        ],
        amountColumnIndex: 3,
      );
      await loadDialog(tester, mergedWorkbookBytes(), current: current);
      await tester.tap(find.text('Import options'));
      await tester.pumpAndSettle();
      await tester.tap(find.text('Append to existing table'));
      await tester.pumpAndSettle();
      await tester.tap(find.byTooltip('Close options'));
      await tester.pumpAndSettle();
      expect(find.byType(SpreadsheetPreview), findsOneWidget);
      expect(find.text('Rectangle'), findsOneWidget);
      expect(find.textContaining('columns must match'), findsOneWidget);
      expect(
        tester.widget<FilledButton>(find.byType(FilledButton)).onPressed,
        isNull,
      );
      expect(tester.takeException(), isNull);
    },
  );

  testWidgets('amount column selection updates review totals', (tester) async {
    final bytes = workbookBytes((book) {
      book['Sheet1'].appendRow([
        excel.TextCellValue('Item'),
        excel.TextCellValue('Charge'),
      ]);
      book['Sheet1'].appendRow([
        excel.TextCellValue('Work'),
        excel.IntCellValue(75),
      ]);
    });
    await loadDialog(tester, bytes);
    expect(find.textContaining('Amount column: None'), findsOneWidget);
    await tester.tap(find.text('Import options'));
    await tester.pumpAndSettle();
    final picker = find.byType(DropdownButtonFormField<int>);
    await tester.ensureVisible(picker);
    await tester.tap(picker);
    await tester.pumpAndSettle();
    await tester.tap(find.text('B · Charge').last);
    await tester.pumpAndSettle();
    await tester.tap(find.byTooltip('Close options'));
    await tester.pumpAndSettle();
    expect(find.textContaining('Imported subtotal: 75.00'), findsOneWidget);
    expect(
      tester
          .widget<SpreadsheetPreview>(find.byType(SpreadsheetPreview))
          .table
          .amountColumnIndex,
      1,
    );
  });

  testWidgets('possible subtotal rows are identified before applying', (
    tester,
  ) async {
    final bytes = workbookBytes((book) {
      for (final row in [
        ['Item', 'Amount'],
        ['Work', '10'],
        ['Subtotal', '10'],
      ]) {
        book['Sheet1'].appendRow(row.map(excel.TextCellValue.new).toList());
      }
    });
    await loadDialog(tester, bytes);
    expect(find.textContaining('Possible total rows: 3.'), findsOneWidget);
    expect(find.textContaining('Imported subtotal: 20.00'), findsOneWidget);
  });
  testWidgets(
    'import returns every reviewed row rather than a visible-page subset',
    (tester) async {
      final bytes = workbookBytes((book) {
        book['Sheet1'].appendRow([
          excel.TextCellValue('Item'),
          excel.TextCellValue('Amount'),
        ]);
        for (var i = 0; i < 30; i++) {
          book['Sheet1'].appendRow([
            excel.TextCellValue('Item $i'),
            excel.IntCellValue(7),
          ]);
        }
      });
      CustomTable? result;
      await tester.pumpWidget(
        MaterialApp(
          home: Builder(
            builder: (context) => Scaffold(
              body: TextButton(
                child: const Text('Open import'),
                onPressed: () async {
                  result = await showDialog<CustomTable>(
                    context: context,
                    builder: (_) => ExcelImportDialog(
                      fileName: 'items.xlsx',
                      fileBytes: bytes,
                    ),
                  );
                },
              ),
            ),
          ),
        ),
      );
      await tester.tap(find.text('Open import'));
      await tester.runAsync(() async {
        for (var i = 0; i < 100; i++) {
          await Future<void>.delayed(const Duration(milliseconds: 20));
          await tester.pump();
          if (find.byKey(const ValueKey('import_loading')).evaluate().isEmpty) {
            break;
          }
        }
      });
      await tester.pumpAndSettle();
      expect(find.textContaining('Imported subtotal: 210.00'), findsOneWidget);
      await tester.tap(find.text('Import 30 rows'));
      await tester.pumpAndSettle();
      expect(result!.rows.length, 30);
      expect(result!.rows.last, ['Item 29', '7']);
      expect(result!.subtotal, 210);
    },
  );
}
