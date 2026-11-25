import { Maximize2, Minus, Plus } from "lucide-react";
import { Badge, Button, IconButton } from "../../../../design-system";
import { PAGE_MAX_SCALE, PAGE_MIN_SCALE, nextZoomStep } from "./geometry";
import "../studio/studio.css";
import "./page-view.css";

/** A zoom within this of an end of the range counts as at it (the fitted zoom is rarely round). */
const END_EPSILON = 0.005;

/**
 * The strip above the pages: which page is in view (a button that scrolls to the next one), the "Updating..." pill while
 * a newer drawing is on its way (it never blocks editing), and the zoom controls: the + and - buttons move between round
 * steps (25 to 200 percent), "Fit to width" is its own button, and the current percent is shown. Ctrl+wheel on the pages
 * zooms too.
 */
export function PageViewToolbar({
  scale,
  fitting,
  onZoomChange,
  onFit,
  currentPage,
  totalPages,
  updating,
  onNextPage,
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
  /** Scrolls to the page after the one in view (the first, from the last). Without it the page number is plain text. */
  onNextPage?: () => void;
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
        {updating && <Badge tone="info">Updating…</Badge>}
      </span>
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
