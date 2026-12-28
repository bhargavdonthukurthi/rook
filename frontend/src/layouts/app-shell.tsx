import { Link, useLocation } from "react-router-dom";
import {
  createContext,
  useCallback,
  useContext,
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
  X,
  type LucideIcon,
} from "lucide-react";
import {
  Dialog,
  IconButton,
  ListingSearchProvider,
  TextTooltip,
  cn,
  useListingSearch,
} from "../design-system";
import {
  AccountMenu,
  GlobalSearchButton,
  HeaderListingSearch,
  OfflineBanner,
  ThemeControl,
  type WorkspaceAccount,
} from "./global-header";
import {
  CommandPalette,
  type SearchContextMeta,
  type WorkspaceSearch,
} from "./command-palette";
import "./shell.css";
export type NavigationGroup =
  | "overview"
  | "work"
  | "retail"
  | "people"
  | "documents"
  | "admin"
  | "insights"
  | "utility";

export type NavigationItem = {
  label: string;
  href: string;
  icon: LucideIcon;
  current?: boolean;
  group?: NavigationGroup;
};
export type SidebarProps = {
  items: NavigationItem[];
  brand?: string;
  footer?: ReactNode;
  workspace?: ReactNode;
  collapsed?: boolean;
  onToggleCollapse?: () => void;
};

const tabletCompactQuery = "(max-width: 1099px) and (min-width: 840px)";
function subscribeTabletCompact(onChange: () => void) {
  const media = window.matchMedia(tabletCompactQuery);
  media.addEventListener("change", onChange);
  return () => media.removeEventListener("change", onChange);
}
function isTabletCompact() {
  return (
    typeof window !== "undefined" &&
    window.matchMedia(tabletCompactQuery).matches
  );
}

function subscribeDocumentDir(onChange: () => void) {
  const observer = new MutationObserver(onChange);
  observer.observe(document.documentElement, {
    attributes: true,
    attributeFilter: ["dir"],
  });
  return () => observer.disconnect();
}
function isDocumentRtl() {
  return (
    typeof document !== "undefined" &&
    (document.documentElement.dir === "rtl" ||
      getComputedStyle(document.documentElement).direction === "rtl")
  );
}

function groupNavigationItems(items: NavigationItem[]) {
  const groups: Array<{ key: string; items: NavigationItem[] }> = [];
  for (const item of items) {
    const groupKey = item.group ?? "default";
    const last = groups[groups.length - 1];
    if (last && last.key === groupKey) {
      last.items.push(item);
    } else {
      groups.push({ key: groupKey, items: [item] });
    }
  }
  return groups;
}

function NavDestination({
  item,
  showTooltip,
  tooltipSide,
}: {
  item: NavigationItem;
  showTooltip: boolean;
  tooltipSide: "left" | "right";
}) {
  const link = (
    <Link
      className="nav-link"
      to={item.href}
      aria-label={item.label}
      aria-current={item.current ? "page" : undefined}
    >
      <item.icon aria-hidden="true" />
      <span className="nav-label">{item.label}</span>
    </Link>
  );
  if (!showTooltip) return link;
  return (
    <TextTooltip text={item.label} side={tooltipSide} sideOffset={8}>
      {link}
    </TextTooltip>
  );
}

