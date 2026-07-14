import 'dart:typed_data';
import 'package:file_picker/file_picker.dart';
import 'package:flutter/material.dart';
import 'package:intl/intl.dart';
import '../main.dart' show auth;
import '../models/models.dart';
import '../services/database.dart';
import '../services/pdf_saver.dart';
import '../services/session.dart';
import '../services/turso_client.dart';
import '../theme/app_theme.dart';
import '../widgets/common.dart';

class EmployeesScreen extends StatefulWidget {
  const EmployeesScreen({super.key});
  @override
  State<EmployeesScreen> createState() => _EmployeesScreenState();
}

class _EmployeesScreenState extends State<EmployeesScreen> {
  Future<List<Employee>>? _future;
  String _search = '';
  String _selectedDept = 'All';
  String _selectedStatus = 'All';

  @override
  void initState() { super.initState(); _reload(); }
  void _reload() => setState(() { _future = Database.listEmployees(); });

  @override
  Widget build(BuildContext context) {
    return ModulePage(
      title: 'Employees',
      subtitle: 'Manage your team members, roles, departments, and records.',
      actions: [
        ElevatedButton.icon(
          onPressed: _addEmployee,
          icon: const Icon(Icons.add, size: 18),
          label: const Text('Add Employee'),
        ),
      ],
      body: FutureBuilder<List<Employee>>(
        future: _future,
        builder: (context, snap) {
          if (snap.connectionState != ConnectionState.done) {
            return const Padding(
              padding: EdgeInsets.all(80),
              child: Center(child: CircularProgressIndicator()),
            );
          }
          if (snap.hasError) return _errorState(snap.error.toString());
          final all = snap.data ?? [];

          // Extract departments dynamically
          final depts = ['All', ...all.map((e) => e.department).where((d) => d.isNotEmpty).toSet()];

          // Apply filters
          final items = all.where((e) {
            final matchSearch = _search.isEmpty ||
                e.name.toLowerCase().contains(_search) ||
                e.role.toLowerCase().contains(_search) ||
                e.department.toLowerCase().contains(_search) ||
                e.email.toLowerCase().contains(_search);

            final matchDept = _selectedDept == 'All' || e.department == _selectedDept;
            final matchStatus = _selectedStatus == 'All' || e.status == _selectedStatus;

            return matchSearch && matchDept && matchStatus;
          }).toList();

          return Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              // ── Search & Filter Controls ──
              SectionCard(
                padding: const EdgeInsets.all(16),
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    TextField(
                      decoration: InputDecoration(
                        hintText: 'Search team by name, role, department or email…',
                        prefixIcon: Icon(Icons.search, size: 18, color: AppTheme.muted),
                        border: InputBorder.none,
                        enabledBorder: InputBorder.none,
                        focusedBorder: InputBorder.none,
                        isDense: true,
                        contentPadding: const EdgeInsets.symmetric(vertical: 10),
                      ),
                      onChanged: (v) => setState(() => _search = v.toLowerCase()),
                    ),
                    const SizedBox(height: 12),
                    const Divider(height: 1),
                    const SizedBox(height: 12),
                    
                    // Filter Rows
                    Wrap(
                      spacing: 12,
                      runSpacing: 12,
                      crossAxisAlignment: WrapCrossAlignment.center,
                      children: [
                        Text('Department:', style: TextStyle(fontSize: 12, fontWeight: FontWeight.w600, color: AppTheme.muted)),
                        SingleChildScrollView(
                          scrollDirection: Axis.horizontal,
                          child: Row(
                            children: [
                              for (final dept in depts) ...[
                                _filterChip(
                                  label: dept,
                                  selected: _selectedDept == dept,
                                  onTap: () => setState(() => _selectedDept = dept),
                                ),
                                const SizedBox(width: 8),
                              ]
                            ],
                          ),
                        ),
                      ],
                    ),
                    const SizedBox(height: 10),
                    Row(
                      children: [
                        Text('Status:', style: TextStyle(fontSize: 12, fontWeight: FontWeight.w600, color: AppTheme.muted)),
                        const SizedBox(width: 12),
                        _filterChip(
                          label: 'All',
                          selected: _selectedStatus == 'All',
                          onTap: () => setState(() => _selectedStatus = 'All'),
                        ),
                        const SizedBox(width: 8),
                        _filterChip(
                          label: 'Active',
                          selected: _selectedStatus == 'Active',
                          onTap: () => setState(() => _selectedStatus = 'Active'),
                        ),
                        const SizedBox(width: 8),
                        _filterChip(
                          label: 'Terminated',
                          selected: _selectedStatus == 'Terminated',
                          onTap: () => setState(() => _selectedStatus = 'Terminated'),
                        ),
                      ],
                    )
                  ],
                ),
              ),
              const SizedBox(height: 24),

              if (all.isEmpty) _emptyState()
              else if (items.isEmpty) _noResultsState()
              else
                LayoutBuilder(builder: (context, constraints) {
                  final width = constraints.maxWidth;
                  final cols = width >= 1100 ? 3 : width >= 700 ? 2 : 1;

                  return GridView.builder(
                    shrinkWrap: true,
                    physics: const NeverScrollableScrollPhysics(),
                    itemCount: items.length,
                    gridDelegate: SliverGridDelegateWithFixedCrossAxisCount(
                      crossAxisCount: cols,
                      crossAxisSpacing: 18,
                      mainAxisSpacing: 18,
                      childAspectRatio: cols == 1 ? 2.3 : cols == 2 ? 1.5 : 1.55,
                    ),
                    itemBuilder: (context, index) {
                      final employee = items[index];
                      return _EmployeeCard(
                        employee: employee,
                        canDelete: auth.isAdmin,
                        onView: () => _viewEmployee(employee),
                        onDelete: () => _deleteEmployee(employee),
                      );
                    },
                  );
                }),
            ],
          );
        },
      ),
    );
  }

  Widget _emptyState() => Padding(
        padding: const EdgeInsets.all(48),
        child: Column(children: [
          Icon(Icons.people_outline, size: 48, color: AppTheme.muted),
          const SizedBox(height: 16),
          Text('No employees registered yet', style: Theme.of(context).textTheme.titleMedium),
          const SizedBox(height: 6),
          Text('Click "Add Employee" in the top bar to create your first record.',
              style: Theme.of(context).textTheme.bodySmall),
        ]),
      );

  Widget _noResultsState() => Padding(
        padding: const EdgeInsets.all(40),
        child: Column(children: [
          Icon(Icons.search_off_outlined, size: 40, color: AppTheme.muted),
          const SizedBox(height: 12),
          Text('No employees match the active filters', style: Theme.of(context).textTheme.titleMedium),
        ]),
      );

  Widget _errorState(String msg) => Padding(
        padding: const EdgeInsets.all(40),
        child: Column(children: [
          Icon(Icons.cloud_off_outlined, size: 40, color: AppTheme.muted),
          const SizedBox(height: 12),
          Text('Couldn\'t load employees', style: Theme.of(context).textTheme.titleMedium),
          const SizedBox(height: 4),
          Text(msg, textAlign: TextAlign.center, style: Theme.of(context).textTheme.bodySmall),
          const SizedBox(height: 16),
          OutlinedButton(onPressed: _reload, child: const Text('Retry')),
        ]),
      );

  Widget _filterChip({required String label, required bool selected, required VoidCallback onTap}) {
    return GestureDetector(
      onTap: onTap,
      child: Container(
        padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 6),
        decoration: BoxDecoration(
          color: selected ? AppTheme.accent : AppTheme.subtle,
          borderRadius: BorderRadius.circular(16),
        ),
        child: Text(
          label,
          style: TextStyle(
            color: selected ? Colors.white : AppTheme.text,
            fontWeight: FontWeight.w600,
            fontSize: 11.5,
          ),
        ),
      ),
    );
  }

  Future<void> _addEmployee() async {
    final saved = await showDialog<Employee>(context: context, builder: (_) => _EmployeeDialog());
    if (saved != null) {
      try {
        await Database.createEmployee(saved);
        _reload();
      } catch (e) {
        if (mounted) showSnack(context, 'Error: $e');
      }
    }
  }

  Future<void> _viewEmployee(Employee e) async {
    final action = await showDialog<String>(
      context: context,
      builder: (_) => _EmployeeOverviewDialog(
        employee: e,
        canEdit: Session.canEdit,
      ),
    );
    if (action == 'edit') {
      await _editEmployee(e);
    }
  }

  Future<void> _editEmployee(Employee e) async {
    final saved = await showDialog<Employee>(context: context, builder: (_) => _EmployeeDialog(existing: e));
    if (saved != null) {
      try {
        await Database.updateEmployee(saved);
        _reload();
      } catch (err) {
        if (mounted) showSnack(context, 'Error: $err');
      }
    }
  }

  Future<void> _deleteEmployee(Employee e) async {
    if (!auth.isAdmin) {
      showSnack(context, 'Only admins can delete employees.');
      return;
    }
    final ok = await showDialog<bool>(
      context: context,
      builder: (_) => AlertDialog(
        title: const Text('Delete employee?'),
        content: Text('${e.name} will be permanently removed.'),
        actions: [
          TextButton(onPressed: () => Navigator.pop(context, false), child: const Text('Cancel')),
          ElevatedButton(
            style: ElevatedButton.styleFrom(backgroundColor: Colors.red),
            onPressed: () => Navigator.pop(context, true),
            child: const Text('Delete'),
          ),
        ],
      ),
    );
    if (ok == true && e.id != null) {
      try {
        await Database.deleteEmployee(e.id!);
        _reload();
      } catch (err) {
        if (mounted) showSnack(context, 'Error: $err');
      }
    }
  }
}

