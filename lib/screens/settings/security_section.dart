import 'package:flutter/foundation.dart';
import 'package:flutter/material.dart';
import 'package:intl/intl.dart';
import '../../main.dart' show testCrash;
import '../../models/models.dart';
import '../../services/database.dart';
import '../../theme/app_theme.dart';
import '../../widgets/common.dart';

/// Real Audit Log viewer reading directly from the shared `events` table --
/// the same log Notifications and future AI features will draw from too.
class SecuritySection extends StatefulWidget {
  const SecuritySection({super.key});
  @override
  State<SecuritySection> createState() => _SecuritySectionState();
}

class _SecuritySectionState extends State<SecuritySection> {
  static const _eventTypes = [
    'auth.login_success',
    'auth.login_failed',
    'org.settings_changed',
    'org.member_added',
    'org.role_changed',
    'org.member_removed',
    'payment.recorded',
  ];

  Future<List<AuditEvent>>? _future;
  String? _eventType;
  DateTime _since = DateTime.now().subtract(const Duration(days: 30));
  DateTime _until = DateTime.now();
  String _actorSearch = '';

  @override
  void initState() {
    super.initState();
    _reload();
  }

  void _reload() => setState(() {
        _future = Database.listEvents(
          eventType: _eventType,
          since: _since,
          until: DateTime(_until.year, _until.month, _until.day, 23, 59, 59),
        );
      });

  String _formatType(String type) {
    final label = type.split('.').last.replaceAll('_', ' ');
    return label.isEmpty ? type : label[0].toUpperCase() + label.substring(1);
  }

