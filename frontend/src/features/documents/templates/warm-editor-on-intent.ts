let requested = false;

/**
 * Starts warming the Page view's PDF worker and pdf.js the first time a person shows intent to open an editor (they
 * hover or focus "Edit", "Use this starter" or "View" on a card of the templates gallery), so the first drawing there is
 * already warm. Once per page load (a failed load of the chunk allows another try), never throws, and does nothing in
 * tests (`MODE` test). The Page view module is imported lazily: the gallery does not carry the PDF code until then, and
 * the editor's chunk is fetched early as a side effect.
 */
export function warmEditorOnIntent(): void {
  if (requested || import.meta.env.MODE === "test") return;
  requested = true;
  void import("./page-view/use-page-view")
    .then((module) => module.prewarmPageView())
    .catch(() => {
      requested = false;
    });
}

/** The handlers of a gallery card's actions: pointer over, or keyboard focus, is intent enough. */
export const warmEditorHandlers = {
  onPointerEnter: warmEditorOnIntent,
  onFocus: warmEditorOnIntent,
};

/** For tests: forget that the warm-up was requested. */
export function resetWarmEditorOnIntent(): void {
  requested = false;
}
