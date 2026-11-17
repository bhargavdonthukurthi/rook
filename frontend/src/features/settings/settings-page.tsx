import "../../design-system/settings.css";
import { Link, useParams, useNavigate } from "react-router-dom";
import { useId, useState } from "react";
import {
  ArrowLeft,
  Building2,
  Palette,
  SlidersHorizontal,
  LayoutGrid,
  Receipt,
  ShieldCheck,
  Bell,
  KeyRound,
  Database,
  Store,
  CreditCard,
  FileSpreadsheet,
  Menu,
} from "lucide-react";
import { SettingsLayout } from "../../layouts";
import {
  Button,
  EmptyState,
  InlineAlert,
  SearchBar,
  Select,
  Sheet,
  SheetTrigger,
  SheetContent,
  SheetHeader,
  SheetTitle,
  SheetDescription,
  buttonVariants,
  cn,
} from "../../design-system";
import { useWorkspace } from "../../app/workspace-context";
import { canEditRecords, canManage } from "../../auth/permissions";
import type { Role } from "../../api/contracts";
import {
  ProfileSection,
  PreferencesSection,
  BrandingSection,
} from "./organization-sections";
import { TaxesSection, ModulesSection } from "./taxes-modules";
import { RetailPreferenceSections } from "./retail-settings-sections";
import { OutletsStaffSection } from "./outlets-staff-section";
import { PaymentModesSection } from "./payment-modes-section";
import { AccountingSection } from "./accounting-section";
import { ApiKeysSection } from "./api-keys";
import { NotificationsSection, SecuritySection } from "./activity-sections";
import { DataSection } from "./data-section";

type NavItem = {
  id: string;
  label: string;
  subtitle: string;
  icon: typeof Building2;
  /** Role gate for the nav only; the backend stays authoritative for every request. */
  allowed?: (role: Role) => boolean;
  /** Modules required for this settings section. If specified, at least one must be enabled in the organization. */
  requiredModules?: readonly string[];
  /** Keywords for deep in-page search. */
  keywords?: string;
};

type NavGroup = {
  title: string;
  items: readonly NavItem[];
};

const navigationGroups: readonly NavGroup[] = [
  {
    title: "Organization",
    items: [
      {
        id: "profile",
        label: "Organization Profile",
        subtitle:
          "Company legal name, tax registration & physical headquarters",
        icon: Building2,
        keywords:
          "legal company name registration trn vat gst headquarters address country timezone identity structure cr licence commercial register",
      },
      {
        id: "branding",
        label: "Branding & Assets",
        subtitle: "Logos, official seals, signatures & PDF templates",
        icon: Palette,
        keywords:
          "branding logo stamp seal signature theme color brand assets pdf document template accent arabic letterhead preview styling",
      },
      {
        id: "general",
        label: "General Preferences",
        subtitle: "Document numbering, work week & settlement bank details",
        icon: SlidersHorizontal,
        keywords:
          "general preferences currency timezone date format numbering series prefix symbol round off bank settlement iban swift",
      },
    ],
  },
  {
    title: "Sales & Operations",
    items: [
      {
        id: "outlets",
        label: "Outlets & Staff",
        subtitle: "Store locations, billing counters & sales attendants",
        icon: Store,
        requiredModules: [
          "sales",
          "customer_accounts",
          "price_book",
          "inventory",
          "goods_ledger",
        ],
        keywords:
          "outlets staff branches registers counter cashier pos store location attendants physical counter sales",
      },
      {
        id: "payments",
        label: "Payment Modes",
        subtitle: "Accepted payment channels & counter default methods",
        icon: CreditCard,
        requiredModules: ["payments", "invoices", "sales", "customer_accounts"],
        keywords:
          "payment modes bank accounts upi cash card methods transfer settlement gateway check channels",
      },
      {
        id: "taxes",
        label: "Taxes & VAT",
        subtitle: "Standard tax rates, default VAT/GST & calculation rules",
        icon: Receipt,
        keywords:
          "taxes vat tax rates rules gst exemptions fta zatca 5% 15% 18% calculation taxable",
      },
    ],
  },
  {
    title: "Workspace",
    items: [
      {
        id: "modules",
        label: "Modules & Features",
        subtitle: "Industry preset bundles & modular capabilities",
        icon: LayoutGrid,
        keywords:
          "modules features enable disable presets toggle capabilities retail agency subcontracting custom services add-ons",
      },
      {
        id: "accounting",
        label: "Accounting & Tally",
        subtitle: "Tally Prime XML & Daybook Excel export for CA audit",
        icon: FileSpreadsheet,
        allowed: canManage,
        requiredModules: ["invoices", "sales", "payments", "customer_accounts"],
        keywords:
          "accounting tally prime xml export ledger mapping sync daybook ca audit chartered accountant erp",
      },
    ],
  },
  {
    title: "Administration",
    items: [
      {
        id: "security",
        label: "Security & Access",
        subtitle: "Tamper-evident audit trail & compliance activity log",
        icon: ShieldCheck,
        allowed: canManage,
        keywords:
          "security access audit log sessions activity tamper-evident compliance trace logs actors",
      },
      {
        id: "notifications",
        label: "Notifications",
        subtitle:
          "Client email & SMS drafts, customer receipts & automated outbox",
        icon: Bell,
        allowed: canEditRecords,
        requiredModules: [
          "invoices",
          "quotes",
          "sales",
          "customer_accounts",
          "clients",
        ],
        keywords:
          "notifications email sms drafts receipts outbox automation delivery alerts customer messages",
      },
    ],
  },
  {
    title: "Developer tools",
    items: [
      {
        id: "api",
        label: "Integrations & API",
        subtitle: "Scoped programmatic API tokens & developer access",
        icon: KeyRound,
        allowed: canManage,
        keywords:
          "api tokens integrations keys developer webhooks endpoints rest programmatic access secret",
      },
      {
        id: "data",
        label: "Data & Export",
        subtitle: "Full workspace JSON export & organization lifecycle",
        icon: Database,
        allowed: (role) => role === "owner",
        keywords:
          "data export json backup download lifecycle offboarding archive purge wipe danger",
      },
    ],
  },
];

