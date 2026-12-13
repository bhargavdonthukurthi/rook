import { Link, useLocation } from "react-router-dom";
import {
  useState,
  useRef,
  useEffect,
  useId,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import {
  Bell,
  ChevronRight,
  Menu,
  Settings,
  PanelLeft,
  Search,
  type LucideIcon,
} from "lucide-react";
import { Dialog, IconButton, cn } from "../design-system";
import {
  AccountMenu,
  GlobalSearchButton,
  OfflineBanner,
  ThemeControl,
  type WorkspaceAccount,
} from "./global-header";
import { CommandPalette, type WorkspaceSearch } from "./command-palette";
import "./shell.css";
export type NavigationItem = {
  label: string;
  href: string;
  icon: LucideIcon;
  current?: boolean;
};
export type SidebarProps = {
  items: NavigationItem[];
  brand?: string;
  footer?: ReactNode;
  workspace?: ReactNode;
  collapsed?: boolean;
  onToggleCollapse?: () => void;
};
function Navigation({ items }: { items: NavigationItem[] }) {
  return (
    <nav aria-label="Workspace">
      {items.map((item) => (
        <Link
          key={item.href}
          className="nav-link"
          to={item.href}
          title={item.label}
          aria-label={item.label}
          aria-current={item.current ? "page" : undefined}
        >
          <item.icon aria-hidden="true" />
          <span className="nav-label">{item.label}</span>
        </Link>
      ))}
    </nav>
  );
}
export function Sidebar({
  items,
  brand = "SoloHQ",
  footer,
  workspace,
  collapsed = false,
  onToggleCollapse,
}: SidebarProps) {
  return (
    <aside className={cn("sidebar", collapsed && "sidebar-collapsed")}>
      <div className="flex items-center justify-between min-h-10">
        {collapsed ? (
          <button
            type="button"
            onClick={onToggleCollapse}
            title="Expand sidebar"
            aria-label="Expand sidebar"
            className="sidebar-brand cursor-pointer hover:opacity-85 transition-opacity"
          >
            <span className="sidebar-mark" aria-hidden="true">
              S
            </span>
          </button>
        ) : (
          <div className="sidebar-brand">
            <span className="sidebar-mark" aria-hidden="true">
              S
            </span>
            <span className="sidebar-wordmark">{brand}</span>
          </div>
        )}
        {onToggleCollapse && !collapsed && (
          <IconButton
            label="Collapse sidebar"
            variant="ghost"
            className="text-muted-foreground hover:text-foreground"
            onClick={onToggleCollapse}
          >
            <PanelLeft className="h-4 w-4" aria-hidden="true" />
          </IconButton>
        )}
      </div>
      {workspace && <div className="sidebar-workspace">{workspace}</div>}
      <div className="sidebar-navigation">
        <Navigation items={items} />
      </div>
      {footer}
    </aside>
  );
}
export type AppHeaderProps = {
  workspace?: ReactNode;
  actions?: ReactNode;
  navigation?: NavigationItem[];
  account?: WorkspaceAccount;
  settingsHref?: string;
  notificationsHref?: string;
  notificationsDisabledReason?: string;
  notificationsCount?: number;
  collapsed?: boolean;
  onToggleCollapse?: () => void;
  settingsMode?: boolean;
  settingsTitle?: string;
  returnToHref?: string;
  /** Record source for the global search palette; navigation entries are always searchable. */
  search?: WorkspaceSearch;
};
const SETTINGS_SECTION_NAMES: Record<string, string> = {
  profile: "Profile",
  branding: "Branding",
  general: "General Preferences",
  outlets: "Outlets & Staff",
  payments: "Counter Payment Modes",
  taxes: "Taxes & VAT",
  modules: "Apps & Features",
  accounting: "Accounting & Tally",
  security: "Security & Access",
  api: "API & Webhooks",
  data: "Data & Storage",
};

export function AppHeader({
  workspace,
  actions,
  navigation = [],
  account,
  settingsHref,
  notificationsHref,
  notificationsDisabledReason,
  notificationsCount,
  collapsed = false,
  onToggleCollapse,
  settingsMode = false,
  settingsTitle,
  search,
}: AppHeaderProps) {
  const [open, setOpen] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const location = useLocation();
  const settingsMatch = settingsMode
    ? location.pathname.match(/\/settings(?:\/([a-z0-9-]+))?/i)
    : null;
  const sectionKey = settingsMatch?.[1];
  const sectionLabel =
    settingsTitle ||
    (sectionKey
      ? SETTINGS_SECTION_NAMES[sectionKey] ??
        sectionKey.charAt(0).toUpperCase() + sectionKey.slice(1)
      : undefined);
  const firstNavigationLink = useRef<HTMLAnchorElement | null>(null);
  const disabledHint = useId();
  const current = navigation.find((item) => item.current);
  // Ctrl/Cmd+K toggles global search. It never opens over another modal dialog.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (
        !(event.ctrlKey || event.metaKey) ||
        event.altKey ||
        event.shiftKey ||
        event.key.toLowerCase() !== "k"
      )
        return;
      if (
        !searchOpen &&
        document.querySelector('[role="dialog"], [role="alertdialog"]')
      )
        return;
      event.preventDefault();
      setSearchOpen((value) => !value);
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [searchOpen]);
  return (
    <header className="sticky top-0 z-30 min-h-14 py-2 px-3 sm:px-4 lg:px-6 border-b border-border bg-background/95 backdrop-blur flex items-center justify-between gap-2 sm:gap-4 app-header">
      <div className="header-actions header-context flex items-center gap-2 min-w-0">
        {onToggleCollapse && !settingsMode && (
          <div className="hidden md:block shrink-0">
            <IconButton
              label={collapsed ? "Expand sidebar" : "Collapse sidebar"}
              variant="ghost"
              className="text-muted-foreground hover:text-foreground"
              onClick={onToggleCollapse}
            >
              <PanelLeft className="h-4 w-4" aria-hidden="true" />
            </IconButton>
          </div>
        )}
        <div className="mobile-menu shrink-0">
          <Dialog
            initialFocusRef={firstNavigationLink}
            open={open}
            onOpenChange={setOpen}
            title="Workspace navigation"
            description="Choose a workspace page."
            trigger={
              <IconButton label="Open navigation" variant="ghost">
                <Menu aria-hidden="true" />
              </IconButton>
            }
          >
            <div className="mobile-nav">
              {workspace && (
                <div className="sidebar-workspace mb-3 pb-3 border-b border-border">
                  {workspace}
                </div>
              )}
              {navigation.map((item, index) => (
                <Link
                  key={item.href}
                  ref={index === 0 ? firstNavigationLink : undefined}
                  className="nav-link"
                  to={item.href}
                  aria-current={item.current ? "page" : undefined}
                  onClick={() => setOpen(false)}
                >
                  <item.icon aria-hidden="true" />
                  {item.label}
                </Link>
              ))}
            </div>
          </Dialog>
        </div>
        {settingsMode ? (
          <div className="header-breadcrumb-item flex items-center gap-1.5 shrink-0 text-sm min-w-0">
            <span className={cn(!sectionLabel ? "header-breadcrumb-current font-semibold text-foreground" : "text-muted-foreground font-medium")}>
              Settings
            </span>
            {sectionLabel && (
              <>
                <ChevronRight className="h-3.5 w-3.5 text-muted-foreground/50 shrink-0" aria-hidden="true" />
                <span className="header-breadcrumb-current font-semibold text-foreground truncate">{sectionLabel}</span>
              </>
            )}
          </div>
        ) : (
          <div className="header-page-label text-sm flex items-center gap-1.5 min-w-0">
            <span className="text-muted-foreground font-medium hidden sm:inline">Workspace</span>
            <ChevronRight className="h-3.5 w-3.5 text-muted-foreground/50 shrink-0 hidden sm:inline" aria-hidden="true" />
            <strong className="header-breadcrumb-current font-semibold text-foreground truncate">{current?.label ?? "Overview"}</strong>
          </div>
        )}
      </div>
      <div className="header-search-slot flex-1 flex justify-center max-w-sm mx-auto min-w-0">
        <div className="hidden md:flex w-full justify-center">
          <GlobalSearchButton onOpen={() => setSearchOpen(true)} />
        </div>
        <div className="md:hidden">
          <IconButton
            label="Search workspace (Ctrl K)"
            variant="ghost"
            onClick={() => setSearchOpen(true)}
          >
            <Search className="h-4 w-4" aria-hidden="true" />
          </IconButton>
        </div>
        <CommandPalette
          open={searchOpen}
          onOpenChange={setSearchOpen}
          navigation={navigation}
          search={search}
        />
      </div>
      <div className="header-actions header-utilities flex items-center gap-1.5 sm:gap-2 shrink-0">
        {actions}
        {workspace && (
          <div className="header-workspace min-w-0 hidden md:block">{workspace}</div>
        )}
        {settingsHref && !settingsMode && (
          <Link
            className={cn(
              "header-utility-link",
              current?.href.includes("/settings") && "header-utility-active",
            )}
            to={settingsHref}
            aria-label="Workspace settings"
            title="Workspace settings"
            aria-current={
              current?.href.includes("/settings") ? "page" : undefined
            }
          >
            <Settings aria-hidden="true" />
          </Link>
        )}
        {notificationsHref ? (
          <Link
            className={cn(
              "header-utility-link relative",
              location.pathname.endsWith("/notifications") &&
                "header-utility-active",
            )}
            to={notificationsHref}
            aria-label={
              notificationsCount && notificationsCount > 0
                ? `Notifications (${notificationsCount} pending)`
                : "Notifications"
            }
            title="Client notification drafts & queue"
            aria-current={
              location.pathname.endsWith("/notifications") ? "page" : undefined
            }
          >
            <Bell aria-hidden="true" />
            {notificationsCount !== undefined && notificationsCount > 0 && (
              <span
                className="absolute -top-0.5 -right-0.5 inline-flex min-w-4 min-h-4 items-center justify-center rounded-full bg-primary px-1 text-xs font-semibold text-primary-foreground"
                aria-hidden="true"
              >
                {notificationsCount > 99 ? "99+" : notificationsCount}
              </span>
            )}
          </Link>
        ) : notificationsDisabledReason ? (
          <span
            className="header-disabled-utility"
            title={notificationsDisabledReason}
          >
            <IconButton
              label="Notifications"
              variant="ghost"
              disabled
              aria-describedby={disabledHint}
            >
              <Bell aria-hidden="true" />
            </IconButton>
            <span id={disabledHint} className="sr-only">
              {notificationsDisabledReason}
            </span>
          </span>
        ) : null}
        {account ? <AccountMenu account={account} /> : <ThemeControl />}
      </div>
    </header>
  );
}
const wideWorkspaceQuery = "(min-width: 1100px)";
function subscribeWorkspacePlacement(onChange: () => void) {
  const media = window.matchMedia(wideWorkspaceQuery);
  media.addEventListener("change", onChange);
  return () => media.removeEventListener("change", onChange);
}
function workspaceInSidebar() {
  return (
    typeof window !== "undefined" &&
    window.matchMedia(wideWorkspaceQuery).matches
  );
}
export type AppShellProps = {
  children: ReactNode;
  navigation: NavigationItem[];
  workspace: ReactNode;
  headerActions?: ReactNode;
  sidebarFooter?: ReactNode;
  /** Temporarily collapse navigation without replacing the saved workspace preference. */
  compactSidebar?: boolean;
  /** Dedicated settings workspace: operational nav is hidden for a focused configuration experience. */
  settingsMode?: boolean;
  settingsTitle?: string;
  returnToHref?: string;
} & Pick<
  AppHeaderProps,
  | "account"
  | "settingsHref"
  | "notificationsHref"
  | "notificationsDisabledReason"
  | "notificationsCount"
  | "search"
