import type { ReactNode } from "react";
import { UnsavedChangesGuard } from "./unsaved-changes";
import { cn } from "../design-system/utils";
export type PageHeaderProps = {
  title: string;
  description?: string;
  breadcrumbs?: ReactNode;
  actions?: ReactNode;
};
export function PageHeader({
  title,
  description,
  breadcrumbs,
  actions,
}: PageHeaderProps) {
  if (!title && !description && !breadcrumbs && !actions) return null;
  return (
    <div className="page-header">
      <div className="page-heading">
        {breadcrumbs && (
          <nav className="breadcrumbs" aria-label="Breadcrumb">
            {breadcrumbs}
          </nav>
        )}
        <h1>{title}</h1>
        {description && <p className="text-secondary">{description}</p>}
      </div>
      {actions && <div className="page-actions">{actions}</div>}
    </div>
  );
}
export type PageProps = PageHeaderProps & { children: ReactNode };
export function ListPage({
  children,
  metrics,
  filters,
  ...header
}: PageProps & { metrics?: ReactNode; filters?: ReactNode }) {
  return (
    <div className="page page-list">
      <PageHeader {...header} />
      {metrics}
      {filters}
      <div className="page-content">{children}</div>
    </div>
  );
}
export function DetailPage({
  children,
  summary,
  tabs,
  aside,
  ...header
}: PageProps & { summary?: ReactNode; tabs?: ReactNode; aside?: ReactNode }) {
  return (
    <div className="page page-detail">
      <PageHeader {...header} />
      {summary}
      {tabs}
      <div className={aside ? "detail-grid" : "page-content"}>
        <div className="page-content">{children}</div>
        {aside}
      </div>
    </div>
  );
}
export function DashboardPage({
  children,
  metrics,
  ...header
}: PageProps & { metrics?: ReactNode }) {
  return (
    <div className="page">
      <PageHeader {...header} />
      {metrics && <div className="metric-grid">{metrics}</div>}
      <div className="page-content">{children}</div>
    </div>
  );
}
export function FormPage({
  children,
  summary,
  saveActions,
  onSubmit,
  unsaved = false,
  noValidate = false,
  wide = false,
  ...header
}: PageProps & {
  summary?: ReactNode;
  saveActions: ReactNode;
  unsaved?: boolean;
  noValidate?: boolean;
  wide?: boolean;
  onSubmit: React.ComponentProps<"form">["onSubmit"];
}) {
  return (
    <div className={cn("page page-form", wide && "page-wide")}>
      <PageHeader {...header} />
      <UnsavedChangesGuard unsaved={unsaved} />
      <form onSubmit={onSubmit} noValidate={noValidate} className="page-content min-w-0 max-w-full pb-28">
        {summary}
        {children}
        {saveActions ? <div className="form-actions">{saveActions}</div> : null}
      </form>
    </div>
  );
}
export function FormSection({
  title,
  description,
  children,
}: {
  title: string;
  description?: string;
  children: ReactNode;
}) {
  return (
    <section className="detail-panel">
      <h2>{title}</h2>
      {description && <p className="text-secondary">{description}</p>}
      {children}
    </section>
  );
}
export function SettingsLayout({ children, ...header }: PageProps) {
  return <DetailPage {...header}>{children}</DetailPage>;
}
