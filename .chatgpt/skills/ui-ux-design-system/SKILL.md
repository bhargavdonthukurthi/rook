---
name: ui-ux-design-system
description: Trigger when discussing, reviewing, or designing user interfaces, design systems, design tokens (typography, color scales, spacing, shadows), component hierarchy, responsive layouts, accessibility (WCAG 2.1 AA), and UX wireframes.
---

# UI/UX & Design Systems Skill

## 1. Design Token Specifications

### 8pt Spacing Grid
All margins, paddings, and layout dimensions must align to the 8pt/4pt rhythm:
- `xxs`: 2px | `xs`: 4px | `sm`: 8px | `md`: 16px | `lg`: 24px | `xl`: 32px | `2xl`: 48px | `3xl`: 64px

### Typography Scale (Fluid Modular Scale 1.25)
- **Display**: 36px–44px / Line-height 1.15 / Bold (700)
- **Heading 1**: 28px–32px / Line-height 1.2 / SemiBold (600)
- **Heading 2**: 22px–24px / Line-height 1.25 / SemiBold (600)
- **Heading 3**: 18px–20px / Line-height 1.3 / Medium (500)
- **Body Regular**: 15px–16px / Line-height 1.5 / Regular (400)
- **Body Small / Caption**: 12px–13px / Line-height 1.4 / Regular (400)

### Color Hierarchy & Accessibility
- **WCAG 2.1 AA Standard**: Minimum 4.5:1 contrast ratio for normal text, 3:1 for large text and interactive UI elements.
- **Semantic Palettes**:
  - `Primary`: Brand accent for primary CTAs and active states.
  - `Neutral / Surface`: Dark text (`#111827`), Subtle text (`#6B7280`), Card surfaces (`#FFFFFF` / `#1F2937`), Backgrounds (`#F9FAFB` / `#111827`).
  - `Feedback`: Success (Emerald), Warning (Amber), Error (Rose), Info (Sky).

---

## 2. Component State Matrix

Every interactive component spec must document all 6 UI states:
1. **Default / Rest**: Standard resting appearance.
2. **Hover / Pointer Focus**: Subtle surface elevation or 5–10% brightness shift.
3. **Active / Pressed**: Scaled down slightly (e.g., `scale(0.98)`) or deeper shade.
4. **Focused (Keyboard)**: High-visibility focus ring (2px solid primary accent with 2px offset).
5. **Loading / Skeleton**: Shimmer animation or embedded spinner without shifting element layout dimensions.
6. **Disabled**: Opacity reduced to 40–50%, `pointer-events: none`, no cursor change.

---

## 3. Empty & Error States

- **Empty State**: Clear illustration/icon + headline explaining what's missing + concise description + single prominent CTA to populate data.
- **Form Error State**: Inline error messages directly underneath the invalid input (never top-of-form only) with clear remediation instructions.

---

## 4. Anti-Patterns to Avoid
- Never use pure black (`#000000`) for text on pure white (`#FFFFFF`); use `#111827` or `#1E293B` to avoid visual vibration.
- Never rely on color alone to convey status (always pair color with an icon or text label).
- Avoid layout shift (CLS) during loading; reserve fixed aspect ratio containers for images and asynchronous widgets.
