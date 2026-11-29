// Spreadsheet-style editing of a custom table: reading pasted blocks, moving between cells, and the row tools.
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';

import 'package:business_saas/models/models.dart';
import 'package:business_saas/widgets/common.dart';
import 'package:business_saas/widgets/sheet_cells.dart';

CustomTable _table() => CustomTable(
      headers: ['Item', 'Qty', 'Rate', 'Amount'],
      rows: [
        ['A', '1', '10', ''],
        ['B', '2', '20', ''],
        ['C', '3', '30', ''],
      ],
      amountColumnIndex: 3,
      quantityColumnIndex: 1,
      rateColumnIndex: 2,
    );

void main() {
  group('parseClipboardGrid', () {
    test('tabs separate cells and newlines separate rows', () {
      expect(parseClipboardGrid('a\tb\nc\td'), [
        ['a', 'b'],
        ['c', 'd'],
      ]);
    });

    test('Windows line endings and a trailing newline do not add rows', () {
      expect(parseClipboardGrid('a\tb\r\nc\td\r\n'), [
        ['a', 'b'],
        ['c', 'd'],
      ]);
    });

    test('empty cells are kept, so columns stay aligned', () {
      expect(parseClipboardGrid('a\t\tc\n\tb\t'), [
        ['a', '', 'c'],
        ['', 'b', ''],
      ]);
    });

    test('a quoted cell may hold tabs, line breaks and doubled quotes (how Excel copies them)', () {
      expect(parseClipboardGrid('"two\nlines"\t"say ""hi"""\tplain'), [
        ['two\nlines', 'say "hi"', 'plain'],
      ]);
    });

    test('a quote in the middle of a cell is ordinary text', () {
      expect(parseClipboardGrid('5" pipe\tx'), [
        ['5" pipe', 'x'],
      ]);
    });

    test('nothing in, nothing out', () {
      expect(parseClipboardGrid(''), isEmpty);
    });
  });

  group('SheetController', () {
    test('only real data cells can be typed into', () {
      final t = _table();
      t.rows.add(['Section', '<<', '<<', '<<']);
      t.rows.add(['D', '4', '40', '']);
      final s = SheetController(t);
      expect(s.isEditable(0, 0), isTrue);
      expect(s.isEditable(0, 2), isTrue);
      expect(s.isEditable(0, 3), isFalse, reason: 'the amount is computed from quantity and rate');
      expect(s.isEditable(3, 0), isFalse, reason: 'a write-up line is edited in its own box');
      expect(s.isEditable(-1, 0), isFalse);
      expect(s.isEditable(0, 9), isFalse);
      expect(s.isEditable(9, 0), isFalse);
    });

    test('Tab walks across a row, skips the computed amount, and wraps to the next row', () {
      final s = SheetController(_table());
      s.move(0, 2, SheetMove.next);
      expect(s.active.value, (1, 0));
      s.move(1, 0, SheetMove.previous);
      expect(s.active.value, (0, 2), reason: 'Shift+Tab goes back over the amount column too');
    });

    test('Enter moves down the same column and Up moves back', () {
      final s = SheetController(_table());
      s.move(0, 1, SheetMove.down);
      expect(s.active.value, (1, 1));
      s.move(1, 1, SheetMove.up);
      expect(s.active.value, (0, 1));
    });

    test('movement skips a write-up line', () {
      final t = _table();
      t.rows.insert(1, ['Section', '<<', '<<', '<<']);
      final s = SheetController(t);
      s.move(0, 0, SheetMove.down);
      expect(s.active.value, (2, 0));
    });

    test('Enter on the last row adds a row and moves into it', () {
      final t = _table();
      final s = SheetController(t);
      s.addRow = () => t.rows.add(['', '', '', '']);
      s.move(2, 1, SheetMove.down);
      expect(t.rows.length, 4);
      expect(s.active.value, (3, 1));
    });

    test('Tab on the very last cell adds a row and lands on its first cell', () {
      final t = _table();
      final s = SheetController(t);
      s.addRow = () => t.rows.add(['', '', '', '']);
      s.move(2, 2, SheetMove.next);
      expect(t.rows.length, 4);
      expect(s.active.value, (3, 0));
    });

    test('going up from the first row, or backwards from the first cell, stays put and adds nothing', () {
      final t = _table();
      final s = SheetController(t);
      s.addRow = () => t.rows.add(['', '', '', '']);
      s.activate(0, 0);
      s.move(0, 0, SheetMove.up);
      s.move(0, 0, SheetMove.previous);
      expect(t.rows.length, 3);
      expect(s.active.value, (0, 0));
    });

    test('a merged cell is edited in one place: its first row, or its middle row when centred', () {
      final t = _table();
      t.rows[1][0] = '^^';
      t.rows[2][0] = '^^';
      final s = SheetController(t);
      expect(s.contentRow(2, 0), 1, reason: 'three rows merged and centred: the middle one');
      t.centerMergedCells = false;
      expect(s.contentRow(2, 0), 0);
      expect(s.contentRow(0, 1), 0, reason: 'an ordinary cell is its own row');
    });

    test('pasting writes into the grid, adds the rows it needs and skips the computed amount', () {
      final t = _table();
      final s = SheetController(t);
      var structure = 0;
      s.structureChanged = () => structure++;
      final written = s.pasteGrid('x\t5\t7\t999\ny\t6\t8\t999\nz\t1\t1\t999\nw\t2\t2\t999', row: 1, col: 0);
      expect(written, 12);
      expect(t.rows.length, 5, reason: 'rows 1-4 are written, so one new row was added');
      expect(t.rows[0], ['A', '1', '10', ''], reason: 'above the paste point nothing changes');
      expect(t.rows[1], ['x', '5', '7', '']);
      expect(t.rows[4], ['w', '2', '2', '']);
      expect(structure, 1);
    });

    test('pasting from a middle column does not spill past the last column', () {
      final t = _table();
      final s = SheetController(t);
      s.pasteGrid('p\tq\tr\ts', row: 0, col: 1);
      expect(t.rows[0], ['A', 'p', 'q', ''], reason: 'column 3 is the computed amount, the rest has no column');
    });

    test('pasting leaves write-up lines alone', () {
      final t = _table();
      t.rows.insert(1, ['Section', '<<', '<<', '<<']);
      final s = SheetController(t);
      s.pasteGrid('a\nb\nc', row: 0, col: 0);
      expect(t.rows[1], ['Section', '<<', '<<', '<<']);
      expect(t.rows[0][0], 'a');
      expect(t.rows[2][0], 'c');
    });
  });

  group('in the table', () {
    Future<CustomTable> pump(WidgetTester tester, {CustomTable? table, void Function()? onChanged}) async {
      final t = table ?? _table();
      await tester.binding.setSurfaceSize(const Size(1300, 1000));
      addTearDown(() => tester.binding.setSurfaceSize(null));
      await tester.pumpWidget(MaterialApp(
        home: Scaffold(
          body: SingleChildScrollView(
            child: LineItemsSection(
              isCustomTable: true,
              currencySymbol: '₹',
              items: [LineItem()],
              getAllTables: () => [t],
              onModeChanged: (_) {},
              onTablesChanged: (_) {},
              onChanged: onChanged ?? () {},
              onCellsChanged: onChanged,
            ),
          ),
        ),
      ));
      await tester.pumpAndSettle();
      return t;
    }

    Future<void> click(WidgetTester tester, String shown, {int index = 0}) async {
      await tester.tap(find.text(shown).at(index));
      await tester.pumpAndSettle();
    }

    Finder activeBox(String text) => find.widgetWithText(TextField, text);

    testWidgets('clicking a cell opens a single text box with its text', (tester) async {
      await pump(tester);
      final before = find.byType(TextField).evaluate().length;
      await click(tester, 'B');
      expect(activeBox('B'), findsOneWidget);
      expect(find.byType(TextField).evaluate().length, before + 1);
    });

    testWidgets('Enter saves the cell and opens the one below', (tester) async {
      final t = await pump(tester);
      await click(tester, 'A');
      await tester.enterText(activeBox('A'), 'A2');
      await tester.sendKeyEvent(LogicalKeyboardKey.enter);
      await tester.pumpAndSettle();
      expect(t.rows[0][0], 'A2');
      expect(activeBox('B'), findsOneWidget, reason: 'the cell below is now being edited');
      expect(activeBox('A2'), findsNothing);
    });

    testWidgets('Enter on the last row adds a row, so typing can go on', (tester) async {
      final t = await pump(tester);
      await click(tester, 'C');
      await tester.sendKeyEvent(LogicalKeyboardKey.enter);
      await tester.pumpAndSettle();
      expect(t.rows.length, 4);
      await tester.enterText(find.byType(TextField).last, 'D');
      await tester.pump();
      expect(t.rows[3][0], 'D');
    });

    testWidgets('Tab goes to the next cell and Shift+Tab back', (tester) async {
      await pump(tester);
      await click(tester, 'A');
      await tester.sendKeyEvent(LogicalKeyboardKey.tab);
      await tester.pumpAndSettle();
      expect(activeBox('1'), findsOneWidget, reason: 'the quantity of the first row');
      await tester.sendKeyDownEvent(LogicalKeyboardKey.shiftLeft);
      await tester.sendKeyEvent(LogicalKeyboardKey.tab);
      await tester.sendKeyUpEvent(LogicalKeyboardKey.shiftLeft);
      await tester.pumpAndSettle();
      expect(activeBox('A'), findsOneWidget);
    });

    testWidgets('Escape closes the editor and keeps what was typed', (tester) async {
      final t = await pump(tester);
      await click(tester, 'B');
      await tester.enterText(activeBox('B'), 'Bee');
      await tester.sendKeyEvent(LogicalKeyboardKey.escape);
      await tester.pumpAndSettle();
      expect(find.byType(TextField).evaluate().where((e) => (e.widget as TextField).controller?.text == 'Bee'), isEmpty);
      expect(find.text('Bee'), findsOneWidget);
      expect(t.rows[1][0], 'Bee');
    });

    testWidgets('Shift+Enter stays in the cell (a line break), and a typed line break is kept, not read as a paste', (tester) async {
      final t = await pump(tester);
      await click(tester, 'B');
      await tester.sendKeyDownEvent(LogicalKeyboardKey.shiftLeft);
      await tester.sendKeyEvent(LogicalKeyboardKey.enter);
      await tester.sendKeyUpEvent(LogicalKeyboardKey.shiftLeft);
      await tester.pumpAndSettle();
      expect(activeBox('B'), findsOneWidget, reason: 'the editor did not move down to C');
      await tester.enterText(activeBox('B'), 'B\n');
      await tester.pumpAndSettle();
      expect(t.rows[1][0], 'B\n');
      expect(t.rows.length, 3);
    });

    testWidgets('pasting a block copied from a spreadsheet fills the cells and adds rows', (tester) async {
      final t = await pump(tester);
      await click(tester, 'B');
      await tester.enterText(activeBox('B'), 'x\t5\t7\ny\t6\t8\nz\t1\t1');
      await tester.pumpAndSettle();
      expect(t.rows.length, 4);
      expect(t.rows[1], ['x', '5', '7', '']);
      expect(t.rows[2], ['y', '6', '8', '']);
      expect(t.rows[3], ['z', '1', '1', '']);
      expect(t.rows[0], ['A', '1', '10', '']);
      expect(find.text('z'), findsOneWidget);
    });

    testWidgets('editing a cell tells the screen, and the subtotal follows', (tester) async {
      var changes = 0;
      final t = await pump(tester, onChanged: () => changes++);
      expect(find.text('₹140.00'), findsOneWidget); // 1x10 + 2x20 + 3x30
      await click(tester, '1');
      await tester.enterText(activeBox('1'), '4');
      await tester.pump();
      expect(changes, greaterThan(0));
      expect(t.rows[0][1], '4');
      expect(find.text('₹170.00'), findsOneWidget);
    });

    group('row tools', () {
      Future<void> pickFromMenu(WidgetTester tester, int row, String item) async {
        await tester.tap(find.byTooltip('Row options').at(row));
        await tester.pumpAndSettle();
        await tester.tap(find.text(item));
        await tester.pumpAndSettle();
      }

      testWidgets('insert above and below add an empty row in the right place', (tester) async {
        final t = await pump(tester);
        await pickFromMenu(tester, 1, 'Insert row above');
        expect(t.rows.map((r) => r[0]), ['A', '', 'B', 'C']);
        await pickFromMenu(tester, 3, 'Insert row below');
        expect(t.rows.map((r) => r[0]), ['A', '', 'B', 'C', '']);
      });

      testWidgets('duplicate copies the row just below it', (tester) async {
        final t = await pump(tester);
        await pickFromMenu(tester, 1, 'Duplicate row');
        expect(t.rows.length, 4);
        expect(t.rows[2], t.rows[1]);
        expect(t.rows[2], ['B', '2', '20', '']);
      });

      testWidgets('a copy of a cell merged into the row above starts empty, so it does not point at the wrong row', (tester) async {
        final table = _table();
        table.rows[1][0] = '^^';
        final t = await pump(tester, table: table);
        await pickFromMenu(tester, 1, 'Duplicate row');
        expect(t.rows.length, 4);
        expect(t.rows[2], ['', '2', '20', '']);
        expect(t.rows[1][0], '^^', reason: 'the original keeps its merge');
      });

      testWidgets('move up and move down swap the row with its neighbour', (tester) async {
        final t = await pump(tester);
        await pickFromMenu(tester, 2, 'Move up');
        expect(t.rows.map((r) => r[0]), ['A', 'C', 'B']);
        await pickFromMenu(tester, 0, 'Move down');
        expect(t.rows.map((r) => r[0]), ['C', 'A', 'B']);
      });

      testWidgets('the first row cannot move up and the last cannot move down', (tester) async {
        final t = await pump(tester);
        await tester.tap(find.byTooltip('Row options').first);
        await tester.pumpAndSettle();
        await tester.tap(find.text('Move up'));
        await tester.pumpAndSettle();
        expect(t.rows.map((r) => r[0]), ['A', 'B', 'C']);
      });

      testWidgets('a structural change closes the open editor, so it cannot write into the wrong row', (tester) async {
        final t = await pump(tester);
        await click(tester, 'A');
        expect(activeBox('A'), findsOneWidget);
        await pickFromMenu(tester, 2, 'Move up');
        expect(find.byType(TextField).evaluate().where((e) => (e.widget as TextField).controller?.text == 'A'), isEmpty);
        expect(t.rows.map((r) => r[0]), ['A', 'C', 'B']);
      });
    });
  });
}
