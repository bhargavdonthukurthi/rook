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
  static Color get blue => const Color(0xFF2563EB);
  static Color get darkColor => const Color(0xFF0F172A);

  // ── Neutral surfaces ────────────────────────────────────────────────
  static Color get bg => themeNotifier.isDark ? const Color(0xFF0B0F19) : const Color(0xFFF7F8FA);
  static Color get surface => themeNotifier.isDark ? const Color(0xFF111827) : Colors.white;
  static Color get border => themeNotifier.isDark ? const Color(0xFF1F2937) : const Color(0xFFE4E7EC);
  static Color get borderStrong => themeNotifier.isDark ? const Color(0xFF374151) : const Color(0xFFCFD4DC);
  static Color get text => themeNotifier.isDark ? const Color(0xFFF8FAFC) : const Color(0xFF101828);
  static Color get muted => themeNotifier.isDark ? const Color(0xFF94A3B8) : const Color(0xFF5B6576);

  /// Placeholder dashes, disabled glyphs. Not for body copy (fails AA).
  static Color get faint => themeNotifier.isDark ? const Color(0xFF4B5563) : const Color(0xFFA0A8B5);

  /// Hover wash for rows and nav items.
  static Color get hover => themeNotifier.isDark ? const Color(0xFF1A2233) : const Color(0xFFF2F4F7);

  // Derived from the org's brand color (orgThemeController) via
  // ColorScheme.fromSeed, not a fixed hex -- this is what makes brand color
  // show up across every accent/border/button call site (~300 of them) the
  // moment an org's branding loads, with no per-screen edits. Defaults to
  // the app's own historical navy (#12467F) when no distinct brand color is
  // set, so an org that never customized branding looks exactly as before.
  static Color get accent => orgThemeController.colorScheme(_brightness).primary;
  static Color get accentSoft => orgThemeController.colorScheme(_brightness).primaryContainer;
  static Brightness get _brightness => themeNotifier.isDark ? Brightness.dark : Brightness.light;
  static Color get subtle => themeNotifier.isDark ? const Color(0xFF1E293B) : const Color(0xFFF2F4F7);

  // ── Semantic status colours ─────────────────────────────────────────
  static Color get success => themeNotifier.isDark ? const Color(0xFF34D399) : const Color(0xFF067647);
  static Color get successSoft => themeNotifier.isDark ? const Color(0xFF064E3B).withValues(alpha: 0.3) : const Color(0xFFECFDF3);
  static Color get warning => themeNotifier.isDark ? const Color(0xFFFBBF24) : const Color(0xFFB54708);
  static Color get warningSoft => themeNotifier.isDark ? const Color(0xFF78350F).withValues(alpha: 0.3) : const Color(0xFFFFFAEB);
  static Color get danger => themeNotifier.isDark ? const Color(0xFFF87171) : const Color(0xFFB42318);
  static Color get dangerSoft => themeNotifier.isDark ? const Color(0xFF7F1D1D).withValues(alpha: 0.3) : const Color(0xFFFEF3F2);
  static Color get info => themeNotifier.isDark ? const Color(0xFF60A5FA) : const Color(0xFF175CD3);
  static Color get infoSoft => themeNotifier.isDark ? const Color(0xFF1E3A8A).withValues(alpha: 0.3) : const Color(0xFFEFF8FF);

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
  static Color get railBg => themeNotifier.isDark ? const Color(0xFF0E131F) : const Color(0xFFFBFBFC);
  static Color get railLine => border;
  static Color get railInk => text;
  static Color get railInkSoft => muted;

  static ThemeData get light => _build(Brightness.light);
  static ThemeData get dark => _build(Brightness.dark);

  static ThemeData _build(Brightness brightness) {
    final isDark = brightness == Brightness.dark;
    final ink = isDark ? const Color(0xFFF8FAFC) : const Color(0xFF101828);
    final mutedInk = isDark ? const Color(0xFF94A3B8) : const Color(0xFF5B6576);
    final line = isDark ? const Color(0xFF1F2937) : const Color(0xFFE4E7EC);
    final lineStrong = isDark ? const Color(0xFF374151) : const Color(0xFFCFD4DC);
    final surfaceColor = isDark ? const Color(0xFF111827) : Colors.white;
    final page = isDark ? const Color(0xFF0B0F19) : const Color(0xFFF7F8FA);
    final hint = isDark ? const Color(0xFF64748B) : const Color(0xFF98A2B3);
    final errorColor = isDark ? const Color(0xFFF87171) : const Color(0xFFB42318);

    final seeded = orgThemeController.colorScheme(brightness);
    final scheme = seeded.copyWith(
      surface: surfaceColor,
      onSurface: ink,
      primary: seeded.primary,
      outline: line,
      outlineVariant: isDark ? const Color(0xFF1E293B) : const Color(0xFFF2F4F7),
      error: errorColor,
    );

    const controlShape = RoundedRectangleBorder(
      borderRadius: BorderRadius.all(Radius.circular(AppRadius.control)),
    );
    const buttonText = TextStyle(fontWeight: FontWeight.w600, fontSize: 13, letterSpacing: 0);
    const buttonPadding = EdgeInsets.symmetric(horizontal: 14);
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
      focusColor: scheme.primary.withValues(alpha: 0.14),
      hoverColor: isDark ? const Color(0xFF1A2233) : const Color(0xFFF2F4F7),
      textTheme: _textTheme(ink, mutedInk),
      iconTheme: IconThemeData(size: AppIconSize.lg, color: mutedInk),
      inputDecorationTheme: InputDecorationTheme(
        filled: true,
        fillColor: surfaceColor,
        isDense: true,
        contentPadding: const EdgeInsets.symmetric(horizontal: 12, vertical: 10),
        border: _border(line),
        enabledBorder: _border(lineStrong),
        focusedBorder: _border(scheme.primary, width: 1.5),
        errorBorder: _border(errorColor),
        focusedErrorBorder: _border(errorColor, width: 1.5),
        hintStyle: TextStyle(color: hint, fontSize: 13, fontWeight: FontWeight.w400),
        labelStyle: TextStyle(color: mutedInk, fontSize: 13, fontWeight: FontWeight.w500),
        floatingLabelStyle: TextStyle(color: mutedInk, fontSize: 12, fontWeight: FontWeight.w600),
        prefixIconColor: hint,
        suffixIconColor: hint,
      ),
      cardTheme: CardThemeData(
        color: surfaceColor,
        elevation: 0,
        margin: EdgeInsets.zero,
        shape: RoundedRectangleBorder(
          borderRadius: BorderRadius.circular(AppRadius.panel),
          side: BorderSide(color: line, width: 1),
        ),
      ),
      elevatedButtonTheme: ElevatedButtonThemeData(
        style: ElevatedButton.styleFrom(
          backgroundColor: scheme.primary,
          foregroundColor: scheme.onPrimary,
          elevation: 0,
          shadowColor: Colors.transparent,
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
          padding: const EdgeInsets.symmetric(horizontal: 10),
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
          selectedBackgroundColor: scheme.primary.withValues(alpha: isDark ? 0.12 : 0.08),
          selectedForegroundColor: scheme.primary,
          side: BorderSide(color: line),
          shape: controlShape,
          textStyle: const TextStyle(fontWeight: FontWeight.w600, fontSize: 12.5),
        ),
      ),
      chipTheme: ChipThemeData(
        backgroundColor: surfaceColor,
        selectedColor: scheme.primary.withValues(alpha: isDark ? 0.16 : 0.08),
        side: BorderSide(color: line),
        shape: controlShape,
        labelStyle: TextStyle(fontSize: 12.5, fontWeight: FontWeight.w600, color: ink),
        padding: const EdgeInsets.symmetric(horizontal: 4),
        showCheckmark: false,
      ),
      dialogTheme: DialogThemeData(
        backgroundColor: surfaceColor,
        elevation: 8,
        shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(AppRadius.sm + 4)),
        titleTextStyle: TextStyle(fontSize: 17, fontWeight: FontWeight.w700, color: ink, letterSpacing: -0.3),
      ),
      popupMenuTheme: PopupMenuThemeData(
        color: surfaceColor,
        elevation: 4,
        shape: RoundedRectangleBorder(
          borderRadius: BorderRadius.circular(AppRadius.panel),
          side: BorderSide(color: line),
        ),
        textStyle: TextStyle(fontSize: 13, fontWeight: FontWeight.w500, color: ink),
      ),
      tooltipTheme: TooltipThemeData(
        waitDuration: const Duration(milliseconds: 400),
        decoration: BoxDecoration(
          color: isDark ? const Color(0xFF334155) : const Color(0xFF101828),
          borderRadius: BorderRadius.circular(AppRadius.badge),
        ),
        textStyle: const TextStyle(color: Colors.white, fontSize: 12, fontWeight: FontWeight.w500),
      ),
      dividerTheme: DividerThemeData(color: line, thickness: 1, space: 1),
      progressIndicatorTheme: ProgressIndicatorThemeData(
        color: scheme.primary,
        linearTrackColor: Colors.transparent,
      ),
      snackBarTheme: SnackBarThemeData(
        backgroundColor: isDark ? const Color(0xFF1F2937) : const Color(0xFF101828),
        contentTextStyle: const TextStyle(color: Colors.white, fontSize: 13, fontWeight: FontWeight.w500),
        shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(AppRadius.panel)),
        behavior: SnackBarBehavior.floating,
      ),
    );
  }

  // Refined 12-level Material 3 type scale using Inter font pairing with tabular
  // numerals enabled on numerical/monetary text styles for professional alignment.
  static TextTheme _textTheme(Color ink, Color mutedInk) => TextTheme(
        headlineLarge: TextStyle(
          fontFamily: 'Inter',
          fontSize: 28,
          fontWeight: FontWeight.w700,
          letterSpacing: -0.8,
          height: 1.25,
          color: ink,
          fontFeatures: const [FontFeature.tabularFigures()],
        ),
        headlineMedium: TextStyle(
          fontFamily: 'Inter',
          fontSize: 24,
          fontWeight: FontWeight.w700,
          letterSpacing: -0.6,
          height: 1.3,
          color: ink,
          fontFeatures: const [FontFeature.tabularFigures()],
        ),
        headlineSmall: TextStyle(
          fontFamily: 'Inter',
          fontSize: 20,
          fontWeight: FontWeight.w600,
          letterSpacing: -0.4,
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
          fontSize: 15,
          fontWeight: FontWeight.w600,
          letterSpacing: -0.15,
          height: 1.4,
          color: ink,
        ),
        titleSmall: TextStyle(
          fontFamily: 'Inter',
          fontSize: 13.5,
          fontWeight: FontWeight.w600,
          letterSpacing: 0,
          height: 1.4,
          color: mutedInk,
        ),
        bodyLarge: TextStyle(
          fontFamily: 'Inter',
          fontSize: 14.5,
          fontWeight: FontWeight.w400,
          letterSpacing: -0.05,
          height: 1.5,
          color: ink,
        ),
        bodyMedium: TextStyle(
          fontFamily: 'Inter',
          fontSize: 13.5,
          fontWeight: FontWeight.w400,
          letterSpacing: 0,
          height: 1.45,
          color: ink,
        ),
        bodySmall: TextStyle(
          fontFamily: 'Inter',
          fontSize: 12,
          fontWeight: FontWeight.w400,
          letterSpacing: 0.1,
          height: 1.4,
          color: mutedInk,
        ),
        labelLarge: TextStyle(
          fontFamily: 'Inter',
          fontSize: 12,
          fontWeight: FontWeight.w600,
          letterSpacing: 0.3,
          color: ink,
        ),
        labelMedium: TextStyle(
          fontFamily: 'Inter',
          fontSize: 11,
          fontWeight: FontWeight.w600,
          letterSpacing: 0.4,
          color: mutedInk,
        ),
        labelSmall: TextStyle(
          fontFamily: 'Inter',
          fontSize: 10.5,
          fontWeight: FontWeight.w700,
          letterSpacing: 0.6,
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
        fontSize: 26,
        fontWeight: FontWeight.w700,
        color: color,
        letterSpacing: -0.7,
        fontFeatures: const [FontFeature.tabularFigures()],
      );

  static TextStyle tabular(Color color, {double fontSize = 13.5, FontWeight fontWeight = FontWeight.w600}) => TextStyle(
        fontFamily: 'Inter',
        fontSize: fontSize,
        fontWeight: fontWeight,
        color: color,
        letterSpacing: -0.1,
        fontFeatures: const [FontFeature.tabularFigures()],
      );

  static TextStyle h1(Color color) => TextStyle(
        fontFamily: 'Inter',
        fontSize: 22,
        fontWeight: FontWeight.w700,
        color: color,
        letterSpacing: -0.5,
      );

  static TextStyle h2(Color color) => TextStyle(
        fontFamily: 'Inter',
        fontSize: 18,
        fontWeight: FontWeight.w600,
        color: color,
        letterSpacing: -0.3,
      );

  static TextStyle h3(Color color) => TextStyle(
        fontFamily: 'Inter',
        fontSize: 15,
        fontWeight: FontWeight.w600,
        color: color,
        letterSpacing: -0.2,
      );

  static TextStyle overline(Color color) => TextStyle(
        fontFamily: 'Inter',
        fontSize: 11,
        fontWeight: FontWeight.w700,
        letterSpacing: 0.8,
        color: color,
      );

  /// Page title (one per screen).
  static TextStyle pageTitle(Color color) => TextStyle(
        fontFamily: 'Inter',
        fontSize: 20,
        fontWeight: FontWeight.w700,
        color: color,
        letterSpacing: -0.4,
        height: 1.25,
      );

  /// Column headers and metric labels: small, medium weight, sentence case.
  static TextStyle columnLabel(Color color) => TextStyle(
        fontFamily: 'Inter',
        fontSize: 12,
        fontWeight: FontWeight.w500,
        color: color,
        letterSpacing: 0,
      );

  /// Summary metric value -- sized for a compact strip, not a hero tile.
  static TextStyle metricValue(Color color) => TextStyle(
        fontFamily: 'Inter',
        fontSize: 20,
        fontWeight: FontWeight.w600,
        color: color,
        letterSpacing: -0.4,
        height: 1.2,
        fontFeatures: const [FontFeature.tabularFigures()],
      );
}