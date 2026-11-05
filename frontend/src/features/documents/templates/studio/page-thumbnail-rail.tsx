import type { FC } from "react";
import { Button } from "../../../../design-system";
import "./studio.css";

export interface PageThumbnailRailProps {
  pageCount: number;
  activePage: number;
  onSelectPage: (pageIndex: number) => void;
  onAddPage?: () => void;
}

export const PageThumbnailRail: FC<PageThumbnailRailProps> = ({
  pageCount,
  activePage,
  onSelectPage,
  onAddPage,
}) => {
  const pages = Array.from({ length: Math.max(1, pageCount) }, (_, i) => i + 1);

  return (
    <aside
      className="studio-thumbnail-rail"
      aria-label="Document pages"
      role="region"
    >
      <div className="studio-thumbnail-list">
        {pages.map((pageNum) => {
          const isActive = pageNum === activePage;
          return (
            <div
              key={pageNum}
              className={`studio-thumbnail-card ${isActive ? "is-active" : ""}`}
              onClick={() => onSelectPage(pageNum)}
              role="button"
              tabIndex={0}
              aria-label={`Page ${pageNum}`}
              aria-current={isActive ? "page" : undefined}
              onKeyDown={(e) => {
                if (e.key === "Enter" || e.key === " ") {
                  e.preventDefault();
                  onSelectPage(pageNum);
                }
              }}
            >
              <div className="studio-thumbnail-mini-page">
                <div className="mini-page-header-bar" />
                <div className="mini-page-content-lines">
                  <div className="mini-line" style={{ width: "80%" }} />
                  <div className="mini-line" style={{ width: "60%" }} />
                  <div className="mini-line" style={{ width: "70%" }} />
                </div>
              </div>
              <span className="studio-thumbnail-page-number">{pageNum}</span>
            </div>
          );
        })}
      </div>

      {onAddPage && (
        <Button
          type="button"
          className="studio-add-page-btn"
          onClick={onAddPage}
          aria-label="Add page"
        >
          <span className="studio-add-icon">+</span>
          <span className="studio-add-text">Add Page</span>
        </Button>
      )}
    </aside>
  );
};
