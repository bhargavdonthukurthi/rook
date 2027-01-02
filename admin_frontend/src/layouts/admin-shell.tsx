import { useEffect, useState, type ReactNode } from "react";
import { NavLink, useLocation, useNavigate } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import {
  Activity,
  Bell,
  Building2,
  ChevronLeft,
  ChevronRight,
  CreditCard,
  FileCheck2,
  FileText,
  LayoutDashboard,
  LogOut,
  Menu,
  Moon,
  Search,
  ShieldAlert,
  ShieldCheck,
  Sun,
  Users,
  X,
} from "lucide-react";
import { adminFetch } from "../api/admin-client";
import { useAdminAuth } from "../auth/admin-session";

type NavItem = {
  to: string;
  label: string;
  icon: typeof LayoutDashboard;
};

type NavGroup = {
  title: string;
  items: NavItem[];
};

const NAV_GROUPS: NavGroup[] = [
  {
    title: "Overview",
    items: [{ to: "/", label: "Dashboard", icon: LayoutDashboard }],
  },
  {
    title: "Tenants & Users",
    items: [
      { to: "/organizations", label: "Organizations", icon: Building2 },
      { to: "/users", label: "Users & Sessions", icon: Users },
    ],
  },
  {
    title: "Billing & Plans",
    items: [
      { to: "/plans", label: "Plans & Entitlements", icon: ShieldCheck },
      { to: "/billing", label: "Invoices & Payments", icon: CreditCard },
    ],
  },
  {
    title: "Operations & Audit",
    items: [
      { to: "/health", label: "Platform Health", icon: Activity },
      { to: "/audit", label: "Audit Log", icon: FileText },
      { to: "/security", label: "Security", icon: ShieldAlert },
      { to: "/legal", label: "Legal Docs", icon: FileCheck2 },
    ],
  },
];

type SearchResponse = {
  organizations: { id: number; name: string; status: string }[];
  users: { id: number; email: string; display_name: string; status: string }[];
  invoices: {
    id: number;
    org_id: number;
    org_name: string;
    invoice_number: string;
    status: string;
  }[];
  payments: {
    id: number;
    org_name: string;
    external_reference: string | null;
    status: string;
  }[];
};

type NotificationsResponse = {
  notifications: {
    id: string;
    severity: string;
    title: string;
    detail: string;
    link: string;
  }[];
};

function breadcrumbLabel(pathname: string): string {
  for (const group of NAV_GROUPS) {
    for (const item of group.items) {
      if (item.to === pathname) return item.label;
    }
  }
  return "Overview";
}

