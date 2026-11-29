import 'dart:convert';
import 'dart:math' as math;
import 'dart:typed_data';

import 'package:archive/archive.dart';
import 'package:excel/excel.dart';
import 'package:xml/xml.dart';

/// Decodes spreadsheet values and explicit merge ranges, without UI dependencies.
class SpreadsheetParser {
  static const maxFileBytes = 10 * 1024 * 1024;
  static const maxExpandedBytes = 40 * 1024 * 1024;
  static const maxRows = 10000;
  static const maxColumns = 100;
  static const maxCells = 100000;

  static Map<String, List<List<String>>> parse(
    String fileName,
    Uint8List bytes,
  ) {
    if (bytes.isEmpty) {
      throw const FormatException('The selected file is empty.');
    }
    if (bytes.length > maxFileBytes) {
      throw const FormatException('Choose a spreadsheet smaller than 10 MB.');
    }
    final name = fileName.toLowerCase();
    if (name.endsWith('.csv')) return {'Sheet1': _csv(bytes)};
    if (!name.endsWith('.xlsx')) {
      throw const FormatException(
        'Choose an .xlsx or .csv file. Save legacy .xls files as .xlsx first.',
      );
    }
    try {
      final workbook = Excel.decodeBytes(_prepareWorkbook(bytes));
      final sheets = <String, List<List<String>>>{};
      var totalCells = 0;
      for (final entry in workbook.tables.entries) {
        final sheet = entry.value;
        _checkSize(sheet.maxRows, sheet.maxColumns);
        final rows = sheet.rows
            .map(
              (row) => row.map((cell) {
                final value = _format(cell?.value);
                if (value == '<<' || value == '^^') {
                  throw const FormatException(
                    'Literal << and ^^ cell values are reserved for table merges.',
                  );
                }
                return value;
              }).toList(),
            )
            .toList();

        // Rectangles use horizontal continuations on every row and vertical
        // continuations in the anchor column, matching the editor/PDF renderer.
        for (final range in sheet.spannedItems) {
          final bounds = range.split(':');
          final start = CellIndex.indexByString(bounds.first);
          final end = CellIndex.indexByString(bounds.last);
          _checkSize(end.rowIndex + 1, end.columnIndex + 1);
          while (rows.length <= end.rowIndex) {
            rows.add(List.filled(sheet.maxColumns, '', growable: true));
          }
          for (var r = start.rowIndex; r <= end.rowIndex; r++) {
            while (rows[r].length <= end.columnIndex) {
              rows[r].add('');
            }
            for (var c = start.columnIndex; c <= end.columnIndex; c++) {
              if (c > start.columnIndex) {
                rows[r][c] = '<<';
              } else if (r > start.rowIndex) {
                rows[r][c] = '^^';
              }
            }
          }
        }
        // Trim only after merges are encoded, retaining empty continuation rows.
        while (rows.isNotEmpty && rows.last.every((c) => c.isEmpty)) {
          rows.removeLast();
        }
        if (rows.isNotEmpty) {
          final normalized = _rectangular(rows);
          totalCells += normalized.length * normalized.first.length;
          if (totalCells > maxCells) {
            throw const FormatException(
              'The workbook exceeds the 100,000-cell import limit.',
            );
          }
          sheets[entry.key] = normalized;
        }
      }
      return sheets.isEmpty ? {'Sheet1': []} : sheets;
    } on FormatException {
      rethrow;
    } catch (_) {
      throw const FormatException(
        'This workbook could not be read. Open it in Excel and save a new .xlsx copy.',
      );
    }
  }

