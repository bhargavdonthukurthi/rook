import type { CSSProperties, ReactNode } from "react";
import { cn } from "./utils";

/** Layout-only size props; colour comes from the `.skeleton-block` token styles. */
export type SkeletonProps = {
  className?: string;
  width?: CSSProperties["width"];
  height?: CSSProperties["height"];
  circle?: boolean;
};
/** Decorative placeholder block. Always hidden from assistive tech. */
export function Skeleton({ className, width, height, circle }: SkeletonProps) {
  return (
    <span
      aria-hidden="true"
      className={cn("skeleton-block", circle && "skeleton-circle", className)}
      style={{ width, height }}
    />
  );
}

type SkeletonShapeProps = {
  /** Visually hidden text announced politely once for the whole placeholder, e.g. "Loading clients". */
  label?: string;
  className?: string;
};
// Wraps decorative blocks; one polite status message replaces them for assistive tech.
function SkeletonShape({
  label,
  className,
  children,
}: SkeletonShapeProps & { children: ReactNode }) {
  const content = (
    <div aria-hidden="true" className="skeleton-shape-body">
      {children}
    </div>
  );
  if (!label)
    return <div className={cn("skeleton-shape", className)}>{content}</div>;
  return (
    <div
      role="status"
      aria-busy="true"
      className={cn("skeleton-shape", className)}
    >
      <span className="sr-only">{label}</span>
      {content}
    </div>
  );
}

export function SkeletonText({
  lines = 3,
  label,
  className,
}: SkeletonShapeProps & { lines?: number }) {
  return (
    <SkeletonShape label={label} className={className}>
      {Array.from({ length: lines }, (_, i) => (
        <Skeleton
          key={i}
          className="skeleton-line"
          width={i === lines - 1 && lines > 1 ? "60%" : "100%"}
        />
      ))}
    </SkeletonShape>
  );
}

export function SkeletonTableRows({
  rows = 5,
  columns = 4,
  label,
  className,
}: SkeletonShapeProps & { rows?: number; columns?: number }) {
  return (
    <SkeletonShape label={label} className={className}>
      {Array.from({ length: rows }, (_, row) => (
        <div
          key={row}
          className="skeleton-row"
          style={{ gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))` }}
        >
          {Array.from({ length: columns }, (_, column) => (
            <Skeleton key={column} className="skeleton-line" />
          ))}
        </div>
      ))}
    </SkeletonShape>
  );
}

export function SkeletonStat({ label, className }: SkeletonShapeProps) {
  return (
    <SkeletonShape label={label} className={cn("skeleton-stat", className)}>
      <Skeleton className="skeleton-line" width="40%" />
      <Skeleton className="skeleton-metric" width="60%" />
      <Skeleton className="skeleton-line" width="30%" />
    </SkeletonShape>
  );
}

export function SkeletonCard({
  lines = 3,
  label,
  className,
}: SkeletonShapeProps & { lines?: number }) {
  return (
    <SkeletonShape label={label} className={cn("skeleton-card", className)}>
      <Skeleton className="skeleton-heading" width="40%" />
      {Array.from({ length: lines }, (_, i) => (
        <Skeleton
          key={i}
          className="skeleton-line"
          width={i === lines - 1 && lines > 1 ? "70%" : "100%"}
        />
      ))}
    </SkeletonShape>
  );
}
