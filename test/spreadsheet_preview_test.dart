import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:business_saas/models/models.dart';
import 'package:business_saas/services/table_layout/spreadsheet_preview_layout.dart';
import 'package:business_saas/widgets/spreadsheet_preview.dart';

Future<void> showPreview(WidgetTester tester, CustomTable table) =>
    tester.pumpWidget(
      MaterialApp(
        home: Scaffold(
          body: SizedBox(
            width: 420,
            height: 360,
            child: SpreadsheetPreview(table: table),
          ),
        ),
      ),
    );

void main() {
  testWidgets(
    'all rows and columns are reachable while headers and row numbers stay fixed',
    (tester) async {
      final table = CustomTable(
        headers: List.generate(20, (column) => 'Header $column'),
        rows: List.generate(
          1000,
          (row) => List.generate(20, (column) => 'row $row col $column'),
        ),
      );
      await showPreview(tester, table);
      final header = find.byKey(const ValueKey('preview_header_0'));
      final headerTop = tester.getTopLeft(header).dy;
      final firstCell = find.byKey(const ValueKey('preview_1_0'));
      final x = tester.getTopLeft(firstCell).dx;
      expect(find.text('row 999 col 19'), findsNothing);
      // The entire 20,000-cell source is indexed, but only visible cells exist as
      // widgets. This also catches a regression to a giant eager Stack.
      expect(find.byType(InkWell).evaluate().length, lessThan(150));
      await tester.dragFrom(
        tester.getTopLeft(
              find.byKey(const ValueKey('spreadsheet_vertical_scroll')),
            ) +
            const Offset(200, 120),
        const Offset(0, -180),
      );
      await tester.pumpAndSettle();
      expect(tester.getTopLeft(header).dy, headerTop);
      expect(find.text('row 0 col 0'), findsNothing);
      await tester.tap(find.byTooltip('Go to last row'));
      await tester.pumpAndSettle();
      expect(find.text('row 999 col 0'), findsOneWidget);
      final lastRowNumber = find.text('1001');
      final gutterX = tester.getTopLeft(lastRowNumber).dx;
      final horizontal = tester
          .widget<SingleChildScrollView>(
            find.byKey(const ValueKey('spreadsheet_horizontal_scroll')),
          )
          .controller!;
      await tester.drag(
        find.byKey(const ValueKey('spreadsheet_horizontal_scroll')),
        const Offset(-220, 0),
      );
      await tester.pumpAndSettle();
      expect(horizontal.offset, greaterThan(0));
      horizontal.jumpTo(horizontal.position.maxScrollExtent);
      await tester.pumpAndSettle();
      expect(find.text('row 999 col 19'), findsOneWidget);
      expect(tester.getTopLeft(lastRowNumber).dx, gutterX);
      expect(
        tester.getTopLeft(find.byKey(const ValueKey('preview_1000_19'))).dx,
        greaterThanOrEqualTo(x),
      );
      expect(find.byType(Scrollbar).evaluate().length, 2);
      expect(tester.takeException(), isNull);
    },
  );

  testWidgets('full cell values can be opened and selected', (tester) async {
    final longText = List.generate(
      20,
      (i) => 'Detailed specification line $i',
    ).join('\n');
    await showPreview(
      tester,
      CustomTable(
        headers: ['Description'],
        rows: [
          [longText],
        ],
      ),
    );
    await tester.tap(find.byKey(const ValueKey('preview_1_0')));
    await tester.pumpAndSettle();
    expect(find.text('A2'), findsOneWidget);
    expect(
      tester.widget<SelectableText>(find.byType(SelectableText)).data,
      longText,
    );
    expect(tester.takeException(), isNull);
  });

  testWidgets(
    'merges that extend beyond five rows remain visible with offscreen anchors',
    (tester) async {
      final table = CustomTable(
        headers: ['Scope', 'Amount'],
        rows: [
          ['Long merged scope', '1'],
          for (var i = 1; i < 12; i++) ['^^', '$i'],
          ['Next item', '20'],
        ],
      );
      await showPreview(tester, table);
      final vertical = tester
          .widget<SingleChildScrollView>(
            find.byKey(const ValueKey('spreadsheet_vertical_scroll')),
          )
          .controller!;
      vertical.jumpTo(300);
      await tester.pumpAndSettle();
      final cell = find.byKey(const ValueKey('preview_1_0'));
      expect(cell, findsOneWidget);
      expect(tester.getSize(cell).height, 12 * 44);
      final viewport = tester.getRect(
        find.byKey(const ValueKey('spreadsheet_vertical_scroll')),
      );
      await tester.tapAt(viewport.topLeft + const Offset(80, 20));
      await tester.pumpAndSettle();
      expect(find.text('A2:A13'), findsOneWidget);
      expect(find.byType(SelectableText), findsOneWidget);
      expect(tester.takeException(), isNull);
    },
  );

  testWidgets('switching to a smaller sheet resets both scroll positions', (
    tester,
  ) async {
    final large = CustomTable(
      headers: List.filled(12, 'Header'),
      rows: List.generate(100, (_) => List.filled(12, 'Data')),
    );
    await showPreview(tester, large);
    final vertical = tester
        .widget<SingleChildScrollView>(
          find.byKey(const ValueKey('spreadsheet_vertical_scroll')),
        )
        .controller!;
    final horizontal = tester
        .widget<SingleChildScrollView>(
          find.byKey(const ValueKey('spreadsheet_horizontal_scroll')),
        )
        .controller!;
    vertical.jumpTo(vertical.position.maxScrollExtent);
    horizontal.jumpTo(horizontal.position.maxScrollExtent);
    await tester.pumpAndSettle();
    await showPreview(
      tester,
      CustomTable(
        headers: ['Small'],
        rows: [
          ['Only row'],
        ],
      ),
    );
    await tester.pumpAndSettle();
    expect(vertical.offset, 0);
    expect(horizontal.offset, 0);
    expect(find.text('Only row'), findsOneWidget);
    expect(tester.takeException(), isNull);
  });

  test('merge index retains rectangular anchors at any covered row', () {
    final layout = SpreadsheetPreviewLayout(
      CustomTable(
        headers: ['A', 'B', 'C'],
        rows: [
          ['Anchor', '<<', '1'],
          ['^^', '<<', '2'],
          ['^^', '<<', '3'],
        ],
      ),
    );
    expect(layout.mergedRanges, 1);
    final anchor = layout
        .visibleCells(2, 2)
        .firstWhere((cell) => cell.column == 0);
    expect(anchor.text, 'Anchor');
    expect(anchor.row, 0);
    expect(anchor.rowSpan, 3);
    expect(anchor.columnSpan, 2);
    expect(SpreadsheetPreviewLayout.columnName(26), 'AA');
  });
}
