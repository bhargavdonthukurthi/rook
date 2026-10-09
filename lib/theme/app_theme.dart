import 'package:flutter/material.dart';
import 'org_theme_controller.dart';
import 'tokens.dart';

class ThemeNotifier extends ChangeNotifier {
  bool _isDark = false;
  bool get isDark => _isDark;

  void toggle() {
    _isDark = !_isDark;
    notifyListeners();
  }
}

final themeNotifier = ThemeNotifier();

/// Semantic tone used by badges, metrics and inline status text.
/// Keep this list short: one accent for actions, these four for meaning.
enum AppTone { neutral, info, success, warning, danger }

class AppTheme {
  static Color get primary => const Color(0xFF0F172A);
  static Color get green => const Color(0xFF10B981);
  static Color get blue => const Color(0xFF3B82F6); // Brighter blue
  static Color get darkColor => const Color(0xFF0F172A);

  // ── Neutral surfaces ────────────────────────────────────────────────
  static Color get bg => themeNotifier.isDark ? const Color(0xFF09090B) : const Color(0xFFF1F5F9); // Softer, modern background
  static Color get surface => themeNotifier.isDark ? const Color(0xFF18181B) : Colors.white;
  static Color get border => themeNotifier.isDark ? const Color(0xFF27272A) : const Color(0xFFE2E8F0); // Subtle borders
  static Color get borderStrong => themeNotifier.isDark ? const Color(0xFF3F3F46) : const Color(0xFFCBD5E1);
  static Color get text => themeNotifier.isDark ? const Color(0xFFFAFAFA) : const Color(0xFF0F172A);
  static Color get muted => themeNotifier.isDark ? const Color(0xFFA1A1AA) : const Color(0xFF64748B);

  /// Placeholder dashes, disabled glyphs. Not for body copy (fails AA).
  static Color get faint => themeNotifier.isDark ? const Color(0xFF52525B) : const Color(0xFF94A3B8);

  /// Hover wash for rows and nav items.
  static Color get hover => themeNotifier.isDark ? const Color(0xFF27272A) : const Color(0xFFF8FAFC);

  // Derived from the org's brand color (orgThemeController) via
  // ColorScheme.fromSeed, not a fixed hex -- this is what makes brand color
  // show up across every accent/border/button call site (~300 of them) the
  // moment an org's branding loads, with no per-screen edits. Defaults to
  // the app's own historical navy (#12467F) when no distinct brand color is
  // set, so an org that never customized branding looks exactly as before.
  static Color get accent => orgThemeController.colorScheme(_brightness).primary;
  static Color get accentSoft => orgThemeController.colorScheme(_brightness).primaryContainer;
  static Brightness get _brightness => themeNotifier.isDark ? Brightness.dark : Brightness.light;
  static Color get subtle => themeNotifier.isDark ? const Color(0xFF27272A) : const Color(0xFFF8FAFC);

  // ── Semantic status colours ─────────────────────────────────────────
  static Color get success => themeNotifier.isDark ? const Color(0xFF34D399) : const Color(0xFF10B981);
  static Color get successSoft => themeNotifier.isDark ? const Color(0xFF064E3B).withValues(alpha: 0.4) : const Color(0xFFD1FAE5);
  static Color get warning => themeNotifier.isDark ? const Color(0xFFFBBF24) : const Color(0xFFF59E0B);
  static Color get warningSoft => themeNotifier.isDark ? const Color(0xFF78350F).withValues(alpha: 0.4) : const Color(0xFFFEF3C7);
  static Color get danger => themeNotifier.isDark ? const Color(0xFFF87171) : const Color(0xFFEF4444);
  static Color get dangerSoft => themeNotifier.isDark ? const Color(0xFF7F1D1D).withValues(alpha: 0.4) : const Color(0xFFFEE2E2);
  static Color get info => themeNotifier.isDark ? const Color(0xFF60A5FA) : const Color(0xFF3B82F6);
  static Color get infoSoft => themeNotifier.isDark ? const Color(0xFF1E3A8A).withValues(alpha: 0.4) : const Color(0xFFDBEAFE);

