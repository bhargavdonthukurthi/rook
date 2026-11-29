import 'dart:math' as math;

import 'package:flutter/foundation.dart';
import 'package:flutter/material.dart';
import 'package:intl/intl.dart';

import '../models/models.dart';
import '../services/excel_import_service.dart';
import '../services/spreadsheet_parser.dart';
import '../services/table_layout/spreadsheet_preview_layout.dart';
import '../theme/app_theme.dart';
import 'common.dart';
import 'spreadsheet_preview.dart';

Map<String, List<List<String>>> _parseFile(
  ({String name, Uint8List bytes}) file,
) => SpreadsheetParser.parse(file.name, file.bytes);

class ExcelImportDialog extends StatefulWidget {
  final String fileName;
  final Uint8List fileBytes;
  final CustomTable? currentTable;

  const ExcelImportDialog({
    super.key,
    required this.fileName,
    required this.fileBytes,
    this.currentTable,
  });

  @override
  State<ExcelImportDialog> createState() => _ExcelImportDialogState();
}

class _ExcelImportDialogState extends State<ExcelImportDialog> {
  Map<String, List<List<String>>>? _sheets;
  String? _selectedSheet;
  String? _error;
  String? _validation;
  bool _firstRowIsHeader = true;
  bool _appendMode = false;
  bool _amountOverridden = false;
  int? _amountOverride;
  CustomTable? _incoming;
  CustomTable? _prepared;
  SpreadsheetPreviewLayout? _layout;
  List<int> _possibleTotalRows = [];
  late final TextEditingController _labelController;

  @override
  void initState() {
    super.initState();
    _labelController = TextEditingController(
      text: widget.currentTable?.label ?? '',
    );
    _load();
  }

  Future<void> _load() async {
    setState(() => _error = null);
    try {
      // Allow the initial loading frame to paint before web compute runs.
      await Future<void>.delayed(const Duration(milliseconds: 20));
      final sheets = await compute(_parseFile, (
        name: widget.fileName,
        bytes: widget.fileBytes,
      ));
      if (!mounted) return;
      setState(() {
        _sheets = sheets;
        _selectSheet(sheets.keys.first);
        _review();
      });
    } catch (error) {
      if (!mounted) return;
      setState(
        () => _error = error is FormatException
            ? error.message
            : 'Unable to read this spreadsheet. Save a new copy and try again.',
      );
    }
  }

  void _selectSheet(String name) {
    _selectedSheet = name;
    _firstRowIsHeader = !ExcelImportService.hasMergedFirstRow(_sheets![name]!);
    _amountOverridden = false;
    if ((widget.currentTable?.label ?? '').isEmpty) {
      _labelController.text = name == 'Sheet1' ? '' : name;
    }
  }

  // Build the review once per option change, never on scrolling or inspecting a
  // cell. Keep the incoming sheet visible even if appending cannot be applied.
  void _review() {
    final rows = _sheets?[_selectedSheet] ?? <List<String>>[];
    _incoming = null;
    _prepared = null;
    _layout = null;
    _validation = null;
    _possibleTotalRows = [];
    try {
      _incoming = ExcelImportService.buildCustomTable(
        rawRows: rows,
        firstRowIsHeader: _firstRowIsHeader,
      );
    } on FormatException catch (error) {
      _validation = error.message;
      // A merged heading cannot become plain labels, but the complete sheet
      // should still be available to inspect while the user corrects options.
      if (rows.isNotEmpty) {
        _incoming = ExcelImportService.buildCustomTable(
          rawRows: rows,
          firstRowIsHeader: false,
        );
      }
    }
    final incoming = _incoming;
    if (incoming == null) return;
    if (_appendMode) {
      incoming.amountColumnIndex = widget.currentTable?.amountColumnIndex;
    } else if (_amountOverridden) {
      incoming.amountColumnIndex = _amountOverride;
    }
    final amount = incoming.amountColumnIndex;
    if (amount != null && (amount < 0 || amount >= incoming.headers.length)) {
      incoming.amountColumnIndex = null;
    }
    _layout = SpreadsheetPreviewLayout(incoming);
    final summaryLabel = RegExp(
      r'^(sub\s*total|grand\s*total|total|vat|tax)\s*[:%]?$',
      caseSensitive: false,
    );
    for (var row = 0; row < incoming.rows.length; row++) {
      final values = incoming.rows[row].where(
        (value) => value.isNotEmpty && value != '<<' && value != '^^',
      );
      if (values.isNotEmpty && summaryLabel.hasMatch(values.first.trim())) {
        _possibleTotalRows.add(row + _firstDataRow);
      }
    }
    if (_validation != null) return;
    try {
      _prepared = ExcelImportService.buildCustomTable(
        rawRows: rows,
        firstRowIsHeader: _firstRowIsHeader,
        existingTable: widget.currentTable,
        appendOnly: _appendMode,
      );
      if (!_appendMode) {
        _prepared!.amountColumnIndex = incoming.amountColumnIndex;
      }
    } on FormatException catch (error) {
      _validation = error.message;
    }
  }

