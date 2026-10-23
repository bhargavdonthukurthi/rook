import "../../design-system/settings.css";
import { Link, useParams, useNavigate } from "react-router-dom";
import { useId } from "react";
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
} from "lucide-react";
import { SettingsLayout } from "../../layouts";
import { InlineAlert } from "../../design-system";
import { useWorkspace } from "../../app/workspace-context";
import { canManage } from "../../auth/permissions";
import {
  ProfileSection,
  PreferencesSection,
  BrandingSection,
} from "./organization-sections";
import { TaxesSection, ModulesSection } from "./taxes-modules";
import { ApiKeysSection } from "./api-keys";
import { NotificationsSection, SecuritySection } from "./activity-sections";
import { DataSection } from "./data-section";

type NavItem = {
  id: string;
  label: string;
  subtitle: string;
  icon: typeof Building2;
};

type NavGroup = {
  title: string;
  items: readonly NavItem[];
};

const navigationGroups: readonly NavGroup[] = [
  {
    title: "Organization & Identity",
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
    title: "Operations & Modules",
    items: [
      {
        id: "modules",
        label: "Modules & Features",
        subtitle: "Industry preset bundles & modular capabilities",
        icon: LayoutGrid,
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
    title: "Security & Governance",
    items: [
      {
        id: "security",
        label: "Security & Access",
        subtitle: "Tamper-evident audit trail & compliance activity log",
        icon: ShieldCheck,
      },
      {
        id: "notifications",
        label: "Notifications",
        subtitle: "Automated drafts & client communication queue",
        icon: Bell,
      },
    ],
  },
  {
    title: "Developers & Data",
    items: [
      {
        id: "api",
        label: "Integrations & API",
        subtitle: "Scoped programmatic API tokens & developer access",
        icon: KeyRound,
      },
      {
        id: "data",
        label: "Data & Export",
        subtitle: "Full workspace JSON export & organization lifecycle",
        icon: Database,
      },
    ],
  },
];

const allNavItems = navigationGroups.flatMap((g) => g.items);

export default function SettingsPage() {
  const { section: raw = "profile" } = useParams();
  const section =
    (
      {
        org_profile: "profile",
        integrations: "api",
        data_export: "data",
        preferences: "general",
      } as Record<string, string>
    )[raw] ?? raw;
  const { context, role } = useWorkspace();
  const navigate = useNavigate();
  const selectorId = useId();

  const denied =
    (["api", "security"].includes(section) && !canManage(role)) ||
    (section === "notifications" && role === "viewer") ||
    (section === "data" && role !== "owner");

  const currentItem = allNavItems.find((item) => item.id === section);

  return (
    <div className="settings-page">
      <SettingsLayout
        title={currentItem?.label ?? "Settings"}
        description={currentItem?.subtitle ?? "Organization settings."}
      >
        <div className="settings-workspace">
          <div className="settings-mobile-navigation">
            <label htmlFor={selectorId}>Settings section</label>
            <select
              id={selectorId}
              value={currentItem?.id ?? ""}
              onChange={(event) => {
                void navigate(
                  `/org/${context.orgId}/settings/${event.target.value}`,
                );
              }}
            >
              {!currentItem && (
                <option value="" disabled>
                  Choose a section
                </option>
              )}
              {navigationGroups.map((group) => (
                <optgroup key={group.title} label={group.title}>
                  {group.items.map((item) => (
                    <option key={item.id} value={item.id}>
                      {item.label}
                    </option>
                  ))}
                </optgroup>
              ))}
            </select>
          </div>
          <aside className="settings-sidebar" aria-label="Settings navigation">
            <nav aria-label="Settings sections">
              {navigationGroups.map((group) => (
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
            </nav>
          </aside>
          <section
            className="settings-content"
            aria-label={currentItem?.label ?? "Settings section"}
          >
            {/* Section Active Component */}
            {denied ? (
              <InlineAlert tone="warning">
                Your role cannot access this settings section.
              </InlineAlert>
            ) : section === "profile" ? (
              <ProfileSection />
            ) : section === "general" ? (
              <PreferencesSection />
            ) : section === "branding" ? (
              <BrandingSection />
            ) : section === "taxes" ? (
              <TaxesSection />
            ) : section === "modules" ? (
              <ModulesSection />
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
