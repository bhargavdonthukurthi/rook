import { isValidElement, type ReactNode } from "react";
import { UnsavedChangesGuard } from "./unsaved-changes";
import { cn } from "../design-system/utils";
import { FilterChips, ListHeader, type ListHeaderProps } from "../design-system/list-header";
export type PageHeaderProps = {
  title: string;
  description?: string;
  breadcrumbs?: ReactNode;
  actions?: ReactNode;
  /** 1 for the page title. 2 only when the page already has its own h1 (e.g. a form inside a tab). */
  headingLevel?: 1 | 2;
};
export function PageHeader({
  title,
  description,
  breadcrumbs,
  actions,
  headingLevel = 1,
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
        {headingLevel === 1 ? (
          <h1>{title}</h1>
        ) : (
          <h2 className="page-subheading">{title}</h2>
        )}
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
  operational,
  className,
  ...header
}: PageProps & {
  metrics?: ReactNode;
  filters?: ReactNode;
  /** Full-width, compact record workspace. Analytical summaries belong in Reports. */
  operational?: boolean;
  className?: string;
}) {
  const toolbar = operational && isValidElement<ListHeaderProps>(filters) && filters.type === ListHeader
    ? filters.props : undefined;
  const simpleToolbar = toolbar && !toolbar.views?.length &&
    [header.title, `All ${header.title}`].some((title) => title.toLowerCase() === toolbar.title.toLowerCase());
  return (
    <div className={cn("page page-list", operational && "page-operational", className)}>
      <PageHeader
        {...header}
        description={operational ? undefined : header.description}
        actions={toolbar && (toolbar.primaryAction || toolbar.actions)
          ? <>{toolbar.primaryAction}{header.actions}{toolbar.actions}</>
          : header.actions}
      />
      {metrics}
      {simpleToolbar ? <>
        {!operational && toolbar.resultCount != null && <p className="list-header-count" aria-live="polite">{toolbar.resultCount}</p>}
        <FilterChips chips={toolbar.chips ?? []} onClearAll={toolbar.onClearChips} />
      </> : toolbar ? <ListHeader
        {...toolbar}
        showHeading={!operational}
        primaryAction={undefined}
        actions={undefined}
        resultCount={operational ? undefined : toolbar.resultCount}
      /> : filters}
      <div className="page-content">{children}</div>
    </div>
  );
}
export function DetailPage({
  children,
  summary,
  tabs,
  aside,
  className,
  ...header
}: PageProps & {
  summary?: ReactNode;
  tabs?: ReactNode;
  aside?: ReactNode;
  className?: string;
}) {
  return (
    <div className={cn("page page-detail", className)}>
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
/**
 * Record template (design-standard 4.2): breadcrumbs, highlights panel (renders the h1),
 * optional Path, tabs, content and optional aside. Max width 1200 via `.page-detail`.
 */
export function RecordPage({
  children,
  highlights,
  path,
  tabs,
  aside,
  breadcrumbs,
  className,
}: {
  children: ReactNode;
  highlights: ReactNode;
  path?: ReactNode;
  tabs?: ReactNode;
  aside?: ReactNode;
  breadcrumbs: ReactNode;
  className?: string;
}) {
  return (
    <DetailPage
      title=""
      className={cn("page-record", className)}
      tabs={tabs}
      aside={aside}
      summary={
        <>
          <nav className="breadcrumbs" aria-label="Breadcrumb">
            {breadcrumbs}
          </nav>
          {highlights}
          {path}
        </>
      }
    >
      {children}
    </DetailPage>
  );
}
export function DashboardPage({
  children,
  metrics,
  urgent,
  ...header
}: PageProps & { metrics?: ReactNode; urgent?: ReactNode }) {
  return (
    <div className="page">
      <PageHeader {...header} />
      {urgent && <div className="dashboard-urgent-slot">{urgent}</div>}
      {metrics && <div className="metric-grid">{metrics}</div>}
      <div className="page-content">{children}</div>
    </div>
  );
}
export function FormPage({
  children,
  summary,
  errorSummary,
  saveActions,
  onSubmit,
  unsaved = false,
  noValidate = false,
  wide = false,
  className,
  ...header
}: PageProps & {
  summary?: ReactNode;
  /** Typically a `FormErrorSummary`; rendered above the first section. */
  errorSummary?: ReactNode;
  saveActions: ReactNode;
  unsaved?: boolean;
  noValidate?: boolean;
  wide?: boolean;
  className?: string;
  onSubmit: React.ComponentProps<"form">["onSubmit"];
}) {
  return (
    <div
      className={cn(
        "page page-form",
        wide && "page-wide",
        header.headingLevel === 2 && "page-embedded",
        className,
      )}
    >
      <PageHeader {...header} />
      <UnsavedChangesGuard unsaved={unsaved} />
      <form
        onSubmit={onSubmit}
        noValidate={noValidate}
        className="page-content form-page-body"
      >
        {errorSummary}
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
export function SettingsLayout({
  children,
  className,
}: PageProps & { className?: string }) {
  return (
    <div className={cn("page settings-page-layout", className)}>{children}</div>
  );
}
