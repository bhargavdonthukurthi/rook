import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';

import '../models/models.dart';
import '../theme/app_theme.dart';

/// Splits text copied from a spreadsheet into rows of cells: tab between cells, newline between rows, and "quoted" cells
/// (which may contain tabs, newlines and doubled quotes). A trailing newline does not add an empty row.
List<List<String>> parseClipboardGrid(String text) {
  final rows = <List<String>>[];
  var row = <String>[];
  final cell = StringBuffer();
  var inQuotes = false;
  var started = false; // something (even an opening quote) has begun the current cell

  void endCell() {
    row.add(cell.toString());
    cell.clear();
    started = false;
  }

  void endRow() {
    endCell();
    rows.add(row);
    row = <String>[];
  }

  final s = text.replaceAll('\r\n', '\n').replaceAll('\r', '\n');
  for (var i = 0; i < s.length; i++) {
    final ch = s[i];
    if (inQuotes) {
      if (ch == '"') {
        if (i + 1 < s.length && s[i + 1] == '"') {
          cell.write('"');
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        cell.write(ch);
      }
    } else if (ch == '"' && !started) {
      inQuotes = true;
      started = true;
    } else if (ch == '\t') {
      endCell();
    } else if (ch == '\n') {
      endRow();
    } else {
      cell.write(ch);
      started = true;
    }
  }
  if (cell.isNotEmpty || row.isNotEmpty || started) endRow();
  return rows;
}

enum SheetMove { down, up, next, previous }

/// The state of spreadsheet-style editing for one custom table: which cell is being edited, where Enter / Tab / arrows go,
/// and what pasting a block of cells does. Only the active cell is a real text box; every other cell is plain text.
class SheetController {
  SheetController(this.table);

  CustomTable table;

  /// (row, column) of the cell being edited, or null.
  final ValueNotifier<(int, int)?> active = ValueNotifier<(int, int)?>(null);

  /// Bumped when the table changed under the active editor (a paste), so it can reload its text.
  final ValueNotifier<int> externalEdits = ValueNotifier<int>(0);

  /// Installed by the table card: add a blank row at the end / tell the card that rows changed in bulk.
  VoidCallback? addRow;
  VoidCallback? structureChanged;

  /// True after a move towards later cells (down / next); decides how the new cell is scrolled into view.
  bool movedForward = true;

  String cellText(int row, int col) =>
      (row >= 0 && row < table.rows.length && col >= 0 && col < table.rows[row].length) ? table.rows[row][col] : '';

  /// Whether a cell can be typed into: not a write-up line, not the computed amount, and not covered by a merge.
  bool isEditable(int row, int col) {
    if (row < 0 || row >= table.rows.length || col < 0 || col >= table.headers.length) return false;
    if (table.isHeaderRow(row)) return false;
    if (table.hasAutoAmount && col == table.amountColumnIndex) return false;
    final v = cellText(row, col);
    return v != '<<' && v != '^^';
  }

  /// The row that shows the editor for a cell. A merged cell is edited in its first row (or its middle row when centred).
  int contentRow(int row, int col) {
    final (start, end) = table.verticalMergeSpan(row, col);
    return (end > start && table.centerMergedCells) ? start + (end - start) ~/ 2 : start;
  }

  void activate(int row, int col) {
    active.value = (contentRow(row, col), col);
  }

  void deactivate() {
    active.value = null;
  }

  (int, int)? _vertical(int row, int col, int dir) {
    final (start, end) = table.verticalMergeSpan(row, col);
    var r = dir > 0 ? end + 1 : start - 1;
    while (r >= 0 && r < table.rows.length) {
      if (isEditable(r, col)) return (contentRow(r, col), col);
      r += dir;
    }
    return null;
  }

  (int, int)? _sequential(int row, int col, int dir) {
    final cols = table.headers.length;
    var index = row * cols + col + dir;
    while (index >= 0 && index < table.rows.length * cols) {
      final r = index ~/ cols;
      final c = index % cols;
      if (isEditable(r, c)) return (contentRow(r, c), c);
      index += dir;
    }
    return null;
  }

  int _firstEditableCol(int row) {
    for (var c = 0; c < table.headers.length; c++) {
      if (isEditable(row, c)) return c;
    }
    return 0;
  }

  /// Moves the editor. Going past the last row adds a new row, like Enter in a spreadsheet's last line.
  void move(int row, int col, SheetMove how) {
    final forward = how == SheetMove.down || how == SheetMove.next;
    movedForward = forward;
    final target = switch (how) {
      SheetMove.down => _vertical(row, col, 1),
      SheetMove.up => _vertical(row, col, -1),
      SheetMove.next => _sequential(row, col, 1),
      SheetMove.previous => _sequential(row, col, -1),
    };
    if (target != null) {
      active.value = target;
      return;
    }
    if (!forward || addRow == null) return;
    addRow!();
    final last = table.rows.length - 1;
    final c = how == SheetMove.down && isEditable(last, col) ? col : _firstEditableCol(last);
    active.value = (last, c);
  }

  /// Writes pasted spreadsheet text into the table starting at ([row], [col]), adding rows as needed. Returns the number of
  /// cells written. Write-up lines, computed amounts and merged-away cells are skipped.
  int pasteGrid(String text, {required int row, required int col}) {
    final grid = parseClipboardGrid(text);
    if (grid.isEmpty) return 0;
    final cols = table.headers.length;
    var written = 0;
    for (var i = 0; i < grid.length; i++) {
      final r = row + i;
      while (r >= table.rows.length) {
        table.rows.add(List<String>.filled(cols, ''));
      }
      if (table.isHeaderRow(r)) continue;
      final line = table.rows[r];
      while (line.length < cols) {
        line.add('');
      }
      for (var j = 0; j < grid[i].length; j++) {
        final c = col + j;
        if (c >= cols) break;
        if (!isEditable(r, c)) continue;
        line[c] = grid[i][j];
        written++;
      }
    }
    if (written > 0) {
      externalEdits.value++;
      structureChanged?.call();
    }
    return written;
  }

  void dispose() {
    active.dispose();
    externalEdits.dispose();
  }
}

/// One cell of the table: plain text until it is clicked, then a text box with spreadsheet keys.
class SheetCell extends StatelessWidget {
  final SheetController sheet;
  final int row;
  final int col;
  final int dataRow;
  final TextAlign textAlign;
  final Alignment alignment;
  final String hint;
  final VoidCallback onEdited;

  const SheetCell({
    super.key,
    required this.sheet,
    required this.row,
    required this.col,
    required this.dataRow,
    required this.textAlign,
    required this.alignment,
    required this.hint,
    required this.onEdited,
  });

  @override
  Widget build(BuildContext context) {
    return ValueListenableBuilder<(int, int)?>(
      valueListenable: sheet.active,
      builder: (context, current, _) {
        final isActive = current != null && current.$1 == row && current.$2 == col;
        return isActive
            ? _SheetEditor(sheet: sheet, row: row, col: col, dataRow: dataRow, textAlign: textAlign, alignment: alignment, hint: hint, onEdited: onEdited)
            : _SheetText(sheet: sheet, row: row, col: col, dataRow: dataRow, textAlign: textAlign, alignment: alignment, hint: hint);
      },
    );
  }
}

class _SheetText extends StatelessWidget {
  final SheetController sheet;
  final int row, col, dataRow;
  final TextAlign textAlign;
  final Alignment alignment;
  final String hint;

  const _SheetText({
    required this.sheet,
    required this.row,
    required this.col,
    required this.dataRow,
    required this.textAlign,
    required this.alignment,
    required this.hint,
  });

  @override
  Widget build(BuildContext context) {
    final raw = sheet.cellText(dataRow, col);
    final value = (raw == '<<' || raw == '^^') ? '' : raw;
    return GestureDetector(
      behavior: HitTestBehavior.opaque,
      onTap: () => sheet.activate(row, col),
      child: MouseRegion(
        cursor: SystemMouseCursors.text,
        child: Container(
          alignment: alignment,
          padding: const EdgeInsets.symmetric(vertical: 4),
          child: Text(
            value.isEmpty ? hint : value,
            textAlign: textAlign,
            style: value.isEmpty
                ? TextStyle(fontSize: 12, color: AppTheme.muted.withValues(alpha: 0.45))
                : TextStyle(fontSize: 13, color: AppTheme.text, fontFeatures: const [FontFeature.tabularFigures()]),
          ),
        ),
      ),
    );
  }
}

/// Turns a pasted block of cells (tabs or several lines) into a call to [onGrid] instead of putting it in the one text box.
class _PasteGridFormatter extends TextInputFormatter {
  final void Function(String pasted) onGrid;
  _PasteGridFormatter(this.onGrid);

  @override
  TextEditingValue formatEditUpdate(TextEditingValue oldValue, TextEditingValue newValue) {
    final before = oldValue.text;
    final after = newValue.text;
    var prefix = 0;
    while (prefix < before.length && prefix < after.length && before[prefix] == after[prefix]) {
      prefix++;
    }
    var suffix = 0;
    while (suffix < before.length - prefix &&
        suffix < after.length - prefix &&
        before[before.length - 1 - suffix] == after[after.length - 1 - suffix]) {
      suffix++;
    }
    final inserted = after.substring(prefix, after.length - suffix);
    // A single typed newline (Shift+Enter) is a line break; a tab, or several characters containing a newline, is a paste.
    final isGrid = inserted.contains('\t') || (inserted.contains('\n') && inserted.length > 1);
    if (!isGrid) return newValue;
    scheduleMicrotask(() => onGrid(inserted));
    return oldValue;
  }
}

class _SheetEditor extends StatefulWidget {
  final SheetController sheet;
  final int row, col, dataRow;
  final TextAlign textAlign;
  final Alignment alignment;
  final String hint;
  final VoidCallback onEdited;

  const _SheetEditor({
    required this.sheet,
    required this.row,
    required this.col,
    required this.dataRow,
    required this.textAlign,
    required this.alignment,
    required this.hint,
    required this.onEdited,
  });

  @override
  State<_SheetEditor> createState() => _SheetEditorState();
}

class _SheetEditorState extends State<_SheetEditor> {
  late final TextEditingController _controller = TextEditingController(text: widget.sheet.cellText(widget.dataRow, widget.col));

  bool get _stillActive => widget.sheet.active.value == (widget.row, widget.col);

  @override
  void initState() {
    super.initState();
    widget.sheet.externalEdits.addListener(_reload);
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (!mounted) return;
      Scrollable.ensureVisible(
        context,
        duration: Duration.zero,
        alignmentPolicy: widget.sheet.movedForward
            ? ScrollPositionAlignmentPolicy.keepVisibleAtEnd
            : ScrollPositionAlignmentPolicy.keepVisibleAtStart,
      );
    });
  }

  @override
  void dispose() {
    widget.sheet.externalEdits.removeListener(_reload);
    _controller.dispose();
    super.dispose();
  }

  void _reload() {
    final v = widget.sheet.cellText(widget.dataRow, widget.col);
    if (_controller.text != v) {
      _controller.value = TextEditingValue(text: v, selection: TextSelection.collapsed(offset: v.length));
    }
  }

  void _changed(String v) {
    final line = widget.sheet.table.rows[widget.dataRow];
    while (line.length <= widget.col) {
      line.add('');
    }
    line[widget.col] = v;
    widget.onEdited();
  }

  KeyEventResult _onKey(FocusNode node, KeyEvent event) {
    if (event is! KeyDownEvent && event is! KeyRepeatEvent) return KeyEventResult.ignored;
    // While an input method is composing text (accents, CJK), Enter and arrows belong to it.
    if (_controller.value.composing.isValid && !_controller.value.composing.isCollapsed) return KeyEventResult.ignored;
    final key = event.logicalKey;
    final shift = HardwareKeyboard.instance.isShiftPressed;
    final selection = _controller.selection;
    final sheet = widget.sheet;
    if (key == LogicalKeyboardKey.enter || key == LogicalKeyboardKey.numpadEnter) {
      if (shift) return KeyEventResult.ignored; // Shift+Enter: a line break inside the cell
      sheet.move(widget.row, widget.col, SheetMove.down);
      return KeyEventResult.handled;
    }
    if (key == LogicalKeyboardKey.tab) {
      sheet.move(widget.row, widget.col, shift ? SheetMove.previous : SheetMove.next);
      return KeyEventResult.handled;
    }
    if (key == LogicalKeyboardKey.arrowUp && selection.isCollapsed && selection.baseOffset <= 0) {
      sheet.move(widget.row, widget.col, SheetMove.up);
      return KeyEventResult.handled;
    }
    if (key == LogicalKeyboardKey.arrowDown && selection.isCollapsed && selection.baseOffset >= _controller.text.length) {
      sheet.move(widget.row, widget.col, SheetMove.down);
      return KeyEventResult.handled;
    }
    if (key == LogicalKeyboardKey.escape) {
      sheet.deactivate();
      return KeyEventResult.handled;
    }
    return KeyEventResult.ignored;
  }

  @override
  Widget build(BuildContext context) {
    return Focus(
      onKeyEvent: _onKey,
      onFocusChange: (hasFocus) {
        if (!hasFocus && _stillActive) widget.sheet.deactivate();
      },
      child: Align(
        alignment: widget.alignment,
        child: TextField(
          controller: _controller,
          autofocus: true,
          textAlign: widget.textAlign,
          maxLines: null,
          minLines: 1,
          keyboardType: TextInputType.multiline,
          inputFormatters: [
            _PasteGridFormatter((pasted) {
              if (mounted) widget.sheet.pasteGrid(pasted, row: widget.dataRow, col: widget.col);
            }),
          ],
          decoration: InputDecoration(
            hintText: widget.hint,
            hintStyle: TextStyle(fontSize: 12, color: AppTheme.muted.withValues(alpha: 0.45)),
            border: InputBorder.none,
            isDense: true,
            contentPadding: const EdgeInsets.symmetric(vertical: 4),
          ),
          style: TextStyle(fontSize: 13, color: AppTheme.text, fontFeatures: const [FontFeature.tabularFigures()]),
          onChanged: _changed,
          onTapOutside: (_) {
            if (_stillActive) widget.sheet.deactivate();
          },
        ),
      ),
    );
  }
}
