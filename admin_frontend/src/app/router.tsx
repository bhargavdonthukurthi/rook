import { type ReactNode } from "react";
import { Navigate, Outlet, createBrowserRouter } from "react-router-dom";
import { useAdminAuth } from "../auth/admin-session";
import AdminLoginPage from "../auth/admin-login-page";
import AdminShell from "../layouts/admin-shell";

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

function PhasePlaceholder({
  title,
  phase,
  description,
}: {
  title: string;
  phase: string;
  description: string;
}) {
  return (
    <div className="space-y-4">
      <div>
        <span className="inline-block rounded bg-[var(--surface-subtle)] px-2 py-0.5 text-xs font-medium text-[var(--text-secondary)]">
          {phase}
        </span>
        <h1 className="mt-2 text-xl font-semibold tracking-tight">{title}</h1>
        <p className="mt-1 text-sm text-[var(--text-secondary)]">
          {description}
        </p>
      </div>
      <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-6 text-sm text-[var(--text-secondary)]">
        Admin foundation and MFA authentication are active. This module will be
        populated in the next implementation phase.
      </div>
    </div>
  );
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
      {
        index: true,
        element: (
          <PhasePlaceholder
            title="Platform Overview"
            phase="Phase 1 Active — Analytics in Phase 5"
            description="MRR/ARR (INR & AED), active organizations, renewals, and actionable alerts."
          />
        ),
      },
      {
        path: "organizations",
        element: (
          <PhasePlaceholder
            title="Organizations"
            phase="Phase 2"
            description="Search, create, suspend, restore, and manage organization plans and overrides."
          />
        ),
      },
      {
        path: "users",
        element: (
          <PhasePlaceholder
            title="Users & Sessions"
            phase="Phase 2"
            description="Manage user accounts, organization memberships, and active device sessions."
          />
        ),
      },
      {
        path: "plans",
        element: (
          <PhasePlaceholder
            title="Plans & Entitlements"
            phase="Phase 3"
            description="Versioned INR/AED subscription plans, limits, and feature entitlements."
          />
        ),
      },
      {
        path: "billing",
        element: (
          <PhasePlaceholder
            title="Invoices & Payments"
            phase="Phase 4"
            description="Manual subscription invoicing, bank transfers, partial payments, and reconciliation."
          />
        ),
      },
      {
        path: "health",
        element: (
          <PhasePlaceholder
            title="Platform Health"
            phase="Phase 5"
            description="Rust API readiness, Turso DB metrics, worker leases, backups, and email delivery."
          />
        ),
      },
      {
        path: "audit",
        element: (
          <PhasePlaceholder
            title="Audit Log"
            phase="Phase 5"
            description="Immutable platform administration and security audit trail."
          />
        ),
      },
      {
        path: "security",
        element: (
          <PhasePlaceholder
            title="Platform Security"
            phase="Phase 1–5"
            description="MFA status, active admin sessions, and owner security controls."
          />
        ),
      },
    ],
  },
]);