  /// The excel package returns expressions for formula cells. Replace only the
  /// formula node with its saved result before decoding, preserving cell types
  /// and number formats. No formulas are evaluated by the importer.
  static List<int> _prepareWorkbook(Uint8List bytes) {
    final Archive archive;
    try {
      archive = ZipDecoder().decodeBytes(bytes);
    } catch (_) {
      throw const FormatException(
        'This workbook could not be read. Open it in Excel and save a new .xlsx copy.',
      );
    }
    if (archive.fold<int>(0, (sum, file) => sum + file.size) >
        maxExpandedBytes) {
      throw const FormatException(
        'The expanded workbook exceeds the 40 MB import limit.',
      );
    }
    var changed = false;
    for (final file in archive.files) {
      if (!file.name.startsWith('xl/worksheets/') ||
          !file.name.endsWith('.xml')) {
        continue;
      }
      final document = XmlDocument.parse(
        utf8.decode(file.content as List<int>),
      );
      var changedSheet = false;
      for (final node
          in document.descendants.whereType<XmlElement>().toList()) {
        if (node.name.local == 'c') {
          final address = node.getAttribute('r');
          if (address != null) _checkAddress(address);
          if (node.getAttribute('t') == 'e') {
            throw FormatException(
              'Cell ${address ?? ''} contains an Excel error. Correct it before importing.',
            );
          }
          final numericValue = node.getElement('v');
          final cellType = node.getAttribute('t');
          if ((cellType == null || cellType == 'n') &&
              numericValue != null &&
              RegExp(r'[eE]').hasMatch(numericValue.innerText)) {
            final number = double.tryParse(numericValue.innerText);
            if (number == null || !number.isFinite) {
              throw FormatException(
                'Cell ${address ?? ''} contains an invalid number.',
              );
            }
            numericValue.innerText = _plainNumber(
              number.toString(),
            );
            changedSheet = true;
          }
          final formula = node.getElement('f');
          if (formula == null) continue;
          final cached = node.getElement('v');
          final type = node.getAttribute('t');
          if (cached == null || (cached.innerText.isEmpty && type != 'str')) {
            throw FormatException(
              'Formula at ${address ?? 'a cell'} has no saved result. Recalculate and save the workbook in Excel before importing.',
            );
          }
          node.children.remove(formula);
          // String formula results use t="str", which the package otherwise
          // exposes as FormulaCellValue even without an <f> element.
          if (type == 'str') {
            node.setAttribute('t', 'inlineStr');
            node.children.remove(cached);
            node.children.add(
              XmlElement(XmlName('is'), [], [
                XmlElement(XmlName('t'), [], [XmlText(cached.innerText)]),
              ]),
            );
          }
          changedSheet = true;
        } else if (node.name.local == 'mergeCell') {
          for (final address in (node.getAttribute('ref') ?? '').split(':')) {
            _checkAddress(address);
          }
        }
      }
      if (changedSheet) {
        final data = utf8.encode(document.toXmlString());
        archive.addFile(ArchiveFile(file.name, data.length, data));
        changed = true;
      }
    }
    return changed ? ZipEncoder().encode(archive)! : bytes;
  }

  static void _checkAddress(String address) {
    final cell = CellIndex.indexByString(address);
    _checkSize(cell.rowIndex + 1, cell.columnIndex + 1);
  }

  static void _checkSize(int rows, int columns) {
    if (rows > maxRows || columns > maxColumns || rows * columns > maxCells) {
      throw const FormatException(
        'Import up to 10,000 rows, 100 columns and 100,000 cells at a time.',
      );
    }
  }

  static String _format(CellValue? value) {
    if (value == null) return '';
    if (value is TextCellValue) return value.value.toString().trim();
    if (value is FormulaCellValue) {
      throw const FormatException(
        'A formula has no supported saved result. Recalculate and save the workbook before importing.',
      );
    }
    if (value is DoubleCellValue) {
      if (!value.value.isFinite) {
        throw const FormatException('A cell contains an invalid number.');
      }
      // Avoid exponent notation, which the existing table numeric parser cannot
      // interpret, without rounding decimal values to an arbitrary precision.
      return _plainNumber(value.value.toString());
    }
    if (value is DateCellValue) {
      return '${value.year}-${_two(value.month)}-${_two(value.day)}';
    }
    if (value is DateTimeCellValue) {
      return '${value.year}-${_two(value.month)}-${_two(value.day)} ${_two(value.hour)}:${_two(value.minute)}:${_two(value.second)}';
    }
    if (value is BoolCellValue) return value.value ? 'TRUE' : 'FALSE';
    return value.toString().trim();
  }

