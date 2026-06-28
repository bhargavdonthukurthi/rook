import 'package:flutter/material.dart';
import '../main.dart' show auth;
import '../models/models.dart';
import '../services/database.dart';
import '../services/session.dart';
import '../theme/app_theme.dart';
import '../widgets/common.dart';

class ClientsScreen extends StatefulWidget {
  const ClientsScreen({super.key});
  @override
  State<ClientsScreen> createState() => _ClientsScreenState();
}

class _ClientsScreenState extends State<ClientsScreen> {
  Future<List<Client>>? _future;
  String _search = '';

  @override
  void initState() {
    super.initState();
    _reload();
  }

  void _reload() => setState(() {
        _future = Database.listClients();
      });

  @override
  Widget build(BuildContext context) {
    return ModulePage(
      title: 'Clients',
      subtitle: 'Manage your client accounts — add, edit, or remove records.',
      actions: [
        ElevatedButton.icon(
          onPressed: _addClient,
          icon: const Icon(Icons.add, size: 18),
          label: const Text('Add client'),
        ),
      ],
      body: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          // ── search bar ──
          SectionCard(
            padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 10),
            child: TextField(
              decoration: const InputDecoration(
                hintText: 'Search by name, contact, email or industry…',
                prefixIcon: Icon(Icons.search, size: 18, color: AppTheme.muted),
                border: InputBorder.none,
                enabledBorder: InputBorder.none,
                focusedBorder: InputBorder.none,
                isDense: true,
                contentPadding: EdgeInsets.symmetric(vertical: 10),
              ),
              onChanged: (v) => setState(() => _search = v.toLowerCase()),
            ),
          ),
          const SizedBox(height: 12),
          // ── list ──
          SectionCard(
            padding: const EdgeInsets.all(0),
            child: FutureBuilder<List<Client>>(
              future: _future,
              builder: (_, snap) {
                if (snap.connectionState != ConnectionState.done) {
                  return const Padding(
                    padding: EdgeInsets.all(40),
                    child: Center(child: CircularProgressIndicator()),
                  );
                }
                if (snap.hasError) return _errorState(snap.error.toString());
                final all = snap.data ?? [];
                final items = _search.isEmpty
                    ? all
                    : all.where((c) {
                        return c.name.toLowerCase().contains(_search) ||
                            c.contactName.toLowerCase().contains(_search) ||
                            c.email.toLowerCase().contains(_search) ||
                            c.industry.toLowerCase().contains(_search);
                      }).toList();
                if (all.isEmpty) return _emptyState();
                if (items.isEmpty) return _noResultsState();
                return Column(children: [
                  const _HeaderRow(),
                  for (int i = 0; i < items.length; i++) ...[
                    _ClientRow(
                      client: items[i],
                      canDelete: auth.isAdmin,
                      onView: () => _viewClient(items[i]),
                      onDelete: () => _deleteClient(items[i]),
                    ),
                    if (i < items.length - 1) const Divider(height: 1),
                  ],
                ]);
              },
            ),
          ),
        ],
      ),
    );
  }

  // ── empty / error states ──────────────────────────────────────────────────

  Widget _emptyState() => Padding(
        padding: const EdgeInsets.all(48),
        child: Column(mainAxisSize: MainAxisSize.min, children: [
          const Icon(Icons.business_outlined, size: 40, color: AppTheme.muted),
          const SizedBox(height: 12),
          Text('No clients yet', style: Theme.of(context).textTheme.titleMedium),
          const SizedBox(height: 4),
          Text('Click "Add client" to create your first record.',
              style: Theme.of(context).textTheme.bodySmall),
        ]),
      );

  Widget _noResultsState() => Padding(
        padding: const EdgeInsets.all(40),
        child: Column(mainAxisSize: MainAxisSize.min, children: [
          const Icon(Icons.search_off_outlined, size: 36, color: AppTheme.muted),
          const SizedBox(height: 10),
          Text('No clients match "$_search"',
              style: Theme.of(context).textTheme.titleMedium),
        ]),
      );

  Widget _errorState(String msg) => Padding(
        padding: const EdgeInsets.all(40),
        child: Column(mainAxisSize: MainAxisSize.min, children: [
          const Icon(Icons.cloud_off_outlined, size: 40, color: AppTheme.muted),
          const SizedBox(height: 12),
          Text('Couldn\'t load clients',
              style: Theme.of(context).textTheme.titleMedium),
          const SizedBox(height: 4),
          Text(msg,
              textAlign: TextAlign.center,
              style: Theme.of(context).textTheme.bodySmall),
          const SizedBox(height: 12),
          OutlinedButton(onPressed: _reload, child: const Text('Retry')),
        ]),
      );

  // ── actions ───────────────────────────────────────────────────────────────

  Future<void> _addClient() async {
    final saved = await showDialog<Client>(
        context: context, builder: (_) => const _ClientDialog());
    if (saved != null) {
      try {
        await Database.createClient(saved);
        _reload();
      } catch (e) {
        if (mounted) showSnack(context, 'Error: $e');
      }
    }
  }

  Future<void> _viewClient(Client c) async {
    final action = await showDialog<String>(
      context: context,
      builder: (_) => _ClientOverviewDialog(client: c, canEdit: Session.canEdit),
    );
    if (action == 'edit') {
      await _editClient(c);
    }
  }

  Future<void> _editClient(Client c) async {
    final saved = await showDialog<Client>(
        context: context, builder: (_) => _ClientDialog(existing: c));
    if (saved != null) {
      try {
        await Database.updateClient(saved);
        _reload();
      } catch (e) {
        if (mounted) showSnack(context, 'Error: $e');
      }
    }
  }

  Future<void> _deleteClient(Client c) async {
    if (!auth.isAdmin) {
      showSnack(context, 'Only admins can delete clients.');
      return;
    }
    final ok = await showDialog<bool>(
      context: context,
      builder: (_) => AlertDialog(
        title: const Text('Delete client?'),
        content: Text('"${c.name}" will be permanently removed.'),
        actions: [
          TextButton(
              onPressed: () => Navigator.pop(context, false),
              child: const Text('Cancel')),
          ElevatedButton(
            style: ElevatedButton.styleFrom(backgroundColor: Colors.red),
            onPressed: () => Navigator.pop(context, true),
            child: const Text('Delete'),
          ),
        ],
      ),
    );
    if (ok == true && c.id != null) {
      try {
        await Database.deleteClient(c.id!);
        _reload();
      } catch (e) {
        if (mounted) showSnack(context, 'Error: $e');
      }
    }
  }
}

