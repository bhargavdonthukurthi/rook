import {
  Link,
  Navigate,
  Outlet,
  useLocation,
  type RouteObject,
} from "react-router-dom";
import { Button, ErrorState, LoadingState } from "../design-system";
import { DashboardPage } from "../layouts";
import { useAuth } from "../auth/provider";
import { Landing, OrganizationBoundary, PendingFeature } from "./workspace";
function SessionBoundary() {
  const { session, store } = useAuth();
  if (session.status === "bootstrapping")
    return (
      <main id="main-content">
        <DashboardPage title="Restoring session">
          <LoadingState label="Restoring your session" />
        </DashboardPage>
      </main>
    );
  if (session.status === "error")
    return (
      <main id="main-content">
        <DashboardPage title="Unable to restore session">
          <ErrorState
            description={session.error}
            onRetry={() => void store.bootstrap()}
            action={
              <Button variant="secondary" onClick={() => void store.logout()}>
                Sign out
              </Button>
            }
          />
        </DashboardPage>
      </main>
    );
  return (
    <>
      {session.storageWarning && (
        <p role="status" className="storage-note">
          {session.storageWarning}
        </p>
      )}
      <Outlet />
    </>
  );
}
function RequireSession() {
  const { session } = useAuth();
  const location = useLocation();
  if (session.status !== "authenticated")
    return (
      <Navigate
        replace
        to={`/login?${new URLSearchParams({ returnTo: location.pathname + location.search })}`}
      />
    );
  return <Outlet />;
}
function UnknownPage() {
  return (
    <main>
      <DashboardPage title="Page unavailable">
        <Link to="/">Return to workspace</Link>
      </DashboardPage>
    </main>
  );
}
function RouteError() {
  return (
    <main>
      <DashboardPage title="Unable to open page">
        <ErrorState action={<Link to="/">Return to workspace</Link>} />
      </DashboardPage>
    </main>
  );
}
export function createAppRoutes(): RouteObject[] {
  return [
    {
      element: <SessionBoundary />,
      hydrateFallbackElement: <LoadingState label="Opening page" />,
      errorElement: <RouteError />,
      children: [
        {
          path: "/login",
          lazy: async () => ({
            Component: (await import("../auth/login-page")).default,
          }),
        },
        {
          element: <RequireSession />,
          children: [
            { path: "/", element: <Landing /> },
            {
              path: "/organizations",
              lazy: async () => ({
                Component: (
                  await import("../features/organizations/picker-page")
                ).default,
              }),
            },
            {
              path: "/organizations/new",
              lazy: async () => ({
                Component: (
                  await import("../features/organizations/create-page")
                ).default,
              }),
            },
            {
              path: "/org/:orgId",
              element: <OrganizationBoundary />,
              children: [
                { index: true, element: <Navigate to="team" replace /> },
                {
                  path: "team",
                  lazy: async () => ({
                    Component: (await import("../features/team/team-page"))
                      .default,
                  }),
                },
                {
                  path: "settings/team",
                  lazy: async () => ({
                    Component: (await import("../features/team/team-page"))
                      .default,
                  }),
                },
                ...[
                  ["settings/:section", "../features/settings/settings-page"],
                  ["settings", "../features/settings/settings-page"],
                  ["clients", "../features/clients/clients-page"],
                  ["clients/:clientId", "../features/clients/client-page"],
                  ["projects", "../features/projects/projects-page"],
                  ["projects/:projectId", "../features/projects/project-page"],
                ].map(([path]) => ({
                  path,
                  lazy: async () => ({
                    Component: path!.startsWith("settings")
                      ? (await import("../features/settings/settings-page"))
                          .default
                      : path === "clients"
                        ? (await import("../features/clients/clients-page"))
                            .default
                        : path === "clients/:clientId"
                          ? (await import("../features/clients/client-page"))
                              .default
                          : path === "projects"
                            ? (
                                await import("../features/projects/projects-page")
                              ).default
                            : (
                                await import("../features/projects/project-page")
                              ).default,
                  }),
                })),
                { path: "*", element: <PendingFeature /> },
              ],
            },
          ],
        },
        { path: "*", element: <UnknownPage /> },
      ],
    },
  ];
}