const allNavItems = navigationGroups.flatMap((g) => g.items);

/** Legacy and alternative route names that still resolve to a section. */
const sectionAliases: Readonly<Record<string, string>> = {
  org_profile: "profile",
  integrations: "api",
  data_export: "data",
  preferences: "general",
  counters: "outlets",
  salespersons: "outlets",
  sales_outlets: "outlets",
  tally: "accounting",
  daybook: "accounting",
};

/** The section search appears once the nav is long enough to scan. */
const SEARCH_MIN_SECTIONS = 8;

const isSectionAvailable = (
  item: NavItem | undefined,
  modules: readonly string[],
) => {
  if (!item || !item.requiredModules || item.requiredModules.length === 0)
    return true;
  return item.requiredModules.some((id) => modules.includes(id));
};

const isAllowed = (item: NavItem, role: Role, modules: readonly string[]) => {
  const roleAllowed = item.allowed ? item.allowed(role) : true;
  const moduleAllowed = isSectionAvailable(item, modules);
  return roleAllowed && moduleAllowed;
};

export default function SettingsPage() {
  const { section: raw = "profile" } = useParams();
  const section = sectionAliases[raw] ?? raw;
  const { context, role, modules = [] } = useWorkspace();
  const navigate = useNavigate();
  const selectorId = useId();
  const [query, setQuery] = useState("");
  const [mobileNavOpen, setMobileNavOpen] = useState(false);

  // Sections the role cannot use or whose required modules are disabled are hidden from navigation.
  const visibleGroups = navigationGroups
    .map((group) => ({
      ...group,
      items: group.items.filter((item) => isAllowed(item, role, modules)),
    }))
    .filter((group) => group.items.length > 0);
  const visibleCount = visibleGroups.reduce(
    (total, group) => total + group.items.length,
    0,
  );
  const searchable = visibleCount >= SEARCH_MIN_SECTIONS;
  const needle = searchable ? query.trim().toLowerCase() : "";
  const filteredGroups = needle
    ? visibleGroups
        .map((group) => ({
          ...group,
          items: group.items.filter((item) => {
            const label = item.label.toLowerCase();
            const groupTitle = group.title.toLowerCase();
            const keywords = (item.keywords ?? "").toLowerCase().split(/\s+/);
            return (
              label.includes(needle) ||
              groupTitle.includes(needle) ||
              keywords.includes(needle)
            );
          }),
        }))
        .filter((group) => group.items.length > 0)
    : visibleGroups;

  const currentItem = allNavItems.find((item) => item.id === section);
  const roleDenied = currentItem?.allowed ? !currentItem.allowed(role) : false;
  const moduleDisabled = currentItem ? !isSectionAvailable(currentItem, modules) : false;
  const denied = roleDenied || moduleDisabled;
  const settingsHome = `/org/${context.orgId}/settings/profile`;

  return (
    <div className="settings-page">
      <SettingsLayout
        title={currentItem?.label ?? "Settings"}
        description={
          moduleDisabled
            ? "This module is not enabled for this organization."
            : roleDenied
              ? "Organization settings."
              : (currentItem?.subtitle ?? "Organization settings.")
        }
      >
        <div className="settings-workspace max-w-[1440px] w-full mx-auto px-4 sm:px-6 lg:px-8 py-5 sm:py-6 flex flex-col lg:flex-row items-start gap-6 lg:gap-8">
          <div className="settings-mobile-navigation lg:hidden w-full mb-4 flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-3 p-3 bg-card border border-border rounded-lg shadow-xs">
            <div className="flex items-center justify-between gap-2">
              <Link
                to={`/org/${context.orgId}`}
                className="settings-back-link flex items-center gap-1.5 text-sm font-medium text-muted-foreground hover:text-foreground transition-colors"
              >
                <ArrowLeft className="h-4 w-4" aria-hidden="true" />
                <span>Back to workspace</span>
              </Link>
              <Sheet open={mobileNavOpen} onOpenChange={setMobileNavOpen}>
                <SheetTrigger asChild>
                  <Button
                    variant="outline"
                    size="sm"
                    className="sm:hidden flex items-center gap-1.5 text-xs"
                    aria-label="Open settings menu"
                  >
                    <Menu className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>Sections</span>
                  </Button>
                </SheetTrigger>
                <SheetContent side="left" className="w-72 p-4">
                  <SheetHeader className="p-0 mb-4">
                    <SheetTitle className="text-base">Settings Navigation</SheetTitle>
                    <SheetDescription className="text-xs">
                      Organization settings
                    </SheetDescription>
                  </SheetHeader>
                  <div className="flex flex-col gap-3">
                    <Link
                      to={`/org/${context.orgId}`}
                      className="flex items-center gap-2 text-sm font-medium text-muted-foreground hover:text-foreground pb-2 border-b border-border"
                      onClick={() => setMobileNavOpen(false)}
                    >
                      <ArrowLeft className="h-4 w-4" />
                      <span>Back to workspace</span>
                    </Link>
                    <div className="space-y-4">
                      {visibleGroups.map((group) => (
                        <div key={group.title} className="space-y-1">
                          <p className="text-xs font-semibold uppercase tracking-wider text-muted-foreground px-2">
                            {group.title}
                          </p>
                          {group.items.map((item) => {
                            const Icon = item.icon;
                            return (
                              <Link
                                key={item.id}
                                to={`/org/${context.orgId}/settings/${item.id}`}
                                onClick={() => setMobileNavOpen(false)}
                                className={cn(
                                  "flex items-center gap-2 px-2 py-1.5 rounded-md text-sm transition-colors",
                                  item.id === section
                                    ? "bg-secondary font-medium text-foreground"
                                    : "text-muted-foreground hover:text-foreground hover:bg-secondary/50",
                                )}
                              >
                                <Icon className="h-4 w-4" />
                                <span>{item.label}</span>
                              </Link>
                            );
                          })}
                        </div>
                      ))}
                    </div>
                  </div>
                </SheetContent>
              </Sheet>
            </div>
            <div className="flex items-center gap-2 flex-1 sm:justify-end">
              <label
                htmlFor={selectorId}
                className="text-xs text-muted-foreground whitespace-nowrap"
              >
                Settings section
              </label>
              <Select
                id={selectorId}
                aria-label="Settings section"
                value={currentItem && !denied ? currentItem.id : ""}
                onChange={(event) => {
                  void navigate(
                    `/org/${context.orgId}/settings/${event.target.value}`,
                  );
                }}
                className="w-full sm:w-auto min-w-[200px]"
              >
                {(!currentItem || denied) && (
                  <option value="" disabled>
                    Choose a section
                  </option>
                )}
                {visibleGroups.map((group) => (
                  <optgroup key={group.title} label={group.title}>
                    {group.items.map((item) => (
                      <option key={item.id} value={item.id}>
                        {item.label}
                      </option>
                    ))}
                  </optgroup>
                ))}
              </Select>
            </div>
          </div>
          <aside className="settings-sidebar hidden lg:flex flex-col w-64 shrink-0 sticky top-[calc(var(--header-height)+var(--space-16))] max-h-[calc(100dvh-var(--space-48))] overflow-y-auto overscroll-contain pr-2" aria-label="Settings navigation">
            <Link
              to={`/org/${context.orgId}`}
              className="settings-back-link inline-flex items-center gap-2 text-sm font-medium text-muted-foreground hover:text-foreground transition-colors mb-4 px-3 py-1.5 rounded-md hover:bg-secondary"
            >
              <ArrowLeft className="h-4 w-4" aria-hidden="true" />
              <span>Back to workspace</span>
            </Link>
            {searchable && (
              <div className="settings-nav-search mb-4">
                <SearchBar
                  label="Search settings sections"
                  value={query}
                  onValueChange={setQuery}
                />
              </div>
            )}
            <nav aria-label="Settings sections" className="space-y-5">
              {filteredGroups.map((group) => (
                <div className="settings-nav-group" key={group.title}>
                  <p className="settings-nav-group-label">{group.title}</p>
                  <div className="settings-nav-links">
                    {group.items.map((item) => {
                      const Icon = item.icon;
                      return (
                        <Link
                          key={item.id}
                          to={`/org/${context.orgId}/settings/${item.id}`}
                          aria-current={
                            item.id === section ? "page" : undefined
                          }
                          className="settings-nav-link"
                        >
                          <Icon aria-hidden="true" />
                          <span>{item.label}</span>
                        </Link>
                      );
                    })}
                  </div>
                </div>
              ))}
              {needle && filteredGroups.length === 0 && (
                <p className="settings-nav-empty" role="status">
                  No sections match &ldquo;{query.trim()}&rdquo;.
                </p>
              )}
            </nav>
          </aside>
          <section
            className="settings-content flex-1 min-w-0 w-full space-y-6"
            aria-label={currentItem?.label ?? "Settings section"}
          >
            <header className="settings-content-header pb-3 mb-5 border-b border-border">
              <div className="settings-content-heading min-w-0">
                <h1 className="settings-content-title text-lg sm:text-xl font-semibold tracking-tight text-foreground">
                  {currentItem?.label ?? "Settings"}
                </h1>
                <p className="settings-content-description mt-1 text-sm text-muted-foreground select-text cursor-default">
                  {denied
                    ? "Organization settings."
                    : (currentItem?.subtitle ?? "Organization settings.")}
                </p>
              </div>
            </header>
            {/* Section Active Component */}
            {roleDenied ? (
              <div className="settings-empty">
                <EmptyState
                  title="You do not have access to this section"
                  description="Your role does not include this settings section. Ask an organization owner or administrator if you need access."
                  action={
                    <Link
                      to={settingsHome}
                      className={buttonVariants({ variant: "secondary" })}
                    >
                      Back to Organization Profile
                    </Link>
                  }
                />
              </div>
            ) : moduleDisabled ? (
              <div className="settings-empty">
                <EmptyState
                  title="This module is not enabled"
                  description="This settings section is only available when its corresponding module is enabled. You can enable it under Modules & Features."
                  action={
                    <Link
                      to={`/org/${context.orgId}/settings/modules`}
                      className={buttonVariants({ variant: "secondary" })}
                    >
                      Go to Modules & Features
                    </Link>
                  }
                />
              </div>
            ) : section === "profile" ? (
              <ProfileSection />
            ) : section === "general" ? (
              <div className="settings-section-stack">
                <PreferencesSection />
                <RetailPreferenceSections />
              </div>
            ) : section === "outlets" ? (
              <OutletsStaffSection />
            ) : section === "payments" ? (
              <PaymentModesSection />
            ) : section === "branding" ? (
              <BrandingSection />
            ) : section === "taxes" ? (
              <TaxesSection />
            ) : section === "modules" ? (
              <ModulesSection />
            ) : section === "accounting" ? (
              <AccountingSection />
            ) : section === "api" ? (
              <ApiKeysSection />
            ) : section === "notifications" ? (
              <NotificationsSection />
            ) : section === "security" ? (
              <SecuritySection />
            ) : section === "data" ? (
              <DataSection />
            ) : (
              <InlineAlert tone="info">
                This settings section is unavailable.
              </InlineAlert>
            )}
          </section>
        </div>
      </SettingsLayout>
    </div>
  );
}