  static Color toneColor(AppTone tone) => switch (tone) {
        AppTone.neutral => muted,
        AppTone.info => info,
        AppTone.success => success,
        AppTone.warning => warning,
        AppTone.danger => danger,
      };

  static Color toneSoft(AppTone tone) => switch (tone) {
        AppTone.neutral => subtle,
        AppTone.info => infoSoft,
        AppTone.success => successSoft,
        AppTone.warning => warningSoft,
        AppTone.danger => dangerSoft,
      };

  // ── Navigation chrome ───────────────────────────────────────────────
  // The sidebar now follows the light/dark theme as a neutral surface so the
  // org accent is the only saturated colour in the chrome. Names kept for
  // compatibility with existing call sites.
  static Color get railBg => surface;
  static Color get railLine => border;
  static Color get railInk => text;
  static Color get railInkSoft => muted;

  static ThemeData get light => _build(Brightness.light);
  static ThemeData get dark => _build(Brightness.dark);

  static ThemeData _build(Brightness brightness) {
    final isDark = brightness == Brightness.dark;
    final ink = isDark ? const Color(0xFFFAFAFA) : const Color(0xFF0F172A);
    final mutedInk = isDark ? const Color(0xFFA1A1AA) : const Color(0xFF64748B);
    final line = isDark ? const Color(0xFF27272A) : const Color(0xFFE2E8F0);
    final lineStrong = isDark ? const Color(0xFF3F3F46) : const Color(0xFFCBD5E1);
    final surfaceColor = isDark ? const Color(0xFF18181B) : Colors.white;
    final page = isDark ? const Color(0xFF09090B) : const Color(0xFFF1F5F9);
    final hint = isDark ? const Color(0xFF71717A) : const Color(0xFF94A3B8);
    final errorColor = isDark ? const Color(0xFFF87171) : const Color(0xFFEF4444);

    final seeded = orgThemeController.colorScheme(brightness);
    final scheme = seeded.copyWith(
      surface: surfaceColor,
      onSurface: ink,
      primary: seeded.primary,
      outline: line,
      outlineVariant: isDark ? const Color(0xFF27272A) : const Color(0xFFF8FAFC),
      error: errorColor,
    );

    const controlShape = RoundedRectangleBorder(
      borderRadius: BorderRadius.all(Radius.circular(AppRadius.control)),
    );
    const buttonText = TextStyle(fontWeight: FontWeight.w600, fontSize: 14, letterSpacing: 0);
    const buttonPadding = EdgeInsets.symmetric(horizontal: 16); // wider buttons
    const buttonMin = Size(0, AppControl.md);

    return ThemeData(
      useMaterial3: true,
      brightness: brightness,
      fontFamily: 'Inter',
      fontFamilyFallback: const [
        'Inter',
        '-apple-system',
        'BlinkMacSystemFont',
        'Segoe UI',
        'Roboto',
        'Helvetica Neue',
        'Arial',
        'sans-serif',
      ],
      colorScheme: scheme,
      scaffoldBackgroundColor: page,
      visualDensity: VisualDensity.standard,
      focusColor: scheme.primary.withValues(alpha: 0.16),
      hoverColor: isDark ? const Color(0xFF27272A) : const Color(0xFFF8FAFC),
      textTheme: _textTheme(ink, mutedInk),
      iconTheme: IconThemeData(size: AppIconSize.lg, color: mutedInk),
      inputDecorationTheme: InputDecorationTheme(
        filled: true,
        fillColor: isDark ? const Color(0xFF27272A) : const Color(0xFFF8FAFC), // subtle fill for inputs
        isDense: true,
        contentPadding: const EdgeInsets.symmetric(horizontal: 16, vertical: 12),
        border: OutlineInputBorder(
          borderRadius: BorderRadius.circular(AppRadius.control),
          borderSide: BorderSide.none, // remove strict borders for fluid look
        ),
        enabledBorder: OutlineInputBorder(
          borderRadius: BorderRadius.circular(AppRadius.control),
          borderSide: BorderSide.none,
        ),
        focusedBorder: OutlineInputBorder(
          borderRadius: BorderRadius.circular(AppRadius.control),
          borderSide: BorderSide(color: scheme.primary, width: 2), // stronger focus ring
        ),
        errorBorder: OutlineInputBorder(
          borderRadius: BorderRadius.circular(AppRadius.control),
          borderSide: BorderSide(color: errorColor, width: 1.5),
        ),
        focusedErrorBorder: OutlineInputBorder(
          borderRadius: BorderRadius.circular(AppRadius.control),
          borderSide: BorderSide(color: errorColor, width: 2),
        ),
        hintStyle: TextStyle(color: hint, fontSize: 14, fontWeight: FontWeight.w400),
        labelStyle: TextStyle(color: mutedInk, fontSize: 14, fontWeight: FontWeight.w500),
        floatingLabelStyle: TextStyle(color: scheme.primary, fontSize: 12, fontWeight: FontWeight.w600),
        prefixIconColor: hint,
        suffixIconColor: hint,
      ),
      cardTheme: CardThemeData(
        color: surfaceColor,
        elevation: 0,
        margin: EdgeInsets.zero,
        shape: RoundedRectangleBorder(
          borderRadius: BorderRadius.circular(AppRadius.panel),
          // REMOVED side: BorderSide(color: line, width: 1), for fluid card look, relying on subtle shadows
        ),
      ),
      elevatedButtonTheme: ElevatedButtonThemeData(
        style: ElevatedButton.styleFrom(
          backgroundColor: scheme.primary,
          foregroundColor: scheme.onPrimary,
          elevation: 4, // More elevation for primary actions
          shadowColor: scheme.primary.withValues(alpha: 0.4),
          minimumSize: buttonMin,
          padding: buttonPadding,
          shape: controlShape,
          textStyle: buttonText,
        ),
      ),
      filledButtonTheme: FilledButtonThemeData(
        style: FilledButton.styleFrom(
          backgroundColor: scheme.primary,
          foregroundColor: scheme.onPrimary,
          minimumSize: buttonMin,
          padding: buttonPadding,
          shape: controlShape,
          textStyle: buttonText,
        ),
      ),
      outlinedButtonTheme: OutlinedButtonThemeData(
        style: OutlinedButton.styleFrom(
          foregroundColor: ink,
          backgroundColor: surfaceColor,
          minimumSize: buttonMin,
          padding: buttonPadding,
          side: BorderSide(color: lineStrong, width: 1),
          shape: controlShape,
          textStyle: buttonText,
        ),
      ),
      textButtonTheme: TextButtonThemeData(
        style: TextButton.styleFrom(
          foregroundColor: scheme.primary,
          minimumSize: const Size(0, AppControl.sm),
          padding: const EdgeInsets.symmetric(horizontal: 12),
          shape: controlShape,
          textStyle: buttonText,
        ),
      ),
      iconButtonTheme: IconButtonThemeData(
        style: IconButton.styleFrom(
          foregroundColor: mutedInk,
          iconSize: AppIconSize.lg,
          minimumSize: const Size(AppControl.md, AppControl.md),
          shape: controlShape,
        ),
      ),
      segmentedButtonTheme: SegmentedButtonThemeData(
        style: SegmentedButton.styleFrom(
          backgroundColor: Colors.transparent,
          foregroundColor: mutedInk,
          selectedBackgroundColor: scheme.primary.withValues(alpha: isDark ? 0.2 : 0.1),
          selectedForegroundColor: scheme.primary,
          side: BorderSide(color: line),
          shape: controlShape,
          textStyle: const TextStyle(fontWeight: FontWeight.w600, fontSize: 13),
        ),
      ),
      chipTheme: ChipThemeData(
        backgroundColor: isDark ? const Color(0xFF27272A) : const Color(0xFFF1F5F9), // subtle fill
        selectedColor: scheme.primary.withValues(alpha: isDark ? 0.2 : 0.1),
        side: BorderSide.none, // fluid chips
        shape: controlShape,
        labelStyle: TextStyle(fontSize: 13, fontWeight: FontWeight.w600, color: ink),
        padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 4), // slightly larger
        showCheckmark: false,
      ),
      dialogTheme: DialogThemeData(
        backgroundColor: surfaceColor,
        elevation: 24, // High elevation for modals
        shadowColor: Colors.black.withValues(alpha: 0.2),
        shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(AppRadius.lg)),
        titleTextStyle: TextStyle(fontSize: 18, fontWeight: FontWeight.w700, color: ink, letterSpacing: -0.3),
      ),
      popupMenuTheme: PopupMenuThemeData(
        color: surfaceColor,
        elevation: 12,
        shadowColor: Colors.black.withValues(alpha: 0.1),
        shape: RoundedRectangleBorder(
          borderRadius: BorderRadius.circular(AppRadius.card), // slightly smaller radius for menus
        ),
        textStyle: TextStyle(fontSize: 14, fontWeight: FontWeight.w500, color: ink),
      ),
      tooltipTheme: TooltipThemeData(
        waitDuration: const Duration(milliseconds: 300),
        decoration: BoxDecoration(
          color: isDark ? const Color(0xFF3F3F46) : const Color(0xFF18181B),
          borderRadius: BorderRadius.circular(AppRadius.badge),
        ),
        textStyle: const TextStyle(color: Colors.white, fontSize: 12, fontWeight: FontWeight.w500),
      ),
      dividerTheme: DividerThemeData(color: line, thickness: 1, space: 1),
      progressIndicatorTheme: ProgressIndicatorThemeData(
        color: scheme.primary,
        linearTrackColor: isDark ? const Color(0xFF27272A) : const Color(0xFFE2E8F0),
      ),
      snackBarTheme: SnackBarThemeData(
        backgroundColor: isDark ? const Color(0xFF27272A) : const Color(0xFF18181B),
        contentTextStyle: const TextStyle(color: Colors.white, fontSize: 14, fontWeight: FontWeight.w500),
        shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(AppRadius.card)),
        behavior: SnackBarBehavior.floating,
      ),
    );
  }

  // Refined 12-level Material 3 type scale using Inter font pairing with tabular
  // numerals enabled on numerical/monetary text styles for professional alignment.
  static TextTheme _textTheme(Color ink, Color mutedInk) => TextTheme(
        headlineLarge: TextStyle(
          fontFamily: 'Inter',
          fontSize: 32, // larger hero sizes
          fontWeight: FontWeight.w800, // bolder
          letterSpacing: -1.0,
          height: 1.2,
          color: ink,
          fontFeatures: const [FontFeature.tabularFigures()],
        ),
        headlineMedium: TextStyle(
          fontFamily: 'Inter',
          fontSize: 28,
          fontWeight: FontWeight.w700,
          letterSpacing: -0.8,
          height: 1.25,
          color: ink,
          fontFeatures: const [FontFeature.tabularFigures()],
        ),
        headlineSmall: TextStyle(
          fontFamily: 'Inter',
          fontSize: 22,
          fontWeight: FontWeight.w700,
          letterSpacing: -0.5,
          height: 1.3,
          color: ink,
        ),
        titleLarge: TextStyle(
          fontFamily: 'Inter',
          fontSize: 18,
          fontWeight: FontWeight.w600,
          letterSpacing: -0.25,
          height: 1.35,
          color: ink,
        ),
        titleMedium: TextStyle(
          fontFamily: 'Inter',
          fontSize: 16,
          fontWeight: FontWeight.w600,
          letterSpacing: -0.15,
          height: 1.4,
          color: ink,
        ),
        titleSmall: TextStyle(
          fontFamily: 'Inter',
          fontSize: 14,
          fontWeight: FontWeight.w600,
          letterSpacing: 0,
          height: 1.4,
          color: mutedInk,
        ),
        bodyLarge: TextStyle(
          fontFamily: 'Inter',
          fontSize: 16,
          fontWeight: FontWeight.w400,
          letterSpacing: -0.1,
          height: 1.5,
          color: ink,
        ),
        bodyMedium: TextStyle(
          fontFamily: 'Inter',
          fontSize: 14,
          fontWeight: FontWeight.w400,
          letterSpacing: 0,
          height: 1.5,
          color: ink,
        ),
        bodySmall: TextStyle(
          fontFamily: 'Inter',
          fontSize: 13,
          fontWeight: FontWeight.w400,
          letterSpacing: 0.1,
          height: 1.4,
          color: mutedInk,
        ),
        labelLarge: TextStyle(
          fontFamily: 'Inter',
          fontSize: 13,
          fontWeight: FontWeight.w600,
          letterSpacing: 0.2,
          color: ink,
        ),
        labelMedium: TextStyle(
          fontFamily: 'Inter',
          fontSize: 12,
          fontWeight: FontWeight.w600,
          letterSpacing: 0.3,
          color: mutedInk,
        ),
        labelSmall: TextStyle(
          fontFamily: 'Inter',
          fontSize: 11,
          fontWeight: FontWeight.w700,
          letterSpacing: 0.5,
          color: mutedInk,
        ),
      );

  static OutlineInputBorder _border(Color c, {double width = 1}) =>
      OutlineInputBorder(
        borderRadius: BorderRadius.circular(AppRadius.control),
        borderSide: BorderSide(color: c, width: width),
      );
}

