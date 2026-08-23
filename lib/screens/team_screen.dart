import 'package:flutter/material.dart';
import 'package:intl/intl.dart';
import '../models/models.dart';
import '../services/database.dart';
import '../theme/app_theme.dart';
import '../widgets/common.dart';

class TeamScreen extends StatefulWidget {
  const TeamScreen({super.key});

  @override
  State<TeamScreen> createState() => _TeamScreenState();
}

class _TeamScreenState extends State<TeamScreen> {
  List<OrgMember> _members = [];
  List<OrgMember> _filtered = [];
  bool _loading = true;
  String? _error;
  String _search = '';

  @override
  void initState() {
    super.initState();
    _load();
  }

  Future<void> _load() async {
    setState(() {
      _loading = true;
      _error = null;
    });
    try {
      final list = await Database.listMembers();
      if (!mounted) return;
      setState(() {
        _members = list;
        _applySearch();
        _loading = false;
      });
    } catch (e) {
      if (!mounted) return;
      setState(() {
        _error = e.toString();
        _loading = false;
      });
    }
  }

  void _applySearch() {
    if (_search.isEmpty) {
      _filtered = List.from(_members);
    } else {
      final q = _search.toLowerCase();
      _filtered = _members.where((m) {
        return m.displayName.toLowerCase().contains(q) ||
            m.email.toLowerCase().contains(q) ||
            m.username.toLowerCase().contains(q) ||
            m.role.toLowerCase().contains(q);
      }).toList();
    }
  }

