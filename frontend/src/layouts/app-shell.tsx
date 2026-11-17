import { Link } from "react-router-dom";
import {
  useState,
  useRef,
  useEffect,
  useId,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import {
  ArrowLeft,
  Bell,
  ChevronRight,
  Menu,
  Settings,
  PanelLeft,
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
      <div className="flex items-center justify-between min-h-[40px]">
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
            className="h-8 w-8 text-muted-foreground hover:text-foreground"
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
  collapsed?: boolean;
  onToggleCollapse?: () => void;
  settingsMode?: boolean;
  returnToHref?: string;
  /** Record source for the global search palette; navigation entries are always searchable. */
  search?: WorkspaceSearch;
};
export function AppHeader({
  workspace,
  actions,
  navigation = [],
  account,
  settingsHref,
  notificationsHref,
  notificationsDisabledReason,
  collapsed = false,
  onToggleCollapse,
  settingsMode = false,
  returnToHref,
  search,
}: AppHeaderProps) {
  const [open, setOpen] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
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
    <header className="app-header">
      <div className="header-actions header-context">
        {onToggleCollapse && !settingsMode && (
          <div className="hidden md:block">
            <IconButton
              label={collapsed ? "Expand sidebar" : "Collapse sidebar"}
              variant="ghost"
              className="h-8 w-8 text-muted-foreground hover:text-foreground"
              onClick={onToggleCollapse}
            >
              <PanelLeft className="h-4 w-4" aria-hidden="true" />
            </IconButton>
          </div>
        )}
        <div className="mobile-menu">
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
        {workspace ? (
          <div className="header-workspace-breadcrumb">
            <div className="header-workspace">{workspace}</div>
            {settingsMode ? (
              <div className="header-breadcrumb-item">
                <ChevronRight className="h-4 w-4 text-muted" aria-hidden="true" />
                <span className="header-breadcrumb-current">Settings</span>
                {returnToHref && (
                  <Link
                    to={returnToHref}
                    className="header-back-link"
                    title="Back to workspace"
                  >
                    <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>Back to workspace</span>
                  </Link>
                )}
              </div>
            ) : current ? (
              <div className="header-breadcrumb-item">
                <ChevronRight className="h-4 w-4 text-muted" aria-hidden="true" />
                <span className="header-breadcrumb-current">{current.label}</span>
              </div>
            ) : null}
          </div>
        ) : settingsMode ? (
          <div className="header-page-label">
            <span>Settings</span>
            {returnToHref && (
              <Link to={returnToHref} className="header-back-link" title="Back to workspace">
                <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Back to workspace</span>
              </Link>
            )}
          </div>
        ) : (
          <div className="header-page-label">
            <span>Workspace</span>
            <ChevronRight aria-hidden="true" />
            <strong>{current?.label ?? "Overview"}</strong>
          </div>
        )}
      </div>
      <div className="header-search-slot">
        <GlobalSearchButton onOpen={() => setSearchOpen(true)} />
        <CommandPalette
          open={searchOpen}
          onOpenChange={setSearchOpen}
          navigation={navigation}
          search={search}
        />
      </div>
      <div className="header-actions header-utilities">
        {actions}
        {settingsHref && (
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
            className="header-utility-link"
            to={notificationsHref}
            aria-label="Notifications"
            title="Client notification drafts & queue"
          >
            <Bell aria-hidden="true" />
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
  returnToHref?: string;
} & Pick<
  AppHeaderProps,
  | "account"
  | "settingsHref"
  | "notificationsHref"
  | "notificationsDisabledReason"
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
  returnToHref,
  account,
  settingsHref,
  notificationsHref,
  notificationsDisabledReason,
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
            collapsed={collapsed}
            onToggleCollapse={toggleCollapse}
            settingsMode={settingsMode}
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
