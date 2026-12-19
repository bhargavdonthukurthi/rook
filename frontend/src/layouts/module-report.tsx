import type { ReactNode } from "react";
import { Link, useLocation } from "react-router-dom";
import { ListPage } from "./page-templates";

function SectionLink({ report, children }: { report: boolean; children: ReactNode }) {
  const { pathname, search } = useLocation();
  const params = new URLSearchParams(search);
  if (report) params.set("section", "report");
  else params.delete("section");
  return <Link to={{ pathname, search: params.toString() }}>{children}</Link>;
}

export function ModuleReportLink({ children = "View reports" }: { children?: ReactNode }) {
  return <SectionLink report>{children}</SectionLink>;
}

export function BackFromReportLink({ children = "Back to records" }: { children?: ReactNode }) {
  return <SectionLink report={false}>{children}</SectionLink>;
}

export function ModuleReportPage({ title, children }: { title: string; children: ReactNode }) {
  return (
    <ListPage title={title} actions={<BackFromReportLink />}>
      {children}
    </ListPage>
  );
}
