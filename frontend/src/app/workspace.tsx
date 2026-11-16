import { useEffect, type ReactNode } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Navigate,
  Outlet,
  useLocation,
  useNavigate,
  useParams,
} from "react-router-dom";
import { Building2, LogIn } from "lucide-react";
import { ErrorState, LoadingState, ThemeProvider } from "../design-system";
import {
  AppShell,
  DashboardPage,
  ForbiddenPage,
  NotFoundPage,
  OrganizationSwitcher,
  RouteCrashPage,
  UnavailablePage,
} from "../layouts";
import { useAuth } from "../auth/provider";
import { queryKey } from "../auth/session";
import { organizationsApi } from "../api/organizations";
import { documentsApi } from "../api/documents";
import { clientsApi } from "../api/clients";
import { projectsApi } from "../api/projects";
import { safeMessage } from "../api/errors";
import type { RequestContext } from "../api/client";
import { canEditNonRetail, effectiveRole } from "../auth/permissions";
import {
  moduleAllowedFor,
  moduleRegistry,
  moduleVisible,
  navigation,
  settingsAllowedFor,
} from "./module-registry";
import { useWorkspace, WorkspaceContext } from "./workspace-context";
import { useWorkspaceSearch } from "./workspace-search";
const noModules: readonly string[] = [];
/**
 * Shell for pages that exist outside an organization (unknown address, route crash, foreign
 * organization). It keeps the skip link, the single main landmark and the account menu, so error
 * pages never drop people out of the app chrome.
 */
