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
import {
  Landing,
  OrganizationBoundary,
  PendingFeature,
  ModuleBoundary,
  WorkspaceLanding,
} from "./workspace";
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
                { index: true, element: <WorkspaceLanding /> },
                {
                  path: "dashboard",
                  element: <ModuleBoundary module="dashboard" />,
                  children: [
                    {
                      index: true,
                      lazy: async () => ({
                        Component: (
                          await import("../features/dashboard/dashboard-page")
                        ).default,
                      }),
                    },
                  ],
                },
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
                ...["settings/:section", "settings"].map((path) => ({
                  path,
                  lazy: async () => ({
                    Component: (
                      await import("../features/settings/settings-page")
                    ).default,
                  }),
                })),
                {
                  path: "clients",
                  element: <ModuleBoundary module="clients" />,
                  children: [
                    {
                      index: true,
                      lazy: async () => ({
                        Component: (
                          await import("../features/clients/clients-page")
                        ).default,
                      }),
                    },
                    {
                      path: ":clientId",
                      lazy: async () => ({
                        Component: (
                          await import("../features/clients/client-page")
                        ).default,
                      }),
                    },
                  ],
                },
                {
                  path: "projects",
                  element: <ModuleBoundary module="projects" />,
                  children: [
                    {
                      index: true,
                      lazy: async () => ({
                        Component: (
                          await import("../features/projects/projects-page")
                        ).default,
                      }),
                    },
                    {
                      path: ":projectId",
                      lazy: async () => ({
                        Component: (
                          await import("../features/projects/project-page")
                        ).default,
                      }),
                    },
                  ],
                },
                ...["quotes", "invoices"].map((module) => ({
                  path: module,
                  element: <ModuleBoundary module={module} />,
                  children: [
                    ...(module === "invoices"
                      ? [
                          ...["quote", "milestone"].map((workflow) => ({
                            path: `linked/${workflow}/:sourceId`,
                            element: (
                              <ModuleBoundary
                                module={
                                  workflow === "quote" ? "quotes" : "projects"
                                }
                              />
                            ),
                            children: [
                              {
                                index: true,
                                lazy: async () => ({
                                  Component: (
                                    await import("../features/billing/linked-invoice-page")
                                  ).default,
                                }),
                              },
                            ],
                          })),
                          {
                            path: "linked/retention/:sourceId",
                            lazy: async () => ({
                              Component: (
                                await import("../features/billing/linked-invoice-page")
                              ).default,
                            }),
                          },
                        ]
                      : []),
                    {
                      index: true,
                      lazy: async () => ({
                        Component: (
                          await import("../features/documents/documents-page")
                        ).default,
                      }),
                    },
                    {
                      path: "new",
                      lazy: async () => ({
                        Component: (
                          await import("../features/documents/document-form-page")
                        ).default,
                      }),
                    },
                    {
                      path: ":documentId",
                      lazy: async () => ({
                        Component: (
                          await import("../features/documents/document-page")
                        ).default,
                      }),
                    },
                    {
                      path: ":documentId/edit",
                      lazy: async () => ({
                        Component: (
                          await import("../features/documents/document-form-page")
                        ).default,
                      }),
                    },
                  ],
                })),
                {
                  path: "payments",
                  element: <ModuleBoundary module="payments" />,
                  children: [
                    {
                      index: true,
                      lazy: async () => ({
                        Component: (
                          await import("../features/documents/payments-page")
                        ).default,
                      }),
                    },
                  ],
                },
                {
                  path: "employees",
                  element: <ModuleBoundary module="employees" />,
                  children: [
                    {
                      index: true,
                      lazy: async () => ({
                        Component: (
                          await import("../features/employees/employees-page")
                        ).default,
                      }),
                    },
                    {
                      path: ":employeeId",
                      lazy: async () => ({
                        Component: (
                          await import("../features/employees/employee-page")
                        ).default,
                      }),
                    },
                  ],
                },
                {
                  path: "timesheets",
                  element: <ModuleBoundary module="timesheets" />,
                  children: [
                    {
                      index: true,
                      lazy: async () => ({
                        Component: (
                          await import("../features/timesheets/timesheets-page")
                        ).default,
                      }),
                    },
                  ],
                },
                {
                  path: "payroll",
                  element: <ModuleBoundary module="employees" />,
                  children: [
                    {
                      index: true,
                      lazy: async () => ({
                        Component: (
                          await import("../features/payroll/payroll-page")
                        ).default,
                      }),
                    },
                    {
                      path: ":runId",
                      lazy: async () => ({
                        Component: (
                          await import("../features/payroll/run-page")
                        ).default,
                      }),
                    },
                    {
                      path: ":runId/payslips/:payslipId",
                      lazy: async () => ({
                        Component: (
                          await import("../features/payroll/payslip-page")
                        ).default,
                      }),
                    },
                  ],
                },
                {
                  path: "letters",
                  element: <ModuleBoundary module="letters" />,
                  children: [
                    {
                      index: true,
                      lazy: async () => ({
                        Component: (
                          await import("../features/letters/letters-page")
                        ).default,
                      }),
                    },
                  ],
                },
                {
                  path: "doc_stamper",
                  element: <ModuleBoundary module="doc_stamper" />,
                  children: [
                    {
                      index: true,
                      lazy: async () => ({
                        Component: (
                          await import("../features/stamper/stamper-page")
                        ).default,
                      }),
                    },
                  ],
                },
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
