import { useEffect, useMemo, type ReactNode } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Navigate,
  Link,
  Outlet,
  matchPath,
  useLocation,
  useNavigate,
  useParams,
  useRouteError,
} from "react-router-dom";
import { Building2, LogIn } from "lucide-react";
import {
  ErrorState,
  LoadingState,
  ThemeProvider,
  buttonVariants,
} from "../design-system";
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
import { OrgMidnightWatcher } from "./use-org-midnight-refresh";
import { organizationsApi } from "../api/organizations";
import { safeMessage } from "../api/errors";
import { reportFrontendException } from "../observability/telemetry";
import type { Organization } from "../api/contracts";
import type { RequestContext } from "../api/client";
import {
  canEditNonRetail,
  canManage,
  canUseCounter,
  effectiveRole,
} from "../auth/permissions";
import {
  missingModuleDependencies,
  moduleAllowedFor,
  moduleRegistry,
  moduleVisible,
  navigation,
  resolveRouteSearchContext,
  settingsAllowedFor,
} from "./module-registry";
import { useWorkspace, WorkspaceContext } from "./workspace-context";
import { matchesCapability, type CapabilitySpec } from "./capabilities";
import { QuickCreateMenu } from "./quick-create-menu";
import { useWorkspaceSearch } from "./workspace-search";
import { canRecoverChunkError, tryRecoverChunkError } from "./route-error";
import {
  localizeSettingsSection,
  SETTINGS_REGISTRY,
} from "../features/settings/settings-registry";
import { DocumentImportWatcherProvider } from "../features/documents/import-job-watcher";
import { EmployeeWorkspace } from "../features/my-timesheet/employee-workspace";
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
  // A worker login reaches one screen and cannot read the organization, so it gets its own small shell.
  const worker =
    session.organizations.find((org) => org.id === id)?.role === "employee" &&
    !session.user?.is_super_admin;
  const Shell = worker ? EmployeeWorkspace : WorkspaceShell;
  return (
    <Shell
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
  const fallbackOrganization: Organization = useMemo(
    () => ({
      id: membership.id,
      name: membership.name,
      slug: membership.slug,
      currency: "USD",
      business_type: "custom",
      plan_id: "starter",
      meta_json: {},
    }),
    [membership.id, membership.name, membership.slug],
  );
  const resolvedOrganization = profile.data ?? fallbackOrganization;
  const workspaceValue = useMemo(() => {
    if (!modules.data) return null;
    return {
      context,
      organization: resolvedOrganization,
      modules: modules.data,
      role,
    };
  }, [context, resolvedOrganization, modules.data, role]);
  const items = navigation(
    context.orgId!,
    modules.data ?? [],
    location.pathname,
    role,
    location.search,
  );
  const search = useWorkspaceSearch(
    context,
    modules.data ?? noModules,
    role,
    profile.data,
  );
  const isSettings =
    (location.pathname === `/org/${context.orgId}/settings` ||
      location.pathname.startsWith(`/org/${context.orgId}/settings/`)) &&
    settingsAllowedFor(role);
  const settingsSectionMatch = isSettings
    ? location.pathname.match(/\/settings\/([a-z0-9-]+)/i)
    : null;
  const activeSettingsSectionKey = settingsSectionMatch?.[1] ?? "profile";
  const rawSettingsSection = SETTINGS_REGISTRY.find(
    (item) => item.id === activeSettingsSectionKey,
  );
  const settingsTitle = isSettings
    ? activeSettingsSectionKey === "templates"
      ? "PDF Templates"
      : rawSettingsSection
        ? localizeSettingsSection(rawSettingsSection, profile.data).label
        : undefined
    : undefined;
  const queryClient = useQueryClient();
  const cachedPendingNotifications = queryClient.getQueryData<unknown[]>(
    queryKey(context, "notifications", "pending"),
  );
  const notificationsCount = Array.isArray(cachedPendingNotifications)
    ? cachedPendingNotifications.length
    : undefined;
  const isPos = Boolean(
    matchPath("/org/:orgId/sales/new", location.pathname),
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
        compactSidebar={isPos}
        settingsMode={isSettings}
        settingsTitle={settingsTitle}
        returnToHref={isSettings ? `/org/${context.orgId}` : undefined}
        navigation={items}
        search={search}
        searchContext={resolveRouteSearchContext(location.pathname)}
        headerActions={
          !isSettings && profile.data && modules.data ? (
            <QuickCreateMenu
              orgId={context.orgId!}
              organization={profile.data}
              modules={modules.data}
              role={role}
            />
          ) : undefined
        }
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
            ? `/org/${context.orgId}/notifications`
            : undefined
        }
        notificationsCount={notificationsCount}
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
        {modules.isPending ? (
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
          <WorkspaceContext.Provider value={workspaceValue}>
            <OrgMidnightWatcher>
              <DocumentImportWatcherProvider>
                <Outlet />
              </DocumentImportWatcherProvider>
            </OrgMidnightWatcher>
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
    <PendingFeature reason="disabled" module={module} />
  );
}
/**
 * Route guard checking compound capability rules (allOf / anyOf / features / role).
 */
export function CapabilityBoundary({ capability }: { capability: CapabilitySpec }) {
  const { modules, organization, role } = useWorkspace();
  const required = [
    ...(capability.allOf ?? []),
    ...(capability.anyOf ?? []),
  ];
  if (
    (capability.allowed && !capability.allowed(role)) ||
    (required.length > 0 && !required.some((id) => moduleAllowedFor(id, role)))
  ) {
    return <PendingFeature reason="forbidden" />;
  }
  return matchesCapability(capability, modules, organization, role) ? (
    <Outlet />
  ) : (
    <PendingFeature reason="disabled" />
  );
}
/**
 * Sale entry (`/sales/new`) is available whenever either `sales` or `customer_accounts` is enabled, for counter roles.
 * Disabled workspaces receive the unavailable boundary; forbidden roles (e.g. viewer) receive the forbidden boundary.
 */
export function SaleEntryBoundary() {
  const { modules, role } = useWorkspace();
  const activeModule = moduleVisible("sales", modules, role)
    ? "sales"
    : "customer_accounts";
  if (!moduleAllowedFor(activeModule, role) || !canUseCounter(role))
    return <PendingFeature reason="forbidden" />;
  return moduleVisible(activeModule, modules, role) ? (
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
  if (role === "cashier") {
    for (const id of ["sales", "customer_accounts"]) {
      if (moduleVisible(id, modules, role)) {
        return <Navigate replace to={id} />;
      }
    }
  }
  const first = moduleRegistry.find((module) =>
    moduleVisible(module.id, modules, role),
  );
  if (!first && role === "cashier") {
    return <PendingFeature reason="forbidden" />;
  }
  return <Navigate replace to={first?.route ?? first?.id ?? "team"} />;
}
/**
 * One explicit reason per state, so a switched-off module, a denied role and an unknown address
 * are never conflated. The `*` route renders the default (not found).
 */
export function PendingFeature({
  reason = "not-found",
  module,
}: {
  reason?: "disabled" | "forbidden" | "not-found";
  module?: string;
}) {
  const { context, modules, role } = useWorkspace();
  const returnTo = {
    to: `/org/${context.orgId}`,
    label: "Return to workspace",
  };
  if (reason === "disabled") {
    const canConfigureModules = canManage(role);
    const missing =
      module && modules.includes(module)
        ? missingModuleDependencies(module, modules)
        : [];
    const dependencyNote =
      missing.length > 0
        ? `This module is turned on, but requires ${missing.join(" and ")} to be enabled first.`
        : null;
    return (
      <UnavailablePage
        // Wording kept: existing unit and browser specs assert this exact sentence.
        description="This page is unavailable in your workspace."
        note={
          dependencyNote ??
          (canConfigureModules
            ? "This module is turned off for your organization."
            : "This module is turned off for your organization. An owner or admin can turn it on in Settings.")
        }
        primaryAction={
          canConfigureModules ? (
            <Link
              className={buttonVariants({ variant: "primary" })}
              to={`/org/${context.orgId}/settings/modules`}
            >
              Open Module Settings
            </Link>
          ) : undefined
        }
        returnTo={returnTo}
      />
    );
  }
  if (reason === "forbidden") return <ForbiddenPage returnTo={returnTo} />;
  return <NotFoundPage returnTo={returnTo} />;
}
/** Route-level crash inside an organization: keeps the shell, navigation and focus target. */
export function WorkspaceRouteError() {
  const { context } = useWorkspace();
  const error = useRouteError();
  const reloading = canRecoverChunkError(error);

  useEffect(() => {
    console.error("[route-error]", error);
    reportFrontendException(error, { source: "workspace-route" });
    tryRecoverChunkError(error);
  }, [error]);

  if (reloading) {
    return (
      <DashboardPage title="Refreshing page">
        <LoadingState label="Updating workspace" />
      </DashboardPage>
    );
  }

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
