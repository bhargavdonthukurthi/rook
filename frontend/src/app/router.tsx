import { useEffect } from "react";
import {
  Navigate,
  Outlet,
  useLocation,
  useRouteError,
  type RouteObject,
} from "react-router-dom";
import {
  Button,
  ErrorState,
  LoadingState,
  Skeleton,
  ThemeProvider,
  useOptionalToast,
} from "../design-system";
import { DashboardPage, NotFoundPage, RouteCrashPage } from "../layouts";
import { useAuth } from "../auth/provider";
import { moduleVisible } from "./module-registry";
import { documentReportRoutes } from "../features/reports/public";
import { canRecoverChunkError, tryRecoverChunkError } from "./route-error";
import { useWorkspace } from "./workspace-context";
import { reportFrontendException } from "../observability/telemetry";
import "./session-loading.css";
import {
  BackOfficeBoundary,
  CapabilityBoundary,
  Landing,
  OrganizationBoundary,
  PendingFeature,
  ModuleBoundary,
  SaleEntryBoundary,
  StandaloneShell,
  WorkspaceLanding,
  WorkspaceRouteError,
} from "./workspace";
/**
 * Toasts hold text from the previous tenant or session, so they are dropped whenever the signed-in
 * session, its status or the active organization changes (AGENTS.md rule 14).
 */
export function ToastTenantGuard() {
  const toast = useOptionalToast();
  const { session } = useAuth();
  useEffect(() => {
    toast?.clear();
  }, [toast, session.status, session.sessionKey, session.orgId]);
  return null;
}
/** Keep the workspace layout steady while the server verifies the saved session.
 * These placeholders intentionally contain no cached account or organization data. */
function SessionLoading() {
  return (
    <ThemeProvider>
      <div className="app-shell session-loading" role="status" aria-busy="true">
        <span className="sr-only">Loading workspace</span>
        <div className="sidebar session-loading-sidebar" aria-hidden="true">
          <Skeleton className="session-loading-brand" />
          {Array.from({ length: 6 }, (_, index) => <Skeleton className="session-loading-nav" key={index} />)}
        </div>
        <div className="shell-main">
          <div className="app-header session-loading-header" aria-hidden="true">
            <Skeleton className="session-loading-header-item" />
            <Skeleton className="session-loading-avatar" circle />
          </div>
          <main id="main-content" className="page session-loading-page">
            <Skeleton className="session-loading-title" />
            <Skeleton className="session-loading-subtitle" />
            <div className="session-loading-content" aria-hidden="true">
              {Array.from({ length: 4 }, (_, index) => <Skeleton className="session-loading-row" key={index} />)}
            </div>
          </main>
        </div>
      </div>
    </ThemeProvider>
  );
}
function SessionBoundary() {
  const { session, store } = useAuth();
  if (session.status === "bootstrapping")
    return <SessionLoading />;
  if (session.status === "error")
    return (
      <main id="main-content">
        <DashboardPage
          title={
            session.logoutPending
              ? "Unable to complete sign out"
              : "Unable to restore session"
          }
        >
          <ErrorState
            description={session.error}
            onRetry={
              session.logoutPending
                ? () => void store.logout()
                : () => void store.bootstrap()
            }
            action={
              session.logoutPending ? undefined : (
                <Button variant="secondary" onClick={() => void store.logout()}>
                  Sign out
                </Button>
              )
            }
          />
        </DashboardPage>
      </main>
    );
  return (
    <>
      <ToastTenantGuard />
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
    <StandaloneShell>
      <NotFoundPage returnTo={{ to: "/", label: "Return to workspace" }} />
    </StandaloneShell>
  );
}
function RouteError() {
  const error = useRouteError();
  const reloading = canRecoverChunkError(error);

  useEffect(() => {
    console.error("[route-error]", error);
    reportFrontendException(error, { source: "route" });
    tryRecoverChunkError(error);
  }, [error]);

  if (reloading) {
    return (
      <StandaloneShell>
        <DashboardPage title="Refreshing page">
          <LoadingState label="Updating workspace" />
        </DashboardPage>
      </StandaloneShell>
    );
  }

  return (
    <StandaloneShell>
      <RouteCrashPage
        returnTo={{ to: "/", label: "Return to workspace" }}
        onRetry={() => window.location.reload()}
      />
    </StandaloneShell>
  );
}
/**
 * Document templates belong to quotes and invoices both. The route is open while either module is on for this role; a role
 * that neither is open to (a cashier) gets the forbidden page, a workspace with both off gets "turned off".
 */
