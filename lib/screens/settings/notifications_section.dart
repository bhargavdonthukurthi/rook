import 'package:flutter/material.dart';
import 'package:flutter/services.dart' show Clipboard, ClipboardData;
import 'package:intl/intl.dart';
import 'package:url_launcher/url_launcher.dart';

import '../../models/models.dart';
import '../../services/database.dart';
import '../../services/session.dart';
import '../../theme/app_theme.dart';
import '../../widgets/common.dart';

/// Messages the automation worker prepared (overdue payment reminders, retention and budget alerts) for a person to
/// approve. The server never sends anything: approving records the decision, and "Open in email" / "Copy" hand the
/// text to the person to send themselves.
class NotificationsSection extends StatefulWidget {
  const NotificationsSection({super.key});
  @override
  State<NotificationsSection> createState() => _NotificationsSectionState();
}

class _NotificationsSectionState extends State<NotificationsSection> {
  static const _tabs = [('pending', 'To review'), ('approved', 'Approved'), ('dismissed', 'Dismissed')];

  String _status = 'pending';
  Future<List<NotificationDraft>>? _future;
  final Set<int> _busy = {};

  @override
  void initState() {
    super.initState();
    _reload();
  }

  void _reload() => setState(() {
        _future = Database.listNotificationDrafts(status: _status);
      });

  Future<void> _decide(NotificationDraft draft, {required bool approve}) async {
    setState(() => _busy.add(draft.id));
    try {
      await Database.decideNotificationDraft(draft.id, approve: approve);
      if (mounted) showSnack(context, approve ? 'Approved' : 'Dismissed');
    } catch (e) {
      if (mounted) showSnack(context, 'Error: $e');
    } finally {
      _busy.remove(draft.id);
      if (mounted) _reload();
    }
  }

  Future<void> _openEmail(NotificationDraft draft) async {
    final uri = Uri(
      scheme: 'mailto',
      path: draft.recipient,
      query: 'subject=${Uri.encodeComponent(draft.title)}&body=${Uri.encodeComponent(draft.body)}',
    );
    try {
      if (!await launchUrl(uri) && mounted) showSnack(context, 'No email app is available on this device');
    } catch (_) {
      if (mounted) showSnack(context, 'No email app is available on this device');
    }
  }

  Future<void> _copy(NotificationDraft draft) async {
    await Clipboard.setData(ClipboardData(text: '${draft.title}\n\n${draft.body}'));
    if (mounted) showSnack(context, 'Copied to clipboard');
  }

  @override
  Widget build(BuildContext context) {
    return ModulePage(
      title: 'Notifications',
      subtitle: 'Reminders and alerts Rook prepared for you. Nothing is sent automatically.',
      actions: [
        IconButton(tooltip: 'Refresh', onPressed: _reload, icon: const Icon(Icons.refresh)),
      ],
      body: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Wrap(
            spacing: 8,
            children: [
              for (final (value, label) in _tabs)
                ChoiceChip(
                  label: Text(label),
                  selected: _status == value,
                  onSelected: (_) {
                    _status = value;
                    _reload();
                  },
                ),
            ],
          ),
          const SizedBox(height: 16),
          FutureBuilder<List<NotificationDraft>>(
            future: _future,
            builder: (_, snap) {
              if (snap.connectionState != ConnectionState.done) {
                return const Padding(padding: EdgeInsets.all(60), child: Center(child: CircularProgressIndicator()));
              }
              if (snap.hasError) {
                return Center(child: Text('Error: ${snap.error}', style: TextStyle(color: AppTheme.danger)));
              }
              final drafts = snap.data ?? const [];
              if (drafts.isEmpty) {
                return Padding(
                  padding: const EdgeInsets.all(60),
                  child: Center(
                    child: Column(mainAxisSize: MainAxisSize.min, children: [
                      Icon(Icons.notifications_none_outlined, size: 48, color: AppTheme.muted),
                      const SizedBox(height: 12),
                      Text(_status == 'pending' ? 'Nothing to review' : 'Nothing here yet',
                          style: TextStyle(fontSize: 16, color: AppTheme.muted)),
                    ]),
                  ),
                );
              }
              return Column(
                children: [
                  for (final draft in drafts)
                    NotificationDraftCard(
                      draft: draft,
                      busy: _busy.contains(draft.id),
                      onApprove: Session.canManage ? () => _decide(draft, approve: true) : null,
                      onDismiss: Session.canManage ? () => _decide(draft, approve: false) : null,
                      onEmail: draft.status == 'approved' && draft.recipient.isNotEmpty ? () => _openEmail(draft) : null,
                      onCopy: () => _copy(draft),
                    ),
                ],
              );
            },
          ),
        ],
      ),
    );
  }
}

@visibleForTesting
class NotificationDraftCard extends StatelessWidget {
  final NotificationDraft draft;
  final bool busy;
  final VoidCallback? onApprove, onDismiss, onEmail;
  final VoidCallback onCopy;

  const NotificationDraftCard({
    required this.draft,
    required this.busy,
    required this.onApprove,
    required this.onDismiss,
    required this.onEmail,
    required this.onCopy,
  });

  @override
  Widget build(BuildContext context) {
    final df = DateFormat.yMMMd().add_jm();
    final created = draft.createdAt;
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
            Container(
              padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 2),
              decoration: BoxDecoration(color: AppTheme.warningSoft, borderRadius: BorderRadius.circular(6)),
              child: Text(draft.kindLabel.toUpperCase(),
                  style: TextStyle(fontSize: 10.5, fontWeight: FontWeight.bold, color: AppTheme.warning)),
            ),
            const Spacer(),
            if (created != null) Text(df.format(created), style: TextStyle(fontSize: 12, color: AppTheme.muted)),
          ]),
          const SizedBox(height: 8),
          Text(draft.title, style: TextStyle(fontWeight: FontWeight.w700, fontSize: 14.5, color: AppTheme.text)),
          if (draft.recipient.isNotEmpty) ...[
            const SizedBox(height: 4),
            Text('To: ${draft.recipient}', style: TextStyle(fontSize: 12.5, color: AppTheme.muted)),
          ],
          const SizedBox(height: 10),
          Text(draft.body, style: TextStyle(fontSize: 13, height: 1.4, color: AppTheme.text)),
          const SizedBox(height: 12),
          Wrap(spacing: 8, runSpacing: 8, children: [
            if (draft.isPending && onApprove != null)
              ElevatedButton.icon(
                onPressed: busy ? null : onApprove,
                icon: const Icon(Icons.check, size: 18),
                label: const Text('Approve'),
              ),
            if (draft.isPending && onDismiss != null)
              OutlinedButton(onPressed: busy ? null : onDismiss, child: const Text('Dismiss')),
            if (onEmail != null)
              OutlinedButton.icon(
                onPressed: onEmail,
                icon: const Icon(Icons.email_outlined, size: 18),
                label: const Text('Open in email'),
              ),
            TextButton.icon(onPressed: onCopy, icon: const Icon(Icons.copy, size: 16), label: const Text('Copy text')),
            if (draft.isPending && onApprove == null)
              Text('An owner or admin decides on these.', style: TextStyle(fontSize: 12, color: AppTheme.muted)),
          ]),
        ],
      ),
    );
  }
}
