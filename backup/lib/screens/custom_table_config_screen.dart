import 'package:flutter/material.dart';
import '../models/models.dart';
import '../services/excel_import_service.dart';
import '../theme/app_theme.dart';
import '../theme/tokens.dart';
import '../widgets/common.dart';

/// Screen/Dialog for configuring a [CustomTable]:
/// - Table heading/header (rendered directly above the table in PDFs and invoices)
/// - Column count, names, and ordering (Add, Remove, Rename, Reorder columns)
/// - Auto-calculation settings (Quantity × Rate = Amount)
/// Uses [ResponsiveDialogShell] to present as a centered modal dialog on desktop
/// and a full-screen form on mobile.
class CustomTableConfigScreen extends StatefulWidget {
  final CustomTable table;
  final int tableIndex;

  const CustomTableConfigScreen({
    super.key,
    required this.table,
    this.tableIndex = 1,
  });

  @override
  State<CustomTableConfigScreen> createState() => _CustomTableConfigScreenState();
}

class _CustomTableConfigScreenState extends State<CustomTableConfigScreen> {
  final _formKey = GlobalKey<FormState>();

  late final TextEditingController _labelController;
  late final List<TextEditingController> _headerControllers;
  late List<List<String>> _workingRows;
  bool _isImporting = false;
  bool _hasImported = false;
  List<double>? _importedColumnWidths;
  List<double>? _importedRowHeights;

  late bool _hasAutoAmount;
  int? _qtyColIndex;
  int? _rateColIndex;
  int? _amtColIndex;

  double? _selectedFontSize;
  double? _selectedCellPadding;
  String? _selectedOrientation;
  late bool _centerMergedCells;

  @override
  void initState() {
    super.initState();
    final t = widget.table;
    _labelController = TextEditingController(text: t.label ?? '');
    _headerControllers = t.headers.map((h) => TextEditingController(text: h)).toList();

    // Deep copy rows
    _workingRows = t.rows.map((r) => List<String>.from(r)).toList();

    _hasAutoAmount = t.hasAutoAmount;
    _qtyColIndex = t.quantityColumnIndex;
    _rateColIndex = t.rateColumnIndex;
    _amtColIndex = t.amountColumnIndex;

    _selectedFontSize = t.fontSize;
    _selectedCellPadding = t.cellPadding;
    _selectedOrientation = t.orientation;
    _centerMergedCells = t.centerMergedCells;

    // Validate indices within current header count
    _sanitizeIndices();
  }

  void _sanitizeIndices() {
    final count = _headerControllers.length;
    if (_qtyColIndex != null && (_qtyColIndex! < 0 || _qtyColIndex! >= count)) {
      _qtyColIndex = null;
    }
    if (_rateColIndex != null && (_rateColIndex! < 0 || _rateColIndex! >= count)) {
      _rateColIndex = null;
    }
    if (_amtColIndex != null && (_amtColIndex! < 0 || _amtColIndex! >= count)) {
      _amtColIndex = null;
    }
  }

  @override
  void dispose() {
    _labelController.dispose();
    for (final c in _headerControllers) {
      c.dispose();
    }
    super.dispose();
  }

  void _addColumn() {
    setState(() {
      final newIndex = _headerControllers.length + 1;
      _headerControllers.add(TextEditingController(text: 'Column $newIndex'));

      // Add empty cell to every existing row
      for (final row in _workingRows) {
        row.add('');
      }

      // If no amount column was set, set it to the new last column
      if (_amtColIndex == null) {
        _amtColIndex = _headerControllers.length - 1;
      }
    });
  }

