// Large tables must stay responsive: big ones are built lazily, cells are plain text until clicked, and typing in a cell
// refreshes only the totals.
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';

import 'package:business_saas/models/models.dart';
import 'package:business_saas/widgets/common.dart';

CustomTable _table(int rows) => CustomTable(
      headers: ['Item', 'Qty', 'Rate', 'Amount'],
      rows: [for (var i = 0; i < rows; i++) ['Item $i', '1', '10', '']],
      amountColumnIndex: 3,
      quantityColumnIndex: 1,
      rateColumnIndex: 2,
    );

class _Harness {
  int fullChanges = 0;
  int cellChanges = 0;
}

Future<_Harness> _pump(WidgetTester tester, CustomTable table, {bool lightCallback = true, Size size = const Size(1300, 1000)}) async {
  await tester.binding.setSurfaceSize(size);
  addTearDown(() => tester.binding.setSurfaceSize(null));
  final h = _Harness();
  await tester.pumpWidget(MaterialApp(
    home: Scaffold(
      body: SingleChildScrollView(
        child: LineItemsSection(
          isCustomTable: true,
          currencySymbol: '₹',
          items: [LineItem()],
          getAllTables: () => [table],
          onModeChanged: (_) {},
          onTablesChanged: (_) {},
          onChanged: () => h.fullChanges++,
          onCellsChanged: lightCallback ? () => h.cellChanges++ : null,
        ),
      ),
    ),
  ));
  await tester.pumpAndSettle();
  return h;
}

int _textFields(WidgetTester tester) => find.byType(TextField).evaluate().length;

/// Clicks the cell that shows [shown] (the first match) and types [replacement] into the text box it turns into.
Future<void> _edit(WidgetTester tester, String shown, String replacement) async {
  await tester.tap(find.text(shown).first);
  await tester.pumpAndSettle();
  await tester.enterText(find.widgetWithText(TextField, shown), replacement);
  await tester.pump();
}

void main() {
  group('building the table', () {
    testWidgets('a small table shows every row, as plain text, with no inner scroll area', (tester) async {
      await _pump(tester, _table(10));
      expect(find.text('Item 0'), findsOneWidget);
      expect(find.text('Item 9'), findsOneWidget, reason: 'every row of a small table is on screen');
      expect(find.byType(ListView), findsNothing, reason: 'no inner scroll area for a small table');
    });

    testWidgets('cells are plain text until one is clicked; then exactly that cell becomes a text box', (tester) async {
      await _pump(tester, _table(10));
      final before = _textFields(tester);
      expect(find.widgetWithText(TextField, 'Item 4'), findsNothing, reason: 'a cell at rest is not a text box');
      await tester.tap(find.text('Item 4'));
      await tester.pumpAndSettle();
      expect(find.widgetWithText(TextField, 'Item 4'), findsOneWidget);
      expect(_textFields(tester), before + 1, reason: 'one text box for the active cell, none for the other 39 cells');
    });

    testWidgets('a big table builds only the rows near the visible part, not all of them', (tester) async {
      await _pump(tester, _table(400));
      final built = find.textContaining('Item ').evaluate().length;
      expect(built, greaterThan(3), reason: "some rows are built");
      expect(built, lessThan(400), reason: 'an eager build would create 400 rows; got $built');
      expect(find.text('Item 0'), findsOneWidget);
      expect(find.text('Item 399'), findsNothing, reason: 'the last row is not built until scrolled to');
      expect(_textFields(tester), lessThan(10), reason: 'no row owns a text box until a cell is clicked');
    });

    testWidgets('scrolling a big table reaches the last row', (tester) async {
      await _pump(tester, _table(400));
      for (var i = 0; i < 60 && find.text('Item 399').evaluate().isEmpty; i++) {
        await tester.drag(find.byType(ListView), const Offset(0, -2000));
        await tester.pump();
      }
      expect(find.text('Item 399'), findsOneWidget);
      expect(find.textContaining('Item ').evaluate().length, lessThan(400), reason: 'rows that scrolled away are released again');
    });

    testWidgets('rows keep their text after being scrolled out of view and back', (tester) async {
      final table = _table(400);
      await _pump(tester, table);
      await _edit(tester, 'Item 3', 'Edited three');
      for (var i = 0; i < 6; i++) {
        await tester.drag(find.byType(ListView), const Offset(0, -2000));
        await tester.pump();
      }
      expect(find.text('Edited three'), findsNothing);
      for (var i = 0; i < 6; i++) {
        await tester.drag(find.byType(ListView), const Offset(0, 2000));
        await tester.pump();
      }
      expect(table.rows[3][0], 'Edited three', reason: 'the data lives in the table, not in the widgets');
      expect(find.text('Edited three'), findsOneWidget);
    });
  });

  group('editing a cell', () {
    testWidgets('reports through the light callback, not the full one', (tester) async {
      final table = _table(5);
      final h = await _pump(tester, table);
      await _edit(tester, '1', '3');
      expect(h.cellChanges, greaterThan(0));
      expect(h.fullChanges, 0, reason: 'typing in a cell must not ask the whole screen to rebuild');
      expect(table.rows[0][1], '3');
    });

    testWidgets('falls back to the full callback for callers that give no light one', (tester) async {
      final h = await _pump(tester, _table(5), lightCallback: false);
      await _edit(tester, '1', '3');
      expect(h.fullChanges, greaterThan(0));
    });

    testWidgets('the table subtotal in the footer follows the edit by itself', (tester) async {
      final table = _table(5); // five rows of 1 x 10
      await _pump(tester, table);
      expect(find.text('₹50.00'), findsOneWidget);
      await _edit(tester, '1', '3'); // first row becomes 3 x 10
      expect(find.text('₹70.00'), findsOneWidget);
    });

    testWidgets('a big table keeps its footer subtotal current too', (tester) async {
      final table = _table(400); // 400 x 10
      await _pump(tester, table);
      expect(find.text('₹4,000.00'), findsOneWidget);
      await _edit(tester, '1', '2');
      expect(find.text('₹4,010.00'), findsOneWidget);
    });
  });
}