// ─────────────────────────────────────────────────────────
//  Employee visual card
// ─────────────────────────────────────────────────────────

class _EmployeeCard extends StatelessWidget {
  final Employee employee;
  final bool canDelete;
  final VoidCallback onView;
  final VoidCallback onDelete;

  const _EmployeeCard({
    required this.employee,
    required this.canDelete,
    required this.onView,
    required this.onDelete,
  });

  @override
  Widget build(BuildContext context) {
    final initials = employee.name.trim().isNotEmpty
        ? employee.name.trim().split(RegExp(r'\s+')).map((p) => p[0]).join().toUpperCase()
        : 'E';
    final avatarLetter = initials.substring(0, initials.length.clamp(0, 2));

    return Container(
      padding: const EdgeInsets.all(20),
      decoration: BoxDecoration(
        color: AppTheme.surface,
        borderRadius: BorderRadius.circular(12),
        border: Border.all(color: AppTheme.border),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Row(
            children: [
              Container(
                width: 42,
                height: 42,
                decoration: BoxDecoration(
                  color: AppTheme.subtle,
                  borderRadius: BorderRadius.circular(10),
                ),
                child: Center(
                  child: Text(
                    avatarLetter,
                    style: TextStyle(
                      fontWeight: FontWeight.w700,
                      fontSize: 15,
                      color: AppTheme.accent,
                    ),
                  ),
                ),
              ),
              const SizedBox(width: 14),
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  mainAxisAlignment: MainAxisAlignment.center,
                  children: [
                    Row(
                      children: [
                        Flexible(
                          child: Text(
                            employee.name,
                            style: const TextStyle(fontWeight: FontWeight.w700, fontSize: 14.5),
                            maxLines: 1,
                            overflow: TextOverflow.ellipsis,
                          ),
                        ),
                        if (employee.hasId) ...[
                          const SizedBox(width: 6),
                          Tooltip(
                            message: employee.passportExpiringSoon
                                ? 'Passport expiring soon'
                                : 'ID / Passport on file',
                            child: Icon(
                              Icons.badge_outlined,
                              size: 14,
                              color: employee.passportExpiringSoon
                                  ? const Color(0xFFB91C1C)
                                  : AppTheme.muted,
                            ),
                          ),
                        ],
                      ],
                    ),
                    const SizedBox(height: 2),
                    Text(
                      '${employee.role} · ${employee.department}',
                      style: TextStyle(color: AppTheme.muted, fontSize: 12),
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                    ),
                  ],
                ),
              ),
              const SizedBox(width: 8),
              _StatusChip(employee.status),
            ],
          ),
          const SizedBox(height: 16),
          const Divider(height: 1),
          const SizedBox(height: 16),
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              mainAxisAlignment: MainAxisAlignment.spaceEvenly,
              children: [
                _infoRow(Icons.phone_outlined, employee.phone.isNotEmpty ? employee.phone : '—'),
                _infoRow(Icons.mail_outline, employee.email.isNotEmpty ? employee.email : '—'),
                _infoRow(Icons.calendar_today_outlined, 'Joined: ${DateFormat.yMMMd().format(employee.joiningDate)}'),
              ],
            ),
          ),
          const SizedBox(height: 12),
          const Divider(height: 1),
          const SizedBox(height: 8),
          Row(
            mainAxisAlignment: MainAxisAlignment.spaceBetween,
            children: [
              TextButton(
                style: TextButton.styleFrom(
                  padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 8),
                  minimumSize: Size.zero,
                  tapTargetSize: MaterialTapTargetSize.shrinkWrap,
                ),
                onPressed: onView,
                child: const Text('View profile', style: TextStyle(fontSize: 12.5)),
              ),
              if (canDelete)
                IconButton(
                  icon: Icon(Icons.delete_outline, size: 18, color: AppTheme.muted),
                  onPressed: onDelete,
                  padding: EdgeInsets.zero,
                  constraints: const BoxConstraints(),
                  tooltip: 'Delete employee',
                ),
            ],
          ),
        ],
      ),
    );
  }

  Widget _infoRow(IconData icon, String val) {
    return Row(
      children: [
        Icon(icon, size: 15, color: AppTheme.muted),
        const SizedBox(width: 10),
        Expanded(
          child: Text(
            val,
            style: const TextStyle(fontSize: 13, fontWeight: FontWeight.w500),
            maxLines: 1,
            overflow: TextOverflow.ellipsis,
          ),
        ),
      ],
    );
  }
}