  static String _two(int value) => value.toString().padLeft(2, '0');

  static String _plainNumber(String value) {
    if (!value.contains('e')) {
      return value.endsWith('.0')
          ? value.substring(0, value.length - 2)
          : value;
    }
    final parts = value.split('e');
    final negative = parts.first.startsWith('-');
    final mantissa = parts.first.replaceFirst('-', '');
    final digits = mantissa.replaceAll('.', '');
    final decimal =
        (mantissa.contains('.') ? mantissa.indexOf('.') : mantissa.length) +
        int.parse(parts.last);
    final String result;
    if (decimal <= 0) {
      result = '0.${'0' * -decimal}$digits';
    } else if (decimal >= digits.length) {
      result = '$digits${'0' * (decimal - digits.length)}';
    } else {
      result = '${digits.substring(0, decimal)}.${digits.substring(decimal)}';
    }
    return '${negative ? '-' : ''}$result';
  }

  static List<List<String>> _csv(Uint8List bytes) {
    final text = utf8.decode(bytes).replaceFirst(RegExp(r'^\uFEFF'), '');
    // Determine one delimiter from the first logical record, ignoring quotes.
    final counts = {',': 0, ';': 0, '\t': 0};
    var quoted = false;
    for (var i = 0; i < text.length; i++) {
      final char = text[i];
      if (char == '"') {
        if (quoted && i + 1 < text.length && text[i + 1] == '"') {
          i++;
        } else {
          quoted = !quoted;
        }
      } else if (!quoted) {
        if (char == '\n' || char == '\r') break;
        if (counts.containsKey(char)) counts[char] = counts[char]! + 1;
      }
    }
    final delimiter = counts.entries
        .reduce((a, b) => a.value >= b.value ? a : b)
        .key;
    final rows = <List<String>>[];
    var row = <String>[];
    var field = StringBuffer();
    quoted = false;
    var closedQuote = false;
    void finishField() {
      var value = field.toString().trim();
      if (value == '<<' || value == '^^') {
        throw const FormatException(
          'Literal << and ^^ cell values are reserved for table merges.',
        );
      }
      // Semicolon-delimited Excel exports use comma decimal separators.
      if (delimiter == ';' && RegExp(r'^[+-]?\d+,\d+$').hasMatch(value)) {
        value = value.replaceAll(',', '.');
      }
      row.add(value);
      _checkSize(rows.length + 1, row.length);
      field = StringBuffer();
      closedQuote = false;
    }

    void finishRow() {
      finishField();
      if (row.any((c) => c.isNotEmpty)) rows.add(row);
      row = <String>[];
    }

    for (var i = 0; i < text.length; i++) {
      final char = text[i];
      if (quoted) {
        if (char == '"') {
          if (i + 1 < text.length && text[i + 1] == '"') {
            field.write('"');
            i++;
          } else {
            quoted = false;
            closedQuote = true;
          }
        } else {
          field.write(char);
        }
      } else if (char == delimiter) {
        finishField();
      } else if (char == '\r' || char == '\n') {
        finishRow();
        if (char == '\r' && i + 1 < text.length && text[i + 1] == '\n') i++;
      } else if (char == '"' && field.isEmpty && !closedQuote) {
        quoted = true;
      } else if (char == '"' || (closedQuote && char.trim().isNotEmpty)) {
        throw const FormatException(
          'The CSV contains invalid quoting. Save a new CSV copy and try again.',
        );
      } else if (!closedQuote) {
        field.write(char);
      }
    }
    if (quoted) {
      throw const FormatException('The CSV has an unclosed quoted cell.');
    }
    if (field.isNotEmpty || row.isNotEmpty || closedQuote) finishRow();
    return _rectangular(rows);
  }

  static List<List<String>> _rectangular(List<List<String>> rows) {
    final columns = rows.fold<int>(
      0,
      (size, row) => math.max(size, row.length),
    );
    _checkSize(rows.length, columns);
    return rows
        .map((row) => [...row, ...List.filled(columns - row.length, '')])
        .toList();
  }
}
