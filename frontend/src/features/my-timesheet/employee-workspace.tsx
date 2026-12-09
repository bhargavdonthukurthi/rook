import { useMemo } from "react";
import { useNavigate } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { Clock } from "lucide-react";
import { ErrorState, LoadingState, ThemeProvider } from "../../design-system";
import { AppShell, DashboardPage, OrganizationSwitcher } from "../../layouts";
import { useAuth } from "../../auth/provider";
import { queryKey } from "../../auth/session";
import { safeMessage } from "../../api/errors";
import { employeePortalApi } from "../../api/employee-portal";
import type { Organization } from "../../api/contracts";
import type { RequestContext } from "../../api/client";
import { WorkspaceContext } from "../../app/workspace-context";
import { MyTimesheetPage } from "./my-timesheet-page";

/**
 * The whole app for a worker login. A worker cannot read the organization, its modules or any other record
 * (the server refuses everything outside `/me`), so this shell never asks for them: it loads `/me` and shows
 * the one screen. It still provides a workspace value, so the shared week editor works unchanged.
 */
export function EmployeeWorkspace({ context }: { context: RequestContext }) {
  const { store, session } = useAuth();
  const navigate = useNavigate();
  const me = useQuery({
    queryKey: queryKey(context, "me"),
    queryFn: ({ signal }) => employeePortalApi.me(store.api, context, signal),
    retry: false,
  });
  const membership = session.organizations.find(
    (org) => org.id === context.orgId,
  )!;
  const workspace = useMemo(() => {
    if (!me.data) return null;
    const organization: Organization = {
      id: membership.id,
      name: me.data.organization.name,
      slug: membership.slug,
      currency: "USD",
      business_type: "custom",
      plan_id: "starter",
      // The week editor reads the standard day and week from here.
      meta_json: {
        standard_hours_per_day: me.data.standards.daily,
        standard_hours_per_week: me.data.standards.weekly,
      },
    };
    return {
      context,
      organization,
      modules: ["timesheets"] as const,
      role: "employee" as const,
    };
  }, [context, me.data, membership.id, membership.slug]);

  return (
    <ThemeProvider>
      <AppShell
        navigation={[
          {
            label: "My timesheet",
            href: `/org/${context.orgId}`,
            icon: Clock,
            current: true,
          },
        ]}
        workspace={
          <OrganizationSwitcher
            currentId={context.orgId!}
            organizations={session.organizations.map((org) => ({
              id: org.id,
              name: org.name,
              role: org.role,
            }))}
            onSwitch={(id) => void navigate(`/org/${id}`)}
            onCreate={() => void navigate("/organizations/new")}
          />
        }
        account={{
          name:
            session.user?.display_name || session.user?.username || "Account",
          role: "employee",
          organizationsHref: "/organizations",
          onSignOut: () => void store.logout(),
        }}
      >
        {me.isPending ? (
          <DashboardPage title="Loading your timesheet">
            <LoadingState />
          </DashboardPage>
        ) : me.isError || !workspace || !me.data ? (
          <DashboardPage title="Your timesheet is unavailable">
            <ErrorState
              description={safeMessage(me.error)}
              onRetry={() => void me.refetch()}
            />
          </DashboardPage>
        ) : (
          <WorkspaceContext.Provider value={workspace}>
            <MyTimesheetPage me={me.data} />
          </WorkspaceContext.Provider>
        )}
      </AppShell>
    </ThemeProvider>
  );
}
