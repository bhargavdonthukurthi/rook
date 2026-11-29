import 'package:flutter/material.dart';
import 'package:intl/intl.dart';

import '../main.dart' show auth;
import '../models/models.dart';
import '../services/database.dart';
import '../theme/app_theme.dart';
import 'common.dart';

/// Organizations the signed-in user owns that were deleted and can still be restored. Renders nothing when there are
/// none (or when the list cannot be loaded), so it is safe to place on the organization picker and the create screen.
class DeletedOrgsPanel extends StatefulWidget {
  const DeletedOrgsPanel({super.key});
  @override
  State<DeletedOrgsPanel> createState() => _DeletedOrgsPanelState();
}

class _DeletedOrgsPanelState extends State<DeletedOrgsPanel> {
  List<DeletedOrganization> _orgs = const [];
  int? _restoring;

  @override
  void initState() {
    super.initState();
    _load();
  }

  Future<void> _load() async {
    try {
      final orgs = await Database.listDeletedOrganizations();
      if (mounted) setState(() => _orgs = orgs);
    } catch (_) {
      // Nothing to offer if the list is unavailable.
    }
  }

  Future<void> _restore(DeletedOrganization org) async {
    setState(() => _restoring = org.id);
    try {
      await Database.restoreOrganization(org.id);
      await auth.refreshOrgs(activate: org.id);
    } catch (e) {
      if (mounted) showSnack(context, 'Could not restore: $e');
    } finally {
      if (mounted) setState(() => _restoring = null);
    }
  }

  @override
  Widget build(BuildContext context) {
    if (_orgs.isEmpty) return const SizedBox.shrink();
    final df = DateFormat.yMMMd();
    return Container(
      margin: const EdgeInsets.only(top: 16),
      padding: const EdgeInsets.all(14),
      decoration: BoxDecoration(
        color: AppTheme.warningSoft,
        borderRadius: BorderRadius.circular(12),
        border: Border.all(color: AppTheme.warning.withValues(alpha: 0.4)),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Text('Recently deleted', style: TextStyle(fontWeight: FontWeight.w700, color: AppTheme.text)),
          const SizedBox(height: 8),
          for (final org in _orgs)
            Padding(
              padding: const EdgeInsets.symmetric(vertical: 4),
              child: Row(children: [
                Expanded(
                  child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                    Text(org.name, style: TextStyle(fontWeight: FontWeight.w600, color: AppTheme.text)),
                    if (org.purgeAfter != null)
                      Text('Permanently deleted after ${df.format(org.purgeAfter!)}',
                          style: TextStyle(fontSize: 12, color: AppTheme.muted)),
                  ]),
                ),
                OutlinedButton(
                  onPressed: _restoring == null ? () => _restore(org) : null,
                  child: Text(_restoring == org.id ? 'Restoring…' : 'Restore'),
                ),
              ]),
            ),
        ],
      ),
    );
  }
}