export default function AdminShell({ children }: { children: ReactNode }) {
  const { state, logout } = useAdminAuth();
  const location = useLocation();
  const navigate = useNavigate();
  const [collapsed, setCollapsed] = useState(false);
  const [mobileOpen, setMobileOpen] = useState(false);
  const [dark, setDark] = useState(() => {
    try {
      return localStorage.getItem("rook.admin.theme") === "dark";
    } catch {
      return false;
    }
  });
  const [searchQuery, setSearchQuery] = useState("");
  const [debouncedQuery, setDebouncedQuery] = useState("");
  const [searchFocused, setSearchFocused] = useState(false);
  const [notifOpen, setNotifOpen] = useState(false);

  useEffect(() => {
    const t = setTimeout(() => setDebouncedQuery(searchQuery.trim()), 250);
    return () => clearTimeout(t);
  }, [searchQuery]);

  const { data: searchData } = useQuery({
    queryKey: ["admin", "search", debouncedQuery],
    queryFn: () =>
      adminFetch<SearchResponse>(
        `/search?q=${encodeURIComponent(debouncedQuery)}`,
      ),
    enabled: debouncedQuery.length >= 2,
  });

  const { data: notifData } = useQuery({
    queryKey: ["admin", "notifications"],
    queryFn: () => adminFetch<NotificationsResponse>("/notifications"),
    refetchInterval: 60_000,
  });

  const notifications = notifData?.notifications ?? [];

  useEffect(() => {
    document.documentElement.classList.toggle("dark", dark);
    try {
      localStorage.setItem("rook.admin.theme", dark ? "dark" : "light");
    } catch {
      /* ignore */
    }
  }, [dark]);

  const admin = state.status === "authenticated" ? state.admin : null;
  const envLabel = import.meta.env.MODE === "production" ? "PROD" : "DEV";

  const sidebarContent = (
    <div className="flex h-full flex-col">
      <div className="flex h-14 items-center justify-between border-b border-[var(--border)] px-3">
        {!collapsed && (
          <div className="flex items-center gap-2">
            <div className="flex h-7 w-7 items-center justify-center rounded-md bg-[var(--primary)] text-white">
              <ShieldCheck className="h-4 w-4" />
            </div>
            <span className="text-sm font-semibold tracking-tight">
              Rook Admin
            </span>
          </div>
        )}
        <button
          type="button"
          onClick={() => setCollapsed((c) => !c)}
          className="hidden lg:inline-flex h-7 w-7 items-center justify-center rounded-md text-[var(--text-secondary)] hover:bg-[var(--surface-subtle)]"
          aria-label={collapsed ? "Expand sidebar" : "Collapse sidebar"}
        >
          {collapsed ? (
            <ChevronRight className="h-4 w-4" />
          ) : (
            <ChevronLeft className="h-4 w-4" />
          )}
        </button>
        <button
          type="button"
          onClick={() => setMobileOpen(false)}
          className="lg:hidden inline-flex h-7 w-7 items-center justify-center rounded-md text-[var(--text-secondary)]"
          aria-label="Close navigation"
        >
          <X className="h-4 w-4" />
        </button>
      </div>

      <nav className="flex-1 overflow-y-auto px-2 py-3 space-y-5">
        {NAV_GROUPS.map((group) => (
          <div key={group.title}>
            {!collapsed && (
              <div className="px-2.5 pb-1.5 text-[11px] font-semibold uppercase tracking-wider text-[var(--text-secondary)]">
                {group.title}
              </div>
            )}
            <div className="space-y-0.5">
              {group.items.map((item) => {
                const Icon = item.icon;
                return (
                  <NavLink
                    key={item.to}
                    to={item.to}
                    end={item.to === "/"}
                    onClick={() => setMobileOpen(false)}
                    className={({ isActive }) =>
                      `flex items-center gap-2.5 rounded-lg px-2.5 py-2 text-sm font-medium transition-colors ${
                        isActive
                          ? "bg-[var(--primary)] text-white"
                          : "text-[var(--text-secondary)] hover:bg-[var(--surface-subtle)] hover:text-[var(--text)]"
                      }`
                    }
                    title={collapsed ? item.label : undefined}
                  >
                    <Icon className="h-4 w-4 shrink-0" />
                    {!collapsed && <span className="truncate">{item.label}</span>}
                  </NavLink>
                );
              })}
            </div>
          </div>
        ))}
      </nav>
    </div>
  );

  const hasSearchResults =
    searchData &&
    (searchData.organizations.length > 0 ||
      searchData.users.length > 0 ||
      searchData.invoices.length > 0 ||
      searchData.payments.length > 0);

  return (
    <div className="flex min-h-screen bg-[var(--bg)] text-[var(--text)]">
      {/* Desktop Sidebar */}
      <aside
        className={`hidden lg:block shrink-0 border-r border-[var(--border)] bg-[var(--surface)] transition-all duration-150 ${
          collapsed ? "w-14" : "w-60"
        }`}
      >
        {sidebarContent}
      </aside>

      {/* Mobile Drawer */}
      {mobileOpen && (
        <div className="fixed inset-0 z-50 flex lg:hidden">
          <div
            className="fixed inset-0 bg-black/40"
            onClick={() => setMobileOpen(false)}
          />
          <aside className="relative z-10 w-64 border-r border-[var(--border)] bg-[var(--surface)]">
            {sidebarContent}
          </aside>
        </div>
      )}

      {/* Main Column */}
      <div className="flex min-w-0 flex-1 flex-col">
        <header className="sticky top-0 z-30 flex min-h-14 flex-wrap items-center justify-between gap-3 border-b border-[var(--border)] bg-[var(--surface)] px-4 py-2">
          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={() => setMobileOpen(true)}
              className="lg:hidden inline-flex h-8 w-8 items-center justify-center rounded-md border border-[var(--border)]"
              aria-label="Open navigation"
            >
              <Menu className="h-4 w-4" />
            </button>
            <div className="flex items-center gap-1.5 text-sm">
              <span className="text-[var(--text-secondary)]">Rook Admin</span>
              <span className="text-[var(--text-secondary)]">/</span>
              <span className="font-medium">
                {breadcrumbLabel(location.pathname)}
              </span>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <div className="relative hidden sm:block">
              <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--text-secondary)]" />
              <input
                type="search"
                value={searchQuery}
                onFocus={() => setSearchFocused(true)}
                onBlur={() => setTimeout(() => setSearchFocused(false), 180)}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search orgs, users, invoices..."
                className="h-8 w-56 rounded-lg border border-[var(--border)] bg-[var(--bg)] pl-8 pr-3 text-xs focus:outline-none focus:ring-2 focus:ring-[var(--primary)]"
              />
              {searchFocused && debouncedQuery.length >= 2 && searchData && (
                <div className="absolute right-0 top-9 z-40 w-80 rounded-xl border border-[var(--border)] bg-[var(--surface)] p-2 shadow-lg">
                  {!hasSearchResults ? (
                    <div className="px-2 py-3 text-center text-xs text-[var(--text-secondary)]">
                      No matching records.
                    </div>
                  ) : (
                    <div className="max-h-72 space-y-2 overflow-y-auto text-xs">
                      {searchData.organizations.length > 0 && (
                        <div>
                          <div className="px-2 py-1 text-[10px] font-semibold uppercase text-[var(--text-secondary)]">
                            Organizations
                          </div>
                          {searchData.organizations.map((o) => (
                            <button
                              key={`org-${o.id}`}
                              type="button"
                              onMouseDown={() => {
                                setSearchQuery("");
                                navigate("/organizations");
                              }}
                              className="flex w-full items-center justify-between rounded-md px-2 py-1.5 text-left hover:bg-[var(--surface-subtle)]"
                            >
                              <span className="font-medium">{o.name}</span>
                              <span className="text-[var(--text-secondary)]">
                                {o.status}
                              </span>
                            </button>
                          ))}
                        </div>
                      )}
                      {searchData.users.length > 0 && (
                        <div>
                          <div className="px-2 py-1 text-[10px] font-semibold uppercase text-[var(--text-secondary)]">
                            Users
                          </div>
                          {searchData.users.map((u) => (
                            <button
                              key={`usr-${u.id}`}
                              type="button"
                              onMouseDown={() => {
                                setSearchQuery("");
                                navigate("/users");
                              }}
                              className="flex w-full items-center justify-between rounded-md px-2 py-1.5 text-left hover:bg-[var(--surface-subtle)]"
                            >
                              <span className="truncate font-medium">
                                {u.email}
                              </span>
                              <span className="text-[var(--text-secondary)]">
                                {u.status}
                              </span>
                            </button>
                          ))}
                        </div>
                      )}
                      {searchData.invoices.length > 0 && (
                        <div>
                          <div className="px-2 py-1 text-[10px] font-semibold uppercase text-[var(--text-secondary)]">
                            Invoices
                          </div>
                          {searchData.invoices.map((i) => (
                            <button
                              key={`inv-${i.id}`}
                              type="button"
                              onMouseDown={() => {
                                setSearchQuery("");
                                navigate("/billing");
                              }}
                              className="flex w-full items-center justify-between rounded-md px-2 py-1.5 text-left hover:bg-[var(--surface-subtle)]"
                            >
                              <span className="font-medium">
                                {i.invoice_number} · {i.org_name}
                              </span>
                              <span className="text-[var(--text-secondary)]">
                                {i.status}
                              </span>
                            </button>
                          ))}
                        </div>
                      )}
                    </div>
                  )}
                </div>
              )}
            </div>

            <span className="rounded border border-[var(--border)] bg-[var(--surface-subtle)] px-2 py-0.5 text-[11px] font-semibold tracking-wide text-[var(--text-secondary)]">
              {envLabel}
            </span>

            <button
              type="button"
              onClick={() => setDark((d) => !d)}
              className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-[var(--border)] text-[var(--text-secondary)] hover:bg-[var(--surface-subtle)]"
              aria-label="Toggle theme"
            >
              {dark ? (
                <Sun className="h-4 w-4" />
              ) : (
                <Moon className="h-4 w-4" />
              )}
            </button>

            <div className="relative">
              <button
                type="button"
                onClick={() => setNotifOpen((o) => !o)}
                className="relative inline-flex h-8 w-8 items-center justify-center rounded-lg border border-[var(--border)] text-[var(--text-secondary)] hover:bg-[var(--surface-subtle)]"
                aria-label="Notifications"
              >
                <Bell className="h-4 w-4" />
                {notifications.length > 0 && (
                  <span className="absolute -right-1 -top-1 flex h-4 min-w-4 items-center justify-center rounded-full bg-red-600 px-1 text-[10px] font-bold text-white">
                    {notifications.length}
                  </span>
                )}
              </button>
              {notifOpen && (
                <div className="absolute right-0 top-10 z-40 w-80 rounded-xl border border-[var(--border)] bg-[var(--surface)] p-3 shadow-lg">
                  <div className="mb-2 flex items-center justify-between text-xs font-semibold">
                    <span>Notifications ({notifications.length})</span>
                    <button
                      type="button"
                      onClick={() => setNotifOpen(false)}
                      className="text-[var(--text-secondary)] hover:underline"
                    >
                      Close
                    </button>
                  </div>
                  {notifications.length === 0 ? (
                    <p className="py-4 text-center text-xs text-[var(--text-secondary)]">
                      No active alerts.
                    </p>
                  ) : (
                    <div className="max-h-72 space-y-1.5 overflow-y-auto">
                      {notifications.map((n) => (
                        <button
                          key={n.id}
                          type="button"
                          onClick={() => {
                            setNotifOpen(false);
                            navigate(n.link);
                          }}
                          className="w-full rounded-lg border border-[var(--border)] p-2 text-left text-xs hover:bg-[var(--surface-subtle)]"
                        >
                          <div className="font-medium">{n.title}</div>
                          <div className="mt-0.5 text-[11px] text-[var(--text-secondary)]">
                            {n.detail}
                          </div>
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </div>

            <div className="flex items-center gap-2 border-l border-[var(--border)] pl-2">
              <div className="hidden md:block text-right">
                <div className="text-xs font-medium leading-none">
                  {admin?.display_name || admin?.email || "Owner"}
                </div>
                <div className="text-[11px] text-[var(--text-secondary)]">
                  {admin?.role ?? "platform_owner"}
                </div>
              </div>
              <button
                type="button"
                onClick={() => void logout()}
                className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-[var(--border)] px-2.5 text-xs font-medium hover:bg-[var(--surface-subtle)]"
                title="Sign out"
              >
                <LogOut className="h-3.5 w-3.5" />
                <span className="hidden sm:inline">Sign out</span>
              </button>
            </div>
          </div>
        </header>

        <main className="flex-1 p-4 sm:p-6">{children}</main>
      </div>
    </div>
  );
}
