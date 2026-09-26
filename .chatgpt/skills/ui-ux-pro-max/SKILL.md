---
name: ui-ux-pro-max
description: Master UI/UX design intelligence skill. Enforces 8pt grid, 60-30-10 color balance rule, WCAG 2.1 AA accessibility (minimum 48x48dp touch targets), typography hierarchy, semantic palettes, and design tokens for Flutter and web.
---

# UI/UX Pro Max Design Intelligence

A comprehensive design intelligence skill for building accessible, visually balanced, enterprise-grade user interfaces in Flutter and web applications.

---

## 1. The 60-30-10 Color Balancing Rule

Every screen and view must adhere to the 60-30-10 chromatic balance:
* **60% Dominant Surface (Neutral)**: The foundation background, canvas, and main card surfaces (`#FFFFFF` in light mode, `#0F172A` / `#111827` in dark mode).
* **30% Structural Secondary (Subtle Structure)**: Sidebars, navigation rails, table headers, container borders (1px `#E2E8F0` / `#1E293B`), chips, card outlines, and secondary text (`#64748B` / `#94A3B8`).
* **10% Accent (High-Intent Action)**: Primary CTA buttons, active selection tabs, focus rings, progress claim indicators, and key metric badges. Never paint large background areas with the primary accent color.

---

## 2. 8pt Spatial & Layout Grid System

All margins, paddings, sizing, and layout constraints must align strictly to the 8pt/4pt rhythm:

| Token | Dimension | Common Use Case |
|---|---|---|
| `space-xxs` | 2px | Hairline dividers, subtle offsets |
| `space-xs` | 4px | Compact badge padding, icon-text gap |
| `space-sm` | 8px | Button inner vertical padding, input gap, chip spacing |
| `space-md` | 16px | Standard card inner padding, list item horizontal padding |
| `space-lg` | 24px | Section gaps, modal padding, dialog margins |
| `space-xl` | 32px | Page header bottom margin, major content block separation |
| `space-2xl` | 48px | Minimum touch target bounding box, hero vertical spacing |
| `space-3xl` | 64px | Full-page desktop layout gutters |

---

## 3. WCAG 2.1 AA Accessibility Standards

1. **Touch Target Size**:
   * All clickable elements (buttons, icon buttons, list tiles, checkboxes, switches) must have a minimum interactive bounds of **48 × 48 dp**.
   * Wrap smaller visual icons in `IconButton` or `SizedBox(width: 48, height: 48)` or use Flutter's `materialTapTargetSize: MaterialTapTargetSize.padded`.
2. **Contrast Ratios**:
   * Normal text (< 18pt regular): Minimum **4.5:1** contrast ratio against its background.
   * Large text (≥ 18pt regular or ≥ 14pt bold) and active UI icons: Minimum **3.0:1** contrast ratio.
3. **Non-Color Conveyance**:
   * Never rely on color alone to indicate status (e.g. green for paid, red for overdue).
   * Always combine color with a clear text label and/or distinct icon (e.g., Check icon + "Paid", Alert icon + "Overdue").
4. **Keyboard & Focus Navigation**:
   * Every interactive element must display a visible focus indicator when selected via keyboard or accessibility navigation.

---

## 4. Typography Hierarchy & Modular Scale

Maintain strict hierarchy so the eye naturally parses document flow:

* **Display / Hero**: `32px–40px` (Weight: 700, Line-height: 1.15) — Analytics KPIs, big metric counters.
* **Heading 1 / Page Title**: `24px–28px` (Weight: 600, Line-height: 1.25) — Screen top headers.
* **Heading 2 / Section Title**: `18px–20px` (Weight: 600, Line-height: 1.3) — Card titles, table group headers.
* **Heading 3 / Subsection**: `15px–16px` (Weight: 600, Line-height: 1.35) — List tile titles, form group labels.
* **Body Regular**: `14px–15px` (Weight: 400, Line-height: 1.5) — Primary content, form input text, table cell values.
* **Caption / Meta**: `11px–12.5px` (Weight: 400 or 500, Line-height: 1.4) — Timestamps, subtitle hints, secondary descriptors.

---

## 5. Flutter Implementation Pattern

Always source tokens through `Theme.of(context)` or custom `ThemeExtension`:
* Use `Color.withValues(alpha: ...)` instead of deprecated `.withOpacity(...)`.
* Never use hardcoded raw colors (e.g. `Color(0xFF2196F3)`) inside screen widgets.
* Support high dynamic contrast in both Light and Dark themes.
