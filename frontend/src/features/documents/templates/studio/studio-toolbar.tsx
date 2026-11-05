import type { FC } from "react";
import { Button } from "../../../../design-system";
import "./studio.css";

export type StudioTool = "select" | "draw" | "text" | "sign";

export interface StudioToolbarProps {
  scale: number;
  onZoomChange: (scale: number) => void;
  activeTool?: StudioTool;
  onToolSelect?: (tool: StudioTool) => void;
  currentPage?: number;
  totalPages?: number;
}

export const StudioToolbar: FC<StudioToolbarProps> = ({
  scale,
  onZoomChange,
  activeTool = "select",
  onToolSelect,
  currentPage = 1,
  totalPages = 1,
}) => {
  const zoomIn = () => {
    const next = Math.min(2.0, Math.round((scale + 0.1) * 10) / 10);
    onZoomChange(next);
  };

  const zoomOut = () => {
    const next = Math.max(0.5, Math.round((scale - 0.1) * 10) / 10);
    onZoomChange(next);
  };

  const zoomFit = () => {
    onZoomChange(1.0);
  };

  const pctLabel = `${Math.round(scale * 100)}%`;

  return (
    <div className="studio-toolbar" role="toolbar" aria-label="Studio tools">
      <div className="studio-toolbar-group studio-page-group">
        <span className="studio-page-indicator">
          Page {currentPage} of {totalPages}
        </span>
      </div>

      <div className="studio-toolbar-group studio-tool-actions">
        <Button
          type="button"
          className={`studio-tool-btn ${activeTool === "select" ? "is-active" : ""}`}
          onClick={() => onToolSelect?.("select")}
          aria-label="Select"
          aria-pressed={activeTool === "select"}
          title="Select"
        >
          Select
        </Button>
        <Button
          type="button"
          className={`studio-tool-btn ${activeTool === "draw" ? "is-active" : ""}`}
          onClick={() => onToolSelect?.("draw")}
          aria-label="Draw"
          aria-pressed={activeTool === "draw"}
          title="Draw annotations"
        >
          Draw
        </Button>
        <Button
          type="button"
          className={`studio-tool-btn ${activeTool === "text" ? "is-active" : ""}`}
          onClick={() => onToolSelect?.("text")}
          aria-label="Add text"
          aria-pressed={activeTool === "text"}
          title="Add text field"
        >
          Add Text
        </Button>
        <Button
          type="button"
          className={`studio-tool-btn ${activeTool === "sign" ? "is-active" : ""}`}
          onClick={() => onToolSelect?.("sign")}
          aria-label="Sign"
          aria-pressed={activeTool === "sign"}
          title="Place signature"
        >
          Sign
        </Button>
      </div>

      <div className="studio-toolbar-group studio-zoom-group">
        <Button
          type="button"
          className="studio-zoom-btn"
          onClick={zoomOut}
          aria-label="Zoom out"
          title="Zoom out (-10%)"
          disabled={scale <= 0.5}
        >
          −
        </Button>
        <Button
          type="button"
          className="studio-zoom-fit-btn"
          onClick={zoomFit}
          aria-label="Fit"
          title="Reset to 100%"
        >
          Fit
        </Button>
        <span className="studio-zoom-pct" aria-live="polite">
          {pctLabel}
        </span>
        <Button
          type="button"
          className="studio-zoom-btn"
          onClick={zoomIn}
          aria-label="Zoom in"
          title="Zoom in (+10%)"
          disabled={scale >= 2.0}
        >
          +
        </Button>
      </div>
    </div>
  );
};