  Future<void> _showAddMemberDialog([String initialName = 'Bala Murali krishna']) async {
    final nameCtrl = TextEditingController(text: initialName);
    final emailCtrl = TextEditingController(
      text: initialName.contains('Bala') ? 'balamuralikrishna@nikithtechservice.com' : '',
    );
    final usernameCtrl = TextEditingController();
    final deptCtrl = TextEditingController(text: 'Accounts & Finance');
    final roleTitleCtrl = TextEditingController(text: 'Accounts Manager');
    String role = 'member';
    bool createHr = true;

    final created = await showDialog<bool>(
      context: context,
      builder: (ctx) => StatefulBuilder(
        builder: (context, setDlgState) {
          return AlertDialog(
            title: const Row(
              children: [
                Icon(Icons.person_add_alt_1_outlined, color: Color(0xFF0EA5E9)),
                SizedBox(width: 10),
                Text('Add Team Member'),
              ],
            ),
            content: SingleChildScrollView(
              child: SizedBox(
                width: 480,
                child: Column(
                  mainAxisSize: MainAxisSize.min,
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    TextField(
                      controller: nameCtrl,
                      decoration: const InputDecoration(
                        labelText: 'Full Name *',
                        hintText: 'e.g. Bala Murali krishna',
                        prefixIcon: Icon(Icons.person_outline),
                      ),
                    ),
                    const SizedBox(height: 14),
                    TextField(
                      controller: emailCtrl,
                      decoration: const InputDecoration(
                        labelText: 'Work Email *',
                        hintText: 'e.g. name@company.com',
                        prefixIcon: Icon(Icons.email_outlined),
                      ),
                    ),
                    const SizedBox(height: 14),
                    Row(
                      children: [
                        Expanded(
                          child: TextField(
                            controller: usernameCtrl,
                            decoration: const InputDecoration(
                              labelText: 'Username (Optional)',
                              hintText: 'Auto-generated if empty',
                              prefixIcon: Icon(Icons.alternate_email),
                            ),
                          ),
                        ),
                        const SizedBox(width: 12),
                        Expanded(
                          child: DropdownButtonFormField<String>(
                            value: role,
                            decoration: const InputDecoration(
                              labelText: 'Access Role',
                            ),
                            items: const [
                              DropdownMenuItem(value: 'owner', child: Text('Owner')),
                              DropdownMenuItem(value: 'admin', child: Text('Admin')),
                              DropdownMenuItem(value: 'member', child: Text('Member')),
                              DropdownMenuItem(value: 'viewer', child: Text('Viewer')),
                            ],
                            onChanged: (v) {
                              if (v != null) setDlgState(() => role = v);
                            },
                          ),
                        ),
                      ],
                    ),
                    const SizedBox(height: 16),
                    Container(
                      padding: const EdgeInsets.all(12),
                      decoration: BoxDecoration(
                        color: const Color(0xFF0F172A).withValues(alpha: 0.04),
                        borderRadius: BorderRadius.circular(8),
                        border: Border.all(color: Colors.grey.shade300),
                      ),
                      child: Column(
                        children: [
                          CheckboxListTile(
                            contentPadding: EdgeInsets.zero,
                            title: const Text(
                              'Sync with HR Employee Directory',
                              style: TextStyle(fontWeight: FontWeight.w600, fontSize: 14),
                            ),
                            subtitle: const Text(
                              'Creates HR employee record for payroll & letters',
                              style: TextStyle(fontSize: 12),
                            ),
                            value: createHr,
                            onChanged: (v) => setDlgState(() => createHr = v ?? true),
                          ),
                          if (createHr) ...[
                            const SizedBox(height: 8),
                            Row(
                              children: [
                                Expanded(
                                  child: TextField(
                                    controller: deptCtrl,
                                    decoration: const InputDecoration(
                                      labelText: 'Department',
                                    ),
                                  ),
                                ),
                                const SizedBox(width: 10),
                                Expanded(
                                  child: TextField(
                                    controller: roleTitleCtrl,
                                    decoration: const InputDecoration(
                                      labelText: 'Job Title',
                                    ),
                                  ),
                                ),

                              ],
                            ),
                          ],
                        ],
                      ),
                    ),
                  ],
                ),
              ),
            ),
            actions: [
              TextButton(
                onPressed: () => Navigator.pop(ctx, false),
                child: const Text('Cancel'),
              ),
              ElevatedButton.icon(
                icon: const Icon(Icons.check, size: 18),
                label: const Text('Add Member'),
                onPressed: () async {
                  if (nameCtrl.text.trim().isEmpty || emailCtrl.text.trim().isEmpty) {
                    showSnack(ctx, 'Please fill in Name and Email');
                    return;
                  }
                  try {
                    await Database.addMember(
                      displayName: nameCtrl.text.trim(),
                      email: emailCtrl.text.trim(),
                      username: usernameCtrl.text.trim(),
                      role: role,
                      createHrEmployee: createHr,
                      department: deptCtrl.text.trim(),
                      employeeRole: roleTitleCtrl.text.trim(),
                    );
                    if (!ctx.mounted) return;
                    Navigator.pop(ctx, true);
                  } catch (e) {
                    if (!ctx.mounted) return;
                    showSnack(ctx, 'Failed to add member: $e');
                  }
                },
              ),
            ],
          );
        },
      ),
    );