  @override
  Widget build(BuildContext context) {
    return ModulePage(
      title: 'Security',
      subtitle: 'Audit log of business and security-sensitive activity across your organization.',
      body: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          if (kDebugMode)
            Container(
              margin: const EdgeInsets.only(bottom: 16),
              padding: const EdgeInsets.all(16),
              decoration: BoxDecoration(
                color: AppTheme.warningSoft,
                borderRadius: BorderRadius.circular(12),
                border: Border.all(color: AppTheme.warning.withValues(alpha: 0.3)),
              ),
              child: Row(
                children: [
                  Icon(Icons.bug_report_outlined, color: AppTheme.warning),
                  const SizedBox(width: 12),
                  Expanded(
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        Text(
                          'Crashlytics Debug Verification',
                          style: TextStyle(
                            fontWeight: FontWeight.w600,
                            color: AppTheme.text,
                            fontSize: 13.5,
                          ),
                        ),
                        const SizedBox(height: 2),
                        Text(
                          'Simulate an intentional app crash to verify Firebase Crashlytics collection.',
                          style: TextStyle(color: AppTheme.muted, fontSize: 12),
                        ),
                      ],
                    ),
                  ),
                  const SizedBox(width: 12),
                  FilledButton.tonal(
                    style: FilledButton.styleFrom(
                      foregroundColor: AppTheme.danger,
                    ),
                    onPressed: () {
                      showDialog(
                        context: context,
                        builder: (ctx) => AlertDialog(
                          title: const Text('Simulate Crash?'),
                          content: const Text(
                            'This will trigger an intentional crash via FirebaseCrashlytics.instance.crash() '
                            'to verify error reporting in the Firebase console.',
                          ),
                          actions: [
                            TextButton(
                              onPressed: () => Navigator.pop(ctx),
                              child: const Text('Cancel'),
                            ),
                            FilledButton(
                              style: FilledButton.styleFrom(
                                backgroundColor: AppTheme.danger,
                              ),
                              onPressed: () {
                                Navigator.pop(ctx);
                                testCrash();
                              },
                              child: const Text('Crash Now'),
                            ),
                          ],
                        ),
                      );
                    },
                    child: const Text('Test Crash'),
                  ),
                ],
              ),
            ),
          SectionCard(
            title: 'Filters',
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                Row(children: [
                  Expanded(
                    child: Labeled(
                      label: 'Event type',
                      child: DropdownButtonFormField<String?>(
                        initialValue: _eventType,
                        hint: const Text('All events'),
                        items: [
                          const DropdownMenuItem(value: null, child: Text('All events')),
                          for (final t in _eventTypes) DropdownMenuItem(value: t, child: Text(_formatType(t))),
                        ],
                        onChanged: (v) {
                          _eventType = v;
                          _reload();
                        },
                      ),
                    ),
                  ),
                  const SizedBox(width: 12),
                  Expanded(
                    child: DateField(
                      label: 'From',
                      value: _since,
                      onChanged: (d) {
                        _since = d;
                        _reload();
                      },
                    ),
                  ),
                  const SizedBox(width: 12),
                  Expanded(
                    child: DateField(
                      label: 'To',
                      value: _until,
                      onChanged: (d) {
                        _until = d;
                        _reload();
                      },
                    ),
                  ),
                ]),
                const SizedBox(height: 12),
                TextField(
                  decoration: const InputDecoration(
                    hintText: 'Filter by user…',
                    prefixIcon: Icon(Icons.search, size: 18),
                  ),
                  onChanged: (v) => setState(() => _actorSearch = v.toLowerCase()),
                ),
              ],
            ),
          ),
          const SizedBox(height: 20),
          FutureBuilder<List<AuditEvent>>(
            future: _future,
            builder: (_, snap) {
              if (snap.connectionState != ConnectionState.done) {
                return const Padding(
                  padding: EdgeInsets.all(80),
                  child: Center(child: CircularProgressIndicator()),
                );
              }
              if (snap.hasError) {
                return Center(child: Text('Error: ${snap.error}', style: TextStyle(color: AppTheme.danger)));
              }
              final all = snap.data ?? [];
              final events = _actorSearch.isEmpty
                  ? all
                  : all.where((e) => (e.actorName ?? '').toLowerCase().contains(_actorSearch)).toList();
              if (events.isEmpty) {
                return Padding(
                  padding: const EdgeInsets.all(60),
                  child: Center(
                    child: Column(
                      mainAxisSize: MainAxisSize.min,
                      children: [
                        Icon(Icons.shield_outlined, size: 48, color: AppTheme.muted),
                        const SizedBox(height: 12),
                        Text('No matching events', style: TextStyle(fontSize: 16, color: AppTheme.muted)),
                      ],
                    ),
                  ),
                );
              }
              return Container(
                decoration: BoxDecoration(
                  color: AppTheme.surface,
                  borderRadius: BorderRadius.circular(12),
                  border: Border.all(color: AppTheme.border),
                ),
                child: ListView.separated(
                  shrinkWrap: true,
                  physics: const NeverScrollableScrollPhysics(),
                  itemCount: events.length,
                  separatorBuilder: (_, __) => Divider(height: 1, color: AppTheme.border),
                  itemBuilder: (context, i) => _EventRow(event: events[i], formatType: _formatType),
                ),
              );
            },
          ),
        ],
      ),
    );
  }
}

class _EventRow extends StatelessWidget {
  final AuditEvent event;
  final String Function(String) formatType;
  const _EventRow({required this.event, required this.formatType});

  @override
  Widget build(BuildContext context) {
    final color = event.isSecurityEvent ? AppTheme.warning : AppTheme.muted;
    final details = [
      event.actorName ?? 'System',
      if (event.entityType != null && event.entityId != null) '${event.entityType} #${event.entityId}',
      if (event.ipAddress != null && event.ipAddress!.isNotEmpty) event.ipAddress!,
    ].join('  •  ');
    return ListTile(
      contentPadding: const EdgeInsets.symmetric(horizontal: 20, vertical: 8),
      leading: CircleAvatar(
        radius: 16,
        backgroundColor: event.isSecurityEvent ? AppTheme.warningSoft : AppTheme.subtle,
        child: Icon(event.isSecurityEvent ? Icons.shield_outlined : Icons.receipt_long_outlined, size: 16, color: color),
      ),
      title: Text(formatType(event.eventType),
          style: TextStyle(fontWeight: FontWeight.w600, fontSize: 14, color: AppTheme.text)),
      subtitle: Text(details, style: TextStyle(color: AppTheme.muted, fontSize: 12.5)),
      trailing: Text(
        DateFormat('yyyy-MM-dd HH:mm').format(event.createdAt.toLocal()),
        style: TextStyle(color: AppTheme.muted, fontSize: 12),
      ),
    );
  }
}