  int get _firstDataRow =>
      _firstRowIsHeader &&
          !ExcelImportService.hasMergedFirstRow(
            _sheets?[_selectedSheet] ?? [],
          ) &&
          (_sheets?[_selectedSheet]?.length ?? 0) > 1
      ? 2
      : 1;

  void _change(VoidCallback change) => setState(() {
    change();
    _review();
  });

  void _openOptions() {
    showModalBottomSheet<void>(
      context: context,
      isScrollControlled: true,
      useSafeArea: true,
      builder: (context) => StatefulBuilder(
        builder: (context, updateSheet) {
          return Padding(
            padding: EdgeInsets.only(
              bottom: MediaQuery.viewInsetsOf(context).bottom,
            ),
            child: SizedBox(
              height: MediaQuery.sizeOf(context).height * 0.75,
              child: Column(
                children: [
                  Padding(
                    padding: const EdgeInsets.fromLTRB(16, 8, 8, 0),
                    child: Row(
                      children: [
                        const Expanded(
                          child: Text(
                            'Import options',
                            style: TextStyle(
                              fontSize: 18,
                              fontWeight: FontWeight.w700,
                            ),
                          ),
                        ),
                        IconButton(
                          tooltip: 'Close options',
                          onPressed: () => Navigator.pop(context),
                          icon: const Icon(Icons.close),
                        ),
                      ],
                    ),
                  ),
                  const Divider(height: 1),
                  Expanded(
                    child: SingleChildScrollView(
                      padding: const EdgeInsets.all(16),
                      child: _options((callback) {
                        _change(callback);
                        updateSheet(() {});
                      }),
                    ),
                  ),
                ],
              ),
            ),
          );
        },
      ),
    );
  }

  @override
  void dispose() {
    _labelController.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final size = MediaQuery.sizeOf(context);
    final body = _frame();
    return size.width >= 1000 && size.height >= 560
        ? Dialog(
            insetPadding: const EdgeInsets.all(24),
            child: SizedBox(
              width: 1200,
              height: math.min(900, size.height - 48),
              child: body,
            ),
          )
        : Dialog.fullscreen(child: SafeArea(child: body));
  }

