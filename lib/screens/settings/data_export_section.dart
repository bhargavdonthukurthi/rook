import 'package:flutter/material.dart';

import '../../main.dart' show auth;
import '../../services/database.dart';
import '../../services/pdf_saver.dart';
import '../../services/session.dart';
import '../../theme/app_theme.dart';
import '../../widgets/common.dart';

/// Export everything the organization owns (owner only) and, below it, delete the organization.
/// Deleting is a soft delete: the organization disappears at once and is permanently purged after a 30-day grace
/// period, during which an owner can restore it from the organization picker.
class DataExportSection extends StatefulWidget {
  const DataExportSection({super.key});
  @override
  State<DataExportSection> createState() => _DataExportSectionState();
}

class _DataExportSectionState extends State<DataExportSection> {
  bool _includeFiles = false;
  bool _exporting = false;

  String get _slug {
    final id = Session.orgId;
    final fromList = Session.orgs.where((o) => o.id == id).map((o) => o.slug).firstOrNull;
    return fromList ?? Session.currentOrg?.slug ?? '';
  }

  String get _orgName {
    final id = Session.orgId;
    return Session.orgs.where((o) => o.id == id).map((o) => o.name).firstOrNull ?? Session.currentOrg?.name ?? 'this organization';
  }

  Future<void> _export() async {
    setState(() => _exporting = true);
    try {
      final bytes = await Database.exportOrganization(includeFiles: _includeFiles);
      await PdfSaver.saveAndOpen(bytes, 'rook-$_slug-export.json');
      if (mounted) showSnack(context, 'Export ready (${(bytes.length / 1024).toStringAsFixed(0)} KB)');
    } catch (e) {
      if (mounted) showSnack(context, 'Export failed: $e');
    } finally {
      if (mounted) setState(() => _exporting = false);
    }
  }

  Future<void> _delete() async {
    final confirmed = await showDialog<bool>(
      context: context,
      builder: (_) => _DeleteOrgDialog(slug: _slug, name: _orgName),
    );
    if (confirmed != true) return;
    try {
      await Database.deleteOrganization(_slug);
      await auth.refreshOrgs();
    } catch (e) {
      if (mounted) showSnack(context, 'Could not delete: $e');
    }
  }

  @override
  Widget build(BuildContext context) {
    final isOwner = Session.hasRole(['owner']);
    return ModulePage(
      title: 'Data & Export',
      subtitle: 'Take a copy of everything in this organization, or delete it.',
      body: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          _card(
            context,
            icon: Icons.cloud_download_outlined,
            title: 'Export all data',
            body: 'Downloads one JSON file with your clients, projects, quotes, invoices, payments, employees (including personal '
                'details), letters, tax rates, team list and activity log. It does not include passwords or API key secrets. '
                'Each export is recorded in the activity log.',
            children: [
              if (isOwner) ...[
                // ListTile paints on the nearest Material; the card's coloured box would hide its ink.
                Material(
                  type: MaterialType.transparency,
                  child: CheckboxListTile(
                    value: _includeFiles,
                    onChanged: (v) => setState(() => _includeFiles = v ?? false),
                    title: const Text('Include attachment files'),
                    subtitle: const Text('Makes the file much larger', style: TextStyle(fontSize: 12)),
                    contentPadding: EdgeInsets.zero,
                    controlAffinity: ListTileControlAffinity.leading,
                  ),
                ),
                ElevatedButton.icon(
                  onPressed: _exporting ? null : _export,
                  icon: _exporting
                      ? const SizedBox(width: 16, height: 16, child: CircularProgressIndicator(strokeWidth: 2))
                      : const Icon(Icons.download, size: 18),
                  label: Text(_exporting ? 'Preparing…' : 'Export to JSON'),
                ),
              ] else
                Text('Only the organization owner can export data.', style: TextStyle(color: AppTheme.muted)),
            ],
          ),
          const SizedBox(height: 16),
          if (isOwner)
            _card(
              context,
              icon: Icons.delete_forever_outlined,
              title: 'Delete this organization',
              danger: true,
              body: 'The organization is removed for everyone immediately and its API keys stop working. After 30 days all of its '
                  'data is permanently deleted. Until then you can restore it from the organization picker. Export your data first.',
              children: [
                FilledButton.icon(
                  style: FilledButton.styleFrom(backgroundColor: AppTheme.danger),
                  onPressed: _delete,
                  icon: const Icon(Icons.delete_outline, size: 18),
                  label: const Text('Delete organization…'),
                ),
              ],
            ),
        ],
      ),
    );
  }

  Widget _card(BuildContext context,
      {required IconData icon, required String title, required String body, required List<Widget> children, bool danger = false}) {
    final color = danger ? AppTheme.danger : AppTheme.accent;
    return Container(
      padding: const EdgeInsets.all(20),
      decoration: BoxDecoration(
        color: AppTheme.surface,
        borderRadius: BorderRadius.circular(12),
        border: Border.all(color: danger ? AppTheme.danger.withValues(alpha: 0.4) : AppTheme.border),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Row(children: [
            Icon(icon, color: color),
            const SizedBox(width: 10),
            Text(title, style: TextStyle(fontWeight: FontWeight.w700, fontSize: 15, color: danger ? color : AppTheme.text)),
          ]),
          const SizedBox(height: 8),
          Text(body, style: TextStyle(fontSize: 13, height: 1.4, color: AppTheme.muted)),
          const SizedBox(height: 12),
          ...children,
        ],
      ),
    );
  }
}

class _DeleteOrgDialog extends StatefulWidget {
  final String slug, name;
  const _DeleteOrgDialog({required this.slug, required this.name});
  @override
  State<_DeleteOrgDialog> createState() => _DeleteOrgDialogState();
}

class _DeleteOrgDialogState extends State<_DeleteOrgDialog> {
  final _controller = TextEditingController();

  @override
  void dispose() {
    _controller.dispose();
    super.dispose();
  }

  bool get _matches => widget.slug.isNotEmpty && _controller.text.trim().toLowerCase() == widget.slug.toLowerCase();

  @override
  Widget build(BuildContext context) {
    return AlertDialog(
      title: Text('Delete ${widget.name}?'),
      content: ConstrainedBox(
        constraints: const BoxConstraints(maxWidth: 420),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            const Text('Everyone in the organization loses access now. Its data is permanently deleted after 30 days unless you restore it.'),
            const SizedBox(height: 14),
            TField(
              label: 'Type "${widget.slug}" to confirm',
              controller: _controller,
              onChanged: (_) => setState(() {}),
            ),
          ],
        ),
      ),
      actions: [
        TextButton(onPressed: () => Navigator.pop(context, false), child: const Text('Cancel')),
        FilledButton(
          style: FilledButton.styleFrom(backgroundColor: AppTheme.danger),
          onPressed: _matches ? () => Navigator.pop(context, true) : null,
          child: const Text('Delete'),
        ),
      ],
    );
  }
}
