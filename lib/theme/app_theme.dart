import 'package:flutter/material.dart';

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
  static Color get primary => const Color(0xFF111827);
  static Color get green => const Color(0xFF059669);
  static Color get blue => const Color(0xFF2563EB);
  static Color get darkColor => const Color(0xFF111827);
  static Color get bg => themeNotifier.isDark ? const Color(0xFF0F172A) : const Color(0xFFFAFAFA);
  static Color get surface => themeNotifier.isDark ? const Color(0xFF1E293B) : Colors.white;
  static Color get border => themeNotifier.isDark ? const Color(0xFF334155) : const Color(0xFFE5E7EB);
  static Color get text => themeNotifier.isDark ? const Color(0xFFF8FAFC) : const Color(0xFF111827);
  static Color get muted => themeNotifier.isDark ? const Color(0xFF94A3B8) : const Color(0xFF6B7280);
  static Color get accent => themeNotifier.isDark ? const Color(0xFFF8FAFC) : const Color(0xFF111827);
  static Color get subtle => themeNotifier.isDark ? const Color(0xFF334155) : const Color(0xFFF3F4F6);

  static ThemeData get light {
    final scheme = ColorScheme.light(
      primary: const Color(0xFF111827),
      onPrimary: Colors.white,
      surface: Colors.white,
      onSurface: const Color(0xFF111827),
    );

    return ThemeData(
      useMaterial3: true,
      colorScheme: scheme,
      scaffoldBackgroundColor: const Color(0xFFFAFAFA),
      textTheme: const TextTheme(
        headlineSmall:
            TextStyle(fontSize: 24, fontWeight: FontWeight.w700, color: Color(0xFF111827)),
        titleMedium:
            TextStyle(fontSize: 15, fontWeight: FontWeight.w600, color: Color(0xFF111827)),
        bodyMedium: TextStyle(fontSize: 14, color: Color(0xFF111827)),
        bodySmall: TextStyle(fontSize: 12.5, color: Color(0xFF6B7280)),
      ),
      inputDecorationTheme: InputDecorationTheme(
        filled: true,
        fillColor: Colors.white,
        isDense: true,
        contentPadding:
            const EdgeInsets.symmetric(horizontal: 12, vertical: 12),
        border: _border(const Color(0xFFE5E7EB)),
        enabledBorder: _border(const Color(0xFFE5E7EB)),
        focusedBorder: _border(const Color(0xFF111827), width: 1.5),
        hintStyle: const TextStyle(color: Color(0xFF6B7280), fontSize: 13.5),
        labelStyle: const TextStyle(color: Color(0xFF6B7280), fontSize: 13),
      ),
      elevatedButtonTheme: ElevatedButtonThemeData(
        style: ElevatedButton.styleFrom(
          backgroundColor: const Color(0xFF111827),
          foregroundColor: Colors.white,
          elevation: 0,
          padding:
              const EdgeInsets.symmetric(horizontal: 18, vertical: 14),
          shape:
              RoundedRectangleBorder(borderRadius: BorderRadius.circular(8)),
          textStyle:
              const TextStyle(fontWeight: FontWeight.w600, fontSize: 14),
        ),
      ),
      outlinedButtonTheme: OutlinedButtonThemeData(
        style: OutlinedButton.styleFrom(
          foregroundColor: const Color(0xFF111827),
          padding:
              const EdgeInsets.symmetric(horizontal: 16, vertical: 12),
          side: const BorderSide(color: Color(0xFFE5E7EB)),
          shape:
              RoundedRectangleBorder(borderRadius: BorderRadius.circular(8)),
        ),
      ),
      dividerTheme: const DividerThemeData(color: Color(0xFFE5E7EB), thickness: 1),
      snackBarTheme: SnackBarThemeData(
        backgroundColor: const Color(0xFF111827),
        contentTextStyle:
            const TextStyle(color: Colors.white, fontSize: 13.5),
        shape:
            RoundedRectangleBorder(borderRadius: BorderRadius.circular(8)),
        behavior: SnackBarBehavior.floating,
      ),
    );
  }

  static ThemeData get dark {
    final scheme = ColorScheme.dark(
      primary: Colors.white,
      onPrimary: const Color(0xFF111827),
      surface: const Color(0xFF1E293B),
      onSurface: const Color(0xFFF8FAFC),
    );

    return ThemeData(
      useMaterial3: true,
      colorScheme: scheme,
      scaffoldBackgroundColor: const Color(0xFF0F172A),
      textTheme: const TextTheme(
        headlineSmall:
            TextStyle(fontSize: 24, fontWeight: FontWeight.w700, color: Color(0xFFF8FAFC)),
        titleMedium:
            TextStyle(fontSize: 15, fontWeight: FontWeight.w600, color: Color(0xFFF8FAFC)),
        bodyMedium: TextStyle(fontSize: 14, color: Color(0xFFF8FAFC)),
        bodySmall: TextStyle(fontSize: 12.5, color: Color(0xFF94A3B8)),
      ),
      inputDecorationTheme: InputDecorationTheme(
        filled: true,
        fillColor: const Color(0xFF1E293B),
        isDense: true,
        contentPadding:
            const EdgeInsets.symmetric(horizontal: 12, vertical: 12),
        border: _border(const Color(0xFF334155)),
        enabledBorder: _border(const Color(0xFF334155)),
        focusedBorder: _border(const Color(0xFFF8FAFC), width: 1.5),
        hintStyle: const TextStyle(color: Color(0xFF94A3B8), fontSize: 13.5),
        labelStyle: const TextStyle(color: Color(0xFF94A3B8), fontSize: 13),
      ),
      elevatedButtonTheme: ElevatedButtonThemeData(
        style: ElevatedButton.styleFrom(
          backgroundColor: Colors.white,
          foregroundColor: const Color(0xFF111827),
          elevation: 0,
          padding:
              const EdgeInsets.symmetric(horizontal: 18, vertical: 14),
          shape:
              RoundedRectangleBorder(borderRadius: BorderRadius.circular(8)),
          textStyle:
              const TextStyle(fontWeight: FontWeight.w600, fontSize: 14),
        ),
      ),
      outlinedButtonTheme: OutlinedButtonThemeData(
        style: OutlinedButton.styleFrom(
          foregroundColor: const Color(0xFFF8FAFC),
          padding:
              const EdgeInsets.symmetric(horizontal: 16, vertical: 12),
          side: const BorderSide(color: Color(0xFF334155)),
          shape:
              RoundedRectangleBorder(borderRadius: BorderRadius.circular(8)),
        ),
      ),
      dividerTheme: const DividerThemeData(color: Color(0xFF334155), thickness: 1),
      snackBarTheme: SnackBarThemeData(
        backgroundColor: const Color(0xFF1E293B),
        contentTextStyle:
            const TextStyle(color: Colors.white, fontSize: 13.5),
        shape:
            RoundedRectangleBorder(borderRadius: BorderRadius.circular(8)),
        behavior: SnackBarBehavior.floating,
      ),
    );
  }

  static OutlineInputBorder _border(Color c, {double width = 1}) =>
      OutlineInputBorder(
        borderRadius: BorderRadius.circular(8),
        borderSide: BorderSide(color: c, width: width),
      );
}