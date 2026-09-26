---
name: flutter-ui-expert
description: Flutter layout constraint and UI architecture mastery skill. Prevents RenderFlex overflow errors, ensures safe dialog constraints, builds responsive desktop vs mobile layouts (LayoutBuilder), avoids keyboard crashes, and guarantees buttery-smooth rendering.
---

# Flutter UI Expert: Layout Constraint Mastery & UI Architecture

Senior Flutter engineering skill focusing on constraint correctness, zero-overflow rendering, responsive desktop/web/mobile adaptation, and stateful widget hygiene.

---

## 1. Constraint Mastery: Zero `RenderFlex` Overflows

### The Golden Rule of Flutter Layout
> **Constraints go down. Sizes go up. Parent sets position.**

### Common Crash Scenarios & Defenses
1. **Unbounded Flex inside Scrollables**:
   * *Anti-Pattern*: Putting `Expanded` or `Spacer` directly inside a vertical `ListView` or `SingleChildScrollView`.
   * *Crash*: `RenderFlex children have non-zero flex but incoming height constraints are unbounded.`
   * *Fix*: Remove `Expanded` and use fixed sizing, or set `shrinkWrap: true` with bounded parent, or use a `CustomScrollView` with slivers.
2. **Intrinsic Flex inside `AlertDialog`**:
   * *Anti-Pattern*: Putting a `Column(children: [Expanded(...)])` or dynamic `ListView` inside `AlertDialog.content`.
   * *Crash*: Dialog has no bounded height by default, triggering an immediate layout assertion failure.
   * *Fix*: Always wrap dialog content in a bounded `SizedBox`:
     ```dart
     AlertDialog(
       content: SizedBox(
         width: 500,
         height: MediaQuery.of(context).size.height * 0.6,
         child: MyScrollableContent(),
       ),
     )
     ```
3. **Horizontal Text Overflows in Rows**:
   * *Anti-Pattern*: `Row(children: [Text(longTitle), TrailingWidget()])`
   * *Crash*: `A RenderFlex overflowed by XX pixels on the right.`
   * *Fix*: Always wrap dynamic text in `Expanded` or `Flexible` with an ellipsis overflow:
     ```dart
     Row(
       children: [
         Expanded(
           child: Text(
             longTitle,
             maxLines: 1,
             overflow: TextOverflow.ellipsis,
           ),
         ),
         const SizedBox(width: 8),
         TrailingWidget(),
       ],
     )
     ```

---

## 2. Responsive Multi-Platform Layouts

Rook targets Web, Desktop (macOS/Windows/Linux), and Mobile (iOS/Android). Views must dynamically adapt across breakpoints:

### Breakpoint Matrix
| Form Factor | Viewport Width | Navigation Mode | Content Layout |
|---|---|---|---|
| **Mobile** | `< 640px` | Bottom Navigation Bar + Bottom Sheet | Single column, full-width cards, modal sub-screens |
| **Tablet** | `640px – 1024px` | Collapsible Navigation Rail | 2-column cards, hybrid modal sheets |
| **Desktop / Web** | `> 1024px` | Persistent Navigation Rail / Drawer | Split-screen master-detail views, side-by-side forms |

### Component-Level Responsiveness with `LayoutBuilder`
Do not rely exclusively on `MediaQuery.of(context).size.width` for inner widgets. Use `LayoutBuilder` so the widget adapts to the width of its *immediate parent container* (e.g. when nested inside split panes or drawer margins):
```dart
LayoutBuilder(
  builder: (context, constraints) {
    if (constraints.maxWidth > 800) {
      return _buildDesktopDualPane();
    }
    return _buildMobileSingleColumn();
  },
)
```

---

## 3. Keyboard Avoidance & Input Usability

1. **Forms**:
   * Always wrap form screens with `SingleChildScrollView` and set:
     ```dart
     SingleChildScrollView(
       keyboardDismissBehavior: ScrollViewKeyboardDismissBehavior.onDrag,
       padding: const EdgeInsets.all(16),
       child: Form(...),
     )
     ```
2. **Bottom Sheets**:
   * When showing bottom sheets containing `TextField` inputs, set `isScrollControlled: true` and pad bottom with keyboard insets:
     ```dart
     showModalBottomSheet(
       context: context,
       isScrollControlled: true,
       builder: (context) => Padding(
         padding: EdgeInsets.only(
           bottom: MediaQuery.of(context).viewInsets.bottom,
         ),
         child: MyBottomSheetForm(),
       ),
     );
     ```

---

## 4. Widget Decomposition & Rebuild Optimization

* **Never create giant 1000-line monolithic `build()` methods** with multiple private `_buildRow()`, `_buildSection()` helper methods. Helper methods do not create separate element nodes; whenever any state changes, the entire enclosing widget re-runs all helper functions.
* **Extract into dedicated `StatelessWidget` / `StatefulWidget` classes**: Extracted widgets gain their own `BuildContext` and can be marked `const`, allowing Flutter's render engine to short-circuit rebuilds completely.
