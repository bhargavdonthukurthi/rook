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
  Bell,
  ChevronDown,
  ChevronRight,
  LogOut,
  Menu,
  Settings,
  PanelLeft,
  type LucideIcon,
} from "lucide-react";
import {
  Button,
  Dialog,
  IconButton,
  Select,
  useTheme,
  cn,
} from "../design-system";
export type NavigationItem = {
  label: string;
  href: string;
  icon: LucideIcon;
  current?: boolean;
};
export type WorkspaceAccount = {
  name: string;
  role: string;
  organizationsHref: string;
  onSignOut: () => void;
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
function ThemeControl({ showLabel = false }: { showLabel?: boolean }) {
  const { preference, setPreference } = useTheme();
  const id = useId();
  return (
    <label className="theme-control" htmlFor={id}>
      <span className={showLabel ? undefined : "sr-only"}>Theme</span>
      <Select
        id={id}
        aria-label="Theme"
        value={preference}
        onChange={(event) =>
          setPreference(event.target.value as "system" | "light" | "dark")
        }
      >
        <option value="system">System theme</option>
        <option value="light">Light theme</option>
        <option value="dark">Dark theme</option>
      </Select>
    </label>
  );
}
function AccountMenu({ account }: { account: WorkspaceAccount }) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const firstLink = useRef<HTMLAnchorElement>(null);
  const id = useId();
  const close = () => {
    setOpen(false);
    trigger.current?.focus();
  };
  useEffect(() => {
    if (!open) return;
    firstLink.current?.focus();
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        setOpen(false);
        trigger.current?.focus();
      }
    };
    const onPointerDown = (event: PointerEvent) => {
      if (
        event.target instanceof Node &&
        !root.current?.contains(event.target)
      ) {
        setOpen(false);
        // Return focus only if it would otherwise remain in the removed disclosure.
        if (root.current?.contains(document.activeElement))
          trigger.current?.focus();
      }
    };
    document.addEventListener("keydown", onKeyDown);
    document.addEventListener("pointerdown", onPointerDown);
    return () => {
      document.removeEventListener("keydown", onKeyDown);
      document.removeEventListener("pointerdown", onPointerDown);
    };
  }, [open]);
  const initials = account.name
    .trim()
    .split(/\s+/)
    .slice(0, 2)
    .map((part) => Array.from(part)[0] ?? "")
    .join("")
    .toUpperCase();
  return (
    <div
      className="account-control"
      ref={root}
      onBlur={(event) => {
        if (
          event.relatedTarget instanceof Node &&
          !event.currentTarget.contains(event.relatedTarget)
        )
          setOpen(false);
      }}
    >
      <Button
        ref={trigger}
        variant="ghost"
        className="account-trigger"
        aria-label="Account menu"
        aria-expanded={open}
        aria-controls={id}
        onClick={() => setOpen((value) => !value)}
      >
        <span className="account-avatar" aria-hidden="true">
          {initials}
        </span>
        <ChevronDown className="account-chevron" aria-hidden="true" />
      </Button>
      {open && (
        <div
          id={id}
          className="account-menu"
          role="region"
          aria-label="Account menu"
        >
          <div className="account-identity">
            <strong>{account.name}</strong>
            <span>{account.role}</span>
          </div>
          <Link ref={firstLink} to={account.organizationsHref} onClick={close}>
            All organizations
          </Link>
          <div className="account-theme">
            <ThemeControl showLabel />
          </div>
          <Button
            variant="ghost"
            className="account-sign-out"
            onClick={() => {
              close();
              account.onSignOut();
            }}
          >
            <LogOut aria-hidden="true" />
            Sign out
          </Button>
        </div>
      )}
    </div>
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
}: AppHeaderProps) {
  const [open, setOpen] = useState(false);
  const firstNavigationLink = useRef<HTMLAnchorElement | null>(null);
  const disabledHint = useId();
  const current = navigation.find((item) => item.current);
  return (
    <header className="app-header">
      <div className="header-actions header-context">
        {onToggleCollapse && (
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
          <div className="header-workspace">{workspace}</div>
        ) : (
          <div className="header-page-label">
            <span>Workspace</span>
            <ChevronRight aria-hidden="true" />
            <strong>{current?.label ?? "Overview"}</strong>
          </div>
        )}
      </div>
      <div className="header-actions header-utilities">
        {actions}
        {settingsHref && (
          <Link
            className="header-utility-link"
            to={settingsHref}
            aria-label="Workspace settings"
            title="Workspace settings"
          >
            <Settings aria-hidden="true" />
          </Link>
        )}
        {notificationsHref ? (
          <Link
            className="header-utility-link"
            to={notificationsHref}
            aria-label="Notifications"
            title="Notifications"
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
} & Pick<
  AppHeaderProps,
  | "account"
  | "settingsHref"
  | "notificationsHref"
  | "notificationsDisabledReason"
>;
export function AppShell({
  children,
  navigation,
  workspace,
  headerActions,
  sidebarFooter,
  compactSidebar = false,
  account,
  settingsHref,
  notificationsHref,
  notificationsDisabledReason,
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
      <div className={cn("app-shell", collapsed && "sidebar-collapsed")}>
        <Sidebar
          items={navigation}
          footer={sidebarFooter}
          workspace={wide && !collapsed ? workspace : undefined}
          collapsed={collapsed}
          onToggleCollapse={toggleCollapse}
        />
        <div className="shell-main">
          <AppHeader
            workspace={wide && !collapsed ? undefined : workspace}
            actions={headerActions}
            navigation={navigation}
            account={account}
            settingsHref={settingsHref}
            notificationsHref={notificationsHref}
            notificationsDisabledReason={notificationsDisabledReason}
            collapsed={collapsed}
            onToggleCollapse={toggleCollapse}
          />
          <main id="main-content" tabIndex={-1}>
            {children}
          </main>
        </div>
      </div>
    </>
  );
}
