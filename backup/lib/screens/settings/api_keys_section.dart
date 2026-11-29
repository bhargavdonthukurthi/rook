import 'package:flutter/material.dart';
import 'package:flutter/services.dart' show Clipboard, ClipboardData;
import 'package:intl/intl.dart';

import '../../models/models.dart';
import '../../services/database.dart';
import '../../services/session.dart';
import '../../theme/app_theme.dart';
import '../../widgets/common.dart';

/// Keys that let an automated agent call the API with a limited set of permissions (owner and admin only).
/// A key is shown once, when it is created, and can be revoked at any time.
class ApiKeysSection extends StatefulWidget {
  const ApiKeysSection({super.key});
  @override
  State<ApiKeysSection> createState() => _ApiKeysSectionState();
}

class _ApiKeysSectionState extends State<ApiKeysSection> {
  Future<List<ApiKeyInfo>>? _future;

  @override
  void initState() {
    super.initState();
    if (Session.canManage) _reload();
  }

  void _reload() => setState(() {
        _future = Database.listApiKeys();
      });

  Future<void> _create() async {
    final scopes = await Database.listApiKeyScopes().catchError((_) => <ApiKeyScope>[]);
    if (!mounted) return;
    if (scopes.isEmpty) {
      showSnack(context, 'Could not load the available permissions');
      return;
    }
    final created = await showDialog<ApiKeyInfo>(context: context, builder: (_) => CreateApiKeyDialog(scopes: scopes));
    if (created == null || !mounted) return;
    _reload();
    await showDialog<void>(context: context, barrierDismissible: false, builder: (_) => NewApiKeyDialog(info: created));
  }

  Future<void> _revoke(ApiKeyInfo key) async {
    final ok = await showDialog<bool>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: const Text('Revoke this key?'),
        content: Text('"${key.name}" stops working immediately. Anything using it will get an error. This cannot be undone.'),
        actions: [
          TextButton(onPressed: () => Navigator.pop(ctx, false), child: const Text('Cancel')),
          FilledButton(
            style: FilledButton.styleFrom(backgroundColor: AppTheme.danger),
            onPressed: () => Navigator.pop(ctx, true),
            child: const Text('Revoke'),
          ),
        ],
      ),
    );
    if (ok != true) return;
    try {
      await Database.revokeApiKey(key.id);
      _reload();
      if (mounted) showSnack(context, 'Key revoked');
    } catch (e) {
      if (mounted) showSnack(context, 'Error: $e');
    }
  }

  @override
  Widget build(BuildContext context) {
    if (!Session.canManage) {
      return const ModulePage(
        title: 'Integrations & API',
        subtitle: 'API keys for automated agents.',
        body: Padding(
          padding: EdgeInsets.all(40),
          child: Center(child: Text('Only owners and admins can manage API keys.')),
        ),
      );
    }
    return ModulePage(
      title: 'Integrations & API',
      subtitle: 'API keys let an automated agent work in this organization with only the permissions you choose.',
      actions: [
        ElevatedButton.icon(
          onPressed: _create,
          icon: const Icon(Icons.add, size: 18),
          label: const Text('Create key'),
        ),
      ],
      body: FutureBuilder<List<ApiKeyInfo>>(
        future: _future,
        builder: (_, snap) {
          if (snap.connectionState != ConnectionState.done) {
            return const Padding(padding: EdgeInsets.all(60), child: Center(child: CircularProgressIndicator()));
          }
          if (snap.hasError) {
            return Center(child: Text('Error: ${snap.error}', style: TextStyle(color: AppTheme.danger)));
          }
          final keys = snap.data ?? const [];
          if (keys.isEmpty) {
            return Padding(
              padding: const EdgeInsets.all(60),
              child: Center(
                child: Column(mainAxisSize: MainAxisSize.min, children: [
                  Icon(Icons.vpn_key_outlined, size: 48, color: AppTheme.muted),
                  const SizedBox(height: 12),
                  Text('No API keys yet', style: TextStyle(fontSize: 16, color: AppTheme.muted)),
                ]),
              ),
            );
          }
          return Column(children: [for (final key in keys) _KeyCard(info: key, onRevoke: () => _revoke(key))]);
        },
      ),
    );
  }
}

