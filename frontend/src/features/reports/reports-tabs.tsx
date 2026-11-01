import { TabLink, TabLinks } from "../../design-system";
import { useWorkspace } from "../../app/workspace-context";
import { viewLabels, viewPath, type ReportView } from "./model";

/**
 * The report views as tab-looking links: each view is its own page under `/sales/reports/{view}`, so this is navigation (a
 * `nav` of links), not a tabpanel. `views` is what the role may open.
 */
export function ReportsTabs({
  active,
  views,
}: {
  active: ReportView;
  views: readonly ReportView[];
}) {
  const { context } = useWorkspace();
  return (
    <TabLinks label="Report views">
      {views.map((view) => (
        <TabLink
          key={view}
          to={viewPath(context.orgId, view)}
          current={active === view}
        >
          {viewLabels[view]}
        </TabLink>
      ))}
    </TabLinks>
  );
}
