import 'package:flutter/material.dart';
import '../../theme/app_theme.dart';
import '../../theme/tokens.dart';

/// Semantic tone for a status chip -- callers pick meaning, not a hex pair.
/// Consolidates what today are 4 separately-implemented status/badge
/// widgets (StatusDropdown and StatusBadge in common.dart,
/// _DashboardStatusBadge in dashboard_screen.dart, _StatusChip in
/// employees_screen.dart), each computing its own colors independently --
/// some of which have no dark-mode branch at all. New mobile screens should
/// use this; migrating the four existing call sites is separate follow-up
/// work, not required for them to keep working as they do today.
enum AppTone { success, warning, danger, info, neutral }

class AppStatusChip extends StatelessWidget {
  final String label;
  final AppTone tone;

  const AppStatusChip({super.key, required this.label, required this.tone});

  (Color bg, Color fg) _colors(BuildContext context) {
    switch (tone) {
      case AppTone.success:
        return (AppTheme.successSoft, AppTheme.success);
      case AppTone.warning:
        return (AppTheme.warningSoft, AppTheme.warning);
      case AppTone.danger:
        return (AppTheme.dangerSoft, AppTheme.danger);
      case AppTone.info:
        final scheme = Theme.of(context).colorScheme;
        return (scheme.primaryContainer, scheme.primary);
      case AppTone.neutral:
        return (AppTheme.subtle, AppTheme.muted);
    }
  }

  @override
  Widget build(BuildContext context) {
    final (bg, fg) = _colors(context);
    return Container(
      padding: const EdgeInsets.symmetric(horizontal: AppSpace.sm + 2, vertical: 4),
      decoration: BoxDecoration(color: bg, borderRadius: BorderRadius.circular(AppRadius.pill)),
      child: Text(
        label.toUpperCase(),
        style: Theme.of(context).textTheme.labelLarge?.copyWith(color: fg) ??
            TextStyle(fontSize: 11, fontWeight: FontWeight.w700, color: fg),
      ),
    );
  }
}
