import { Focus, Maximize2, Minus, PanelLeft, PanelRight, Plus } from "lucide-react";
import { Badge, Button, IconButton } from "../../../../design-system";
import { PAGE_MAX_SCALE, PAGE_MIN_SCALE, nextZoomStep } from "./geometry";
import "../studio/studio.css";
import "./page-view.css";

/** A zoom within this of an end of the range counts as at it (the fitted zoom is rarely round). */
const END_EPSILON = 0.005;

/** Which side panels of the editor are shown, and how to change that (wide screens only: narrower ones have tabs). */
export interface PanelControls {
  tools: boolean;
  inspector: boolean;
  onToolsChange: (shown: boolean) => void;
  onInspectorChange: (shown: boolean) => void;
  /** Focus: both panels hidden and the page fitted to the width of the pane; leaving it brings both panels back. */
  onFocusChange: (focus: boolean) => void;
}

/**
 * The strip above the pages: which page is in view (a button that scrolls to the next one), the "Updating..." pill while
 * a newer drawing is on its way (it never blocks editing; "Update failed" when the last drawing failed), the buttons that
 * hide the Tools and Inspector panels (and Focus, which hides both and fits the page), and the zoom controls: the + and -
 * buttons move between round steps (25 to 200 percent), "Fit to width" is its own button, and the current percent is shown.
 * Ctrl+wheel on the pages zooms too.
 */
export function PageViewToolbar({
  scale,
  fitting,
  onZoomChange,
  onFit,
  currentPage,
  totalPages,
  updating,
  failed = false,
  onNextPage,
  panels,
}: {
  /** The zoom the pages are drawn at now (1 = real size). */
  scale: number;
  /** Whether the pages follow the width of the pane. */
  fitting: boolean;
  onZoomChange: (scale: number) => void;
  onFit: () => void;
  currentPage: number;
  totalPages: number;
  updating: boolean;
  /** The last drawing failed: "Update failed" replaces the "Updating..." pill (which then never shows). */
  failed?: boolean;
  /** Scrolls to the page after the one in view (the first, from the last). Without it the page number is plain text. */
  onNextPage?: () => void;
  /** The panel toggles; without it (a narrow screen) there are none. */
  panels?: PanelControls;
}) {
  const label = `Page ${currentPage} of ${totalPages}`;
  return (
    <div className="studio-toolbar" role="toolbar" aria-label="Page view controls">
      {onNextPage && totalPages > 1 ? (
        <Button
          variant="ghost"
          size="sm"
          className="studio-page-indicator"
          aria-label={`${label}. Go to the next page`}
          onClick={onNextPage}
        >
          {label}
        </Button>
      ) : (
        <span className="studio-page-indicator">{label}</span>
      )}
      <span role="status" className="page-view-status">
        {failed ? (
          <Badge tone="danger">Update failed</Badge>
        ) : (
          updating && <Badge tone="info">Updating…</Badge>
        )}
      </span>
      {panels && (
        <div className="studio-zoom-group" role="group" aria-label="Side panels">
          <IconButton
            label="Tools panel"
            variant="secondary"
            size="sm"
            aria-pressed={panels.tools}
            onClick={() => panels.onToolsChange(!panels.tools)}
          >
            <PanelLeft aria-hidden="true" />
          </IconButton>
          <IconButton
            label="Inspector panel"
            variant="secondary"
            size="sm"
            aria-pressed={panels.inspector}
            onClick={() => panels.onInspectorChange(!panels.inspector)}
          >
            <PanelRight aria-hidden="true" />
          </IconButton>
          <IconButton
            label="Focus mode"
            variant="secondary"
            size="sm"
            aria-pressed={!panels.tools && !panels.inspector}
            onClick={() =>
              panels.onFocusChange(panels.tools || panels.inspector)
            }
          >
            <Focus aria-hidden="true" />
          </IconButton>
        </div>
      )}
      <div className="studio-zoom-group">
        <IconButton
          label="Zoom out"
          variant="secondary"
          size="sm"
          onClick={() => onZoomChange(nextZoomStep(scale, -1))}
          disabled={scale <= PAGE_MIN_SCALE + END_EPSILON}
        >
          <Minus aria-hidden="true" />
        </IconButton>
        <span className="studio-zoom-pct" aria-live="polite">
          {`${Math.round(scale * 100)}%`}
        </span>
        <IconButton
          label="Zoom in"
          variant="secondary"
          size="sm"
          onClick={() => onZoomChange(nextZoomStep(scale, 1))}
          disabled={scale >= PAGE_MAX_SCALE - END_EPSILON}
        >
          <Plus aria-hidden="true" />
        </IconButton>
        <IconButton
          label="Fit to width"
          variant="secondary"
          size="sm"
          aria-pressed={fitting}
          onClick={onFit}
        >
          <Maximize2 aria-hidden="true" />
        </IconButton>
      </div>
    </div>
  );
}
