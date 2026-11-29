import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:business_saas/models/models.dart';
import 'package:business_saas/widgets/common.dart';

void main() {
  group('CustomTable Model Header Row & Merge Tests', () {
    test('isHeaderRow returns true when subsequent cells are merged with <<', () {
      final table = CustomTable.defaultTable();
      table.rows = [
        ['1', 'Standard item', '2', '500', '1000'],
        ['Scope of work writeup and details', '<<', '<<', '<<', '<<'],
      ];

      expect(table.isHeaderRow(0), isFalse);
      expect(table.isHeaderRow(1), isTrue);
    });

    test('convertToHeaderRow and splitHeaderRow toggle header status properly', () {
      final table = CustomTable.defaultTable();
      table.rows = [
        ['Heading Notes', 'Col2', 'Col3', 'Col4', 'Col5'],
      ];

      expect(table.isHeaderRow(0), isFalse);

      table.convertToHeaderRow(0);
      expect(table.isHeaderRow(0), isTrue);
      expect(table.rows[0], ['Heading Notes', '<<', '<<', '<<', '<<']);

      table.splitHeaderRow(0);
      expect(table.isHeaderRow(0), isFalse);
      expect(table.rows[0], ['Heading Notes', '', '', '', '']);
    });

    test('addHeaderRow appends a merged header writeup row', () {
      final table = CustomTable.defaultTable();
      expect(table.rows.length, 1);

      table.addHeaderRow('Phase 1 - Civil Works');
      expect(table.rows.length, 2);
      expect(table.isHeaderRow(1), isTrue);
      expect(table.rows[1][0], 'Phase 1 - Civil Works');
      expect(table.rows[1][1], '<<');
    });

    test('Header rows contribute 0 to subtotal and computed amounts', () {
      final table = CustomTable.defaultTable();
      table.rows = [
        ['1', 'Excavation', '2', '500', '1000'],
        ['Phase 2 Header Notes', '<<', '<<', '<<', '<<'],
        ['2', 'Cabling', '1', '1500', '1500'],
      ];

      expect(table.computedAmountForRow(0), 1000.0);
      expect(table.computedAmountForRow(1), 0.0);
      expect(table.computedAmountForRow(2), 1500.0);
      expect(table.subtotal, 2500.0);
    });
  });

  group('LineItemsSection Widget Integration Tests', () {
    testWidgets('Renders Custom Table with grid lines, actions, and Add Header Line button', (tester) async {
      final table = CustomTable.defaultTable();
      table.rows = [
        ['1', 'btu metr', '1', '1500', '1500'],
      ];
      bool changed = false;

      await tester.pumpWidget(
        MaterialApp(
          home: Scaffold(
            body: SingleChildScrollView(
              child: LineItemsSection(
                isCustomTable: true,
                currencySymbol: 'AED',
                items: const [],
                getAllTables: () => [table],
                onModeChanged: (_) {},
                onTablesChanged: (_) {},
                onChanged: () => changed = true,
              ),
            ),
          ),
        ),
      );
      await tester.pumpAndSettle();

      // Find Table Subtotal
      expect(find.textContaining('Table Subtotal:'), findsOneWidget);

      // Find "Add Write-up / Header Line" button
      expect(find.text('Add Write-up / Header Line'), findsOneWidget);

      // Find "Add Row" button
      expect(find.text('Add Row'), findsOneWidget);

      // Tap "Add Write-up / Header Line"
      await tester.tap(find.text('Add Write-up / Header Line'));
      await tester.pumpAndSettle();

      expect(changed, isTrue);
      expect(table.rows.length, 2);
      expect(table.isHeaderRow(1), isTrue);
      expect(find.text('WRITE-UP LINE'), findsOneWidget);
    });

    testWidgets('Mobile screen (<640px) renders Smart Cards and toggles to Freeze Grid', (tester) async {
      tester.view.physicalSize = const Size(390, 844);
      tester.view.devicePixelRatio = 1.0;
      addTearDown(() {
        tester.view.resetPhysicalSize();
        tester.view.resetDevicePixelRatio();
      });

      final table = CustomTable(
        headers: ['#', 'DESCRIPTION', 'QTY', 'RATE', 'AMOUNT'],
        rows: [
          ['1', 'Villa 04 Reinforcement', '2', '22500', '45000'],
        ],
        quantityColumnIndex: 2,
        rateColumnIndex: 3,
        amountColumnIndex: 4,
      );

      await tester.pumpWidget(
        MaterialApp(
          home: Scaffold(
            body: SingleChildScrollView(
              child: LineItemsSection(
                isCustomTable: true,
                currencySymbol: '₹',
                items: const [],
                getAllTables: () => [table],
                onModeChanged: (_) {},
                onTablesChanged: (_) {},
                onChanged: () {},
              ),
            ),
          ),
        ),
      );
      await tester.pumpAndSettle();

      // 1. Cards View should be active by default on mobile
      expect(find.text('Cards'), findsOneWidget);
      expect(find.text('Freeze Grid'), findsOneWidget);

      // Verify Smart Table Card components
      expect(find.text('#1'), findsOneWidget);
      expect(find.text('Villa 04 Reinforcement'), findsOneWidget);
      expect(find.textContaining('QTY'), findsWidgets);
      expect(find.textContaining('RATE'), findsWidgets);
      expect(find.text('All fields'), findsOneWidget);

      // 2. Switch to Freeze Grid View
      await tester.tap(find.text('Freeze Grid'));
      await tester.pumpAndSettle();

      // Verify Freeze Grid renders pinned description & horizontal table
      expect(find.text('DESCRIPTION'), findsOneWidget);
      expect(find.text('Actions'), findsOneWidget);
    });

    test('verticalMergeSpan and horizontalMergeSpan calculate spans correctly', () {
      final table = CustomTable(
        headers: ['Scope', 'Sub-item', 'Qty', 'Rate', 'Amount'],
        rows: [
          ['Civil Phase 1', 'Excavation', '10', '100', '1000'],
          ['^^', 'Foundation', '20', '100', '2000'],
          ['^^', 'Columns', '30', '100', '3000'],
          ['Notes', '<<', '<<', '<<', '<<'],
        ],
      );

      // Col 0 vertical span across rows 0, 1, 2
      expect(table.verticalMergeSpan(0, 0), (0, 2));
      expect(table.verticalMergeSpan(1, 0), (0, 2));
      expect(table.verticalMergeSpan(2, 0), (0, 2));

      // Row 0 Col 1 is not merged vertically
      expect(table.verticalMergeSpan(0, 1), (0, 0));

      // Row 3 horizontal span across cols 0..4
      expect(table.horizontalMergeSpan(3, 0), (0, 4));
      expect(table.horizontalMergeSpan(3, 2), (0, 4));
      expect(table.horizontalMergeSpan(3, 4), (0, 4));

      // Non-merged cell
      expect(table.horizontalMergeSpan(0, 1), (1, 1));
    });

    test('centerMergedCells property defaults to true and serializes properly', () {
      final table = CustomTable.defaultTable();
      expect(table.centerMergedCells, isTrue);

      final doc = Document(
        orgId: 1,
        kind: 'invoice',
        reference: 'INV-MERGE-01',
        isCustomTable: true,
        customTable: table,
      );

      final json = doc.itemsJson;
      expect(json.contains('"centerMergedCells":true'), isTrue);

      table.centerMergedCells = false;
      final jsonFalse = doc.itemsJson;
      expect(jsonFalse.contains('"centerMergedCells":false'), isTrue);

      final docRestored = Document.fromRow({'items_json': jsonFalse});
      expect(docRestored.customTable?.centerMergedCells, isFalse);
    });

    testWidgets('Desktop view renders clean merged cells without debug text and supports center toggle', (tester) async {
      tester.view.physicalSize = const Size(1200, 900);
      tester.view.devicePixelRatio = 1.0;
      addTearDown(() {
        tester.view.resetPhysicalSize();
        tester.view.resetDevicePixelRatio();
      });

      final table = CustomTable(
        headers: ['Category', 'Task', 'Qty', 'Rate', 'Amount'],
        rows: [
          ['HVAC Work', 'Ducting', '5', '200', '1000'],
          ['^^', 'Diffusers', '10', '50', '500'],
          ['Site Overview', '<<', '<<', '1', '1500'],
        ],
        centerMergedCells: true,
      );

      await tester.pumpWidget(
        MaterialApp(
          home: Scaffold(
            body: SingleChildScrollView(
              child: LineItemsSection(
                isCustomTable: true,
                currencySymbol: '\$',
                items: const [],
                getAllTables: () => [table],
                onModeChanged: (_) {},
                onTablesChanged: (_) {},
                onChanged: () {},
              ),
            ),
          ),
        ),
      );
      await tester.pumpAndSettle();

      // Ensure ugly debug texts are completely absent
      expect(find.text('Merged with left'), findsNothing);
      expect(find.text('Merged with top'), findsNothing);

      // Verify the content is visible
      expect(find.text('HVAC Work'), findsOneWidget);
      expect(find.text('Site Overview'), findsOneWidget);

      // Verify centering toggle button is present in the card header
      final centerToggleFinder = find.byTooltip('Merged cell values are centered (Click to align left)');
      expect(centerToggleFinder, findsOneWidget);

      // Tap centering toggle to switch to origin alignment
      await tester.tap(centerToggleFinder);
      await tester.pumpAndSettle();

      expect(table.centerMergedCells, isFalse);
      expect(find.byTooltip('Merged cell values aligned to origin (Click to center)'), findsOneWidget);
    });

    testWidgets('Mobile view renders Freeze Grid with merged cells and header center toggle', (tester) async {
      tester.view.physicalSize = const Size(400, 800);
      tester.view.devicePixelRatio = 1.0;
      addTearDown(() {
        tester.view.resetPhysicalSize();
        tester.view.resetDevicePixelRatio();
      });

      final table = CustomTable(
        headers: ['#', 'Description', 'Qty', 'Rate', 'Amount'],
        rows: [
          ['1', 'Main Civil Works', '1', '1000', '1000'],
          ['2', 'Foundation', '<<', '500', '500'],
        ],
        centerMergedCells: true,
      );

      await tester.pumpWidget(
        MaterialApp(
          home: Scaffold(
            body: SingleChildScrollView(
              child: LineItemsSection(
                isCustomTable: true,
                currencySymbol: '\$',
                items: const [],
                getAllTables: () => [table],
                onModeChanged: (_) {},
                onTablesChanged: (_) {},
                onChanged: () {},
              ),
            ),
          ),
        ),
      );
      await tester.pumpAndSettle();

      // Mobile header should have the center toggle
      final centerToggleMobile = find.byTooltip('Merged cell values are centered (Click to align left)');
      expect(centerToggleMobile, findsOneWidget);

      // Tap center toggle on mobile
      await tester.tap(centerToggleMobile);
      await tester.pumpAndSettle();
      expect(table.centerMergedCells, isFalse);

      // Switch to Freeze Grid mode
      final freezeGridSegment = find.text('Freeze Grid');
      expect(freezeGridSegment, findsOneWidget);
      await tester.tap(freezeGridSegment);
      await tester.pumpAndSettle();

      // Verify the content is visible in freeze grid without << or ^^
      expect(find.text('Main Civil Works'), findsOneWidget);
      expect(find.text('Foundation'), findsOneWidget);
      expect(find.text('<<'), findsNothing);
      expect(find.text('^^'), findsNothing);
    });
  });
}