    if (created == true) {
      if (!mounted) return;
      showSnack(context, 'User added successfully!');
      _load();
    }
  }

  Future<void> _changeRole(OrgMember member) async {
    String selected = member.role;
    final updated = await showDialog<bool>(
      context: context,
      builder: (ctx) => StatefulBuilder(
        builder: (context, setDlgState) => AlertDialog(
          title: Text('Change Role: ${member.displayName}'),
          content: Column(
            mainAxisSize: MainAxisSize.min,
            children: [
              DropdownButtonFormField<String>(
                value: selected,
                decoration: const InputDecoration(labelText: 'Organization Role'),
                items: const [
                  DropdownMenuItem(value: 'owner', child: Text('Owner')),
                  DropdownMenuItem(value: 'admin', child: Text('Admin')),
                  DropdownMenuItem(value: 'member', child: Text('Member')),
                  DropdownMenuItem(value: 'viewer', child: Text('Viewer')),
                ],
                onChanged: (v) {
                  if (v != null) setDlgState(() => selected = v);
                },
              ),
            ],
          ),
          actions: [
            TextButton(
              onPressed: () => Navigator.pop(ctx, false),
              child: const Text('Cancel'),
            ),
            ElevatedButton(
              onPressed: () async {
                try {
                  await Database.updateMemberRole(member.userId, selected);
                  if (!ctx.mounted) return;
                  Navigator.pop(ctx, true);
                } catch (e) {
                  if (!ctx.mounted) return;
                  showSnack(ctx, 'Failed to update role: $e');
                }
              },
              child: const Text('Save Role'),
            ),
          ],
        ),
      ),
    );

    if (updated == true) _load();
  }

  Future<void> _removeMember(OrgMember member) async {
    final confirm = await showDialog<bool>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: const Text('Remove Member'),
        content: Text('Are you sure you want to remove ${member.displayName} from this organization?'),
        actions: [
          TextButton(onPressed: () => Navigator.pop(ctx, false), child: const Text('Cancel')),
          ElevatedButton(
            style: ElevatedButton.styleFrom(backgroundColor: Colors.red),
            onPressed: () => Navigator.pop(ctx, true),
            child: const Text('Remove'),
          ),
        ],
      ),
    );

    if (confirm == true) {
      try {
        await Database.removeMember(member.userId);
        if (!mounted) return;
        showSnack(context, 'Member removed');
        _load();
      } catch (e) {
        if (!mounted) return;
        showSnack(context, 'Error removing member: $e');
      }
    }
  }

  Color _roleColor(String role) {
    switch (role.toLowerCase()) {
      case 'owner':
        return Colors.purple;
      case 'admin':
        return Colors.blue;
      case 'member':
        return Colors.green;
      default:
        return Colors.blueGrey;
    }
  }

  @override
  Widget build(BuildContext context) {
    return ModulePage(
      title: 'Team & Accounts',
      subtitle: 'Manage workspace members, role permissions, and access credentials.',
      actions: [
        SizedBox(
          width: 240,
          child: TextField(
            decoration: InputDecoration(
              hintText: 'Search by name, email, role…',
              prefixIcon: const Icon(Icons.search, size: 18),
              isDense: true,
              contentPadding: const EdgeInsets.symmetric(vertical: 10, horizontal: 12),
              border: OutlineInputBorder(
                borderRadius: BorderRadius.circular(8),
                borderSide: BorderSide(color: AppTheme.border),
              ),
              enabledBorder: OutlineInputBorder(
                borderRadius: BorderRadius.circular(8),
                borderSide: BorderSide(color: AppTheme.border),
              ),
            ),
            onChanged: (val) {
              setState(() {
                _search = val;
                _applySearch();
              });
            },
          ),
        ),
        const SizedBox(width: 12),
        ElevatedButton.icon(
          icon: const Icon(Icons.add, size: 18),
          label: const Text('Add Member'),
          onPressed: () => _showAddMemberDialog('Bala Murali krishna'),
        ),
      ],
      body: _loading
          ? const Padding(
              padding: EdgeInsets.all(80),
              child: Center(child: CircularProgressIndicator()),
            )
          : _error != null
              ? Padding(
                  padding: const EdgeInsets.all(40),
                  child: Center(
                    child: Text('Error loading team: $_error', style: TextStyle(color: AppTheme.danger)),
                  ),
                )
              : Column(
                  crossAxisAlignment: CrossAxisAlignment.stretch,
                  children: [
                    Align(
                      alignment: Alignment.centerLeft,
                      child: Container(
                        padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 10),
                        decoration: BoxDecoration(
                          color: AppTheme.surface,
                          borderRadius: BorderRadius.circular(10),
                          border: Border.all(color: AppTheme.border),
                        ),
                        child: Row(
                          mainAxisSize: MainAxisSize.min,
                          children: [
                            Icon(Icons.people_outline, size: 18, color: AppTheme.accent),
                            const SizedBox(width: 8),
                            Text(
                              'Total Members: ${_members.length}',
                              style: TextStyle(fontWeight: FontWeight.w600, color: AppTheme.text),
                            ),
                          ],
                        ),
                      ),
                    ),
                    const SizedBox(height: 20),
                    _filtered.isEmpty
                        ? Padding(
                            padding: const EdgeInsets.all(60),
                            child: Center(
                              child: Column(
                                mainAxisSize: MainAxisSize.min,
                                children: [
                                  Icon(Icons.group_off_outlined, size: 48, color: AppTheme.muted),
                                  const SizedBox(height: 12),
                                  Text('No members found', style: TextStyle(fontSize: 16, color: AppTheme.muted)),
                                ],
                              ),
                            ),
                          )
                        : Container(
                            decoration: BoxDecoration(
                              color: AppTheme.surface,
                              borderRadius: BorderRadius.circular(12),
                              border: Border.all(color: AppTheme.border),
                            ),
                            child: ListView.separated(
                              shrinkWrap: true,
                              physics: const NeverScrollableScrollPhysics(),
                              itemCount: _filtered.length,
                              separatorBuilder: (_, __) => Divider(height: 1, color: AppTheme.border),
                              itemBuilder: (context, index) {
                                final m = _filtered[index];
                                final initials = m.displayName.isNotEmpty
                                    ? m.displayName.trim().split(' ').map((e) => e[0]).take(2).join('').toUpperCase()
                                    : 'U';
                                return ListTile(
                                  contentPadding: const EdgeInsets.symmetric(horizontal: 20, vertical: 8),
                                  leading: CircleAvatar(
                                    backgroundColor: AppTheme.accentSoft,
                                    foregroundColor: AppTheme.accent,
                                    radius: 20,
                                    child: Text(initials, style: const TextStyle(fontWeight: FontWeight.bold)),
                                  ),
                                  title: Row(
                                    children: [
                                      Text(
                                        m.displayName,
                                        style: TextStyle(fontWeight: FontWeight.bold, fontSize: 15, color: AppTheme.text),
                                      ),
                                      const SizedBox(width: 10),
                                      Container(
                                        padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 2),
                                        decoration: BoxDecoration(
                                          color: _roleColor(m.role).withValues(alpha: 0.1),
                                          borderRadius: BorderRadius.circular(6),
                                          border: Border.all(color: _roleColor(m.role).withValues(alpha: 0.4)),
                                        ),
                                        child: Text(
                                          m.role.toUpperCase(),
                                          style: TextStyle(
                                            fontSize: 11,
                                            fontWeight: FontWeight.bold,
                                            color: _roleColor(m.role),
                                          ),
                                        ),
                                      ),
                                    ],
                                  ),
                                  subtitle: Text(
                                    '${m.email}  •  Joined: ${DateFormat.yMMMd().format(m.joinedAt)}',
                                    style: TextStyle(color: AppTheme.muted, fontSize: 13),
                                  ),
                                  trailing: PopupMenuButton<String>(
                                    icon: const Icon(Icons.more_vert),
                                    onSelected: (val) {
                                      if (val == 'role') _changeRole(m);
                                      if (val == 'remove') _removeMember(m);
                                    },
                                    itemBuilder: (ctx) => [
                                      const PopupMenuItem(
                                        value: 'role',
                                        child: Row(
                                          children: [
                                            Icon(Icons.admin_panel_settings_outlined, size: 18),
                                            SizedBox(width: 8),
                                            Text('Change Role'),
                                          ],
                                        ),
                                      ),
                                      PopupMenuItem(
                                        value: 'remove',
                                        child: Row(
                                          children: [
                                            Icon(Icons.delete_outline, size: 18, color: AppTheme.danger),
                                            const SizedBox(width: 8),
                                            Text('Remove Member', style: TextStyle(color: AppTheme.danger)),
                                          ],
                                        ),
                                      ),
                                    ],
                                  ),
                                );
                              },
                            ),
                          ),
                  ],
                ),
    );
  }
}
