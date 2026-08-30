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

<!--
TODO (content not yet supplied): the skill description also promises coverage of
Material 3 / Cupertino styling, responsive layouts (LayoutBuilder, MediaQuery),
and animations/micro-interactions. Only the design-token section above was
provided so far — add worked examples for those areas before relying on this
skill to cover them.
-->