  void _removeColumn(int index) {
    if (_headerControllers.length <= 1) {
      ScaffoldMessenger.of(context).showSnackBar(
        const SnackBar(content: Text('Table must have at least one column')),
      );
      return;
    }

    final removed = _headerControllers[index];
    setState(() {
      _headerControllers.removeAt(index);

      // Remove from all rows
      for (final row in _workingRows) {
        if (index < row.length) {
          row.removeAt(index);
        }
      }

      // Adjust calculation column indices
      if (_qtyColIndex == index) {
        _qtyColIndex = null;
      } else if (_qtyColIndex != null && _qtyColIndex! > index) {
        _qtyColIndex = _qtyColIndex! - 1;
      }

      if (_rateColIndex == index) {
        _rateColIndex = null;
      } else if (_rateColIndex != null && _rateColIndex! > index) {
        _rateColIndex = _rateColIndex! - 1;
      }

      if (_amtColIndex == index) {
        _amtColIndex = _headerControllers.isNotEmpty ? _headerControllers.length - 1 : null;
      } else if (_amtColIndex != null && _amtColIndex! > index) {
        _amtColIndex = _amtColIndex! - 1;
      }

      if (_qtyColIndex == null || _rateColIndex == null) {
        _hasAutoAmount = false;
      }

      _sanitizeIndices();

      WidgetsBinding.instance.addPostFrameCallback((_) {
        removed.dispose();
      });
    });
  }

  void _moveColumn(int oldIndex, int newIndex) {
    if (newIndex < 0 || newIndex >= _headerControllers.length) return;

    setState(() {
      final controller = _headerControllers.removeAt(oldIndex);
      _headerControllers.insert(newIndex, controller);

      for (final row in _workingRows) {
        if (oldIndex < row.length && newIndex < row.length) {
          final cell = row.removeAt(oldIndex);
          row.insert(newIndex, cell);
        }
      }

      // Helper to remap index
      int? remap(int? col) {
        if (col == null) return null;
        if (col == oldIndex) return newIndex;
        if (oldIndex < newIndex) {
          if (col > oldIndex && col <= newIndex) return col - 1;
        } else {
          if (col >= newIndex && col < oldIndex) return col + 1;
        }
        return col;
      }

      _qtyColIndex = remap(_qtyColIndex);
      _rateColIndex = remap(_rateColIndex);
      _amtColIndex = remap(_amtColIndex);
    });
  }

  void _applyTemplate(String type) {
    setState(() {
      List<String> headers;
      int? qty;
      int? rate;
      int? amt;

      if (type == 'detailed') {
        headers = ['#', 'Item description', 'Unit', 'Quantity', 'Rate', 'Amount'];
        qty = 3;
        rate = 4;
        amt = 5;
      } else if (type == 'simple') {
        headers = ['#', 'Item description', 'Amount'];
        qty = null;
        rate = null;
        amt = 2;
      } else {
        // standard
        headers = ['#', 'Item description', 'Quantity', 'Rate', 'Amount'];
        qty = 2;
        rate = 3;
        amt = 4;
      }

      // Safely resize or update _headerControllers in place
      while (_headerControllers.length < headers.length) {
        _headerControllers.add(TextEditingController());
      }
      final excess = <TextEditingController>[];
      while (_headerControllers.length > headers.length) {
        excess.add(_headerControllers.removeLast());
      }
      for (int i = 0; i < headers.length; i++) {
        _headerControllers[i].text = headers[i];
      }

      // Realign working rows if any exist
      if (_workingRows.isNotEmpty) {
        final newRows = <List<String>>[];
        for (final row in _workingRows) {
          final newRow = List<String>.generate(headers.length, (i) {
            if (i < row.length) return row[i];
            return '';
          });
          newRows.add(newRow);
        }
        _workingRows = newRows;
      }

      _qtyColIndex = qty;
      _rateColIndex = rate;
      _amtColIndex = amt;
      _hasAutoAmount = qty != null && rate != null;
      _sanitizeIndices();

      if (excess.isNotEmpty) {
        WidgetsBinding.instance.addPostFrameCallback((_) {
          for (final c in excess) {
            c.dispose();
          }
        });
      }
    });
  }