// ── Table header ─────────────────────────────────────────────────────────────

class _HeaderRow extends StatelessWidget {
  const _HeaderRow();
  @override
  Widget build(BuildContext context) {
    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 20, vertical: 14),
      decoration: const BoxDecoration(
        color: AppTheme.subtle,
        borderRadius: BorderRadius.vertical(top: Radius.circular(12)),
      ),
      child: const Row(children: [
        Expanded(flex: 3, child: _H('Client')),
        Expanded(flex: 3, child: _H('Contact')),
        Expanded(flex: 2, child: _H('Industry')),
        Expanded(flex: 2, child: _H('Phone')),
        Expanded(flex: 2, child: _H('Status')),
        SizedBox(width: 80),
      ]),
    );
  }
}

class _H extends StatelessWidget {
  final String t;
  const _H(this.t);
  @override
  Widget build(BuildContext context) => Text(t,
      style: const TextStyle(
          fontSize: 12,
          fontWeight: FontWeight.w600,
          color: AppTheme.muted,
          letterSpacing: 0.3));
}

// ── Table row ─────────────────────────────────────────────────────────────────

class _ClientRow extends StatelessWidget {
  final Client client;
  final bool canDelete;
  final VoidCallback onView;
  final VoidCallback onDelete;
  const _ClientRow({
    required this.client,
    required this.canDelete,
    required this.onView,
    required this.onDelete,
  });