// ── Read-only employee overview dialog ───────────────────────────────────────

class _EmployeeOverviewDialog extends StatelessWidget {
  final Employee employee;
  final bool canEdit;
  const _EmployeeOverviewDialog({required this.employee, required this.canEdit});

  @override
  Widget build(BuildContext context) {
    final df = DateFormat.yMMMd();
    return Dialog(
      shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(12)),
      child: ConstrainedBox(
        constraints: const BoxConstraints(maxWidth: 600, maxHeight: 760),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            // header
            Padding(
              padding: const EdgeInsets.fromLTRB(24, 24, 24, 16),
              child: Row(children: [
                Container(
                  width: 44, height: 44,
                  decoration: BoxDecoration(
                    color: AppTheme.subtle,
                    borderRadius: BorderRadius.circular(10),
                  ),
                  child: Icon(Icons.person_outline,
                      size: 22, color: AppTheme.accent),
                ),
                const SizedBox(width: 14),
                Expanded(
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Text(employee.name,
                          style: Theme.of(context).textTheme.titleMedium,
                          overflow: TextOverflow.ellipsis),
                      const SizedBox(height: 4),
                      _StatusChip(employee.status),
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
            // body
            Flexible(
              child: SingleChildScrollView(
                padding: const EdgeInsets.fromLTRB(24, 20, 24, 20),
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.stretch,
                  children: [
                    _section('Basics'),
                    _detailRow('Phone', employee.phone),
                    _detailRow('Email', employee.email),
                    _detailRow('Role / position', employee.role),
                    _detailRow('Department', employee.department),
                    const SizedBox(height: 16),
                    _section('Employment'),
                    _detailRow('Salary',
                        employee.salary == 0 ? '' : employee.salary.toString()),
                    _detailRow('Joining date', df.format(employee.joiningDate)),
                    const SizedBox(height: 16),
                    _section('Identity & documents'),
                    _detailRow('Date of birth',
                        employee.dateOfBirth == null
                            ? ''
                            : df.format(employee.dateOfBirth!)),
                    _detailRow('Nationality', employee.nationality),
                    _detailRow('National ID', employee.nationalId),
                    _detailRow('Passport number', employee.passportNumber),
                    _detailRow('Passport expiry',
                        employee.passportExpiry == null
                            ? ''
                            : df.format(employee.passportExpiry!)),
                    if (employee.passportExpiringSoon) ...[
                      const SizedBox(height: 10),
                      Container(
                        padding: const EdgeInsets.all(10),
                        decoration: BoxDecoration(
                          color: const Color(0xFFFEF2F2),
                          borderRadius: BorderRadius.circular(8),
                          border: Border.all(color: const Color(0xFFFECACA)),
                        ),
                        child: Row(children: const [
                          Icon(Icons.warning_amber_rounded,
                              size: 16, color: Color(0xFFB91C1C)),
                          SizedBox(width: 8),
                          Expanded(
                            child: Text(
                              'Passport expires within 90 days.',
                              style: TextStyle(fontSize: 12, color: Color(0xFF991B1B)),
                            ),
                          ),
                        ]),
                      ),
                    ],
                    if (employee.id != null) ...[
                      const SizedBox(height: 16),
                      _section('Attachments'),
                      _AttachmentsList(
                        ownerType: 'employee',
                        ownerId: employee.id!,
                      ),
                    ],
                  ],
                ),
              ),
            ),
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
          style: TextStyle(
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
            width: 140,
            child: Text(label,
                style: TextStyle(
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
          color: active ? const Color(0xFFECFDF5) : const Color(0xFFFEF2F2),
          borderRadius: BorderRadius.circular(12),
          border: Border.all(color: active ? const Color(0xFFA7F3D0) : const Color(0xFFFECACA)),
        ),
        child: Text(status,
            style: TextStyle(fontSize: 12, fontWeight: FontWeight.w600,
                color: active ? const Color(0xFF065F46) : const Color(0xFF991B1B))),
      ),
    );
  }
}

class _OptionalDateField extends StatelessWidget {
  final String label;
  final DateTime? value;
  final ValueChanged<DateTime?> onChanged;
  const _OptionalDateField({
    required this.label, required this.value, required this.onChanged,
  });

  Future<void> _pick(BuildContext context) async {
    final picked = await showDatePicker(
      context: context,
      initialDate: value ?? DateTime.now(),
      firstDate: DateTime(1900),
      lastDate: DateTime(2100),
    );
    if (picked != null) onChanged(picked);
  }

  @override
  Widget build(BuildContext context) {
    final df = DateFormat.yMMMd();
    return Labeled(
      label: label,
      child: Container(
        decoration: BoxDecoration(
          color: Colors.white,
          borderRadius: BorderRadius.circular(8),
          border: Border.all(color: AppTheme.border),
        ),
        child: Row(children: [
          Expanded(
            child: InkWell(
              borderRadius: BorderRadius.circular(8),
              onTap: () => _pick(context),
              child: Padding(
                padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 12),
                child: Text(
                  value == null ? 'Not set' : df.format(value!),
                  style: TextStyle(
                    fontSize: 14,
                    color: value == null ? AppTheme.muted : AppTheme.text,
                  ),
                ),
              ),
            ),
          ),
          IconButton(
            onPressed: value == null ? () => _pick(context) : () => onChanged(null),
            icon: Icon(
              value == null ? Icons.calendar_today_outlined : Icons.close,
              size: 16,
            ),
            color: AppTheme.muted,
            tooltip: value == null ? 'Pick date' : 'Clear',
          ),
        ]),
      ),
    );
  }
}

class AttachmentStore {
  static const int maxFileBytes = 5 * 1024 * 1024;

  static Future<List<Attachment>> list(String ownerType, int ownerId) async {
    final orgId = Session.requireOrgId();
    final rows = await TursoClient.query('''
      SELECT id, owner_type, owner_id, filename, mime_type, size_bytes, created_at
        FROM attachments
       WHERE org_id = ? AND owner_type = ? AND owner_id = ?
       ORDER BY created_at DESC, id DESC
    ''', [orgId, ownerType, ownerId]);
    return rows.map(Attachment.fromRow).toList();
  }

  static Future<Attachment> add({
    required String ownerType,
    required int ownerId,
    required String filename,
    required String mimeType,
    required Uint8List bytes,
  }) async {
    final orgId = Session.requireOrgId();
    final (_, id) = await TursoClient.execute('''
      INSERT INTO attachments (org_id, owner_type, owner_id, filename, mime_type, size_bytes, bytes)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    ''', [orgId, ownerType, ownerId, filename, mimeType, bytes.length, bytes]);
    return Attachment(
      id: id, ownerType: ownerType, ownerId: ownerId,
      filename: filename, mimeType: mimeType, sizeBytes: bytes.length,
    );
  }

  static Future<Uint8List> getBytes(int id) async {
    final orgId = Session.requireOrgId();
    final rows = await TursoClient.query(
        'SELECT bytes FROM attachments WHERE org_id = ? AND id = ?',
        [orgId, id]);
    if (rows.isEmpty) throw Exception('Attachment not found');
    final bytes = rows.first['bytes'];
    if (bytes is Uint8List) return bytes;
    if (bytes is List<int>) return Uint8List.fromList(bytes);
    return Uint8List(0);
  }

  static Future<void> delete(int id) async {
    final orgId = Session.requireOrgId();
    await TursoClient.execute(
        'DELETE FROM attachments WHERE org_id = ? AND id = ?', [orgId, id]);
  }

  static String guessMime(String? ext) {
    switch (ext?.toLowerCase()) {
      case 'pdf': return 'application/pdf';
      case 'jpg': case 'jpeg': return 'image/jpeg';
      case 'png': return 'image/png';
      case 'webp': return 'image/webp';
      case 'gif': return 'image/gif';
      case 'doc': return 'application/msword';
      case 'docx':
        return 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
      case 'txt': return 'text/plain';
      default: return 'application/octet-stream';
    }
  }
}

class _AttachmentsList extends StatefulWidget {
  final String ownerType;
  final int ownerId;
  const _AttachmentsList({required this.ownerType, required this.ownerId});
  @override
  State<_AttachmentsList> createState() => _AttachmentsListState();
}

class _AttachmentsListState extends State<_AttachmentsList> {
  List<Attachment> _items = [];
  bool _loading = true;
  bool _uploading = false;
  String? _error;

  @override
  void initState() { super.initState(); _load(); }

  Future<void> _load() async {
    setState(() { _loading = true; _error = null; });
    try {
      final items = await AttachmentStore.list(widget.ownerType, widget.ownerId);
      if (!mounted) return;
      setState(() { _items = items; _loading = false; });
    } catch (e) {
      if (!mounted) return;
      setState(() { _error = e.toString(); _loading = false; });
    }
  }

  Future<void> _upload() async {
    final result = await FilePicker.platform.pickFiles(
      withData: true, type: FileType.any,
    );
    if (result == null || result.files.isEmpty) return;
    final file = result.files.first;
    final bytes = file.bytes;
    if (bytes == null) {
      if (mounted) showSnack(context, 'Could not read file');
      return;
    }
    if (bytes.length > AttachmentStore.maxFileBytes) {
      if (mounted) {
        showSnack(context,
            'File too large (${(bytes.length / 1024 / 1024).toStringAsFixed(1)} MB) — max is 5 MB');
      }
      return;
    }
    setState(() => _uploading = true);
    try {
      await AttachmentStore.add(
        ownerType: widget.ownerType, ownerId: widget.ownerId,
        filename: file.name,
        mimeType: AttachmentStore.guessMime(file.extension),
        bytes: bytes,
      );
      await _load();
      if (mounted) showSnack(context, 'Uploaded ${file.name}');
    } catch (e) {
      if (mounted) showSnack(context, 'Upload failed: $e');
    } finally {
      if (mounted) setState(() => _uploading = false);
    }
  }

  Future<void> _open(Attachment a) async {
    try {
      final bytes = await AttachmentStore.getBytes(a.id!);
      await PdfSaver.saveAndOpen(bytes, a.filename);
    } catch (e) {
      if (mounted) showSnack(context, 'Open failed: $e');
    }
  }

  Future<void> _delete(Attachment a) async {
    final ok = await showDialog<bool>(
      context: context,
      builder: (_) => AlertDialog(
        title: const Text('Delete attachment?'),
        content: Text('"${a.filename}" will be permanently removed.'),
        actions: [
          TextButton(onPressed: () => Navigator.pop(context, false),
              child: const Text('Cancel')),
          ElevatedButton(
            style: ElevatedButton.styleFrom(backgroundColor: Colors.red),
            onPressed: () => Navigator.pop(context, true),
            child: const Text('Delete'),
          ),
        ],
      ),
    );
    if (ok != true) return;
    try {
      await AttachmentStore.delete(a.id!);
      await _load();
    } catch (e) {
      if (mounted) showSnack(context, 'Delete failed: $e');
    }
  }

  @override
  Widget build(BuildContext context) {
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        if (_loading)
          const Padding(
            padding: EdgeInsets.symmetric(vertical: 20),
            child: Center(
              child: SizedBox(width: 22, height: 22,
                  child: CircularProgressIndicator(strokeWidth: 2)),
            ),
          )
        else if (_error != null)
          Container(
            padding: const EdgeInsets.all(12),
            decoration: BoxDecoration(
              color: const Color(0xFFFEF2F2),
              borderRadius: BorderRadius.circular(8),
              border: Border.all(color: const Color(0xFFFECACA)),
            ),
            child: Row(children: [
              const Icon(Icons.cloud_off_outlined, size: 16, color: Color(0xFF991B1B)),
              const SizedBox(width: 8),
              Expanded(child: Text(_error!,
                  style: const TextStyle(color: Color(0xFF991B1B), fontSize: 12))),
              TextButton(onPressed: _load, child: const Text('Retry')),
            ]),
          )
        else if (_items.isEmpty)
          Padding(
            padding: const EdgeInsets.symmetric(vertical: 18),
            child: Text(
              'No attachments yet — upload passport scans, IDs, or signed documents.',
              textAlign: TextAlign.center,
              style: Theme.of(context).textTheme.bodySmall,
            ),
          )
        else
          Container(
            decoration: BoxDecoration(
              color: Colors.white,
              borderRadius: BorderRadius.circular(8),
              border: Border.all(color: AppTheme.border),
            ),
            child: Column(children: [
              for (int i = 0; i < _items.length; i++) ...[
                _AttachmentTile(
                  attachment: _items[i],
                  onOpen: () => _open(_items[i]),
                  onDelete: auth.isAdmin ? () => _delete(_items[i]) : null,
                ),
                if (i < _items.length - 1) const Divider(height: 1),
              ],
            ]),
          ),
        const SizedBox(height: 12),
        Row(children: [
          OutlinedButton.icon(
            onPressed: _uploading ? null : _upload,
            icon: _uploading
                ? const SizedBox(width: 14, height: 14,
                    child: CircularProgressIndicator(strokeWidth: 2))
                : const Icon(Icons.upload_file, size: 18),
            label: Text(_uploading ? 'Uploading…' : 'Upload file'),
          ),
          const SizedBox(width: 12),
          Expanded(
            child: Text(
              'Max 5 MB. PDFs and images work best.',
              style: Theme.of(context).textTheme.bodySmall,
            ),
          ),
        ]),
      ],
    );
  }
}

class _AttachmentTile extends StatelessWidget {
  final Attachment attachment;
  final VoidCallback onOpen;
  final VoidCallback? onDelete;
  const _AttachmentTile({
    required this.attachment, required this.onOpen, this.onDelete,
  });