  Future<void> _importFromExcel() async {
    if (_isImporting) return;
    setState(() => _isImporting = true);
    try {
      final picked = await ExcelImportService.pickSpreadsheetFile();
      if (picked == null || !mounted) return;

      final imported = await showDialog<CustomTable>(
        context: context,
        builder: (_) => ExcelImportDialog(
          fileName: picked.name,
          fileBytes: picked.bytes,
          currentTable: CustomTable(
            headers: _headerControllers.map((c) => c.text.trim()).toList(),
            rows: _workingRows,
            label: _labelController.text.trim(),
            amountColumnIndex: _amtColIndex,
            quantityColumnIndex: _hasAutoAmount ? _qtyColIndex : null,
            rateColumnIndex: _hasAutoAmount ? _rateColIndex : null,
            columnWidths: _hasImported ? _importedColumnWidths : widget.table.columnWidths,
            rowHeights: _hasImported ? _importedRowHeights : widget.table.rowHeights,
          ),
        ),
      );

      if (imported != null && mounted) {
        setState(() {
          _labelController.text = imported.label ?? '';
          while (_headerControllers.length < imported.headers.length) {
            _headerControllers.add(TextEditingController());
          }
          final excess = <TextEditingController>[];
          while (_headerControllers.length > imported.headers.length) {
            excess.add(_headerControllers.removeLast());
          }
          for (int i = 0; i < imported.headers.length; i++) {
            _headerControllers[i].text = imported.headers[i];
          }
          _workingRows = imported.rows.map((r) => List<String>.from(r)).toList();
          _amtColIndex = imported.amountColumnIndex;
          _qtyColIndex = imported.quantityColumnIndex;
          _rateColIndex = imported.rateColumnIndex;
          _hasAutoAmount = imported.hasAutoAmount;
          _hasImported = true;
          _importedColumnWidths = imported.columnWidths;
          _importedRowHeights = imported.rowHeights;
          _sanitizeIndices();

          if (excess.isNotEmpty) {
            WidgetsBinding.instance.addPostFrameCallback((_) {
              for (final c in excess) {
                c.dispose();
              }
            });
          }
        });
        ScaffoldMessenger.of(context).showSnackBar(
          SnackBar(
            content: Text('Successfully imported ${imported.rows.length} rows from ${picked.name}'),
            backgroundColor: AppTheme.success,
          ),
        );
      }
    } catch (error) {
      if (!mounted) return;
      ScaffoldMessenger.of(context).showSnackBar(SnackBar(
        content: Text(error is FormatException ? error.message : 'Unable to read the selected file. Please try again.'),
      ));
    } finally {
      if (mounted) setState(() => _isImporting = false);
    }
  }

  void _save() {
    if (!_formKey.currentState!.validate()) return;

    final newHeaders = _headerControllers.map((c) => c.text.trim()).toList();
    if (newHeaders.any((h) => h.isEmpty)) {
      ScaffoldMessenger.of(context).showSnackBar(
        const SnackBar(content: Text('Column names cannot be empty')),
      );
      return;
    }

    final table = widget.table;
    final labelText = _labelController.text.trim();
    table.label = labelText.isEmpty ? null : labelText;
    table.headers = newHeaders;

    // Ensure every row has exact number of columns
    for (final row in _workingRows) {
      while (row.length < newHeaders.length) {
        row.add('');
      }
      if (row.length > newHeaders.length) {
        row.removeRange(newHeaders.length, row.length);
      }
    }
    table.rows = _workingRows;
    if (_hasImported) {
      table.columnWidths = _importedColumnWidths;
      table.rowHeights = _importedRowHeights;
    }

    table.amountColumnIndex = (_amtColIndex != null && _amtColIndex! < newHeaders.length)
        ? _amtColIndex
        : null;

    if (_hasAutoAmount &&
        _qtyColIndex != null &&
        _rateColIndex != null &&
        _qtyColIndex! < newHeaders.length &&
        _rateColIndex! < newHeaders.length) {
      table.quantityColumnIndex = _qtyColIndex;
      table.rateColumnIndex = _rateColIndex;
    } else {
      table.quantityColumnIndex = null;
      table.rateColumnIndex = null;
    }

    table.fontSize = _selectedFontSize;
    table.cellPadding = _selectedCellPadding;
    table.orientation = _selectedOrientation;
    table.centerMergedCells = _centerMergedCells;

    Navigator.pop(context, table);
  }