class _KeyCard extends StatelessWidget {
  final ApiKeyInfo info;
  final VoidCallback onRevoke;
  const _KeyCard({required this.info, required this.onRevoke});

  @override
  Widget build(BuildContext context) {
    final df = DateFormat.yMMMd();
    final (label, color) = info.isRevoked
        ? ('REVOKED', AppTheme.danger)
        : info.isExpired
            ? ('EXPIRED', AppTheme.warning)
            : ('ACTIVE', AppTheme.success);
    return Container(
      margin: const EdgeInsets.only(bottom: 12),
      padding: const EdgeInsets.all(16),
      decoration: BoxDecoration(
        color: AppTheme.surface,
        borderRadius: BorderRadius.circular(12),
        border: Border.all(color: AppTheme.border),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Row(children: [
            Expanded(
              child: Text(info.name, style: TextStyle(fontWeight: FontWeight.w700, fontSize: 14.5, color: AppTheme.text)),
            ),
            Text(label, style: TextStyle(fontSize: 11, fontWeight: FontWeight.bold, color: color)),
            if (info.isActive)
              IconButton(tooltip: 'Revoke', onPressed: onRevoke, icon: Icon(Icons.block, color: AppTheme.danger)),
          ]),
          const SizedBox(height: 4),
          Text('${info.keyPrefix}…', style: TextStyle(fontFamily: 'monospace', fontSize: 12.5, color: AppTheme.muted)),
          const SizedBox(height: 8),
          Wrap(spacing: 6, runSpacing: 6, children: [
            for (final scope in info.scopes)
              Container(
                padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 2),
                decoration: BoxDecoration(color: AppTheme.subtle, borderRadius: BorderRadius.circular(6)),
                child: Text(scope, style: TextStyle(fontSize: 11.5, color: AppTheme.text)),
              ),
          ]),
          const SizedBox(height: 8),
          Text(
            [
              if (info.createdAt != null) 'Created ${df.format(info.createdAt!)}',
              info.lastUsedAt != null ? 'Last used ${df.format(info.lastUsedAt!)}' : 'Never used',
              if (info.expiresAt != null) 'Expires ${df.format(info.expiresAt!)}',
            ].join('  ·  '),
            style: TextStyle(fontSize: 12, color: AppTheme.muted),
          ),
        ],
      ),
    );
  }
}

@visibleForTesting
class CreateApiKeyDialog extends StatefulWidget {
  final List<ApiKeyScope> scopes;
  const CreateApiKeyDialog({required this.scopes});
  @override
  State<CreateApiKeyDialog> createState() => CreateApiKeyDialogState();
}

class CreateApiKeyDialogState extends State<CreateApiKeyDialog> {
  final _name = TextEditingController();
  final Set<String> _selected = {};
  int? _expiresInDays = 90;
  bool _saving = false;
  String? _error;

  @override
  void dispose() {
    _name.dispose();
    super.dispose();
  }

  void _selectReadOnly() => setState(() {
        _selected
          ..clear()
          ..addAll(widget.scopes.where((s) => s.scope.endsWith(':read')).map((s) => s.scope));
      });

  Future<void> _submit() async {
    if (_name.text.trim().isEmpty) {
      setState(() => _error = 'Give the key a name');
      return;
    }
    if (_selected.isEmpty) {
      setState(() => _error = 'Choose at least one permission');
      return;
    }
    setState(() {
      _saving = true;
      _error = null;
    });
    try {
      final created = await Database.createApiKey(
        name: _name.text.trim(),
        scopes: [for (final s in widget.scopes) if (_selected.contains(s.scope)) s.scope],
        expiresInDays: _expiresInDays,
      );
      if (mounted) Navigator.pop(context, created);
    } catch (e) {
      if (mounted) {
        setState(() {
          _saving = false;
          _error = '$e';
        });
      }
    }
  }