  IconData get _icon {
    if (attachment.isImage) return Icons.image_outlined;
    if (attachment.isPdf) return Icons.picture_as_pdf_outlined;
    return Icons.insert_drive_file_outlined;
  }

  @override
  Widget build(BuildContext context) {
    final df = DateFormat.yMMMd();
    return InkWell(
      onTap: onOpen,
      child: Padding(
        padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 10),
        child: Row(children: [
          Container(
            width: 36, height: 36,
            decoration: BoxDecoration(
              color: AppTheme.subtle,
              borderRadius: BorderRadius.circular(8),
            ),
            child: Icon(_icon, size: 18, color: AppTheme.accent),
          ),
          const SizedBox(width: 12),
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(attachment.filename,
                    style: const TextStyle(fontWeight: FontWeight.w600, fontSize: 13),
                    maxLines: 1, overflow: TextOverflow.ellipsis),
                const SizedBox(height: 2),
                Text('${attachment.sizeLabel} · ${df.format(attachment.createdAt)}',
                    style: Theme.of(context).textTheme.bodySmall),
              ],
            ),
          ),
          IconButton(
            onPressed: onOpen,
            icon: const Icon(Icons.open_in_new, size: 16),
            color: AppTheme.muted,
            tooltip: 'Open',
          ),
          IconButton(
            onPressed: onDelete,
            icon: const Icon(Icons.delete_outline, size: 16),
            color: onDelete == null ? AppTheme.border : AppTheme.muted,
            tooltip: onDelete == null ? 'Admin only' : 'Delete',
          ),
        ]),
      ),
    );
  }
}