/// Bold numeral display for dashboard KPI values and monetary metrics.
class AppTextStyles {
  AppTextStyles._();
  static TextStyle metric(Color color) => TextStyle(
        fontFamily: 'Inter',
        fontSize: 32, // Larger metrics
        fontWeight: FontWeight.w800, // bolder
        color: color,
        letterSpacing: -1.0,
        fontFeatures: const [FontFeature.tabularFigures()],
      );

  static TextStyle tabular(Color color, {double fontSize = 14, FontWeight fontWeight = FontWeight.w600}) => TextStyle(
        fontFamily: 'Inter',
        fontSize: fontSize,
        fontWeight: fontWeight,
        color: color,
        letterSpacing: -0.1,
        fontFeatures: const [FontFeature.tabularFigures()],
      );

  static TextStyle h1(Color color) => TextStyle(
        fontFamily: 'Inter',
        fontSize: 24, // slightly larger
        fontWeight: FontWeight.w700,
        color: color,
        letterSpacing: -0.6,
      );

  static TextStyle h2(Color color) => TextStyle(
        fontFamily: 'Inter',
        fontSize: 20,
        fontWeight: FontWeight.w600,
        color: color,
        letterSpacing: -0.4,
      );

  static TextStyle h3(Color color) => TextStyle(
        fontFamily: 'Inter',
        fontSize: 16,
        fontWeight: FontWeight.w600,
        color: color,
        letterSpacing: -0.2,
      );

  static TextStyle overline(Color color) => TextStyle(
        fontFamily: 'Inter',
        fontSize: 12,
        fontWeight: FontWeight.w700,
        letterSpacing: 1.0, // more spacing for overlines
        color: color,
        textBaseline: TextBaseline.alphabetic,
      );

  /// Page title (one per screen).
  static TextStyle pageTitle(Color color) => TextStyle(
        fontFamily: 'Inter',
        fontSize: 24, // slightly larger
        fontWeight: FontWeight.w800,
        color: color,
        letterSpacing: -0.5,
        height: 1.2,
      );

  /// Column headers and metric labels: small, medium weight, sentence case.
  static TextStyle columnLabel(Color color) => TextStyle(
        fontFamily: 'Inter',
        fontSize: 13,
        fontWeight: FontWeight.w600,
        color: color,
        letterSpacing: 0.1,
      );

  /// Summary metric value -- sized for a compact strip, not a hero tile.
  static TextStyle metricValue(Color color) => TextStyle(
        fontFamily: 'Inter',
        fontSize: 22,
        fontWeight: FontWeight.w700,
        color: color,
        letterSpacing: -0.5,
        height: 1.2,
        fontFeatures: const [FontFeature.tabularFigures()],
      );
}
