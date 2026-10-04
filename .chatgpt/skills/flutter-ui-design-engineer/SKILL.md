---
name: flutter-ui-design-engineer
description: Trigger when implementing pixel-perfect Flutter UI designs, custom themes (ThemeData), Material 3 / Cupertino styling, responsive layouts (LayoutBuilder, MediaQuery), animations, and micro-interactions.
---

# Flutter UI Design Engineer Skill

## 1. Design Token Implementation in Flutter

Always encapsulate design tokens inside `ThemeData` and custom `ThemeExtension` rather than hardcoding colors and dimensions inside widgets:

```dart
// Custom Color Scheme Extension
@immutable
class AppSemanticColors extends ThemeExtension<AppSemanticColors> {
  final Color cardBackground;
  final Color subtleBorder;
  final Color textMuted;

  const AppSemanticColors({
    required this.cardBackground,
    required this.subtleBorder,
    required this.textMuted,
  });

  @override
  AppSemanticColors copyWith({Color? cardBackground, Color? subtleBorder, Color? textMuted}) {
    return AppSemanticColors(
      cardBackground: cardBackground ?? this.cardBackground,
      subtleBorder: subtleBorder ?? this.subtleBorder,
      textMuted: textMuted ?? this.textMuted,
    );
  }

  @override
  AppSemanticColors lerp(ThemeExtension<AppSemanticColors>? other, double t) {
    if (other is! AppSemanticColors) return this;
    return AppSemanticColors(
      cardBackground: Color.lerp(cardBackground, other.cardBackground, t)!,
      subtleBorder: Color.lerp(subtleBorder, other.subtleBorder, t)!,
      textMuted: Color.lerp(textMuted, other.textMuted, t)!,
    );
  }
}
```

Register the extension on `ThemeData.extensions`, and read it via `Theme.of(context).extension<AppSemanticColors>()` — never reach for a raw `Color(0xFF...)` literal inside a widget's `build()` method.


## 2. Responsive Layouts & Breakpoints
Always design fluidly, switching widget structures based on screen constraints:
```dart
class ResponsiveLayout extends StatelessWidget {
  @override
  Widget build(BuildContext context) {
    return LayoutBuilder(
      builder: (context, constraints) {
        if (constraints.maxWidth > 800) {
          // Desktop / Tablet layout
          return Row(children: [ SidebarWidget(), Expanded(child: MainContentWidget()) ]);
        } else {
          // Mobile layout
          return Column(children: [ MainContentWidget() ]);
        }
      },
    );
  }
}
```

## 3. Micro-Interactions & Animations
Use implicit animation widgets or `flutter_animate` for smooth transitions that don't block the UI thread:
```dart
AnimatedContainer(
  duration: const Duration(milliseconds: 250),
  curve: Curves.easeOutCubic,
  width: isExpanded ? 200 : 50,
  child: Icon(Icons.arrow_forward),
);
```

## 4. Material 3 Typography & Styling
Use standard Material 3 semantics instead of hardcoded font styling:
```dart
Text(
  'Dashboard',
  style: Theme.of(context).textTheme.headlineMedium?.copyWith(
    fontWeight: FontWeight.bold,
  ),
);
```
