import 'dart:math' as math;
import 'dart:typed_data';

import 'package:file_picker/file_picker.dart';

import '../models/models.dart';
import 'spreadsheet_parser.dart';

export '../widgets/excel_import_dialog.dart' show ExcelImportDialog;

/// File selection and conversion into Rook's editable table representation.
class ExcelImportService {
  static Future<({String name, Uint8List bytes})?> pickSpreadsheetFile() async {
    final files = await FilePicker.pickFiles(
      type: FileType.custom,
      allowedExtensions: ['xlsx', 'csv'],
    );
    if (files.isEmpty) return null;
    final file = files.first;
    if (await file.length() > SpreadsheetParser.maxFileBytes) {
      throw const FormatException('Choose a spreadsheet smaller than 10 MB.');
    }
    final bytes = await file.readAsBytes();
    if (bytes.isEmpty) {
      throw const FormatException('The selected file is empty.');
    }
    return (name: file.name, bytes: bytes);
  }

  static Map<String, List<List<String>>> parseSpreadsheetBytes(
    String fileName,
    Uint8List bytes,
  ) => SpreadsheetParser.parse(fileName, bytes);

  static String _header(String value) =>
      value.trim().toLowerCase().replaceAll(RegExp(r'[^a-z0-9]+'), ' ').trim();

  static ({int? amountIndex, int? quantityIndex, int? rateIndex}) detectColumns(
    List<String> headers,
  ) {
    int? amount;
    int? quantity;
    int? rate;
    for (var i = 0; i < headers.length; i++) {
      final header = _header(headers[i]);
      if (const {
        'amount',
        'total',
        'total amount',
        'net amount',
        'net total',
        'line total',
      }.contains(header)) {
        amount ??= i;
      } else if (const {
        'rate',
        'unit rate',
        'price',
        'unit price',
        'cost',
        'unit cost',
      }.contains(header)) {
        rate ??= i;
      } else if (const {
        'qty',
        'quantity',
        'count',
        'nos',
        'units',
        'pcs',
      }.contains(header)) {
        quantity ??= i;
      }
    }
    return (amountIndex: amount, quantityIndex: quantity, rateIndex: rate);
  }

  /// CustomTable has plain column labels; merged workbook headings must stay
  /// in the body, otherwise the first data row could lose its merge anchor.
  static bool hasMergedFirstRow(List<List<String>> rows) =>
      rows.isNotEmpty &&
      (rows.first.contains('<<') ||
          (rows.length > 1 && rows[1].contains('^^')));

  static CustomTable buildCustomTable({
    required List<List<String>> rawRows,
    required bool firstRowIsHeader,
    String? label,
    CustomTable? existingTable,
    bool appendOnly = false,
  }) {
    if (rawRows.isEmpty) {
      throw const FormatException('The selected sheet is empty.');
    }
    if (firstRowIsHeader && hasMergedFirstRow(rawRows)) {
      throw const FormatException(
        'The first row contains merged cells. Turn off the column headers option to preserve them as table content.',
      );
    }
    final width = rawRows.fold<int>(
      0,
      (size, row) => math.max(size, row.length),
    );
    if (width == 0) {
      throw const FormatException('The selected sheet has no columns.');
    }
    final rows = rawRows
        .map((row) => [...row, ...List.filled(width - row.length, '')])
        .toList();
    final headers = firstRowIsHeader
        ? List.generate(
            width,
            (c) => rows.first[c].trim().isEmpty
                ? 'Column ${c + 1}'
                : rows.first[c].trim(),
          )
        : List.generate(width, (c) => 'Column ${c + 1}');
    final data = rows.skip(firstRowIsHeader ? 1 : 0).toList();
    if (data.isEmpty) {
      throw const FormatException('There are no data rows to import.');
    }

    if (appendOnly && existingTable != null) {
      if (width != existingTable.headers.length ||
          (firstRowIsHeader &&
              List.generate(
                width,
                (c) => _header(headers[c]) == _header(existingTable.headers[c]),
              ).contains(false))) {
        throw const FormatException(
          'To append, the columns must match the existing table in count and order. Reorder the spreadsheet columns or use Replace.',
        );
      }
      if (existingTable.hasAutoAmount) {
        throw const FormatException(
          'Turn off automatic amount calculation in the table settings before appending, so imported amounts remain unchanged.',
        );
      }
    }
    final append = appendOnly && existingTable != null;
    final detected = detectColumns(headers);
    return CustomTable(
      headers: append ? List.from(existingTable.headers) : headers,
      rows: [
        if (append) ...existingTable.rows.map((row) => List<String>.from(row)),
        ...data,
      ],
      amountColumnIndex: append
          ? existingTable.amountColumnIndex
          : detected.amountIndex,
      // Imported amounts are authoritative. The user can explicitly enable
      // quantity × rate later in the table configuration screen.
      quantityColumnIndex: null,
      rateColumnIndex: null,
      label: label == null
          ? existingTable?.label
          : (label.trim().isEmpty ? null : label.trim()),
      columnWidths: append && existingTable.columnWidths != null
          ? List.from(existingTable.columnWidths!)
          : null,
      rowHeights:
          append &&
              existingTable.rowHeights?.length == existingTable.rows.length
          ? [...existingTable.rowHeights!, ...List.filled(data.length, 36.0)]
          : null,
      showSubtotal: existingTable?.showSubtotal ?? true,
      showTotal: existingTable?.showTotal ?? true,
      boxedTotal: existingTable?.boxedTotal ?? false,
      fontSize: existingTable?.fontSize,
      cellPadding: existingTable?.cellPadding,
      orientation: existingTable?.orientation,
      centerMergedCells: existingTable?.centerMergedCells ?? true,
    );
  }
}