function DocumentTemplatesBoundary() {
  const { modules, role } = useWorkspace();
  const templateModules = [
    "quotes",
    "invoices",
    "sales",
    "customer_accounts",
    "payments",
    "letters",
  ];
  if (!templateModules.some((m) => modules.includes(m))) {
    return <ModuleBoundary module="invoices" />;
  }
  if (role === "cashier") {
    return <BackOfficeBoundary />;
  }
  const active =
    templateModules.find((m) => moduleVisible(m, modules, role)) ?? "invoices";
  return <ModuleBoundary module={active} />;
}
export function createAppRoutes(): RouteObject[] {
  return [
    {
      element: <SessionBoundary />,
      hydrateFallbackElement: <SessionLoading />,
      errorElement: <RouteError />,
      children: [
        {
          path: "/login",
          lazy: async () => ({
            Component: (await import("../auth/login-page")).default,
          }),
        },
        {
          path: "/forgot-password",
          lazy: async () => ({
            Component: (await import("../auth/forgot-password-page")).default,
          }),
        },
        {
          path: "/reset-password",
          lazy: async () => ({
            Component: (await import("../auth/reset-password-page")).default,
          }),
        },
        {
          path: "/invite/:token",
          lazy: async () => ({
            Component: (await import("../features/my-timesheet/invite-page"))
              .default,
          }),
        },
        {
          path: "/portal/:token",
          lazy: async () => ({
            Component: (
              await import("../features/portal/public-portal-page")
            ).default,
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
                {
                  // Errors in any child route render inside the workspace shell, not instead of it.
                  errorElement: <WorkspaceRouteError />,
                  children: [
                    { index: true, element: <WorkspaceLanding /> },
                    {
                      path: "reports",
                      element: <BackOfficeBoundary />,
                      children: [
                        {
                          index: true,
                          lazy: async () => ({
                            Component: (
                              await import("../features/reports/report-directory")
                            ).default,
                          }),
                        },
                        {
                          path: "export",
                          lazy: async () => ({
                            Component: (
                              await import("../features/reports/export-data-page")
                            ).default,
                          }),
                        },
                      ],
                    },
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
                      // Team & Accounts and Settings are closed to a cashier (the server refuses them everything outside the counter).
                      element: <BackOfficeBoundary />,
                      children: [
                        {
                          path: "team",
                          lazy: async () => ({
                            Component: (
                              await import("../features/team/team-page")
                            ).default,
                          }),
                        },
                        {
                          path: "settings/team",
                          lazy: async () => ({
                            Component: (
                              await import("../features/team/team-page")
                            ).default,
                          }),
                        },
                        {
                          path: "settings/notifications",
                          element: <Navigate replace to="../notifications" />,
                        },
                        ...["settings/:section", "settings"].map((path) => ({
                          path,
                          lazy: async () => ({
                            Component: (
                              await import("../features/settings/settings-page")
                            ).default,
                          }),
                        })),
                      ],
                    },
                    {
                      path: "notifications",
                      lazy: async () => ({
                        Component: (
                          await import(
                            "../features/notifications/notifications-page"
                          )
                        ).default,
                      }),
                    },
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
                          // A customer's record (documents, projects) is a back-office read: not for a cashier.
                          path: ":clientId",
                          element: <BackOfficeBoundary />,
                          children: [
                            {
                              index: true,
                              lazy: async () => ({
                                Component: (
                                  await import("../features/clients/client-page")
                                ).default,
                              }),
                            },
                          ],
                        },
                      ],
                    },
                    {
                      path: "price_book",
                      element: <ModuleBoundary module="price_book" />,
                      children: [
                        {
                          index: true,
                          lazy: async () => ({
                            Component: (
                              await import("../features/price-book/items-page")
                            ).default,
                          }),
                        },
                        {
                          path: "price-lists",
                          lazy: async () => ({
                            Component: (
                              await import("../features/price-book/price-lists-page")
                            ).default,
                          }),
                        },
                        {
                          path: "price-lists/:listId",
                          lazy: async () => ({
                            Component: (
                              await import("../features/price-book/price-list-page")
                            ).default,
                          }),
                        },
                      ],
                    },
                    {
                      path: "customer_accounts",
                      element: <ModuleBoundary module="customer_accounts" />,
                      children: [
                        {
                          index: true,
                          lazy: async () => ({
                            Component: (
                              await import("../features/customer-accounts/accounts-page")
                            ).default,
                          }),
                        },
                        {
                          path: ":clientId",
                          lazy: async () => ({
                            Component: (
                              await import("../features/customer-accounts/statement-page")
                            ).default,
                          }),
                        },
                      ],
                    },
                    {
                      // Static POS route before `/sales/:entryId`; open while either `sales` or `customer_accounts` is on.
                      path: "sales/new",
                      element: <SaleEntryBoundary />,
                      children: [
                        {
                          index: true,
                          lazy: async () => ({
                            Component: (
                              await import("../features/customer-accounts/sale-pos-page")
                            ).default,
                          }),
                        },
                      ],
                    },
                    {
                      path: "sales",
                      element: <ModuleBoundary module="sales" />,
                      children: [
                        {
                          index: true,
                          lazy: async () => ({
                            Component: (
                              await import("../features/sales/sales-page")
                            ).default,
                          }),
                        },
                        {
                          // Reports and the daily close live under the Sales module (a cashier gets only Day close).
                          path: "reports",
                          lazy: async () => ({
                            Component: (
                              await import("../features/reports/reports-page")
                            ).default,
                          }),
                        },
                        {
                          path: "reports/:view",
                          lazy: async () => ({
                            Component: (
                              await import("../features/reports/reports-page")
                            ).default,
                          }),
                        },
                        {
                          path: ":entryId",
                          lazy: async () => ({
                            Component: (
                              await import("../features/sales/sale-page")
                            ).default,
                          }),
                        },
                      ],
                    },
                    {
                      path: "inventory",
                      element: <ModuleBoundary module="inventory" />,
                      children: [
                        {
                          index: true,
                          lazy: async () => ({
                            Component: (
                              await import("../features/inventory/stock-page")
                            ).default,
                          }),
                        },
                        {
                          path: ":itemId",
                          lazy: async () => ({
                            Component: (
                              await import("../features/inventory/item-stock-page")
                            ).default,
                          }),
                        },
                      ],
                    },
                    {
                      path: "goods_ledger",
                      element: <ModuleBoundary module="goods_ledger" />,
                      children: [
                        {
                          index: true,
                          lazy: async () => ({
                            Component: (
                              await import("../features/goods-ledger/goods-page")
                            ).default,
                          }),
                        },
                      ],
                    },
                    {
                      path: "suppliers",
                      element: <ModuleBoundary module="suppliers" />,
                      children: [
                        {
                          index: true,
                          lazy: async () => ({
                            Component: (
                              await import("../features/suppliers/suppliers-page")
                            ).default,
                          }),
                        },
                        {
                          path: ":supplierId",
                          lazy: async () => ({
                            Component: (
                              await import("../features/suppliers/supplier-detail-page")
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
                    {
                      // The template library serves quotes and invoices alike: open while either module is on.
                      path: "documents/templates",
                      element: <DocumentTemplatesBoundary />,
                      children: [
                        {
                          index: true,
                          lazy: async () => ({
                            Component: (
                              await import("../features/documents/templates/template-gallery-page")
                            ).default,
                          }),
                        },
                        {
                          path: ":templateId",
                          lazy: async () => ({
                            Component: (
                              await import("../features/documents/templates/template-editor-page")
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
                                      workflow === "quote"
                                        ? "quotes"
                                        : "projects"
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
                                element: (
                                  <CapabilityBoundary
                                    capability={{
                                      allOf: ["projects", "invoices"],
                                      features: ["milestone_billing"],
                                    }}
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
                        ...(module === "invoices"
                          ? [
                              {
                                path: "recurring",
                                lazy: async () => ({
                                  Component: (
                                    await import("../features/documents/recurring-page")
                                  ).default,
                                }),
                              },
                            ]
                          : []),
                        {
                          path: ":documentId",
                          lazy: async () => ({
                            Component: (
                              await import("../features/documents/document-page")
                            ).default,
                          }),
                        },
                        {
                          path: ":documentId/compose-email",
                          lazy: async () => ({
                            Component: (
                              await import("../features/documents/email-composer-page")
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
                    ...([
                      [documentReportRoutes.quote, "quotes", "CommercialReport"],
                      [documentReportRoutes.invoice, "invoices", "InvoiceReport"],
                      [documentReportRoutes.credit_note, "invoices", "CreditNoteReport"],
                    ] as const).map(([path, module, report]) => ({
                      path,
                      element: <ModuleBoundary module={module} />,
                      children: [{
                        index: true,
                        lazy: async () => ({
                          Component: (await import("../features/reports/document-report-page"))[report],
                        }),
                      }],
                    })),
                    {
                      path: "credit-notes",
                      element: <ModuleBoundary module="invoices" />,
                      children: [
                        {
                          path: ":documentId/compose-email",
                          lazy: async () => ({
                            Component: (await import("../features/documents/email-composer-page")).default,
                          }),
                        },
                        {
                          index: true,
                          lazy: async () => ({
                            Component: (
                              await import("../features/documents/documents-page")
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
                      ],
                    },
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
                      element: <ModuleBoundary module="payroll" />,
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
                        {
                          path: "compose",
                          lazy: async () => ({
                            Component: (
                              await import(
                                "../features/letters/compose/compose-page"
                              )
                            ).default,
                          }),
                        },
                      ],
                    },
                    {
                      path: "payment-applications",
                      element: <ModuleBoundary module="payment_applications" />,
                      children: [
                        {
                          index: true,
                          lazy: async () => ({
                            Component: (
                              await import(
                                "../features/payment-applications/payment-applications-list-page"
                              )
                            ).default,
                          }),
                        },
                        {
                          path: "new",
                          lazy: async () => ({
                            Component: (
                              await import(
                                "../features/payment-applications/payment-application-form-page"
                              )
                            ).default,
                          }),
                        },
                        {
                          path: ":appId",
                          lazy: async () => ({
                            Component: (
                              await import(
                                "../features/payment-applications/payment-application-detail-page"
                              )
                            ).default,
                          }),
                        },
                        {
                          path: ":appId/edit",
                          lazy: async () => ({
                            Component: (
                              await import(
                                "../features/payment-applications/payment-application-form-page"
                              )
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
          ],
        },
        { path: "*", element: <UnknownPage /> },
      ],
    },
  ];
}
