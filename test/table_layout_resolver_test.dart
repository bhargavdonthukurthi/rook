import 'package:flutter_test/flutter_test.dart';
import 'package:business_saas/models/models.dart';
import 'package:business_saas/services/table_layout/font_measurer.dart';
import 'package:business_saas/services/table_layout/layout_resolver.dart';
import 'package:pdf/pdf.dart';

void main() {
  group('FontMeasurer Tests', () {
    test('Measures sub-point widths accurately with PostScript metrics', () {
      final measurer = FontMeasurer.helveticaBold(10.0);
      final plexWidth = measurer.measureLineWidth('PLEX');
      final amountWidth = measurer.measureLineWidth('AMOUNT');

      expect(plexWidth, greaterThan(20.0));
      expect(plexWidth, lessThan(35.0));

      expect(amountWidth, greaterThan(35.0));
      expect(amountWidth, lessThan(55.0));
    });

    test('Measures max word width within multi-word strings', () {
      final measurer = FontMeasurer.helveticaBold(10.0);
      final maxWord = measurer.measureMaxWordWidth('PLEX NAME');
      final plexW = measurer.measureLineWidth('PLEX');
      final nameW = measurer.measureLineWidth('NAME');

      expect(maxWord, equals(plexW > nameW ? plexW : nameW));
    });
  });

  group('LayoutResolver Canonical Normalization', () {
    test('Normalizes /n, \\n, and literal \\n uniformly to real newline', () {
      expect(
        LayoutResolver.normalizeCanonical('PLEX /n NAME'),
        equals('PLEX\nNAME'),
      );
      expect(
        LayoutResolver.normalizeCanonical('PLEX \n NAME'),
        equals('PLEX\nNAME'),
      );
      expect(
        LayoutResolver.normalizeCanonical(r'PLEX\nNAME'),
        equals('PLEX\nNAME'),
      );
      expect(
        LayoutResolver.normalizeCanonical('PLEX\nNAME'),
        equals('PLEX\nNAME'),
      );
    });
  });

  group('LayoutResolver 12-Column Table Resolution', () {
    late CustomTable table;

    setUp(() {
      table = CustomTable(
        headers: [
          'S NO',
          'BOQ ITEM',
          'PLEX /n NAME',
          'PLEX NAME',
          'PLEX NO',
          'FLOOR',
          'VILLA NO',
          'QTY',
          'CURRENT%',
          'PREVIOUS %',
          'CUMULATIVE%',
          'AMOUNT',
        ],
        rows: [
          [
            'A',
            '4.1',
            '6-PLEX',
            'TYP-2',
            'CL-09 TH-1',
            'B TO R',
            '58, 59',
            '2',
            '80%',
            '0%',
            '100%',
            '1600',
          ],
        ],
        amountColumnIndex: 11,
      );
    });

    test('Resolves 2-line header for Column 2 and 1-line for Column 11', () {
      final layout = LayoutResolver.resolve(table: table);

      expect(layout.columns.length, equals(12));

      // Col 2: PLEX NAME must have exactly 2 lines
      final col2 = layout.columns[2];
      expect(col2.headerLines, equals(['PLEX', 'NAME']));

      // Col 11: AMOUNT must have exactly 1 line
      final col11 = layout.columns[11];
      expect(col11.headerLines, equals(['AMOUNT']));
    });

    test('Guarantees minimum width prevents mid-word letter splitting', () {
      final layout = LayoutResolver.resolve(table: table);
      final measurer = FontMeasurer.helveticaBold(layout.fontSize);

      // Col 2 width must be wide enough for the word "PLEX"
      final col2 = layout.columns[2];
      final plexWordW = measurer.measureLineWidth('PLEX');
      expect(
        col2.width,
        greaterThan(plexWordW + (layout.horizontalPadding * 2)),
      );

      // Col 11 width must be wide enough for the word "AMOUNT"
      final col11 = layout.columns[11];
      final amountWordW = measurer.measureLineWidth('AMOUNT');
      expect(
        col11.width,
        greaterThan(amountWordW + (layout.horizontalPadding * 2)),
      );
    });

    test('Enforces font size floor of 6.5pt minimum', () {
      final denseTable = CustomTable(
        headers: List.generate(20, (i) => 'Column $i'),
        rows: [],
      );
      final layout = LayoutResolver.resolve(table: denseTable);
      expect(layout.fontSize, greaterThanOrEqualTo(6.5));
    });

    test('Benchmark: Layout resolution executes in < 5ms', () {
      final stopwatch = Stopwatch()..start();
      for (int i = 0; i < 50; i++) {
        LayoutResolver.resolve(table: table);
      }
      stopwatch.stop();

      final avgMs = stopwatch.elapsedMilliseconds / 50.0;
      expect(avgMs, lessThan(5.0)); // Acceptance criterion: p50 < 5ms
    });
  });

  group('Fitting imported columns to the page', () {
    final headers = [
      'SN',
      'BOQ\nITEM',
      'PHASE',
      'ZONE',
      'PLEX\nNAME',
      'PLEX\nTYPE',
      'PLEX\nNUMBER',
      'VILLA\nTYPE',
      'GROUND FLOOR\nSOG PIPING',
      'QTY',
      'CURRENT\n%',
      'PREVIOUS\n%',
      'CUMUL\nATIVE%',
      'AMOUNT',
    ];

    for (final format in [PdfPageFormat.a4, PdfPageFormat.a4.landscape]) {
      test(
        'saved widths fit a ${format.width}-point page without splitting titles',
        () {
          final table = CustomTable(
            headers: headers,
            rows: [],
            columnWidths: List.filled(headers.length, 120),
          );
          final available = format.width - 60;
          final layout = LayoutResolver.resolve(
            table: table,
            targetPageFormat: format,
            preferredAvailableWidth: available,
          );
          expect(layout.totalWidth, closeTo(available, 0.001));
          final measurer = FontMeasurer.helveticaBold(layout.fontSize);
          for (final column in layout.columns) {
            for (final line in column.headerLines) {
              expect(
                measurer.measureLineWidth(line),
                lessThanOrEqualTo(column.width - 2 * layout.horizontalPadding),
                reason: '$line should fit within its resolved column',
              );
            }
          }
          expect(layout.headerLines(2), ['PHASE']);
          expect(layout.headerLines(13), ['AMOUNT']);
          expect(table.columnWidths, List.filled(headers.length, 120));
        },
      );
    }

    test(
      'oversized automatic widths stay inside the page at the font floor',
      () {
        final layout = LayoutResolver.resolve(
          table: CustomTable(
            headers: List.filled(20, 'EXTREMELYLONGCOLUMNNAME'),
            rows: [],
          ),
        );
        expect(layout.totalWidth, closeTo(layout.availableWidth, 0.001));
        expect(layout.fontSize, LayoutResolver.minFontFloor);
        expect(layout.columns.every((column) => column.width > 0), isTrue);
      },
    );

    test(
      'reserves narrow column minima without changing remaining proportions',
      () {
        final layout = LayoutResolver.resolve(
          table: CustomTable(
            headers: ['Description', 'Notes', 'AMOUNT'],
            rows: [],
            columnWidths: [200, 100, 1],
          ),
        );
        expect(layout.totalWidth, closeTo(layout.availableWidth, 0.001));
        expect(
          layout.columnWidth(0) / layout.columnWidth(1),
          closeTo(2, 0.001),
        );
        expect(layout.columnWidth(2), greaterThan(40));
      },
    );
  });
}
