import { Fragment } from "react";
import { Link } from "react-router-dom";
import { ChevronRight } from "lucide-react";
import { cn } from "./utils";

export type BreadcrumbItem = { label: string; href?: string };
export type BreadcrumbsProps = {
  items: readonly BreadcrumbItem[];
  className?: string;
  /**
   * Render only the `ol` without its own `nav` landmark. Use inside
   * `PageHeader`'s `breadcrumbs` slot, which already provides
   * `<nav aria-label="Breadcrumb">`, so the page has one landmark.
   */
  bare?: boolean;
};
/** Trail with aria-hidden separators; the last item is the current page. */
export function Breadcrumbs({
  items,
  className,
  bare = false,
}: BreadcrumbsProps) {
  const last = items.length - 1;
  const list = (
    <ol className={cn("breadcrumb-list", bare && className)}>
      {items.map((item, index) => (
        <Fragment key={`${index}-${item.label}`}>
          <li className="breadcrumb-item">
            {index === last ? (
              <span aria-current="page" className="breadcrumb-current">
                {item.label}
              </span>
            ) : item.href ? (
              <Link to={item.href} className="breadcrumb-link">
                {item.label}
              </Link>
            ) : (
              <span>{item.label}</span>
            )}
          </li>
          {index < last && (
            <li className="breadcrumb-separator" aria-hidden="true">
              <ChevronRight aria-hidden="true" />
            </li>
          )}
        </Fragment>
      ))}
    </ol>
  );
  if (bare) return list;
  return (
    <nav aria-label="Breadcrumb" className={cn("breadcrumb-nav", className)}>
      {list}
    </nav>
  );
}