export function StandaloneShell({ children }: { children: ReactNode }) {
  const { session, store } = useAuth();
  const user = session.status === "authenticated" ? session.user : null;
  return (
    <ThemeProvider>
      <AppShell
        workspace={null}
        navigation={
          user
            ? [
                {
                  label: "Organizations",
                  href: "/organizations",
                  icon: Building2,
                },
              ]
            : [{ label: "Sign in", href: "/login", icon: LogIn }]
        }
        account={
          user
            ? {
                name: user.display_name || user.username || "Account",
                organizationsHref: "/organizations",
                onSignOut: () => void store.logout(),
              }
            : undefined
        }
      >
        {children}
      </AppShell>
    </ThemeProvider>
  );
}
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
      <StandaloneShell>
        <ForbiddenPage
          description="This organization is unavailable to your account."
          returnTo={{ to: "/organizations", label: "Choose an organization" }}
        />
      </StandaloneShell>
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
  const queryClient = useQueryClient();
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

  // Background prefetch primary module datasets so global command palette is fully populated immediately
  useEffect(() => {
    if (context.orgId && modules.data) {
      if (moduleVisible("invoices", modules.data, role)) {
        void queryClient.prefetchQuery({
          queryKey: queryKey(context, "documents", "invoice"),
          queryFn: ({ signal }) =>
            documentsApi.list(store.api, context, "invoice", signal),
        });
      }
      if (moduleVisible("quotes", modules.data, role)) {
        void queryClient.prefetchQuery({
          queryKey: queryKey(context, "documents", "quote"),
          queryFn: ({ signal }) =>
            documentsApi.list(store.api, context, "quote", signal),
        });
      }
      if (moduleVisible("clients", modules.data, role) && role !== "cashier") {
        void queryClient.prefetchQuery({
          queryKey: queryKey(context, "clients"),
          queryFn: ({ signal }) =>
            clientsApi.list(store.api, context, signal),
        });
      }
      if (moduleVisible("projects", modules.data, role)) {
        void queryClient.prefetchQuery({
          queryKey: queryKey(context, "projects", "all"),
          queryFn: ({ signal }) =>
            projectsApi.list(store.api, context, signal),
        });
      }
    }
  }, [context, modules.data, role, queryClient, store.api]);
  const items = navigation(
    context.orgId!,
    modules.data ?? [],
    location.pathname,
    role,
  );
  const search = useWorkspaceSearch(context, modules.data ?? noModules, role);
  const isSettings =
    (location.pathname === `/org/${context.orgId}/settings` ||
      location.pathname.startsWith(`/org/${context.orgId}/settings/`)) &&
    settingsAllowedFor(role);
  return (
    <ThemeProvider
      brandSeed={
        profile.data?.brand_color
          ? `#${profile.data.brand_color.replace(/^#/, "")}`
          : undefined
      }
    >
      <AppShell
        settingsMode={isSettings}
        compactSidebar={false}
        navigation={items}
        search={search}
        workspace={
          <OrganizationSwitcher
            currentId={context.orgId!}
            organizations={session.organizations.map((org) => ({
              id: org.id,
              name:
                org.id === context.orgId &&
                typeof profile.data?.meta_json?.display_name === "string" &&
                profile.data.meta_json.display_name.trim()
                  ? profile.data.meta_json.display_name.trim()
                  : org.name,
              role: effectiveRole(session.user, org.role),
            }))}
            // Let dirty-form blockers decide before replacing the session owner.
            // OrganizationBoundary adopts the organization from the accepted URL.
            onSwitch={(id) => void navigate(`/org/${id}`)}
            onCreate={() => void navigate("/organizations/new")}
          />
        }
        // A cashier has no settings or notification pages: the server refuses them everything outside the counter.
        settingsHref={
          settingsAllowedFor(role)
            ? `/org/${context.orgId}/settings/profile`
            : undefined
        }
        notificationsHref={
          canEditNonRetail(role)
            ? `/org/${context.orgId}/settings/notifications`
            : undefined
        }
        notificationsDisabledReason={
          role === "viewer"
            ? "Draft review notifications are unavailable for viewer accounts."
            : undefined
        }
        account={{
          name:
            session.user?.display_name || session.user?.username || "Account",
          role,
          organizationsHref: "/organizations",
          onSignOut: () => void store.logout(),
        }}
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
/**
 * Soft-toggle visibility is enforced before an owning feature mounts, including shadow-mode APIs. A role the module is
 * closed to (a cashier outside the retail modules) gets the forbidden page, not "turned off".
 */
export function ModuleBoundary({ module }: { module: string }) {
  const { modules, role } = useWorkspace();
  if (!moduleAllowedFor(module, role))
    return <PendingFeature reason="forbidden" />;
  return moduleVisible(module, modules, role) ? (
    <Outlet />
  ) : (
    <PendingFeature reason="disabled" />
  );
}
/** Pages that are not a module (Settings, Team & Accounts, a customer's record) and are closed to a cashier. */
export function BackOfficeBoundary() {
  const { role } = useWorkspace();
  return settingsAllowedFor(role) ? (
    <Outlet />
  ) : (
    <PendingFeature reason="forbidden" />
  );
}
/** Resolve the default only after the captured workspace entitlements have loaded. */
export function WorkspaceLanding() {
  const { modules, role } = useWorkspace();
  const first = moduleRegistry.find((module) =>
    moduleVisible(module.id, modules, role),
  );
  return <Navigate replace to={first?.id ?? "team"} />;
}
/**
 * One explicit reason per state, so a switched-off module, a denied role and an unknown address
 * are never conflated. The `*` route renders the default (not found).
 */
export function PendingFeature({
  reason = "not-found",
}: {
  reason?: "disabled" | "forbidden" | "not-found";
}) {
  const { context } = useWorkspace();
  const returnTo = {
    to: `/org/${context.orgId}`,
    label: "Return to workspace",
  };
  if (reason === "disabled")
    return (
      <UnavailablePage
        // Wording kept: existing unit and browser specs assert this exact sentence.
        description="This page is unavailable in your workspace."
        returnTo={returnTo}
      >
        <p className="text-secondary">
          This module is turned off for your organization. An owner or admin can
          turn it on in Settings.
        </p>
      </UnavailablePage>
    );
  if (reason === "forbidden") return <ForbiddenPage returnTo={returnTo} />;
  return <NotFoundPage returnTo={returnTo} />;
}
/** Route-level crash inside an organization: keeps the shell, navigation and focus target. */
export function WorkspaceRouteError() {
  const { context } = useWorkspace();
  return (
    <RouteCrashPage
      returnTo={{ to: `/org/${context.orgId}`, label: "Return to workspace" }}
      onRetry={() => window.location.reload()}
    />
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
