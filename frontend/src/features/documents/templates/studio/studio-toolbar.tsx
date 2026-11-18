import type { FC } from "react";
import { Maximize2, Minus, Plus } from "lucide-react";
import { IconButton } from "../../../../design-system";
import {
  MAX_ZOOM,
  MIN_ZOOM,
  ZOOM_STEP,
  clampZoom,
} from "../canvas/sheet-metrics";
import "./studio.css";

export interface StudioToolbarProps {
  /** The zoom the sheet is drawn at now (the fitted zoom while fit-to-width is on). */
  scale: number;
  /** Whether the sheet follows the width of the pane. */
  fitting?: boolean;
  onZoomChange: (scale: number) => void;
  onFit?: () => void;
  currentPage?: number;
  totalPages?: number;
}

/** The strip above the sheet: which page the selection is on, and the zoom controls. */
export const StudioToolbar: FC<StudioToolbarProps> = ({
  scale,
  fitting = false,
  onZoomChange,
  onFit,
  currentPage = 1,
  totalPages = 1,
}) => (
  <div className="studio-toolbar" role="toolbar" aria-label="Page view">
    <span className="studio-page-indicator">
      Page {currentPage} of {totalPages}
    </span>
    <div className="studio-zoom-group">
      <IconButton
        label="Zoom out"
        variant="secondary"
        size="sm"
        onClick={() => onZoomChange(clampZoom(scale - ZOOM_STEP))}
        disabled={scale <= MIN_ZOOM}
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
        onClick={() => onZoomChange(clampZoom(scale + ZOOM_STEP))}
        disabled={scale >= MAX_ZOOM}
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
