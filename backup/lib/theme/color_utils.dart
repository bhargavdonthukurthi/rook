import 'package:flutter/material.dart';

/// Parses a hex color string (with or without a leading '#'), returning
/// [fallback] for anything malformed so a bad org.brandColor value can never
/// crash theming. Mirrors what branding_section.dart's own private
/// _parseHex already does, generalized so theming code can share it.
Color tryParseHex(String hex, {Color fallback = const Color(0xFF0F3284)}) {
  final cleaned = hex.trim().replaceAll('#', '');
  if (cleaned.length == 6) {
    final parsed = int.tryParse(cleaned, radix: 16);
    if (parsed != null) return Color(0xFF000000 | parsed);
  }
  return fallback;
}

/// Builds a full Material tonal ColorScheme from a single seed color (the
/// org's brand color). ColorScheme.fromSeed guarantees WCAG-safe contrast at
/// every derived role regardless of how light/dark/saturated the input hex
/// is -- unlike using the raw hex as a literal fill (which is what
/// pdf_service.dart does today, and which can already produce poor contrast
/// for pale brand colors there).
ColorScheme buildOrgColorScheme(Color seed, Brightness brightness) {
  return ColorScheme.fromSeed(seedColor: seed, brightness: brightness);
}
