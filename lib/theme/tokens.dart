import 'package:flutter/material.dart';

/// Spacing scale, 4dp base unit. Curated stops, not "any multiple of 4" --
/// use these instead of ad hoc SizedBox/EdgeInsets values so screens stop
/// drifting to their own one-off numbers.
class AppSpace {
  AppSpace._();
  static const double xs = 4;
  static const double sm = 8;
  static const double md = 12;
  static const double lg = 16;
  static const double xl = 20;
  static const double xxl = 24;
  static const double xxxl = 32;
  static const double huge = 48;
}

/// Corner radius scale.
///
/// Workspace rule: controls (buttons, inputs, nav items) use [control];
/// framed regions (tables, panels, cards) use [panel]. Larger radii are
/// reserved for modal surfaces. Keep business UI crisp -- avoid going higher.
class AppRadius {
  AppRadius._();
  static const double xs = 6; // micro tags, icon containers
  static const double sm = 8; // small chips, badges
  static const double md = 10; // modern inputs, buttons, list rows
  static const double card = 16; // modern card standard
  static const double lg = 24; // mobile cards, modal dialogs
  static const double xl = 32; // large popups, bottom sheets
  static const double pill = 999; // status chips, fully-rounded pills

  /// Buttons, inputs, dropdowns, nav items, segmented filters.
  static const double control = 999; // FLUID!

  /// Tables, toolbars, metric strips, framed panels.
  static const double panel = 24; // FLUID!

  /// Status badges and count tags.
  static const double badge = 12;
}

/// Control heights. Every interactive control on a page should land on one
/// of these so toolbars line up without per-widget nudging.
class AppControl {
  AppControl._();

  /// Dense toolbar controls (segmented filters, icon buttons in tables).
  static const double sm = 32;

  /// Default buttons, inputs, dropdowns.
  static const double md = 40; // slightly taller for fluid feel

  /// Touch-first contexts (mobile primary actions).
  static const double lg = 48; // slightly taller
}

/// Icon sizes. Nav and buttons use [md]; inline metadata uses [sm].
class AppIconSize {
  AppIconSize._();
  static const double xs = 12;
  static const double sm = 14;
  static const double md = 16;
  static const double lg = 20; // slightly larger for modern feel
  static const double xl = 24;
}

/// Application-shell dimensions.
class AppShell {
  AppShell._();
  static const double sidebarWidth = 232;
  static const double sidebarCollapsedWidth = 64;
  static const double topBarHeight = 64; // fluid top bar

  /// Below this content width the sidebar auto-collapses to icons unless the
  /// user has explicitly expanded it.
  static const double autoCollapseBelow = 1100;

  /// Horizontal page gutter on desktop / phone.
  static const double gutter = 24;
  static const double gutterCompact = 16;

  static const Duration motion = Duration(milliseconds: 250); // smoother motion
}

/// Elevation and depth tokens with subtle, crisp shadows.
class AppShadows {
  AppShadows._();
  static List<BoxShadow> subtle(bool isDark) => [
        BoxShadow(
          color: Colors.black.withValues(alpha: isDark ? 0.5 : 0.08),
          blurRadius: 16,
          offset: const Offset(0, 4),
        ),
      ];

  static List<BoxShadow> card(bool isDark) => [
        BoxShadow(
          color: Colors.black.withValues(alpha: isDark ? 0.6 : 0.12),
          blurRadius: 24,
          offset: const Offset(0, 8),
        ),
      ];

  static List<BoxShadow> elevated(bool isDark) => [
        BoxShadow(
          color: Colors.black.withValues(alpha: isDark ? 0.7 : 0.16),
          blurRadius: 32,
          offset: const Offset(0, 12),
        ),
      ];
}

/// Phone-specific layout constants.
class AppMobile {
  AppMobile._();
  /// Minimum touch target size (Material accessibility guidance).
  static const double minTouchTarget = 48;
  /// Standard two-line list row height (avatar + title + subtitle).
  static const double listRowHeight = 72;
  /// Height of [_MobileBottomBar] in home_shell.dart -- kept in sync manually
  /// since the bottom bar isn't itself built from this token file.
  static const double bottomNavHeight = 72; // modern fluid
  /// Trailing scroll padding so content isn't hidden behind the bottom nav.
  static const double scrollBottomClearance = bottomNavHeight + AppSpace.lg;
  /// Additional trailing clearance when a screen also has a FAB.
  static const double scrollBottomClearanceWithFab = scrollBottomClearance + 56 + AppSpace.lg;

  /// Material 3 window-size-class lines. New responsive logic should key off
  /// these two numbers -- existing ad hoc breakpoints elsewhere in the app
  /// (500/650/700/750/800/900/1080/1100/1200) are left alone rather than
  /// churned to match.
  static const double compactMax = 600; // phone
  static const double mediumMax = 840; // tablet/small-desktop
}
