import 'package:flutter/material.dart';
import 'color_utils.dart';

/// Holds the current organization's brand-seed color, parallel to
/// [ThemeNotifier]'s dark-mode toggle in app_theme.dart. AppTheme's
/// `accent`/`accentSoft` getters and the Material ColorScheme both read
/// through this, so loading a different org's brand color reskins the whole
/// app the same way toggling dark mode already does -- no per-screen edits.
///
/// Defaults to the app's own historical accent color (#12467F) so a
/// document/session with no org loaded yet, or an org that never set a
/// custom brand color, looks exactly like it always has.
class OrgThemeController extends ChangeNotifier {
  static const Color _defaultSeed = Color(0xFF12467F);

  Color _seed = _defaultSeed;
  Color get seed => _seed;

  /// Call whenever an organization loads or its branding is saved --
  /// mirrors the 3-4 existing Database.getOrganization()/saveOrganization()
  /// call sites (dashboard_screen.dart, branding_section.dart,
  /// home_shell.dart's org switcher).
  void setBrandColorHex(String? hex) {
    final next = (hex == null || hex.isEmpty) ? _defaultSeed : tryParseHex(hex, fallback: _defaultSeed);
    if (next.toARGB32() == _seed.toARGB32()) return;
    _seed = next;
    notifyListeners();
  }

  void reset() {
    if (_seed.toARGB32() == _defaultSeed.toARGB32()) return;
    _seed = _defaultSeed;
    notifyListeners();
  }

  ColorScheme colorScheme(Brightness brightness) => buildOrgColorScheme(_seed, brightness);
}

final orgThemeController = OrgThemeController();
