import { Link, useParams } from "react-router-dom";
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
const sections = [
  ["profile", "Organization Profile"],
  ["branding", "Branding & Assets"],
  ["modules", "Modules & Features"],
  ["general", "General Preferences"],
  ["taxes", "Taxes & VAT"],
  ["team", "Team & Accounts"],
  ["security", "Security & Access"],
  ["notifications", "Notifications"],
  ["api", "Integrations & API"],
  ["data", "Data & Export"],
] as const;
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
  const denied =
    (["api", "security"].includes(section) && !canManage(role)) ||
    (section === "notifications" && role === "viewer") ||
    (section === "data" && role !== "owner");
  return (
    <SettingsLayout
      title="Settings"
      description="Organization defaults, access and data."
    >
      <nav aria-label="Settings sections" className="settings-tabs">
        {sections.map(([id, label]) => (
          <Link
            key={id}
            aria-current={id === section ? "page" : undefined}
            to={`/org/${context.orgId}/settings/${id}`}
          >
            {label}
          </Link>
        ))}
      </nav>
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
    </SettingsLayout>
  );
}
