import 'package:flutter/material.dart';
import '../../theme/app_theme.dart';
import '../../theme/tokens.dart';

/// Mobile card surface: borderless, 16dp radius, soft shadow -- formalizes
/// the look dashboard_screen.dart's own HoverCard/_WorkspaceSummaryCard/
/// _GoalTracker already independently converged on, rather than inventing a
/// new style. Deliberately separate from SectionCard (common.dart), which
/// stays exactly as-is since it's reused in non-mobile-specific contexts
/// (CustomTableEditor, TotalsPanel, every Settings section) where its
/// bordered/12px-radius desktop look is still correct.
class AppCard extends StatelessWidget {
  final Widget child;
  final EdgeInsetsGeometry padding;
  final VoidCallback? onTap;

  const AppCard({
    super.key,
    required this.child,
    this.padding = const EdgeInsets.all(AppSpace.lg),
    this.onTap,
  });

  @override
  Widget build(BuildContext context) {
    final decoration = BoxDecoration(
      color: AppTheme.surface,
      borderRadius: BorderRadius.circular(AppRadius.lg),
      boxShadow: [
        BoxShadow(
          color: Colors.black.withValues(alpha: themeNotifier.isDark ? 0.24 : 0.05),
          blurRadius: 10,
          offset: const Offset(0, 3),
        ),
      ],
    );

    if (onTap == null) {
      return Container(decoration: decoration, padding: padding, child: child);
    }

    return Material(
      color: Colors.transparent,
      borderRadius: BorderRadius.circular(AppRadius.lg),
      child: InkWell(
        onTap: onTap,
        borderRadius: BorderRadius.circular(AppRadius.lg),
        child: Container(decoration: decoration, padding: padding, child: child),
      ),
    );
  }
}
