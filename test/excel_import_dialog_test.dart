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
      if (find.byType(CircularProgressIndicator).evaluate().isEmpty) return;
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
      const Size(280, 88),
    );
    expect(find.byKey(const ValueKey('preview_2_0')), findsNothing);
    expect(tester.takeException(), isNull);
  });

  for (final size in [const Size(360, 640), const Size(1440, 900)]) {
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
      expect(
        tester.widget<SwitchListTile>(find.byType(SwitchListTile)).value,
        isFalse,
      );
      expect(find.text('Merged heading'), findsOneWidget);
      await tester.tap(find.byType(SwitchListTile));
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
    await tester.tap(find.text('Append to existing table'));
    await tester.pumpAndSettle();
    expect(existing.rows, [
      ['Old', '', '5'],
    ]);
    await tester.tap(find.byIcon(Icons.close));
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
}
