import 'package:flutter/material.dart';
import '../main.dart' show auth;
import '../services/session.dart';
import '../theme/app_theme.dart';
import '../theme/tokens.dart';
import '../widgets/deleted_orgs_panel.dart';

class OrgPickerScreen extends StatelessWidget {
  const OrgPickerScreen({super.key});

  @override
  Widget build(BuildContext context) {
    final orgs = Session.orgs;
    return Scaffold(
      body: Center(
        child: ConstrainedBox(
          constraints: const BoxConstraints(maxWidth: 480),
          child: Container(
            margin: const EdgeInsets.all(24),
            padding: const EdgeInsets.all(AppSpace.xxl),
            decoration: BoxDecoration(
              color: AppTheme.surface,
              borderRadius: BorderRadius.circular(AppRadius.card),
              border: Border.all(color: AppTheme.border),
              boxShadow: AppShadows.card(themeNotifier.isDark),
            ),
            child: Column(
              mainAxisSize: MainAxisSize.min,
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                Text('Choose an organization',
                    style: Theme.of(context).textTheme.headlineSmall),
                const SizedBox(height: 4),
                Text('You belong to ${orgs.length} workspaces.',
                    style: Theme.of(context).textTheme.bodySmall),
                const SizedBox(height: 20),
                for (final o in orgs)
                  Padding(
                    padding: const EdgeInsets.only(bottom: 8),
                    child: InkWell(
                      onTap: () => auth.selectOrg(o.id),
                      borderRadius: BorderRadius.circular(12),
                      child: Container(
                        padding: const EdgeInsets.all(14),
                        decoration: BoxDecoration(
                          border: Border.all(color: AppTheme.border),
                          borderRadius: BorderRadius.circular(12),
                        ),
                        child: Row(children: [
                          Container(
                            width: 38, height: 38,
                            decoration: BoxDecoration(
                              color: AppTheme.accent.withOpacity(0.08),
                              borderRadius: BorderRadius.circular(10),
                            ),
                            child: Icon(Icons.corporate_fare_rounded,
                                size: 19, color: AppTheme.accent),
                          ),
                          const SizedBox(width: 12),
                          Expanded(
                            child: Column(
                              crossAxisAlignment: CrossAxisAlignment.start,
                              children: [
                                Text(o.name,
                                    style: const TextStyle(
                                        fontSize: 14,
                                        fontWeight: FontWeight.w600)),
                                Text(o.role,
                                    style: Theme.of(context)
                                        .textTheme
                                        .bodySmall),
                              ],
                            ),
                          ),
                          Icon(Icons.chevron_right_rounded,
                              color: AppTheme.muted, size: 20),
                        ]),
                      ),
                    ),
                  ),
                const DeletedOrgsPanel(),
                const SizedBox(height: 8),
                TextButton(
                  onPressed: () => auth.signOut(),
                  child: const Text('Sign out'),
                ),
              ],
            ),
          ),
        ),
      ),
    );
  }
}
