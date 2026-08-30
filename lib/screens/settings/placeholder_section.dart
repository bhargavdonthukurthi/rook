import 'package:flutter/material.dart';
import '../../theme/app_theme.dart';
import '../../widgets/common.dart';

/// Shared "coming soon" body for reserved settings sections -- keeps the
/// sidebar's shape final even before a section's real content is built.
class PlaceholderSection extends StatelessWidget {
  final String title;
  final String description;
  const PlaceholderSection({super.key, required this.title, required this.description});

  @override
  Widget build(BuildContext context) {
    return ModulePage(
      title: title,
      body: SectionCard(
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Row(children: [
              Icon(Icons.hourglass_top_outlined, size: 18, color: AppTheme.muted),
              const SizedBox(width: 10),
              Text('Coming soon',
                  style: TextStyle(fontWeight: FontWeight.w700, fontSize: 14, color: AppTheme.muted)),
            ]),
            const SizedBox(height: 12),
            Text(description, style: TextStyle(color: AppTheme.muted, fontSize: 13.5, height: 1.5)),
          ],
        ),
      ),
    );
  }
}
