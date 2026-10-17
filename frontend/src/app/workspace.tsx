import { useEffect } from "react";
import { useQuery } from "@tanstack/react-query";
import {
  Link,
  Navigate,
  Outlet,
  useLocation,
  useNavigate,
  useParams,
} from "react-router-dom";
import {
  Button,
  ErrorState,
  FormField,
  LoadingState,
  Select,
  ThemeProvider,
} from "../design-system";
import { AppShell, DashboardPage } from "../layouts";
import { useAuth } from "../auth/provider";
import { queryKey } from "../auth/session";
import { organizationsApi } from "../api/organizations";
import { safeMessage } from "../api/errors";
import type { RequestContext } from "../api/client";
import { effectiveRole } from "../auth/permissions";
import { moduleRegistry, moduleVisible, navigation } from "./module-registry";
import { useWorkspace, WorkspaceContext } from "./workspace-context";
export function OrganizationBoundary() {
  const { orgId: raw } = useParams();
  const { store, session } = useAuth();
  const id = Number(raw);
  const valid =
    raw !== undefined &&
    /^\d+$/.test(raw) &&
    Number.isSafeInteger(id) &&
    session.organizations.some((org) => org.id === id);
  useEffect(() => {
    if (valid && session.orgId !== id) store.switchOrg(id);
  }, [valid, id, store, session.orgId]);
  if (!valid)
    return (
      <main id="main-content">
        <DashboardPage title="Organization unavailable">
          <ErrorState
            description="This organization is unavailable to your account."
            action={<Link to="/organizations">Choose an organization</Link>}
          />
        </DashboardPage>
      </main>
    );
  if (session.orgId !== id)
    return (
      <main>
        <LoadingState label="Switching organization" />
      </main>
    );
  return (
    <WorkspaceShell
      key={`${session.sessionKey}:${session.generation}:${id}`}
      context={store.capture(id)}
    />
  );
}
function WorkspaceShell({ context }: { context: RequestContext }) {
  const { store, session } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const profile = useQuery({
    queryKey: queryKey(context, "organization"),
    queryFn: ({ signal }) => organizationsApi.get(store.api, context, signal),
    retry: false,
  });
  const modules = useQuery({
    queryKey: queryKey(context, "modules"),
    queryFn: ({ signal }) =>
      organizationsApi.modules(store.api, context, signal),
    retry: false,
  });
  const membership = session.organizations.find(
    (org) => org.id === context.orgId,
  )!;
  const role = effectiveRole(session.user, membership.role);
  const items = navigation(
    context.orgId!,
    modules.data ?? [],
    location.pathname,
  );
  return (
    <ThemeProvider
      brandSeed={
        profile.data?.brand_color
          ? `#${profile.data.brand_color.replace(/^#/, "")}`
          : undefined
      }
    >
      <AppShell
        navigation={items}
        workspace={
          <FormField label="Organization">
            <Select
              value={String(context.orgId)}
              onChange={(event) => {
                const id = Number(event.target.value);
                // Let dirty-form blockers decide before replacing the session owner.
                // OrganizationBoundary adopts the organization from the accepted URL.
                void navigate(`/org/${id}`);
              }}
            >
              {session.organizations.map((org) => (
                <option key={org.id} value={org.id}>
                  {org.name}
                </option>
              ))}
            </Select>
          </FormField>
        }
        headerActions={
          <Button variant="ghost" onClick={() => void store.logout()}>
            Sign out
          </Button>
        }
        sidebarFooter={
          <div className="sidebar-account">
            <p>{session.user?.display_name || session.user?.username}</p>
            <p className="text-secondary">{role}</p>
            <Link to="/organizations">All organizations</Link>
          </div>
        }
      >
        {profile.isPending || modules.isPending ? (
          <DashboardPage title="Loading workspace">
            <LoadingState />
          </DashboardPage>
        ) : profile.isError || modules.isError ? (
          <DashboardPage title="Workspace unavailable">
            <ErrorState
              description={safeMessage(profile.error ?? modules.error)}
              onRetry={() => {
                void profile.refetch();
                void modules.refetch();
              }}
            />
          </DashboardPage>
        ) : (
          <WorkspaceContext.Provider
            value={{
              context,
              organization: profile.data,
              modules: modules.data,
              role,
            }}
          >
            <Outlet />
          </WorkspaceContext.Provider>
        )}
      </AppShell>
    </ThemeProvider>
  );
}
/** Soft-toggle visibility is enforced before an owning feature mounts, including shadow-mode APIs. */
export function ModuleBoundary({ module }: { module: string }) {
  const { modules } = useWorkspace();
  return moduleVisible(module, modules) ? <Outlet /> : <PendingFeature />;
}
/** Resolve the default only after the captured workspace entitlements have loaded. */
export function WorkspaceLanding() {
  const { modules } = useWorkspace();
  const first = moduleRegistry.find((module) =>
    moduleVisible(module.id, modules),
  );
  return <Navigate replace to={first?.id ?? "team"} />;
}
export function PendingFeature() {
  const location = useLocation();
  const { modules, context } = useWorkspace();
  const id = location.pathname.split("/")[3] ?? "";
  const module = moduleRegistry.find((module) => module.id === id);
  return (
    <DashboardPage title="Page unavailable">
      <ErrorState
        description={
          !module || !moduleVisible(id, modules)
            ? "This page is unavailable in your workspace."
            : "This page could not be found."
        }
        action={<Link to={`/org/${context.orgId}`}>Return to workspace</Link>}
      />
    </DashboardPage>
  );
}
export function Landing() {
  const { session } = useAuth();
  return (
    <Navigate
      replace
      to={session.orgId !== null ? `/org/${session.orgId}` : "/organizations"}
    />
  );
}