  @override
  Widget build(BuildContext context) {
    return ResponsiveDialogShell(
      title: Row(
        children: [
          Container(
            padding: const EdgeInsets.all(8),
            decoration: BoxDecoration(
              color: AppTheme.accent.withOpacity(0.1),
              borderRadius: BorderRadius.circular(8),
            ),
            child: Icon(Icons.tune, size: 20, color: AppTheme.accent),
          ),
          const SizedBox(width: 12),
          Expanded(
            child: Text(
              'Table #${widget.tableIndex} Settings & Columns',
              style: TextStyle(fontSize: 16, fontWeight: FontWeight.w700, color: AppTheme.text),
              overflow: TextOverflow.ellipsis,
            ),
          ),
        ],
      ),
      footer: Row(
        mainAxisAlignment: MainAxisAlignment.end,
        children: [
          OutlinedButton(
            onPressed: () => Navigator.pop(context),
            style: OutlinedButton.styleFrom(
              padding: const EdgeInsets.symmetric(horizontal: 18, vertical: 12),
              shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(8)),
            ),
            child: const Text('Cancel'),
          ),
          const SizedBox(width: 12),
          ElevatedButton.icon(
            onPressed: _save,
            icon: const Icon(Icons.check, size: 18),
            label: const Text('Apply Table Settings'),
            style: ElevatedButton.styleFrom(
              backgroundColor: AppTheme.accent,
              foregroundColor: Colors.white,
              padding: const EdgeInsets.symmetric(horizontal: 20, vertical: 12),
              shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(8)),
            ),
          ),
        ],
      ),
      body: Form(
        key: _formKey,
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            // 1. Table Heading / Title Section
            Container(
              decoration: BoxDecoration(
                color: AppTheme.surface,
                borderRadius: BorderRadius.circular(10),
                border: Border.all(color: AppTheme.border),
              ),
              padding: const EdgeInsets.all(AppSpace.md),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Row(
                    children: [
                      Icon(Icons.title, size: 18, color: AppTheme.accent),
                      const SizedBox(width: 8),
                      Text(
                        'TABLE HEADING',
                        style: TextStyle(
                          fontSize: 11,
                          fontWeight: FontWeight.w700,
                          letterSpacing: 0.8,
                          color: AppTheme.muted,
                        ),
                      ),
                    ],
                  ),
                  const SizedBox(height: 6),
                  Text(
                    'Rendered as a section title directly above this table in PDF exports and invoices.',
                    style: TextStyle(fontSize: 12, color: AppTheme.muted),
                  ),
                  const SizedBox(height: 12),
                  TextFormField(
                    controller: _labelController,
                    decoration: InputDecoration(
                      hintText: 'e.g. Civil Works Phase 1, Milestone Deliverables, IT Services',
                      labelText: 'Table Heading (Optional)',
                      prefixIcon: const Icon(Icons.text_fields, size: 18),
                      border: OutlineInputBorder(
                        borderRadius: BorderRadius.circular(8),
                        borderSide: BorderSide(color: AppTheme.border),
                      ),
                      enabledBorder: OutlineInputBorder(
                        borderRadius: BorderRadius.circular(8),
                        borderSide: BorderSide(color: AppTheme.border),
                      ),
                      filled: true,
                      fillColor: AppTheme.subtle,
                      isDense: true,
                    ),
                  ),
                ],
              ),
            ),
            const SizedBox(height: 14),

            // 2. Quick Templates Bar
            Container(
              decoration: BoxDecoration(
                color: AppTheme.surface,
                borderRadius: BorderRadius.circular(10),
                border: Border.all(color: AppTheme.border),
              ),
              padding: const EdgeInsets.all(AppSpace.md),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text(
                    'QUICK COLUMN PRESETS',
                    style: TextStyle(
                      fontSize: 11,
                      fontWeight: FontWeight.w700,
                      letterSpacing: 0.8,
                      color: AppTheme.muted,
                    ),
                  ),
                  const SizedBox(height: 8),
                  Wrap(
                    spacing: 8,
                    runSpacing: 8,
                    children: [
                      ActionChip(
                        avatar: const Icon(Icons.table_view, size: 14),
                        label: const Text('Standard (5 cols)', style: TextStyle(fontSize: 12)),
                        onPressed: () => _applyTemplate('standard'),
                      ),
                      ActionChip(
                        avatar: const Icon(Icons.view_week, size: 14),
                        label: const Text('Detailed with Unit (6 cols)', style: TextStyle(fontSize: 12)),
                        onPressed: () => _applyTemplate('detailed'),
                      ),
                      ActionChip(
                        avatar: const Icon(Icons.short_text, size: 14),
                        label: const Text('Simple (3 cols)', style: TextStyle(fontSize: 12)),
                        onPressed: () => _applyTemplate('simple'),
                      ),
                      ActionChip(
                        avatar: Icon(Icons.upload_file_outlined, size: 14, color: AppTheme.accent),
                        label: const Text('Import from Excel', style: TextStyle(fontSize: 12, fontWeight: FontWeight.w600)),
                        onPressed: _isImporting ? null : _importFromExcel,
                      ),
                    ],
                  ),
                ],
              ),
            ),
            const SizedBox(height: 14),

            // 3. Table Columns Manager
            Container(
              decoration: BoxDecoration(
                color: AppTheme.surface,
                borderRadius: BorderRadius.circular(10),
                border: Border.all(color: AppTheme.border),
              ),
              padding: const EdgeInsets.all(AppSpace.md),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Row(
                    mainAxisAlignment: MainAxisAlignment.spaceBetween,
                    children: [
                      Row(
                        children: [
                          Icon(Icons.view_column_outlined, size: 18, color: AppTheme.accent),
                          const SizedBox(width: 8),
                          Text(
                            'COLUMNS (${_headerControllers.length})',
                            style: TextStyle(
                              fontSize: 11,
                              fontWeight: FontWeight.w700,
                              letterSpacing: 0.8,
                              color: AppTheme.muted,
                            ),
                          ),
                        ],
                      ),
                      TextButton.icon(
                        onPressed: _addColumn,
                        icon: const Icon(Icons.add, size: 16),
                        label: const Text('Add Column', style: TextStyle(fontSize: 12)),
                        style: TextButton.styleFrom(
                          padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 4),
                          minimumSize: Size.zero,
                          tapTargetSize: MaterialTapTargetSize.shrinkWrap,
                        ),
                      ),
                    ],
                  ),
                  const SizedBox(height: 12),

                  for (int i = 0; i < _headerControllers.length; i++) ...[
                    if (i > 0) const SizedBox(height: 8),
                    _buildColumnEditorRow(i),
                  ],
                ],
              ),
            ),
            const SizedBox(height: 14),

            // 4. Calculation Settings (Quantity * Rate)
            Container(
              decoration: BoxDecoration(
                color: AppTheme.surface,
                borderRadius: BorderRadius.circular(10),
                border: Border.all(color: AppTheme.border),
              ),
              padding: const EdgeInsets.all(AppSpace.md),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Row(
                    mainAxisAlignment: MainAxisAlignment.spaceBetween,
                    children: [
                      Row(
                        children: [
                          Icon(Icons.calculate_outlined, size: 18, color: AppTheme.accent),
                          const SizedBox(width: 8),
                          Text(
                            'AUTO-CALCULATE AMOUNT',
                            style: TextStyle(
                              fontSize: 11,
                              fontWeight: FontWeight.w700,
                              letterSpacing: 0.8,
                              color: AppTheme.muted,
                            ),
                          ),
                        ],
                      ),
                      Switch(
                        value: _hasAutoAmount,
                        onChanged: (val) {
                          setState(() {
                            _hasAutoAmount = val;
                            if (val) {
                              // Attempt auto detection
                              _autoDetectCalcColumns();
                            }
                          });
                        },
                      ),
                    ],
                  ),
                  Text(
                    'Automatically multiplies Quantity × Rate into the Amount column for each row.',
                    style: TextStyle(fontSize: 12, color: AppTheme.muted),
                  ),
                  if (!_hasAutoAmount) ...[
                    const SizedBox(height: 14),
                    _buildDropdownField(
                      label: 'Amount column for totals',
                      value: _amtColIndex,
                      onChanged: (v) => setState(() => _amtColIndex = v),
                    ),
                  ],
                  if (_hasAutoAmount) ...[
                    const SizedBox(height: 14),
                    const Divider(height: 1),
                    const SizedBox(height: 14),
                    _buildDropdownField(
                      label: 'Quantity Column',
                      value: _qtyColIndex,
                      onChanged: (v) => setState(() => _qtyColIndex = v),
                    ),
                    const SizedBox(height: 12),
                    _buildDropdownField(
                      label: 'Rate / Unit Price Column',
                      value: _rateColIndex,
                      onChanged: (v) => setState(() => _rateColIndex = v),
                    ),
                    const SizedBox(height: 12),
                    _buildDropdownField(
                      label: 'Result Amount Column',
                      value: _amtColIndex,
                      onChanged: (v) => setState(() => _amtColIndex = v),
                    ),
                  ],
                ],
              ),
            ),
            const SizedBox(height: 14),

            // 5. Collapsible Advanced Settings (Collapsed by default)
            Material(
              color: AppTheme.surface,
              shape: RoundedRectangleBorder(
                borderRadius: BorderRadius.circular(10),
                side: BorderSide(color: AppTheme.border),
              ),
              child: Theme(
                data: Theme.of(context).copyWith(dividerColor: Colors.transparent),
                child: ExpansionTile(
                  initiallyExpanded: false,
                  tilePadding: const EdgeInsets.symmetric(horizontal: AppSpace.md, vertical: 4),
                  childrenPadding: const EdgeInsets.fromLTRB(AppSpace.md, 0, AppSpace.md, AppSpace.md),
                  leading: Icon(Icons.tune, size: 20, color: AppTheme.muted),
                  title: Text(
                    'ADVANCED TABLE OPTIONS',
                    style: TextStyle(
                      fontSize: 11,
                      fontWeight: FontWeight.w700,
                      letterSpacing: 0.8,
                      color: AppTheme.muted,
                    ),
                  ),
                  subtitle: Text(
                    'Font size, cell padding, merged cell alignment, and page orientation overrides',
                    style: TextStyle(fontSize: 12, color: AppTheme.muted),
                  ),
                  children: [
                    const Divider(height: 1),
                    const SizedBox(height: 14),

                    // Center Merged Values Toggle
                    Row(
                      mainAxisAlignment: MainAxisAlignment.spaceBetween,
                      children: [
                        Expanded(
                          child: Column(
                            crossAxisAlignment: CrossAxisAlignment.start,
                            children: [
                              Text(
                                'Center Merged Cell Values',
                                style: TextStyle(fontSize: 13, fontWeight: FontWeight.w600, color: AppTheme.text),
                              ),
                              const SizedBox(height: 2),
                              Text(
                                'Horizontally and vertically center text inside merged cells in editor and PDF',
                                style: TextStyle(fontSize: 12, color: AppTheme.muted),
                              ),
                            ],
                          ),
                        ),
                        Switch(
                          value: _centerMergedCells,
                          onChanged: (val) => setState(() => _centerMergedCells = val),
                        ),
                      ],
                    ),
                    const SizedBox(height: 14),
                    const Divider(height: 1),
                    const SizedBox(height: 14),

                    // Font Size Override
                    Row(
                      mainAxisAlignment: MainAxisAlignment.spaceBetween,
                      children: [
                        Column(
                          crossAxisAlignment: CrossAxisAlignment.start,
                          children: [
                            Text(
                              'Table Font Size',
                              style: TextStyle(fontSize: 13, fontWeight: FontWeight.w600, color: AppTheme.text),
                            ),
                            Text(
                              _selectedFontSize != null
                                  ? '${_selectedFontSize!.toStringAsFixed(1)} pt (Custom override)'
                                  : 'Auto (Recommended)',
                              style: TextStyle(fontSize: 12, color: AppTheme.muted),
                            ),
                          ],
                        ),
                        if (_selectedFontSize != null)
                          TextButton(
                            onPressed: () => setState(() => _selectedFontSize = null),
                            child: const Text('Reset to Auto', style: TextStyle(fontSize: 12)),
                          ),
                      ],
                    ),
                    Slider(
                      value: _selectedFontSize ?? 8.5,
                      min: 6.5,
                      max: 12.0,
                      divisions: 11,
                      label: '${(_selectedFontSize ?? 8.5).toStringAsFixed(1)} pt',
                      onChanged: (val) => setState(() => _selectedFontSize = val),
                    ),
                    const SizedBox(height: 12),

                    // Cell Padding Override
                    Row(
                      mainAxisAlignment: MainAxisAlignment.spaceBetween,
                      children: [
                        Column(
                          crossAxisAlignment: CrossAxisAlignment.start,
                          children: [
                            Text(
                              'Cell Padding',
                              style: TextStyle(fontSize: 13, fontWeight: FontWeight.w600, color: AppTheme.text),
                            ),
                            Text(
                              _selectedCellPadding != null
                                  ? '${_selectedCellPadding!.toStringAsFixed(1)} pt'
                                  : 'Auto (Scales with font size)',
                              style: TextStyle(fontSize: 12, color: AppTheme.muted),
                            ),
                          ],
                        ),
                        if (_selectedCellPadding != null)
                          TextButton(
                            onPressed: () => setState(() => _selectedCellPadding = null),
                            child: const Text('Reset to Auto', style: TextStyle(fontSize: 12)),
                          ),
                      ],
                    ),
                    Slider(
                      value: _selectedCellPadding ?? 4.0,
                      min: 2.0,
                      max: 8.0,
                      divisions: 12,
                      label: '${(_selectedCellPadding ?? 4.0).toStringAsFixed(1)} pt',
                      onChanged: (val) => setState(() => _selectedCellPadding = val),
                    ),
                    const SizedBox(height: 12),

                    // Document Orientation
                    Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        Text(
                          'PDF Page Orientation',
                          style: TextStyle(fontSize: 13, fontWeight: FontWeight.w600, color: AppTheme.text),
                        ),
                        const SizedBox(height: 4),
                        Text(
                          'Portrait is standard for invoices. Landscape expands printable width for tables with many columns.',
                          style: TextStyle(fontSize: 12, color: AppTheme.muted),
                        ),
                        const SizedBox(height: 8),
                        SegmentedButton<String>(
                          segments: const [
                            ButtonSegment(
                              value: 'portrait',
                              label: Text('Portrait (Standard)'),
                              icon: Icon(Icons.portrait, size: 16),
                            ),
                            ButtonSegment(
                              value: 'landscape',
                              label: Text('Landscape (Wide)'),
                              icon: Icon(Icons.landscape, size: 16),
                            ),
                          ],
                          selected: {_selectedOrientation ?? 'portrait'},
                          onSelectionChanged: (val) {
                            setState(() => _selectedOrientation = val.first);
                          },
                        ),
                      ],
                    ),
                  ],
                ),
              ),
            ),
          ],
        ),
      ),
    );
  }

  void _autoDetectCalcColumns() {
    for (int i = 0; i < _headerControllers.length; i++) {
      final name = _headerControllers[i].text.toLowerCase();
      if (_qtyColIndex == null && (name.contains('qty') || name.contains('quantity'))) {
        _qtyColIndex = i;
      } else if (_rateColIndex == null && (name.contains('rate') || name.contains('price'))) {
        _rateColIndex = i;
      } else if (_amtColIndex == null && (name.contains('amount') || name.contains('total'))) {
        _amtColIndex = i;
      }
    }
    _amtColIndex ??= _headerControllers.isNotEmpty ? _headerControllers.length - 1 : null;
  }

  Widget _buildColumnEditorRow(int index) {
    final canMoveUp = index > 0;
    final canMoveDown = index < _headerControllers.length - 1;
    final canDelete = _headerControllers.length > 1;

    return Container(
      key: ValueKey(_headerControllers[index]),
      padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 6),
      decoration: BoxDecoration(
        color: AppTheme.subtle,
        borderRadius: BorderRadius.circular(8),
        border: Border.all(color: AppTheme.border),
      ),
      child: Row(
        children: [
          Container(
            padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 4),
            decoration: BoxDecoration(
              color: AppTheme.surface,
              borderRadius: BorderRadius.circular(4),
              border: Border.all(color: AppTheme.border),
            ),
            child: Text(
              '#${index + 1}',
              style: TextStyle(fontSize: 11, fontWeight: FontWeight.bold, color: AppTheme.muted),
            ),
          ),
          const SizedBox(width: 8),
          Expanded(
            child: TextFormField(
              controller: _headerControllers[index],
              keyboardType: TextInputType.multiline,
              minLines: 1,
              maxLines: 3,
              decoration: InputDecoration(
                isDense: true,
                filled: true,
                fillColor: AppTheme.surface,
                contentPadding: const EdgeInsets.symmetric(horizontal: 10, vertical: 8),
                border: OutlineInputBorder(
                  borderRadius: BorderRadius.circular(6),
                  borderSide: BorderSide(color: AppTheme.border),
                ),
                enabledBorder: OutlineInputBorder(
                  borderRadius: BorderRadius.circular(6),
                  borderSide: BorderSide(color: AppTheme.border),
                ),
                hintText: 'Column Name (Enter or /n to wrap)',
              ),
              style: const TextStyle(fontSize: 13.5, fontWeight: FontWeight.w600),
              validator: (v) => (v == null || v.trim().isEmpty) ? 'Required' : null,
              onChanged: (_) {
                // If this is one of the calculation columns, trigger re-render
                if (index == _qtyColIndex || index == _rateColIndex || index == _amtColIndex) {
                  setState(() {});
                }
              },
            ),
          ),
          const SizedBox(width: 6),
          if (canMoveUp)
            IconButton(
              icon: const Icon(Icons.arrow_upward, size: 16),
              tooltip: 'Move column left/up',
              padding: EdgeInsets.zero,
              constraints: const BoxConstraints(minWidth: 28, minHeight: 28),
              onPressed: () => _moveColumn(index, index - 1),
            ),
          if (canMoveDown)
            IconButton(
              icon: const Icon(Icons.arrow_downward, size: 16),
              tooltip: 'Move column right/down',
              padding: EdgeInsets.zero,
              constraints: const BoxConstraints(minWidth: 28, minHeight: 28),
              onPressed: () => _moveColumn(index, index + 1),
            ),
          IconButton(
            icon: Icon(Icons.delete_outline, size: 18, color: canDelete ? Colors.red : Colors.grey),
            tooltip: 'Remove column',
            padding: EdgeInsets.zero,
            constraints: const BoxConstraints(minWidth: 28, minHeight: 28),
            onPressed: canDelete ? () => _removeColumn(index) : null,
          ),
        ],
      ),
    );
  }

  Widget _buildDropdownField({
    required String label,
    required int? value,
    required ValueChanged<int?> onChanged,
  }) {
    final count = _headerControllers.length;
    final effectiveValue = (value != null && value >= 0 && value < count) ? value : null;
    final headerNames = _headerControllers.map((c) => c.text).join('|');

    return DropdownButtonFormField<int?>(
      key: ValueKey('dropdown_${label}_${effectiveValue}_${count}_$headerNames'),
      isExpanded: true,
      value: effectiveValue,
      decoration: InputDecoration(
        labelText: label,
        isDense: true,
        filled: true,
        fillColor: AppTheme.subtle,
        border: OutlineInputBorder(borderRadius: BorderRadius.circular(8)),
        enabledBorder: OutlineInputBorder(
          borderRadius: BorderRadius.circular(8),
          borderSide: BorderSide(color: AppTheme.border),
        ),
        contentPadding: const EdgeInsets.symmetric(horizontal: 12, vertical: 10),
      ),
      items: [
        const DropdownMenuItem<int?>(
          value: null,
          child: Text('None', style: TextStyle(color: Colors.grey)),
        ),
        for (int i = 0; i < count; i++)
          DropdownMenuItem<int?>(
            value: i,
            child: Text(
              'Column #${i + 1}: ${_headerControllers[i].text.isEmpty ? "(unnamed)" : _headerControllers[i].text}',
              overflow: TextOverflow.ellipsis,
            ),
          ),
      ],
      onChanged: onChanged,
    );
  }
}