  @override
  Widget build(BuildContext context) {
    return Padding(
      padding: const EdgeInsets.symmetric(horizontal: 20, vertical: 14),
      child: Row(children: [
        // Client name + email — ONLY this is clickable
        Expanded(
          flex: 3,
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              InkWell(
                onTap: onView,
                borderRadius: BorderRadius.circular(4),
                child: Padding(
                  padding: const EdgeInsets.symmetric(vertical: 2),
                  child: Text(
                    client.name,
                    style: const TextStyle(
                      fontWeight: FontWeight.w600,
                      fontSize: 14,
                      color: AppTheme.accent,
                      decoration: TextDecoration.underline,
                      decorationColor: AppTheme.accent,
                    ),
                    overflow: TextOverflow.ellipsis,
                  ),
                ),
              ),
              if (client.email.isNotEmpty) ...[
                const SizedBox(height: 2),
                Text(client.email,
                    style: Theme.of(context).textTheme.bodySmall,
                    overflow: TextOverflow.ellipsis),
              ],
            ],
          ),
        ),
        // Contact person
        Expanded(
          flex: 3,
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Text(
                client.contactName.isNotEmpty ? client.contactName : '—',
                overflow: TextOverflow.ellipsis,
              ),
              if (client.website.isNotEmpty) ...[
                const SizedBox(height: 2),
                Text(client.website,
                    style: Theme.of(context)
                        .textTheme
                        .bodySmall
                        ?.copyWith(color: AppTheme.muted),
                    overflow: TextOverflow.ellipsis),
              ],
            ],
          ),
        ),
        Expanded(
          flex: 2,
          child: Text(
            client.industry.isNotEmpty ? client.industry : '—',
            overflow: TextOverflow.ellipsis,
            style: const TextStyle(color: AppTheme.muted),
          ),
        ),
        Expanded(
          flex: 2,
          child: Text(
            client.phone.isNotEmpty ? client.phone : '—',
            overflow: TextOverflow.ellipsis,
          ),
        ),
        Expanded(flex: 2, child: _StatusChip(client.status)),
        SizedBox(
          width: 80,
          child: Row(mainAxisAlignment: MainAxisAlignment.end, children: [
            IconButton(
              icon: const Icon(Icons.delete_outline, size: 18),
              onPressed: canDelete ? onDelete : null,
              color: canDelete ? AppTheme.muted : AppTheme.border,
              tooltip: canDelete ? 'Delete' : 'Admin only',
            ),
          ]),
        ),
      ]),
    );
  }
}

// ── Read-only overview dialog ─────────────────────────────────────────────────

class _ClientOverviewDialog extends StatelessWidget {
  final Client client;
  final bool canEdit;
  const _ClientOverviewDialog({required this.client, required this.canEdit});

  @override
  Widget build(BuildContext context) {
    return Dialog(
      shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(12)),
      child: ConstrainedBox(
        constraints: const BoxConstraints(maxWidth: 560, maxHeight: 720),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            // ── header ──
            Padding(
              padding: const EdgeInsets.fromLTRB(24, 24, 24, 16),
              child: Row(children: [
                Container(
                  width: 44,
                  height: 44,
                  decoration: BoxDecoration(
                    color: AppTheme.subtle,
                    borderRadius: BorderRadius.circular(10),
                  ),
                  child: const Icon(Icons.business_outlined,
                      size: 22, color: AppTheme.accent),
                ),
                const SizedBox(width: 14),
                Expanded(
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Text(client.name,
                          style: Theme.of(context).textTheme.titleMedium,
                          overflow: TextOverflow.ellipsis),
                      const SizedBox(height: 4),
                      _StatusChip(client.status),
                    ],
                  ),
                ),
                IconButton(
                  onPressed: () => Navigator.pop(context),
                  icon: const Icon(Icons.close, size: 20),
                  color: AppTheme.muted,
                ),
              ]),
            ),
            const Divider(height: 1),