  Widget _frame() => Material(
    color: AppTheme.surface,
    child: Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        Padding(
          padding: const EdgeInsets.fromLTRB(16, 8, 8, 8),
          child: Row(
            children: [
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    const Text(
                      'Review spreadsheet import',
                      style: TextStyle(
                        fontSize: 18,
                        fontWeight: FontWeight.w700,
                      ),
                    ),
                    const SizedBox(height: 4),
                    Tooltip(
                      message: widget.fileName,
                      child: Text(
                        '${widget.fileName} · ${(widget.fileBytes.length / 1024).toStringAsFixed(1)} KB',
                        maxLines: 1,
                        overflow: TextOverflow.ellipsis,
                        style: TextStyle(fontSize: 12, color: AppTheme.muted),
                      ),
                    ),
                  ],
                ),
              ),
              IconButton(
                tooltip: 'Cancel import',
                onPressed: () => Navigator.pop(context),
                icon: const Icon(Icons.close),
              ),
            ],
          ),
        ),
        const Divider(height: 1),
        if (_incoming != null) _summary(),
        Expanded(
          child: _sheets == null
              ? (_error == null ? const _ImportLoading() : _loadError())
              : LayoutBuilder(
                  builder: (context, bounds) {
                    final wide = bounds.maxWidth >= 960;
                    return Row(
                      crossAxisAlignment: CrossAxisAlignment.stretch,
                      children: [
                        if (wide) ...[
                          SizedBox(
                            width: 280,
                            child: SingleChildScrollView(
                              primary: false,
                              padding: const EdgeInsets.all(16),
                              child: _options(_change),
                            ),
                          ),
                          VerticalDivider(width: 1, color: AppTheme.border),
                        ],
                        Expanded(
                          child: Padding(
                            padding: const EdgeInsets.fromLTRB(12, 4, 12, 0),
                            child: Column(
                              crossAxisAlignment: CrossAxisAlignment.stretch,
                              children: [
                                Row(
                                  children: [
                                    const Expanded(
                                      child: Text(
                                        'Full sheet preview',
                                        style: TextStyle(
                                          fontSize: 13,
                                          fontWeight: FontWeight.w600,
                                        ),
                                      ),
                                    ),
                                    if (!wide)
                                      TextButton.icon(
                                        onPressed: _openOptions,
                                        icon: const Icon(Icons.tune, size: 18),
                                        label: const Text('Import options'),
                                      )
                                    else
                                      const SizedBox(height: 40),
                                  ],
                                ),
                                if (_validation != null ||
                                    _possibleTotalRows.isNotEmpty)
                                  ConstrainedBox(
                                    constraints: BoxConstraints(
                                      maxHeight: bounds.maxHeight * 0.3,
                                    ),
                                    child: SingleChildScrollView(
                                      child: Padding(
                                        padding: const EdgeInsets.only(
                                          bottom: 8,
                                        ),
                                        child: Text(
                                          _validation ??
                                              'Possible total rows: ${_possibleTotalRows.join(', ')}. These rows are included in the imported subtotal; review them before importing.',
                                          style: TextStyle(
                                            fontSize: 12,
                                            color: _validation != null
                                                ? AppTheme.danger
                                                : AppTheme.warning,
                                          ),
                                        ),
                                      ),
                                    ),
                                  ),
                                Expanded(
                                  child: _incoming == null
                                      ? const Center(
                                          child: Text(
                                            'This sheet has no data rows. Select another sheet in Import options.',
                                          ),
                                        )
                                      : SpreadsheetPreview(
                                          table: _incoming!,
                                          layout: _layout,
                                          firstDataRow: _firstDataRow,
                                        ),
                                ),
                              ],
                            ),
                          ),
                        ),
                      ],
                    );
                  },
                ),
        ),
        const Divider(height: 1),
        Padding(
          padding: const EdgeInsets.all(12),
          child: Row(
            children: [
              Expanded(
                child: Text(
                  _appendMode
                      ? 'Append to existing table'
                      : 'Replace current table',
                  style: TextStyle(color: AppTheme.muted, fontSize: 12),
                ),
              ),
              const SizedBox(width: 8),
              FilledButton(
                onPressed: _prepared == null
                    ? null
                    : () {
                        _prepared!.label = _labelController.text.trim().isEmpty
                            ? null
                            : _labelController.text.trim();
                        Navigator.pop(context, _prepared);
                      },
                child: Text(
                  '${_appendMode ? 'Append' : 'Import'} ${_incoming?.rows.length ?? 0} rows',
                ),
              ),
            ],
          ),
        ),
      ],
    ),
  );

  Widget _summary() {
    final table = _incoming!;
    final amount = table.amountColumnIndex;
    final money = NumberFormat('#,##0.00');
    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 8),
      decoration: BoxDecoration(
        color: AppTheme.subtle,
        border: Border(bottom: BorderSide(color: AppTheme.border)),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Text(
            '$_selectedSheet · ${table.rows.length} rows · ${table.headers.length} columns · ${_layout?.mergedRanges ?? 0} merged ranges',
            style: const TextStyle(fontSize: 12, fontWeight: FontWeight.w600),
          ),
          const SizedBox(height: 4),
          Text(
            amount == null
                ? 'Amount column: None — choose a column in Import options to include totals.'
                : 'Amount: ${SpreadsheetPreviewLayout.columnName(amount)} (${table.headers[amount]}) · Imported subtotal: ${money.format(table.subtotal)}${_appendMode && _prepared != null ? ' · After append: ${money.format(_prepared!.subtotal)}' : ''}',
            style: TextStyle(fontSize: 12, color: AppTheme.muted),
          ),
        ],
      ),
    );
  }

  Widget _options(void Function(VoidCallback) change) {
    final table = _incoming;
    final mergedHeader = ExcelImportService.hasMergedFirstRow(
      _sheets?[_selectedSheet] ?? [],
    );
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        Labeled(
          label: 'Sheet',
          child: DropdownButtonFormField<String>(
            key: ValueKey('sheet_$_selectedSheet'),
            initialValue: _selectedSheet,
            isExpanded: true,
            items: _sheets!.keys
                .map(
                  (name) => DropdownMenuItem(
                    value: name,
                    child: Text(name, overflow: TextOverflow.ellipsis),
                  ),
                )
                .toList(),
            onChanged: (name) {
              if (name != null) change(() => _selectSheet(name));
            },
          ),
        ),
        const SizedBox(height: 16),
        Labeled(
          label: 'Table heading',
          child: TextField(
            controller: _labelController,
            decoration: const InputDecoration(hintText: 'e.g. Scope of work'),
          ),
        ),
        const SizedBox(height: 8),
        SwitchListTile.adaptive(
          contentPadding: EdgeInsets.zero,
          title: const Text(
            'First row contains column headers',
            style: TextStyle(fontSize: 13),
          ),
          subtitle: Text(
            mergedHeader
                ? 'Keep this off to preserve merged headings in the body.'
                : 'Row 1 becomes the column labels.',
            style: const TextStyle(fontSize: 12),
          ),
          value: _firstRowIsHeader,
          onChanged: (value) => change(() {
            _firstRowIsHeader = value;
            _amountOverridden = false;
          }),
        ),
        if (widget.currentTable != null && widget.currentTable!.rows.isNotEmpty)
          SwitchListTile.adaptive(
            contentPadding: EdgeInsets.zero,
            title: const Text(
              'Append to existing table',
              style: TextStyle(fontSize: 13),
            ),
            subtitle: const Text(
              'Columns must match in count and order.',
              style: TextStyle(fontSize: 12),
            ),
            value: _appendMode,
            onChanged: (value) => change(() => _appendMode = value),
          ),
        const SizedBox(height: 16),
        if (table != null)
          Labeled(
            label: 'Amount column for totals',
            child: DropdownButtonFormField<int>(
              key: ValueKey(
                'amount_${_selectedSheet}_${table.amountColumnIndex}_${table.headers.length}',
              ),
              initialValue: table.amountColumnIndex ?? -1,
              isExpanded: true,
              items: [
                const DropdownMenuItem(value: -1, child: Text('None')),
                for (var c = 0; c < table.headers.length; c++)
                  DropdownMenuItem(
                    value: c,
                    child: Text(
                      '${SpreadsheetPreviewLayout.columnName(c)} · ${table.headers[c]}',
                      overflow: TextOverflow.ellipsis,
                    ),
                  ),
              ],
              onChanged: _appendMode
                  ? null
                  : (value) => change(() {
                      _amountOverridden = true;
                      _amountOverride = value == -1 ? null : value;
                    }),
            ),
          ),
        const SizedBox(height: 16),
        Text(
          _appendMode
              ? 'Existing amount-column settings are used when appending.'
              : 'Imported amounts stay unchanged. Formula cells use the results last saved in Excel.',
          style: TextStyle(fontSize: 12, color: AppTheme.muted),
        ),
      ],
    );
  }

  Widget _loadError() => Padding(
    padding: const EdgeInsets.all(24),
    child: Column(
      mainAxisAlignment: MainAxisAlignment.center,
      children: [
        Icon(Icons.error_outline, color: AppTheme.danger),
        const SizedBox(height: 12),
        Text(_error!, textAlign: TextAlign.center),
        const SizedBox(height: 16),
        TextButton.icon(
          onPressed: _load,
          icon: const Icon(Icons.refresh),
          label: const Text('Try again'),
        ),
      ],
    ),
  );
}

class _ImportLoading extends StatelessWidget {
  const _ImportLoading();
  @override
  Widget build(BuildContext context) => Padding(
    key: const ValueKey('import_loading'),
    padding: const EdgeInsets.all(16),
    child: Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        const LinearProgressIndicator(),
        const SizedBox(height: 12),
        const Text('Reading workbook and merge ranges…'),
        const SizedBox(height: 16),
        Expanded(
          child: LayoutBuilder(
            builder: (context, bounds) => Column(
              children: [
                for (var i = 0; i < (bounds.maxHeight / 40).floor(); i++)
                  Container(
                    height: 32,
                    margin: const EdgeInsets.only(bottom: 8),
                    color: AppTheme.subtle,
                  ),
              ],
            ),
          ),
        ),
      ],
    ),
  );
}
