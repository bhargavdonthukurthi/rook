import { Maximize2, Minus, Plus } from "lucide-react";
import { Badge, IconButton } from "../../../../design-system";
import {
  PAGE_MAX_SCALE,
  PAGE_MIN_SCALE,
  PAGE_ZOOM_STEP,
  clampPageScale,
} from "./geometry";
import "../studio/studio.css";
import "./page-view.css";

/**
 * The strip above the pages: which page the selection is on, the "Updating..." pill while a newer drawing is on its way
 * (it never blocks editing), and the zoom controls (50 to 200 percent, buttons here, Ctrl+wheel on the pages).
 */
export function PageViewToolbar({
  scale,
  fitting,
  onZoomChange,
  onFit,
  currentPage,
  totalPages,
  updating,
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
}) {
  return (
    <div className="studio-toolbar" role="toolbar" aria-label="Page view controls">
      <span className="studio-page-indicator">
        Page {currentPage} of {totalPages}
      </span>
      <span role="status" className="page-view-status">
        {updating && <Badge tone="info">Updating…</Badge>}
      </span>
      <div className="studio-zoom-group">
        <IconButton
          label="Zoom out"
          variant="secondary"
          size="sm"
          onClick={() => onZoomChange(clampPageScale(scale - PAGE_ZOOM_STEP))}
          disabled={scale <= PAGE_MIN_SCALE}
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
          onClick={() => onZoomChange(clampPageScale(scale + PAGE_ZOOM_STEP))}
          disabled={scale >= PAGE_MAX_SCALE}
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
