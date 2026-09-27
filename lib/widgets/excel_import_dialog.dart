import 'package:flutter/foundation.dart';
import 'package:flutter/material.dart';

import '../models/models.dart';
import '../services/excel_import_service.dart';
import '../services/spreadsheet_parser.dart';
import '../theme/app_theme.dart';
import '../theme/tokens.dart';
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
  bool _firstRowIsHeader = true;
  bool _appendMode = false;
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
    try {
      // Give the loading state a frame before web compute (same event loop).
      await Future<void>.delayed(const Duration(milliseconds: 20));
      final sheets = await compute(_parseFile, (
        name: widget.fileName,
        bytes: widget.fileBytes,
      ));
      if (!mounted) return;
      setState(() {
        _sheets = sheets;
        _selectSheet(sheets.keys.first);
      });
    } catch (error) {
      if (!mounted) return;
      setState(
        () => _error = error is FormatException
            ? error.message
            : 'Unable to read this spreadsheet. Please save a new copy and try again.',
      );
    }
  }

  void _selectSheet(String name) {
    _selectedSheet = name;
    _firstRowIsHeader = !ExcelImportService.hasMergedFirstRow(_sheets![name]!);
    if ((widget.currentTable?.label ?? '').isEmpty) {
      _labelController.text = name == 'Sheet1' ? '' : name;
    }
  }

  @override
  void dispose() {
    _labelController.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final rows = _sheets?[_selectedSheet] ?? <List<String>>[];
    CustomTable? imported;
    String? validation;
    if (_sheets != null) {
      try {
        imported = ExcelImportService.buildCustomTable(
          rawRows: rows,
          firstRowIsHeader: _firstRowIsHeader,
          existingTable: widget.currentTable,
          appendOnly: _appendMode,
          label: _labelController.text,
        );
      } on FormatException catch (error) {
        validation = error.message;
      }
    }
    final mergedHeader = ExcelImportService.hasMergedFirstRow(rows);
    final dataCount =
        rows.length - (_firstRowIsHeader && rows.isNotEmpty ? 1 : 0);
    // Preview the same converted data that will be applied, excluding old rows
    // when appending so that the user can inspect the incoming values.
    final preview = imported == null
        ? null
        : CustomTable(
            headers: imported.headers,
            rows: imported.rows
                .skip(_appendMode ? widget.currentTable!.rows.length : 0)
                .toList(),
          );
    final canImport = imported != null;
    return ResponsiveDialogShell(
      title: const Text(
        'Import spreadsheet',
        style: TextStyle(fontSize: 18, fontWeight: FontWeight.w700),
      ),
      body: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Text(
            widget.fileName,
            maxLines: 2,
            overflow: TextOverflow.ellipsis,
            style: TextStyle(color: AppTheme.muted),
          ),
          const SizedBox(height: 16),
          if (_sheets == null && _error == null)
            const Padding(
              padding: EdgeInsets.all(32),
              child: Center(child: CircularProgressIndicator()),
            )
          else if (_error != null)
            Text(_error!, style: TextStyle(color: AppTheme.danger))
          else ...[
            if (_sheets!.length > 1) ...[
              Labeled(
                label: 'Sheet',
                child: DropdownButtonFormField<String>(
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
                    if (name != null) setState(() => _selectSheet(name));
                  },
                ),
              ),
              const SizedBox(height: 16),
            ],
            Labeled(
              label: 'Table heading',
              child: TextField(
                controller: _labelController,
                decoration: const InputDecoration(
                  hintText: 'e.g. Scope of work',
                ),
              ),
            ),
            const SizedBox(height: 8),
            SwitchListTile.adaptive(
              contentPadding: EdgeInsets.zero,
              title: const Text('First row contains column headers'),
              subtitle: Text(
                mergedHeader
                    ? 'Merged headings are preserved in the table body. Keep this off to retain the merges.'
                    : 'Use row 1 as column labels.',
              ),
              value: _firstRowIsHeader,
              onChanged: (value) => setState(() => _firstRowIsHeader = value),
            ),
            if (widget.currentTable != null &&
                widget.currentTable!.rows.isNotEmpty)
              SwitchListTile.adaptive(
                contentPadding: EdgeInsets.zero,
                title: const Text('Append to existing table'),
                subtitle: const Text('Columns must match in count and order.'),
                value: _appendMode,
                onChanged: (value) => setState(() => _appendMode = value),
              ),
            const SizedBox(height: 12),
            const Text(
              'Merged cells and saved values are preserved. Formula results use the values last saved in Excel. Automatic amount calculation stays off.',
            ),
            const SizedBox(height: 8),
            const Text(
              'Check for spreadsheet subtotal or total rows before saving your table to avoid counting them twice.',
            ),
            const SizedBox(height: 16),
            if (validation != null)
              Text(validation, style: TextStyle(color: AppTheme.danger)),
            if (preview != null) ...[
              Text(
                '$dataCount rows to ${_appendMode ? 'append' : 'import'} · Preview of first ${dataCount < 5 ? dataCount : 5}',
                style: TextStyle(color: AppTheme.muted),
              ),
              const SizedBox(height: 8),
              SpreadsheetPreview(table: preview),
            ],
          ],
        ],
      ),
      footer: Wrap(
        alignment: WrapAlignment.end,
        spacing: 12,
        runSpacing: 8,
        children: [
          if (MediaQuery.sizeOf(context).width >= AppMobile.mediumMax)
            OutlinedButton(
              onPressed: () => Navigator.pop(context),
              child: const Text('Cancel'),
            ),
          FilledButton.icon(
            onPressed: !canImport
                ? null
                : () {
                    // Read the label at submission time without reparsing on typing.
                    imported!.label = _labelController.text.trim().isEmpty
                        ? null
                        : _labelController.text.trim();
                    Navigator.pop(context, imported);
                  },
            icon: const Icon(Icons.check, size: 18),
            label: Text(_appendMode ? 'Append rows' : 'Import table'),
          ),
        ],
      ),
    );
  }
}
