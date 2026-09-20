import 'package:flutter/material.dart';
import 'org_theme_controller.dart';

class ThemeNotifier extends ChangeNotifier {
  bool _isDark = false;
  bool get isDark => _isDark;

  void toggle() {
    _isDark = !_isDark;
    notifyListeners();
  }
}

final themeNotifier = ThemeNotifier();

class AppTheme {
  static Color get primary => const Color(0xFF0F172A);
  static Color get green => const Color(0xFF10B981);
  static Color get blue => const Color(0xFF2563EB);
  static Color get darkColor => const Color(0xFF0F172A);
  static Color get bg => themeNotifier.isDark ? const Color(0xFF0B0F19) : const Color(0xFFF8FAFC);
  static Color get surface => themeNotifier.isDark ? const Color(0xFF111827) : Colors.white;
  static Color get border => themeNotifier.isDark ? const Color(0xFF1F2937) : const Color(0xFFE2E8F0);
  static Color get borderStrong => themeNotifier.isDark ? const Color(0xFF374151) : const Color(0xFFCBD5E1);
  static Color get text => themeNotifier.isDark ? const Color(0xFFF8FAFC) : const Color(0xFF0F172A);
  static Color get muted => themeNotifier.isDark ? const Color(0xFF94A3B8) : const Color(0xFF64748B);
  // Derived from the org's brand color (orgThemeController) via
  // ColorScheme.fromSeed, not a fixed hex -- this is what makes brand color
  // show up across every accent/border/button call site (~300 of them) the
  // moment an org's branding loads, with no per-screen edits. Defaults to
  // the app's own historical navy (#12467F) when no distinct brand color is
  // set, so an org that never customized branding looks exactly as before.
  static Color get accent => orgThemeController.colorScheme(_brightness).primary;
  static Color get accentSoft => orgThemeController.colorScheme(_brightness).primaryContainer;
  static Brightness get _brightness => themeNotifier.isDark ? Brightness.dark : Brightness.light;
  static Color get subtle => themeNotifier.isDark ? const Color(0xFF1E293B) : const Color(0xFFF1F5F9);

  static Color get success => themeNotifier.isDark ? const Color(0xFF34D399) : const Color(0xFF059669);
  static Color get successSoft => themeNotifier.isDark ? const Color(0xFF064E3B).withOpacity(0.3) : const Color(0xFFECFDF5);
  static Color get warning => themeNotifier.isDark ? const Color(0xFFFBBF24) : const Color(0xFFD97706);
  static Color get warningSoft => themeNotifier.isDark ? const Color(0xFF78350F).withOpacity(0.3) : const Color(0xFFFFFBEB);
  static Color get danger => themeNotifier.isDark ? const Color(0xFFF87171) : const Color(0xFFDC2626);
  static Color get dangerSoft => themeNotifier.isDark ? const Color(0xFF7F1D1D).withOpacity(0.3) : const Color(0xFFFEF2F2);
  static Color get info => themeNotifier.isDark ? const Color(0xFF60A5FA) : const Color(0xFF2563EB);
  static Color get infoSoft => themeNotifier.isDark ? const Color(0xFF1E3A8A).withOpacity(0.3) : const Color(0xFFEFF6FF);

  // Rail is deliberately fixed-dark regardless of light/dark mode -- part of
  // the approved shell redesign, not derived from themeNotifier.
  static Color get railBg => const Color(0xFF0E131F);
  static Color get railLine => const Color(0xFF1E2638);
  static Color get railInk => const Color(0xFFF1F5F9);
  static Color get railInkSoft => const Color(0xFF94A3B8);

