import { Link } from "react-router-dom";
import { useState, useRef, type ReactNode } from "react";
import { Menu, type LucideIcon } from "lucide-react";
import { Dialog, IconButton, Select, useTheme } from "../design-system";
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
export function Sidebar({ items, brand = "SoloHQ", footer }: SidebarProps) {
  return (
    <aside className="sidebar">
      <div className="sidebar-brand">
        <span className="sidebar-mark" aria-hidden="true">
          S
        </span>
        <span className="sidebar-wordmark">{brand}</span>
      </div>
      <div className="sidebar-navigation">
        <Navigation items={items} />
      </div>
      {footer}
    </aside>
  );
}
export type AppHeaderProps = {
  workspace: ReactNode;
  actions?: ReactNode;
  navigation?: NavigationItem[];
};
export function AppHeader({
  workspace,
  actions,
  navigation = [],
}: AppHeaderProps) {
  const { preference, setPreference } = useTheme();
  const [open, setOpen] = useState(false);
  const firstNavigationLink = useRef<HTMLAnchorElement | null>(null);
  return (
    <header className="app-header">
      <div className="header-actions">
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
                  onClick={() => {
                    setOpen(false);
                  }}
                >
                  <item.icon aria-hidden="true" />
                  {item.label}
                </Link>
              ))}
            </div>
          </Dialog>
        </div>
        <div className="header-workspace">{workspace}</div>
      </div>
      <div className="header-actions">
        {actions}
        <label htmlFor="theme-preference">
          <span className="sr-only">Theme</span>
          <Select
            id="theme-preference"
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
      </div>
    </header>
  );
}
export type AppShellProps = {
  children: ReactNode;
  navigation: NavigationItem[];
  workspace: ReactNode;
  headerActions?: ReactNode;
  sidebarFooter?: ReactNode;
};
export function AppShell({
  children,
  navigation,
  workspace,
  headerActions,
  sidebarFooter,
}: AppShellProps) {
  return (
    <>
      <a href="#main-content" className="skip-link">
        Skip to content
      </a>
      <div className="app-shell">
        <Sidebar items={navigation} footer={sidebarFooter} />
        <div className="shell-main">
          <AppHeader
            workspace={workspace}
            actions={headerActions}
            navigation={navigation}
          />
          <main id="main-content" tabIndex={-1}>
            {children}
          </main>
        </div>
      </div>
    </>
  );
}