>;
export function AppShell({
  children,
  navigation,
  workspace,
  headerActions,
  sidebarFooter,
  compactSidebar = false,
  settingsMode = false,
  settingsTitle,
  returnToHref,
  account,
  settingsHref,
  notificationsHref,
  notificationsDisabledReason,
  notificationsCount,
  search,
}: AppShellProps) {
  const [savedCollapsed, setSavedCollapsed] = useState(() => {
    if (typeof window === "undefined") return false;
    try {
      return localStorage.getItem("solohq_sidebar_collapsed") === "true";
    } catch {
      return false;
    }
  });

  const [temporarySidebar, setTemporarySidebar] = useState({
    compact: compactSidebar,
    collapsed: true,
  });
  // Reset the temporary override on entering/leaving Settings, before committing the layout.
  if (temporarySidebar.compact !== compactSidebar) {
    setTemporarySidebar({ compact: compactSidebar, collapsed: true });
  }
  const collapsed = compactSidebar
    ? temporarySidebar.collapsed
    : savedCollapsed;

  const toggleCollapse = () => {
    if (compactSidebar) {
      setTemporarySidebar({ compact: true, collapsed: !collapsed });
      return;
    }
    setSavedCollapsed((prev) => {
      const next = !prev;
      try {
        localStorage.setItem("solohq_sidebar_collapsed", String(next));
      } catch {
        // storage denial ignored
      }
      return next;
    });
  };

  const wide = useSyncExternalStore(
    subscribeWorkspacePlacement,
    workspaceInSidebar,
    () => false,
  );
  return (
    <>
      <a href="#main-content" className="skip-link">
        Skip to content
      </a>
      <div
        className={cn(
          "app-shell",
          settingsMode && "settings-shell",
          collapsed && !settingsMode && "sidebar-collapsed",
        )}
      >
        {!settingsMode && (
          <Sidebar
            items={navigation}
            footer={sidebarFooter}
            workspace={wide && !collapsed ? workspace : undefined}
            collapsed={collapsed}
            onToggleCollapse={toggleCollapse}
          />
        )}
        <div className="shell-main">
          <AppHeader
            workspace={wide && !collapsed && !settingsMode ? undefined : workspace}
            actions={headerActions}
            navigation={navigation}
            account={account}
            settingsHref={settingsHref}
            notificationsHref={notificationsHref}
            notificationsDisabledReason={notificationsDisabledReason}
            notificationsCount={notificationsCount}
            collapsed={collapsed}
            onToggleCollapse={toggleCollapse}
            settingsMode={settingsMode}
            settingsTitle={settingsTitle}
            returnToHref={returnToHref}
            search={search}
          />
          <OfflineBanner />
          <main id="main-content" tabIndex={-1}>
            {children}
          </main>
        </div>
      </div>
    </>
  );
}