            // ── body ──
            Flexible(
              child: SingleChildScrollView(
                padding: const EdgeInsets.fromLTRB(24, 20, 24, 20),
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.stretch,
                  children: [
                    _section('Company info'),
                    _detailRow('Industry', client.industry),
                    _detailRow('Website', client.website),
                    _detailRow('Address', client.address),
                    const SizedBox(height: 16),
                    _section('Primary contact'),
                    _detailRow('Contact person', client.contactName),
                    _detailRow('Email', client.email),
                    _detailRow('Phone', client.phone),
                    if (client.notes.trim().isNotEmpty) ...[
                      const SizedBox(height: 16),
                      _section('Notes'),
                      Container(
                        padding: const EdgeInsets.all(12),
                        decoration: BoxDecoration(
                          color: AppTheme.subtle,
                          borderRadius: BorderRadius.circular(8),
                        ),
                        child: Text(client.notes,
                            style: const TextStyle(fontSize: 13, height: 1.4)),
                      ),
                    ],
                  ],
                ),
              ),
            ),

            // ── footer ──
            const Divider(height: 1),
            Padding(
              padding: const EdgeInsets.all(20),
              child: Row(
                mainAxisAlignment: MainAxisAlignment.end,
                children: [
                  OutlinedButton(
                    onPressed: () => Navigator.pop(context),
                    child: const Text('Close'),
                  ),
                  if (canEdit) ...[
                    const SizedBox(width: 12),
                    ElevatedButton.icon(
                      onPressed: () => Navigator.pop(context, 'edit'),
                      icon: const Icon(Icons.edit_outlined, size: 16),
                      label: const Text('Edit'),
                    ),
                  ],
                ],
              ),
            ),
          ],
        ),
      ),
    );
  }

  Widget _section(String title) => Padding(
        padding: const EdgeInsets.only(bottom: 10),
        child: Text(
          title.toUpperCase(),
          style: const TextStyle(
            fontSize: 11,
            fontWeight: FontWeight.w700,
            letterSpacing: 0.8,
            color: AppTheme.muted,
          ),
        ),
      );

  Widget _detailRow(String label, String value) {
    final v = value.trim().isEmpty ? '—' : value;
    return Padding(
      padding: const EdgeInsets.only(bottom: 10),
      child: Row(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          SizedBox(
            width: 130,
            child: Text(label,
                style: const TextStyle(
                    fontSize: 12,
                    color: AppTheme.muted,
                    fontWeight: FontWeight.w500)),
          ),
          Expanded(
            child: Text(v,
                style: TextStyle(
                  fontSize: 13,
                  color: value.trim().isEmpty ? AppTheme.muted : AppTheme.text,
                )),
          ),
        ],
      ),
    );
  }
}

// ── Status chip ───────────────────────────────────────────────────────────────

class _StatusChip extends StatelessWidget {
  final String status;
  const _StatusChip(this.status);
  @override
  Widget build(BuildContext context) {
    final active = status == 'Active';
    return Align(
      alignment: Alignment.centerLeft,
      child: Container(
        padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 4),
        decoration: BoxDecoration(
          color: active ? const Color(0xFFECFDF5) : const Color(0xFFF3F4F6),
          borderRadius: BorderRadius.circular(12),
          border: Border.all(
              color: active
                  ? const Color(0xFFA7F3D0)
                  : const Color(0xFFD1D5DB)),
        ),
        child: Text(
          status,
          style: TextStyle(
            fontSize: 12,
            fontWeight: FontWeight.w600,
            color: active
                ? const Color(0xFF065F46)
                : const Color(0xFF6B7280),
          ),
        ),
      ),
    );
  }
}

// ── Add / Edit dialog ─────────────────────────────────────────────────────────

class _ClientDialog extends StatefulWidget {
  final Client? existing;
  const _ClientDialog({this.existing});
  @override
  State<_ClientDialog> createState() => _ClientDialogState();
}

class _ClientDialogState extends State<_ClientDialog> {
  late final Client _c;

  late final TextEditingController _name;
  late final TextEditingController _contactName;
  late final TextEditingController _email;
  late final TextEditingController _phone;
  late final TextEditingController _address;
  late final TextEditingController _industry;
  late final TextEditingController _website;
  late final TextEditingController _notes;

  @override
  void initState() {
    super.initState();
    _c = widget.existing ?? Client();
    _name = TextEditingController(text: _c.name);
    _contactName = TextEditingController(text: _c.contactName);
    _email = TextEditingController(text: _c.email);
    _phone = TextEditingController(text: _c.phone);
    _address = TextEditingController(text: _c.address);
    _industry = TextEditingController(text: _c.industry);
    _website = TextEditingController(text: _c.website);
    _notes = TextEditingController(text: _c.notes);
  }

  @override
  void dispose() {
    for (final c in [
      _name, _contactName, _email, _phone,
      _address, _industry, _website, _notes,
    ]) {
      c.dispose();
    }
    super.dispose();
  }

  void _save() {
    if (_c.name.trim().isEmpty) {
      showSnack(context, 'Client name is required.');
      return;
    }
    Navigator.pop(context, _c);
  }