function Navigation({
  items,
  showTooltips,
  tooltipSide,
}: {
  items: NavigationItem[];
  showTooltips: boolean;
  tooltipSide: "left" | "right";
}) {
  const mainItems = items.filter((item) => item.group !== "utility");
  const utilityItems = items.filter((item) => item.group === "utility");
  const groups = groupNavigationItems(mainItems);
  return (
    <nav aria-label="Workspace" className="sidebar-nav">
      <div className="sidebar-navigation">
        {groups.map((group, index) => (
          <div key={`${group.key}-${index}`} className="sidebar-nav-section">
            {index > 0 && (
              <div className="sidebar-nav-separator" aria-hidden="true" />
            )}
            <div className="sidebar-nav-group">
              {group.items.map((item) => (
                <NavDestination
                  key={item.href}
                  item={item}
                  showTooltip={showTooltips}
                  tooltipSide={tooltipSide}
                />
              ))}
            </div>
          </div>
        ))}
      </div>
      {utilityItems.length > 0 && (
        <div className="sidebar-utility">
          <div className="sidebar-nav-group">
            {utilityItems.map((item) => (
              <NavDestination
                key={item.href}
                item={item}
                showTooltip={showTooltips}
                tooltipSide={tooltipSide}
              />
            ))}
          </div>
        </div>
      )}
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
  const isRtl = useSyncExternalStore(
    subscribeDocumentDir,
    isDocumentRtl,
    () => false,
  );
  const tooltipSide = isRtl ? "left" : "right";
  const tabletCompact = useSyncExternalStore(
    subscribeTabletCompact,
    isTabletCompact,
    () => false,
  );
  const showTooltips = collapsed || tabletCompact;
  return (
    <aside className={cn("sidebar", collapsed && "sidebar-collapsed")}>
      <div className="flex items-center justify-between min-h-10 sidebar-header-row">
        {collapsed ? (
          <TextTooltip
            text="Expand sidebar"
            side={tooltipSide}
            sideOffset={8}
          >
            <button
              type="button"
              onClick={onToggleCollapse}
              aria-label="Expand sidebar"
              className="sidebar-brand cursor-pointer hover:opacity-85 transition-opacity"
            >
              <span className="sidebar-mark" aria-hidden="true">
                S
              </span>
            </button>
          </TextTooltip>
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
      <Navigation
        items={items}
        showTooltips={showTooltips}
        tooltipSide={tooltipSide}
      />
      {footer}
    </aside>
  );
}
type BreadcrumbLabelSetter = (label: string | null) => void;
const BreadcrumbLabelContext = createContext<BreadcrumbLabelSetter | null>(null);

/** Registers a human-readable reference (e.g. "INV-0013") for the numeric segment of the header breadcrumb. */
export function useBreadcrumbLabel(label?: string | null) {
  const setLabel = useContext(BreadcrumbLabelContext);
  const trimmed = label?.trim() || null;
  useEffect(() => {
    if (!setLabel) return;
    setLabel(trimmed);
    return () => setLabel(null);
  }, [setLabel, trimmed]);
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
  /** Human-readable label for a numeric record segment in the contextual breadcrumb. */
  breadcrumbLabel?: string | null;
  /** Record source for the global search palette; navigation entries are always searchable. */
  search?: WorkspaceSearch;
  /** Authoritative contextual search descriptor resolved from the module registry. */
  searchContext?: SearchContextMeta | null;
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
  breadcrumbLabel,
  search,
  searchContext,
}: AppHeaderProps) {
  const [open, setOpen] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const [paletteScope, setPaletteScope] = useState<"module" | "all">("all");
  const [mobileSearchOpen, setMobileSearchOpen] = useState(false);
  const mobileSearchInputRef = useRef<HTMLInputElement>(null);
  const mobileSearchTriggerRef = useRef<HTMLButtonElement>(null);
  const mobileSearchPanelId = useId();
  const location = useLocation();
  const listingSearch = useListingSearch();
  const openPalette = (scope: "module" | "all") => {
    setPaletteScope(scope);
    setSearchOpen(true);
  };
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setMobileSearchOpen(false);
  }, [location.pathname]);
  useEffect(() => {
    if (mobileSearchOpen) {
      mobileSearchInputRef.current?.focus();
    }
  }, [mobileSearchOpen]);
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
  const isDeeperRoute =
    !settingsMode &&
    Boolean(current) &&
    location.pathname.replace(/\/+$/, "") !== current!.href.replace(/\/+$/, "");
  const contextualLabel = searchContext?.label ?? listingSearch?.label;
  const paletteButtonLabel =
    searchContext?.supportsPaletteScope && searchContext.label
      ? searchContext.label
      : "Search workspace";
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
      if (!searchOpen) {
        setPaletteScope(
          !listingSearch && searchContext?.supportsPaletteScope
            ? "module"
            : "all",
        );
      }
      setSearchOpen((value) => !value);
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [searchOpen, listingSearch, searchContext?.supportsPaletteScope]);
  return (
    <header className="sticky top-0 z-30 border-b border-border bg-background/95 backdrop-blur app-header-shell">
      <div className="min-h-12 px-3 sm:px-4 lg:px-6 flex items-center justify-between gap-2 sm:gap-3 app-header">
      <div className="header-actions header-context flex items-center gap-2 min-w-0">
        {onToggleCollapse && !settingsMode && collapsed && (
          <div className="hidden md:block shrink-0">
            <IconButton
              label="Expand sidebar"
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
        ) : isDeeperRoute && current ? (() => {
          const rest = location.pathname
            .slice(current.href.length)
            .split("/")
            .filter(Boolean);
          const formatSegment = (seg: string) => {
            if (seg === "new") return "New";
            if (seg === "edit") return "Edit";
            if (seg === "compose-email") return "Compose email";
            if (seg === "recurring") return "Recurring";
            if (seg === "compose") return "Write a letter";
            if (/^\d+$/.test(seg)) return breadcrumbLabel || `#${seg}`;
            return seg
              .replace(/[-_]+/g, " ")
              .replace(/\b\w/g, (c) => c.toUpperCase());
          };
          return (
            <nav
              aria-label="Breadcrumb"
              className="header-page-label text-sm flex items-center gap-1.5 min-w-0"
            >
              <Link
                to={current.href}
                className="header-breadcrumb-link font-medium text-muted-foreground hover:text-foreground truncate"
              >
                {current.label}
              </Link>
              {rest.slice(0, 3).map((seg, idx) => {
                const isLast = idx === Math.min(rest.length, 3) - 1;
                return (
                  <span key={`${seg}-${idx}`} className="flex items-center gap-1.5 min-w-0">
                    <ChevronRight
                      className="h-3.5 w-3.5 text-muted-foreground/50 shrink-0"
                      aria-hidden="true"
                    />
                    <span
                      className={cn(
                        "truncate",
                        isLast
                          ? "header-breadcrumb-current font-semibold text-foreground"
                          : "font-medium text-muted-foreground",
                      )}
                    >
                      {formatSegment(seg)}
                    </span>
                  </span>
                );
              })}
            </nav>
          );
        })() : null}
      </div>
      <div className="header-search-slot flex-1 flex justify-center max-w-md mx-auto min-w-0">
        <div className="hidden md:flex w-full justify-center">
          {listingSearch ? (
            <HeaderListingSearch
              label={contextualLabel ?? listingSearch.label}
              value={listingSearch.value}
              onChange={listingSearch.onChange}
              onOpenWorkspaceSearch={() => openPalette("all")}
            />
          ) : (
            <GlobalSearchButton
              label={paletteButtonLabel}
              onOpen={() =>
                openPalette(
                  searchContext?.supportsPaletteScope ? "module" : "all",
                )
              }
            />
          )}
        </div>
        <div className="md:hidden">
          <IconButton
            ref={mobileSearchTriggerRef}
            label={
              listingSearch
                ? contextualLabel ?? listingSearch.label
                : `${paletteButtonLabel} (Ctrl K)`
            }
            variant="ghost"
            aria-expanded={listingSearch ? mobileSearchOpen : undefined}
            aria-controls={listingSearch ? mobileSearchPanelId : undefined}
            onClick={() => {
              if (listingSearch) {
                setMobileSearchOpen((value) => !value);
              } else {
                openPalette(
                  searchContext?.supportsPaletteScope ? "module" : "all",
                );
              }
            }}
          >
            {listingSearch && mobileSearchOpen ? (
              <X className="h-4 w-4" aria-hidden="true" />
            ) : (
              <Search className="h-4 w-4" aria-hidden="true" />
            )}
          </IconButton>
        </div>
        <CommandPalette
          open={searchOpen}
          onOpenChange={setSearchOpen}
          navigation={navigation}
          search={search}
          context={searchContext}
          initialScope={paletteScope}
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
      </div>
      {listingSearch && mobileSearchOpen && (
        // eslint-disable-next-line jsx-a11y/no-noninteractive-element-interactions
        <div
          id={mobileSearchPanelId}
          role="search"
          className="md:hidden header-mobile-search-bar"
          onKeyDown={(event) => {
            if (event.key === "Escape") {
              event.preventDefault();
              setMobileSearchOpen(false);
              mobileSearchTriggerRef.current?.focus();
            }
          }}
        >
          <HeaderListingSearch
            inputRef={mobileSearchInputRef}
            label={contextualLabel ?? listingSearch.label}
            value={listingSearch.value}
            onChange={listingSearch.onChange}
            onOpenWorkspaceSearch={() => {
              setMobileSearchOpen(false);
              openPalette("all");
            }}
          />
        </div>
      )}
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
  | "searchContext"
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
  searchContext,
}: AppShellProps) {
  const location = useLocation();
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
  const [breadcrumbEntry, setBreadcrumbEntry] = useState<{
    pathname: string;
    label: string;
  } | null>(null);
  const setBreadcrumbLabel = useCallback((label: string | null) => {
    const pathname = location.pathname;
    setBreadcrumbEntry((prev) => {
      if (!label) return prev?.pathname === pathname ? null : prev;
      if (prev?.pathname === pathname && prev.label === label) return prev;
      return { pathname, label };
    });
  }, [location.pathname]);
  const activeBreadcrumbLabel =
    breadcrumbEntry?.pathname === location.pathname
      ? breadcrumbEntry.label
      : null;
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
        <ListingSearchProvider scopeKey={location.pathname}>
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
            breadcrumbLabel={activeBreadcrumbLabel}
            search={search}
            searchContext={searchContext}
          />
          <OfflineBanner />
          <BreadcrumbLabelContext.Provider value={setBreadcrumbLabel}>
            <main id="main-content" tabIndex={-1}>
              {children}
            </main>
          </BreadcrumbLabelContext.Provider>
        </div>
        </ListingSearchProvider>
      </div>
    </>
  );
}