class _EmployeeDialog extends StatefulWidget {
  final Employee? existing;
  const _EmployeeDialog({this.existing});
  @override
  State<_EmployeeDialog> createState() => _EmployeeDialogState();
}

class _EmployeeDialogState extends State<_EmployeeDialog> {
  late final Employee _e = widget.existing ?? Employee(status: 'Active');
  late final _name = TextEditingController(text: _e.name);
  late final _email = TextEditingController(text: _e.email);
  late final _phone = TextEditingController(text: _e.phone);
  late final _role = TextEditingController(text: _e.role);
  late final _dept = TextEditingController(text: _e.department);
  late final _salary = TextEditingController(text: _e.salary == 0 ? '' : _e.salary.toString());
  late final _nationality = TextEditingController(text: _e.nationality);
  late final _nationalId = TextEditingController(text: _e.nationalId);
  late final _passport = TextEditingController(text: _e.passportNumber);

  @override
  void dispose() {
    for (final c in [_name, _email, _phone, _role, _dept, _salary,
        _nationality, _nationalId, _passport]) {
      c.dispose();
    }
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final isEdit = widget.existing != null;
    return Dialog(
      shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(12)),
      child: ConstrainedBox(
        constraints: const BoxConstraints(maxWidth: 600, maxHeight: 760),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Padding(
              padding: const EdgeInsets.fromLTRB(24, 24, 24, 16),
              child: Row(children: [
                Expanded(child: Text(isEdit ? 'Edit employee' : 'Add employee',
                    style: Theme.of(context).textTheme.titleMedium)),
                IconButton(onPressed: () => Navigator.pop(context),
                    icon: Icon(Icons.close, size: 20), color: AppTheme.muted),
              ]),
            ),
            const Divider(height: 1),
            Flexible(
              child: SingleChildScrollView(
                padding: const EdgeInsets.fromLTRB(24, 20, 24, 20),
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.stretch,
                  children: [
                    _section('Basics'),
                    TField(label: 'Full name', controller: _name, onChanged: (v) => _e.name = v),
                    const SizedBox(height: 12),
                    Row(children: [
                      Expanded(child: TField(label: 'Phone', controller: _phone,
                          keyboard: TextInputType.phone, onChanged: (v) => _e.phone = v)),
                      const SizedBox(width: 12),
                      Expanded(child: TField(label: 'Email', controller: _email,
                          keyboard: TextInputType.emailAddress, onChanged: (v) => _e.email = v)),
                    ]),
                    const SizedBox(height: 12),
                    Row(children: [
                      Expanded(child: TField(label: 'Role / position',
                          controller: _role, onChanged: (v) => _e.role = v)),
                      const SizedBox(width: 12),
                      Expanded(child: TField(label: 'Department',
                          controller: _dept, onChanged: (v) => _e.department = v)),
                    ]),
                    const SizedBox(height: 20),
                    _section('Employment'),
                    Row(children: [
                      Expanded(child: TField(label: 'Salary', controller: _salary,
                          keyboard: TextInputType.number,
                          onChanged: (v) => _e.salary = double.tryParse(v) ?? 0)),
                      const SizedBox(width: 12),
                      Expanded(child: DateField(label: 'Joining date', value: _e.joiningDate,
                          onChanged: (d) => setState(() => _e.joiningDate = d))),
                    ]),
                    const SizedBox(height: 12),
                    Labeled(
                      label: 'Status',
                      child: DropdownButtonFormField<String>(
                        initialValue: _e.status,
                        items: const [
                          DropdownMenuItem(value: 'Active', child: Text('Active')),
                          DropdownMenuItem(value: 'On leave', child: Text('On leave')),
                          DropdownMenuItem(value: 'Terminated', child: Text('Terminated')),
                        ],
                        onChanged: (v) => setState(() => _e.status = v ?? 'Active'),
                      ),
                    ),
                    const SizedBox(height: 20),
                    _section('Identity & documents'),
                    Row(children: [
                      Expanded(
                        child: _OptionalDateField(
                          label: 'Date of birth',
                          value: _e.dateOfBirth,
                          onChanged: (d) => setState(() => _e.dateOfBirth = d),
                        ),
                      ),
                      const SizedBox(width: 12),
                      Expanded(
                        child: TField(label: 'Nationality', controller: _nationality,
                            hint: 'e.g. Indian, American',
                            onChanged: (v) => _e.nationality = v),
                      ),
                    ]),
                    const SizedBox(height: 12),
                    TField(label: 'National ID / SSN / Aadhaar',
                        controller: _nationalId,
                        hint: 'Government-issued ID number',
                        onChanged: (v) => _e.nationalId = v),
                    const SizedBox(height: 12),
                    Row(children: [
                      Expanded(
                        child: TField(label: 'Passport number',
                            controller: _passport,
                            onChanged: (v) => _e.passportNumber = v),
                      ),
                      const SizedBox(width: 12),
                      Expanded(
                        child: _OptionalDateField(
                          label: 'Passport expiry',
                          value: _e.passportExpiry,
                          onChanged: (d) => setState(() => _e.passportExpiry = d),
                        ),
                      ),
                    ]),
                    if (_e.passportExpiringSoon) ...[
                      const SizedBox(height: 10),
                      Container(
                        padding: const EdgeInsets.all(10),
                        decoration: BoxDecoration(
                          color: const Color(0xFFFEF2F2),
                          borderRadius: BorderRadius.circular(8),
                          border: Border.all(color: const Color(0xFFFECACA)),
                        ),
                        child: Row(children: const [
                          Icon(Icons.warning_amber_rounded,
                              size: 16, color: Color(0xFFB91C1C)),
                          SizedBox(width: 8),
                          Expanded(
                            child: Text(
                              'Passport expires within 90 days — consider renewing soon.',
                              style: TextStyle(fontSize: 12, color: Color(0xFF991B1B)),
                            ),
                          ),
                        ]),
                      ),
                    ],
                    const SizedBox(height: 20),
                    _section('Attachments'),
                    if (_e.id == null)
                      Container(
                        padding: const EdgeInsets.all(14),
                        decoration: BoxDecoration(
                          color: AppTheme.subtle,
                          borderRadius: BorderRadius.circular(8),
                        ),
                        child: Row(children: [
                          Icon(Icons.info_outline,
                              size: 16, color: AppTheme.muted),
                          const SizedBox(width: 10),
                          Expanded(
                            child: Text(
                              'Save this employee first, then re-open to attach documents '
                              '(passport scans, ID cards, signed offer letters, etc.).',
                              style: Theme.of(context).textTheme.bodySmall,
                            ),
                          ),
                        ]),
                      )
                    else
                      _AttachmentsList(ownerType: 'employee', ownerId: _e.id!),
                  ],
                ),
              ),
            ),
            const Divider(height: 1),
            Padding(
              padding: const EdgeInsets.all(20),
              child: Row(mainAxisAlignment: MainAxisAlignment.end, children: [
                OutlinedButton(onPressed: () => Navigator.pop(context), child: const Text('Cancel')),
                const SizedBox(width: 12),
                ElevatedButton(
                  onPressed: () {
                    if (_e.name.trim().isEmpty) {
                      showSnack(context, 'Name is required');
                      return;
                    }
                    Navigator.pop(context, _e);
                  },
                  child: Text(isEdit ? 'Save changes' : 'Add employee'),
                ),
              ]),
            ),
          ],
        ),
      ),
    );
  }

  Widget _section(String title) => Padding(
        padding: const EdgeInsets.only(bottom: 12),
        child: Text(title.toUpperCase(),
            style: TextStyle(
                fontSize: 11,
                fontWeight: FontWeight.w700,
                letterSpacing: 0.8,
                color: AppTheme.muted)),
      );
}