  @override
  Widget build(BuildContext context) {
    final isEdit = widget.existing != null;
    return Dialog(
      shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(12)),
      child: ConstrainedBox(
        constraints: const BoxConstraints(maxWidth: 620, maxHeight: 720),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            // ── header ──
            Padding(
              padding: const EdgeInsets.fromLTRB(24, 24, 24, 16),
              child: Row(children: [
                Expanded(
                  child: Text(
                    isEdit ? 'Edit client' : 'Add client',
                    style: Theme.of(context).textTheme.titleMedium,
                  ),
                ),
                IconButton(
                  onPressed: () => Navigator.pop(context),
                  icon: const Icon(Icons.close, size: 20),
                  color: AppTheme.muted,
                ),
              ]),
            ),
            const Divider(height: 1),

            // ── body ──
            Flexible(
              child: SingleChildScrollView(
                padding: const EdgeInsets.fromLTRB(24, 20, 24, 20),
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.stretch,
                  children: [
                    _section('Company info'),
                    TField(
                      label: 'Client / company name *',
                      controller: _name,
                      onChanged: (v) => _c.name = v,
                    ),
                    const SizedBox(height: 12),
                    Row(children: [
                      Expanded(
                        child: TField(
                          label: 'Industry',
                          controller: _industry,
                          hint: 'e.g. Technology, Retail',
                          onChanged: (v) => _c.industry = v,
                        ),
                      ),
                      const SizedBox(width: 12),
                      Expanded(
                        child: TField(
                          label: 'Website',
                          controller: _website,
                          hint: 'https://example.com',
                          keyboard: TextInputType.url,
                          onChanged: (v) => _c.website = v,
                        ),
                      ),
                    ]),
                    const SizedBox(height: 12),
                    TField(
                      label: 'Address',
                      controller: _address,
                      lines: 2,
                      onChanged: (v) => _c.address = v,
                    ),
                    const SizedBox(height: 20),

                    _section('Primary contact'),
                    TField(
                      label: 'Contact person',
                      controller: _contactName,
                      hint: 'Full name of your main point of contact',
                      onChanged: (v) => _c.contactName = v,
                    ),
                    const SizedBox(height: 12),
                    Row(children: [
                      Expanded(
                        child: TField(
                          label: 'Email',
                          controller: _email,
                          keyboard: TextInputType.emailAddress,
                          onChanged: (v) => _c.email = v,
                        ),
                      ),
                      const SizedBox(width: 12),
                      Expanded(
                        child: TField(
                          label: 'Phone',
                          controller: _phone,
                          keyboard: TextInputType.phone,
                          onChanged: (v) => _c.phone = v,
                        ),
                      ),
                    ]),
                    const SizedBox(height: 20),

                    _section('Additional'),
                    Labeled(
                      label: 'Status',
                      child: DropdownButtonFormField<String>(
                        value: _c.status,
                        items: const [
                          DropdownMenuItem(
                              value: 'Active', child: Text('Active')),
                          DropdownMenuItem(
                              value: 'Inactive', child: Text('Inactive')),
                        ],
                        onChanged: (v) =>
                            setState(() => _c.status = v ?? 'Active'),
                      ),
                    ),
                    const SizedBox(height: 12),
                    TField(
                      label: 'Notes',
                      controller: _notes,
                      lines: 3,
                      hint: 'Internal notes about this client…',
                      onChanged: (v) => _c.notes = v,
                    ),
                  ],
                ),
              ),
            ),

            // ── footer ──
            const Divider(height: 1),
            Padding(
              padding: const EdgeInsets.all(20),
              child: Row(
                mainAxisAlignment: MainAxisAlignment.end,
                children: [
                  OutlinedButton(
                    onPressed: () => Navigator.pop(context),
                    child: const Text('Cancel'),
                  ),
                  const SizedBox(width: 12),
                  ElevatedButton(
                    onPressed: _save,
                    child: Text(isEdit ? 'Save changes' : 'Add client'),
                  ),
                ],
              ),
            ),
          ],
        ),
      ),
    );
  }

  Widget _section(String title) => Padding(
        padding: const EdgeInsets.only(bottom: 12),
        child: Text(
          title.toUpperCase(),
          style: const TextStyle(
            fontSize: 11,
            fontWeight: FontWeight.w700,
            letterSpacing: 0.8,
            color: AppTheme.muted,
          ),
        ),
      );
}
