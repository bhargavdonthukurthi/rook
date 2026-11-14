import "../../design-system/settings.css";
import { Link, useParams, useNavigate } from "react-router-dom";
import { useId, useState } from "react";
import {
  Building2,
  Palette,
  SlidersHorizontal,
  LayoutGrid,
  Receipt,
  ShieldCheck,
  Bell,
  KeyRound,
  Database,
  ArrowLeft,
  Store,
  CreditCard,
  FileSpreadsheet,
} from "lucide-react";
import { SettingsLayout } from "../../layouts";
import {
  EmptyState,
  InlineAlert,
  SearchBar,
  Select,
  buttonVariants,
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
      },
      {
        id: "branding",
        label: "Branding & Assets",
        subtitle: "Logos, official seals, signatures & PDF templates",
        icon: Palette,
      },
      {
        id: "general",
        label: "General Preferences",
        subtitle: "Document numbering, work week & settlement bank details",
        icon: SlidersHorizontal,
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
      },
      {
        id: "payments",
        label: "Payment Modes",
        subtitle: "Accepted payment channels & counter default methods",
        icon: CreditCard,
      },
      {
        id: "taxes",
        label: "Taxes & VAT",
        subtitle: "Standard tax rates, default VAT/GST & calculation rules",
        icon: Receipt,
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
      },
      {
        id: "accounting",
        label: "Accounting & Tally",
        subtitle: "Tally Prime XML & Daybook Excel export for CA audit",
        icon: FileSpreadsheet,
        allowed: canManage,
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
      },
      {
        id: "notifications",
        label: "Notifications",
        subtitle:
          "Client email & SMS drafts, customer receipts & automated outbox",
        icon: Bell,
        allowed: canEditRecords,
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
      },
      {
        id: "data",
        label: "Data & Export",
        subtitle: "Full workspace JSON export & organization lifecycle",
        icon: Database,
        allowed: (role) => role === "owner",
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

/** The section search only earns its space once the nav is long enough to scan. */
const SEARCH_MIN_SECTIONS = 8;

const isAllowed = (item: NavItem, role: Role) =>
  item.allowed ? item.allowed(role) : true;

export default function SettingsPage() {
  const { section: raw = "profile" } = useParams();
  const section = sectionAliases[raw] ?? raw;
  const { context, role } = useWorkspace();
  const navigate = useNavigate();
  const selectorId = useId();
  const [query, setQuery] = useState("");

  // Sections the role cannot use are hidden from the navigation instead of listing and then failing.
  const visibleGroups = navigationGroups
    .map((group) => ({
      ...group,
      items: group.items.filter((item) => isAllowed(item, role)),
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
          items: group.items.filter((item) =>
            item.label.toLowerCase().includes(needle),
          ),
        }))
        .filter((group) => group.items.length > 0)
    : visibleGroups;

  const currentItem = allNavItems.find((item) => item.id === section);
  const denied = currentItem !== undefined && !isAllowed(currentItem, role);
  const settingsHome = `/org/${context.orgId}/settings/profile`;

  return (
    <div className="settings-page">
      <SettingsLayout
        title={currentItem?.label ?? "Settings"}
        description={
          denied
            ? "Organization settings."
            : (currentItem?.subtitle ?? "Organization settings.")
        }
      >
        <div className="settings-workspace">
          <div className="settings-mobile-navigation">
            <label htmlFor={selectorId}>Settings section</label>
            <Select
              id={selectorId}
              value={currentItem && !denied ? currentItem.id : ""}
              onChange={(event) => {
                void navigate(
                  `/org/${context.orgId}/settings/${event.target.value}`,
                );
              }}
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
          <aside className="settings-sidebar" aria-label="Settings navigation">
            <div className="settings-sidebar-header">
              <Link
                to={`/org/${context.orgId}`}
                className="settings-back-link"
                aria-label="Back to workspace"
                title="Back to workspace"
              >
                <ArrowLeft className="h-4 w-4" aria-hidden="true" />
                <span>Back to workspace</span>
              </Link>
              <h2 className="settings-sidebar-title">Settings</h2>
            </div>
            {searchable && (
              <div className="settings-nav-search">
                <SearchBar
                  label="Search settings sections"
                  value={query}
                  onValueChange={setQuery}
                />
              </div>
            )}
            <nav aria-label="Settings sections">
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
            className="settings-content"
            aria-label={currentItem?.label ?? "Settings section"}
          >
            <header className="settings-content-header">
              <div className="settings-content-heading">
                <h1 className="settings-content-title">
                  {currentItem?.label ?? "Settings"}
                </h1>
                <p className="settings-content-description">
                  {denied
                    ? "Organization settings."
                    : (currentItem?.subtitle ?? "Organization settings.")}
                </p>
              </div>
            </header>
            {/* Section Active Component */}
            {denied ? (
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
