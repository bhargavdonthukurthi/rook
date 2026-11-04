import { useId, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { Button } from "./controls";
import { LoadingState } from "./display";
import { cn } from "./utils";

export type RelatedListState = "ready" | "loading" | "empty" | "error";
export type RelatedListProps = {
  title: string;
  count?: number;
  state?: RelatedListState;
  /** Shown when `state` is "empty". */
  emptyText?: string;
  /** Shown when `state` is "error". */
  errorText?: string;
  onRetry?: () => void;
  /** Renders a "New" button in the header. */
  onNew?: () => void;
  newLabel?: string;
  /** Renders a "View all" link in the footer (react-router). */
  viewAllTo?: string;
  viewAllLabel?: string;
  /** Removes body padding, e.g. for an embedded table. */
  flush?: boolean;
  className?: string;
  /** Any content (rows, a table, a list). Rendered when `state` is "ready". */
  children?: ReactNode;
};

export function RelatedList({
  title,
  count,
  state = "ready",
  emptyText = "No records yet.",
  errorText = "Could not load this list.",
  onRetry,
  onNew,
  newLabel = "New",
  viewAllTo,
  viewAllLabel = "View all",
  flush = false,
  className,
  children,
}: RelatedListProps) {
  const headingId = useId();
  return (
    <section
      className={cn("related-list", className)}
      aria-labelledby={headingId}
      aria-busy={state === "loading" || undefined}
    >
      <div className="related-list-header">
        <h2 id={headingId}>
          {title}
          {count !== undefined && (
            <>
              {" "}
              <span className="related-list-count">({count})</span>
            </>
          )}
        </h2>
        {onNew && (
          <Button variant="secondary" size="sm" onClick={onNew}>
            {newLabel}{" "}
            <span className="sr-only">in {title}</span>
          </Button>
        )}
      </div>
      {state === "loading" && (
        <div className="related-list-slot">
          <LoadingState label={`Loading ${title}`} rows={3} />
        </div>
      )}
      {state === "empty" && (
        <p className="related-list-slot related-list-empty text-secondary">
          {emptyText}
        </p>
      )}
      {state === "error" && (
        <div className="related-list-slot related-list-error" role="alert">
          <p>{errorText}</p>
          {onRetry && (
            <Button variant="secondary" size="sm" onClick={onRetry}>
              Try again
            </Button>
          )}
        </div>
      )}
      {state === "ready" && (
        <div className={cn("related-list-body", flush && "is-flush")}>
          {children}
        </div>
      )}
      {viewAllTo && state === "ready" && (
        <div className="related-list-footer">
          <Link to={viewAllTo}>
            {viewAllLabel}{" "}
            <span className="sr-only">{title}</span>
          </Link>
        </div>
      )}
    </section>
  );
}
