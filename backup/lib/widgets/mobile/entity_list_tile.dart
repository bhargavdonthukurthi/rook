import 'package:flutter/material.dart';
import '../../theme/app_theme.dart';
import '../../theme/tokens.dart';

/// Shared 72dp list row for entity lists on phone width -- Employees,
/// Clients, Projects, Team, Payments, and Invoice/Quote lists all
/// previously built their own copy of this (three of them were literally
/// duplicated Container blocks, not a shared widget) with drifting visual
/// details. One shape, reused everywhere: leading avatar/icon, title,
/// 1-2 line subtitle, right-aligned trailing content, full-row ripple.
class EntityListTile extends StatelessWidget {
  /// Text shown in the leading circular avatar (e.g. initials). Ignored if
  /// [leadingIcon] is provided instead.
  final String? avatarText;
  final IconData? leadingIcon;
  final String title;
  final String? subtitle;
  final Widget? trailing;
  final VoidCallback? onTap;

  const EntityListTile({
    super.key,
    this.avatarText,
    this.leadingIcon,
    required this.title,
    this.subtitle,
    this.trailing,
    this.onTap,
  }) : assert(avatarText != null || leadingIcon != null, 'Provide avatarText or leadingIcon');

  @override
  Widget build(BuildContext context) {
    final scheme = Theme.of(context).colorScheme;
    return InkWell(
      onTap: onTap,
      child: ConstrainedBox(
        constraints: const BoxConstraints(minHeight: AppMobile.listRowHeight),
        child: Padding(
          padding: const EdgeInsets.symmetric(horizontal: AppSpace.lg, vertical: AppSpace.sm),
          child: Row(
            children: [
              Container(
                width: 44,
                height: 44,
                decoration: BoxDecoration(color: scheme.primaryContainer, shape: BoxShape.circle),
                alignment: Alignment.center,
                child: leadingIcon != null
                    ? Icon(leadingIcon, size: 20, color: scheme.primary)
                    : Text(
                        avatarText!,
                        style: TextStyle(fontWeight: FontWeight.w700, fontSize: 14, color: scheme.primary),
                      ),
              ),
              const SizedBox(width: AppSpace.md),
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  mainAxisSize: MainAxisSize.min,
                  children: [
                    Text(
                      title,
                      style: TextStyle(fontSize: 15, fontWeight: FontWeight.w600, color: AppTheme.text, letterSpacing: -0.15),
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                    ),
                    if (subtitle != null) ...[
                      const SizedBox(height: 2),
                      Text(
                        subtitle!,
                        style: Theme.of(context).textTheme.titleSmall,
                        maxLines: 2,
                        overflow: TextOverflow.ellipsis,
                      ),
                    ],
                  ],
                ),
              ),
              if (trailing != null) ...[
                const SizedBox(width: AppSpace.sm),
                trailing!,
              ],
            ],
          ),
        ),
      ),
    );
  }
}

/// Thin, flat divider matched to this tile -- use between rows instead of a
/// floating card shadow per row (dense-list convention: bordered rows, not
/// rounded-rect cards, per row).
Widget entityListDivider() => Divider(height: 1, thickness: 1, color: AppTheme.border, indent: AppSpace.lg + 44 + AppSpace.md);
