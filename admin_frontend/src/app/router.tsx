import { type ReactNode } from "react";
import { Navigate, Outlet, createBrowserRouter } from "react-router-dom";
import { useAdminAuth } from "../auth/admin-session";
import AdminLoginPage from "../auth/admin-login-page";
import AdminShell from "../layouts/admin-shell";
import DashboardPage from "../features/dashboard/dashboard-page";
import OrganizationsPage from "../features/organizations/organizations-page";
import UsersPage from "../features/users/users-page";
import PlansPage from "../features/plans/plans-page";
import BillingPage from "../features/billing/billing-page";
import {
  AuditPage,
  HealthPage,
  LegalDocsPage,
  SecurityPage,
} from "../features/ops/ops-pages";

function RequireAdminAuth({ children }: { children: ReactNode }) {
  const { state } = useAdminAuth();
  if (state.status === "loading") {
    return (
      <div className="flex min-h-screen items-center justify-center text-sm text-[var(--text-secondary)]">
        Verifying administrator session...
      </div>
    );
  }
  if (state.status !== "authenticated") {
    return <Navigate to="/login" replace />;
  }
  return <>{children}</>;
}

export const router = createBrowserRouter([
  {
    path: "/login",
    element: <AdminLoginPage />,
  },
  {
    path: "/",
    element: (
      <RequireAdminAuth>
        <AdminShell>
          <Outlet />
        </AdminShell>
      </RequireAdminAuth>
    ),
    children: [
      { index: true, element: <DashboardPage /> },
      { path: "organizations", element: <OrganizationsPage /> },
      { path: "users", element: <UsersPage /> },
      { path: "plans", element: <PlansPage /> },
      { path: "billing", element: <BillingPage /> },
      { path: "health", element: <HealthPage /> },
      { path: "audit", element: <AuditPage /> },
      { path: "security", element: <SecurityPage /> },
      { path: "legal", element: <LegalDocsPage /> },
    ],
  },
]);