  static ThemeData get light {
    final seeded = orgThemeController.colorScheme(Brightness.light);
    final scheme = seeded.copyWith(
      surface: Colors.white,
      onSurface: const Color(0xFF0F172A),
      primary: seeded.primary,
      outline: const Color(0xFFE2E8F0),
    );

    return ThemeData(
      useMaterial3: true,
      colorScheme: scheme,
      scaffoldBackgroundColor: const Color(0xFFF8FAFC),
      textTheme: _textTheme(const Color(0xFF0F172A), const Color(0xFF64748B)),
      inputDecorationTheme: InputDecorationTheme(
        filled: true,
        fillColor: Colors.white,
        isDense: true,
        contentPadding: const EdgeInsets.symmetric(horizontal: 14, vertical: 13),
        border: _border(const Color(0xFFE2E8F0)),
        enabledBorder: _border(const Color(0xFFE2E8F0)),
        focusedBorder: _border(scheme.primary, width: 1.5),
        errorBorder: _border(const Color(0xFFEF4444)),
        focusedErrorBorder: _border(const Color(0xFFEF4444), width: 1.5),
        hintStyle: const TextStyle(color: Color(0xFF94A3B8), fontSize: 13.5, fontWeight: FontWeight.w400),
        labelStyle: const TextStyle(color: Color(0xFF64748B), fontSize: 13, fontWeight: FontWeight.w500),
        prefixIconColor: const Color(0xFF94A3B8),
        suffixIconColor: const Color(0xFF94A3B8),
      ),
      cardTheme: CardThemeData(
        color: Colors.white,
        elevation: 0,
        shape: RoundedRectangleBorder(
          borderRadius: BorderRadius.circular(12),
          side: const BorderSide(color: Color(0xFFE2E8F0)),
        ),
      ),
      elevatedButtonTheme: ElevatedButtonThemeData(
        style: ElevatedButton.styleFrom(
          backgroundColor: scheme.primary,
          foregroundColor: scheme.onPrimary,
          elevation: 0,
          padding: const EdgeInsets.symmetric(horizontal: 18, vertical: 13),
          shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(8)),
          textStyle: const TextStyle(fontWeight: FontWeight.w600, fontSize: 13.5, letterSpacing: 0.1),
        ),
      ),
      filledButtonTheme: FilledButtonThemeData(
        style: FilledButton.styleFrom(
          backgroundColor: scheme.primary,
          foregroundColor: scheme.onPrimary,
          padding: const EdgeInsets.symmetric(horizontal: 18, vertical: 13),
          shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(8)),
          textStyle: const TextStyle(fontWeight: FontWeight.w600, fontSize: 13.5),
        ),
      ),
      outlinedButtonTheme: OutlinedButtonThemeData(
        style: OutlinedButton.styleFrom(
          foregroundColor: const Color(0xFF0F172A),
          padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 12),
          side: const BorderSide(color: Color(0xFFE2E8F0)),
          shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(8)),
          textStyle: const TextStyle(fontWeight: FontWeight.w600, fontSize: 13.5),
        ),
      ),
      segmentedButtonTheme: SegmentedButtonThemeData(
        style: SegmentedButton.styleFrom(
          backgroundColor: Colors.transparent,
          foregroundColor: const Color(0xFF64748B),
          selectedBackgroundColor: scheme.primary.withOpacity(0.08),
          selectedForegroundColor: scheme.primary,
          side: const BorderSide(color: Color(0xFFE2E8F0)),
          shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(8)),
          textStyle: const TextStyle(fontWeight: FontWeight.w600, fontSize: 12.5),
        ),
      ),
      dividerTheme: const DividerThemeData(color: Color(0xFFE2E8F0), thickness: 1, space: 1),
      snackBarTheme: SnackBarThemeData(
        backgroundColor: const Color(0xFF0F172A),
        contentTextStyle: const TextStyle(color: Colors.white, fontSize: 13.5),
        shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(8)),
        behavior: SnackBarBehavior.floating,
      ),
    );
  }

  static ThemeData get dark {
    final seeded = orgThemeController.colorScheme(Brightness.dark);
    final scheme = seeded.copyWith(
      surface: const Color(0xFF111827),
      onSurface: const Color(0xFFF8FAFC),
      primary: seeded.primary,
      outline: const Color(0xFF1F2937),
    );

    return ThemeData(
      useMaterial3: true,
      colorScheme: scheme,
      scaffoldBackgroundColor: const Color(0xFF0B0F19),
      textTheme: _textTheme(const Color(0xFFF8FAFC), const Color(0xFF94A3B8)),
      inputDecorationTheme: InputDecorationTheme(
        filled: true,
        fillColor: const Color(0xFF111827),
        isDense: true,
        contentPadding: const EdgeInsets.symmetric(horizontal: 14, vertical: 13),
        border: _border(const Color(0xFF1F2937)),
        enabledBorder: _border(const Color(0xFF1F2937)),
        focusedBorder: _border(scheme.primary, width: 1.5),
        errorBorder: _border(const Color(0xFFEF4444)),
        focusedErrorBorder: _border(const Color(0xFFEF4444), width: 1.5),
        hintStyle: const TextStyle(color: Color(0xFF64748B), fontSize: 13.5, fontWeight: FontWeight.w400),
        labelStyle: const TextStyle(color: Color(0xFF94A3B8), fontSize: 13, fontWeight: FontWeight.w500),
        prefixIconColor: const Color(0xFF64748B),
        suffixIconColor: const Color(0xFF64748B),
      ),
      cardTheme: CardThemeData(
        color: const Color(0xFF111827),
        elevation: 0,
        shape: RoundedRectangleBorder(
          borderRadius: BorderRadius.circular(12),
          side: const BorderSide(color: Color(0xFF1F2937)),
        ),
      ),
      elevatedButtonTheme: ElevatedButtonThemeData(
        style: ElevatedButton.styleFrom(
          backgroundColor: scheme.primary,
          foregroundColor: scheme.onPrimary,
          elevation: 0,
          padding: const EdgeInsets.symmetric(horizontal: 18, vertical: 13),
          shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(8)),
          textStyle: const TextStyle(fontWeight: FontWeight.w600, fontSize: 13.5, letterSpacing: 0.1),
        ),
      ),
      filledButtonTheme: FilledButtonThemeData(
        style: FilledButton.styleFrom(
          backgroundColor: scheme.primary,
          foregroundColor: scheme.onPrimary,
          padding: const EdgeInsets.symmetric(horizontal: 18, vertical: 13),
          shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(8)),
          textStyle: const TextStyle(fontWeight: FontWeight.w600, fontSize: 13.5),
        ),
      ),
      outlinedButtonTheme: OutlinedButtonThemeData(
        style: OutlinedButton.styleFrom(
          foregroundColor: const Color(0xFFF8FAFC),
          padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 12),
          side: const BorderSide(color: Color(0xFF1F2937)),
          shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(8)),
          textStyle: const TextStyle(fontWeight: FontWeight.w600, fontSize: 13.5),
        ),
      ),
      segmentedButtonTheme: SegmentedButtonThemeData(
        style: SegmentedButton.styleFrom(
          backgroundColor: Colors.transparent,
          foregroundColor: const Color(0xFF94A3B8),
          selectedBackgroundColor: scheme.primary.withOpacity(0.12),
          selectedForegroundColor: scheme.primary,
          side: const BorderSide(color: Color(0xFF1F2937)),
          shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(8)),
          textStyle: const TextStyle(fontWeight: FontWeight.w600, fontSize: 12.5),
        ),
      ),
      dividerTheme: const DividerThemeData(color: Color(0xFF1F2937), thickness: 1, space: 1),
      snackBarTheme: SnackBarThemeData(
        backgroundColor: const Color(0xFF111827),
        contentTextStyle: const TextStyle(color: Colors.white, fontSize: 13.5),
        shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(8)),
        behavior: SnackBarBehavior.floating,
      ),
    );
  }

  // Refined 9-level Material 3 type scale with tabular numerals enabled on
  // numerical/monetary text styles for professional alignment.
  static TextTheme _textTheme(Color ink, Color mutedInk) => TextTheme(
        headlineLarge: TextStyle(
          fontSize: 28,
          fontWeight: FontWeight.w800,
          letterSpacing: -0.5,
          color: ink,
        ),
        headlineSmall: TextStyle(
          fontSize: 22,
          fontWeight: FontWeight.w700,
          letterSpacing: -0.3,
          color: ink,
        ),
        titleLarge: TextStyle(
          fontSize: 18,
          fontWeight: FontWeight.w700,
          letterSpacing: -0.2,
          color: ink,
        ),
        titleMedium: TextStyle(
          fontSize: 15,
          fontWeight: FontWeight.w600,
          letterSpacing: -0.1,
          color: ink,
        ),
        titleSmall: TextStyle(
          fontSize: 13,
          fontWeight: FontWeight.w600,
          color: mutedInk,
        ),
        bodyLarge: TextStyle(
          fontSize: 14.5,
          fontWeight: FontWeight.w400,
          color: ink,
          height: 1.45,
        ),
        bodyMedium: TextStyle(
          fontSize: 13.5,
          fontWeight: FontWeight.w400,
          color: ink,
          height: 1.4,
        ),
        bodySmall: TextStyle(
          fontSize: 12,
          fontWeight: FontWeight.w500,
          color: mutedInk,
          height: 1.35,
        ),
        labelLarge: TextStyle(
          fontSize: 11.5,
          fontWeight: FontWeight.w700,
          letterSpacing: 0.5,
          color: ink,
        ),
        labelSmall: TextStyle(
          fontSize: 10.5,
          fontWeight: FontWeight.w700,
          letterSpacing: 0.6,
          color: mutedInk,
        ),
      );

  static OutlineInputBorder _border(Color c, {double width = 1}) =>
      OutlineInputBorder(
        borderRadius: BorderRadius.circular(8),
        borderSide: BorderSide(color: c, width: width),
      );
}

/// Bold numeral display for dashboard KPI values and monetary metrics.
class AppTextStyles {
  AppTextStyles._();
  static TextStyle metric(Color color) => TextStyle(
        fontSize: 24,
        fontWeight: FontWeight.w800,
        color: color,
        letterSpacing: -0.5,
        fontFeatures: const [FontFeature.tabularFigures()],
      );

  static TextStyle tabular(Color color, {double fontSize = 13.5, FontWeight fontWeight = FontWeight.w600}) => TextStyle(
        fontSize: fontSize,
        fontWeight: fontWeight,
        color: color,
        fontFeatures: const [FontFeature.tabularFigures()],
      );

  static TextStyle overline(Color color) => TextStyle(
        fontSize: 11,
        fontWeight: FontWeight.w700,
        letterSpacing: 0.8,
        color: color,
      );
}