  @override
  Widget build(BuildContext context) {
    return AlertDialog(
      title: const Text('Create API key'),
      content: ConstrainedBox(
        constraints: const BoxConstraints(maxWidth: 460),
        child: SingleChildScrollView(
          child: Column(
            mainAxisSize: MainAxisSize.min,
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              TField(label: 'Name *', controller: _name, hint: 'e.g. Invoice assistant'),
              const SizedBox(height: 12),
              Labeled(
                label: 'Expires',
                child: DropdownButtonFormField<int?>(
                  initialValue: _expiresInDays,
                  items: const [
                    DropdownMenuItem(value: 30, child: Text('In 30 days')),
                    DropdownMenuItem(value: 90, child: Text('In 90 days')),
                    DropdownMenuItem(value: 365, child: Text('In a year')),
                    DropdownMenuItem(value: null, child: Text('Never')),
                  ],
                  onChanged: (v) => setState(() => _expiresInDays = v),
                ),
              ),
              const SizedBox(height: 16),
              Row(children: [
                Text('Permissions', style: TextStyle(fontWeight: FontWeight.w700, color: AppTheme.text)),
                const Spacer(),
                TextButton(onPressed: _selectReadOnly, child: const Text('Read only')),
                TextButton(onPressed: () => setState(_selected.clear), child: const Text('Clear')),
              ]),
              Text(
                'An agent can never issue, void or delete documents, or manage people and settings, whatever you choose here.',
                style: TextStyle(fontSize: 12, color: AppTheme.muted),
              ),
              for (final scope in widget.scopes)
                CheckboxListTile(
                  dense: true,
                  contentPadding: EdgeInsets.zero,
                  controlAffinity: ListTileControlAffinity.leading,
                  value: _selected.contains(scope.scope),
                  onChanged: (v) => setState(() => v == true ? _selected.add(scope.scope) : _selected.remove(scope.scope)),
                  title: Text(scope.scope, style: const TextStyle(fontFamily: 'monospace', fontSize: 13)),
                  subtitle: Text(scope.description, style: const TextStyle(fontSize: 12)),
                ),
              if (_error != null) ...[
                const SizedBox(height: 8),
                Text(_error!, style: TextStyle(color: AppTheme.danger, fontSize: 12.5)),
              ],
            ],
          ),
        ),
      ),
      actions: [
        TextButton(onPressed: _saving ? null : () => Navigator.pop(context), child: const Text('Cancel')),
        ElevatedButton(onPressed: _saving ? null : _submit, child: Text(_saving ? 'Creating…' : 'Create')),
      ],
    );
  }
}

/// Shown once, right after creation. The key cannot be retrieved again.
@visibleForTesting
class NewApiKeyDialog extends StatelessWidget {
  final ApiKeyInfo info;
  const NewApiKeyDialog({required this.info});

  @override
  Widget build(BuildContext context) {
    final secret = info.secret ?? '';
    return AlertDialog(
      title: const Text('Copy your new key now'),
      content: ConstrainedBox(
        constraints: const BoxConstraints(maxWidth: 460),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Text('This is the only time "${info.name}" is shown. Store it in a password manager or secret store; anyone with it can act with these permissions.',
                style: TextStyle(color: AppTheme.text)),
            const SizedBox(height: 14),
            Container(
              padding: const EdgeInsets.all(12),
              decoration: BoxDecoration(
                color: AppTheme.subtle,
                borderRadius: BorderRadius.circular(8),
                border: Border.all(color: AppTheme.border),
              ),
              child: SelectableText(secret, style: const TextStyle(fontFamily: 'monospace', fontSize: 13)),
            ),
          ],
        ),
      ),
      actions: [
        TextButton.icon(
          onPressed: () async {
            await Clipboard.setData(ClipboardData(text: secret));
            if (context.mounted) showSnack(context, 'Key copied');
          },
          icon: const Icon(Icons.copy, size: 16),
          label: const Text('Copy'),
        ),
        ElevatedButton(onPressed: () => Navigator.pop(context), child: const Text("I've saved it")),
      ],
    );
  }
}
