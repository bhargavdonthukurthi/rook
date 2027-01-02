import "../../design-system/settings.css";
import { Link, useParams, useNavigate, useSearchParams } from "react-router-dom";
import { useEffect, useId, useMemo, useState } from "react";
import { ArrowLeft, ArrowUpRight } from "lucide-react";
import { SettingsLayout } from "../../layouts";
import {
  Badge,
  EmptyState,
  InlineAlert,
  SearchBar,
  Select,
  buttonVariants,
} from "../../design-system";
import { useWorkspace } from "../../app/workspace-context";
import { searchSettings } from "./settings-search";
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
import { EmailSettingsCard } from "./email-settings-card";
import { EmailTemplatesSection } from "./email-templates-section";
import { ApiKeysSection } from "./api-keys";
import { SecuritySection } from "./activity-sections";
import { AccountSecuritySection } from "./account-security-section";
import { ComplianceSection } from "./compliance-section";
import { DataSection } from "./data-section";
import { ImportsSection } from "./imports-section";
import { WorkforceSettingsSection } from "./workforce-settings-section";
import { CleanupSection } from "./cleanup-section";
import { SubscriptionBillingSection } from "./subscription-billing-section";
import {
  SETTINGS_REGISTRY,
  getSettingsNavigationGroups,
  isSettingEnabled,
  localizeSettingsSection,
  type SettingsSectionDefinition,
} from "./settings-registry";

const allNavItems = SETTINGS_REGISTRY;

/** Legacy and alternative route names that still resolve to a section. */
const sectionAliases: Readonly<Record<string, string>> = {
  org_profile: "profile",
  integrations: "api",
  data_export: "data",
  import: "imports",
  import_data: "imports",
  preferences: "general",
  email_settings: "email",
  email_templates: "email_templates",
  counters: "outlets",
  salespersons: "outlets",
  sales_outlets: "outlets",
  tally: "accounting",
  daybook: "accounting",
  workweek: "workforce",
  payroll_settings: "workforce",
  timesheet_settings: "workforce",
  timesheets: "workforce",
};

/** The section search appears once the nav is long enough to scan. */
const SEARCH_MIN_SECTIONS = 8;

const isSectionAvailable = (
  item: SettingsSectionDefinition | undefined,
  modules: readonly string[],
  organization: Parameters<typeof isSettingEnabled>[2],
) => {
  if (!item) return false;
  return isSettingEnabled(item, modules, organization);
};

export default function SettingsPage() {
  const { section: raw = "profile" } = useParams();
  const [searchParams] = useSearchParams();
  const focusAnchor = searchParams.get("focus") ?? "";
  const section = sectionAliases[raw] ?? raw;
  const { context, organization, role, modules = [] } = useWorkspace();
  const navigate = useNavigate();
  const selectorId = useId();
  const [query, setQuery] = useState("");
  const [internalQuery, setInternalQuery] = useState("");

  useEffect(() => {
    if (!focusAnchor) return;
    const match = Array.from(document.querySelectorAll("[data-setting-id]")).find(
      (node) => node.getAttribute("data-setting-id") === focusAnchor,
    );
    if (!match) return;
    match.scrollIntoView?.({ behavior: "smooth", block: "center" });
    match.setAttribute("data-setting-highlighted", "true");
    const timer = window.setTimeout(() => {
      match.removeAttribute("data-setting-highlighted");
    }, 2400);
    return () => {
      window.clearTimeout(timer);
      match.removeAttribute("data-setting-highlighted");
    };
  }, [focusAnchor, section]);

  // Sections the role cannot use or whose required modules are disabled are hidden from navigation.
  const visibleGroups = getSettingsNavigationGroups(modules, role, organization);
  const visibleCount = visibleGroups.reduce(
    (total, group) => total + group.items.length,
    0,
  );
  const searchable = visibleCount >= SEARCH_MIN_SECTIONS;
  const needle = searchable ? query.trim().toLowerCase() : "";
  const navTokens = needle ? needle.split(/\s+/).filter(Boolean) : [];
  const filteredGroups = navTokens.length
    ? visibleGroups
        .map((group) => ({
          ...group,
          items: group.items.filter((item) => {
            const haystack = `${item.label} ${group.title} ${item.keywords ?? ""}`.toLowerCase();
            return navTokens.every((token) => haystack.includes(token));
          }),
        }))
        .filter((group) => group.items.length > 0)
    : visibleGroups;

  const trimmedInternalQuery = internalQuery.trim();
  const internalResults = useMemo(
    () =>
      searchSettings(trimmedInternalQuery, {
        orgId: context.orgId,
        modules,
        organization,
        role,
      }),
    [trimmedInternalQuery, context.orgId, modules, organization, role],
  );

  const rawCurrentItem = allNavItems.find((item) => item.id === section);
  const currentItem = rawCurrentItem
    ? localizeSettingsSection(rawCurrentItem, organization)
    : undefined;
  const roleDenied = currentItem?.allowed ? !currentItem.allowed(role) : false;
  const moduleDisabled = currentItem
    ? !isSectionAvailable(currentItem, modules, organization)
    : false;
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
        <div className="settings-workspace">
          <div className="settings-mobile-navigation">
            <Link
              to={`/org/${context.orgId}`}
              className="settings-back-link inline-flex items-center gap-1.5 text-sm font-medium text-muted-foreground hover:text-foreground transition-colors"
            >
              <ArrowLeft className="h-4 w-4 shrink-0" aria-hidden="true" />
              <span>Back to workspace</span>
            </Link>
            {visibleGroups.length > 0 && (
              <div className="flex items-center gap-2 min-w-0 flex-1 sm:justify-end">
                <label
                  htmlFor={selectorId}
                  className="text-xs font-medium text-muted-foreground whitespace-nowrap"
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
                  className="settings-mobile-select"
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
            )}
          </div>
          <aside className="settings-sidebar" aria-label="Settings navigation">
            <Link
              to={`/org/${context.orgId}`}
              className="settings-back-link inline-flex items-center gap-2 text-sm font-medium text-muted-foreground hover:text-foreground transition-colors mb-4 px-3 py-1.5 hover:bg-secondary"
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
                  placeholder="Filter sections…"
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
            className="settings-content flex-1 min-w-0 w-full settings-section-stack"
            aria-label={currentItem?.label ?? "Settings section"}
          >
            <header className="settings-content-header flex-wrap items-end pb-4 border-b border-border">
              <div className="settings-content-heading min-w-0">
                <p className="text-xs text-muted-foreground">{currentItem?.group === "personal" ? "Personal settings" : organization.name}</p>
                <h1 className="settings-content-title text-lg sm:text-xl font-semibold tracking-tight text-foreground">
                  {currentItem?.label ?? "Settings"}
                </h1>
                <p className="settings-content-description mt-1 text-sm text-muted-foreground select-text cursor-default">
                  {denied
                    ? "Organization settings."
                    : (currentItem?.subtitle ?? "Organization settings.")}
                </p>
              </div>
              <div className="settings-internal-search w-full sm:w-64 shrink-0">
                <SearchBar
                  label="Find any setting"
                  value={internalQuery}
                  onValueChange={setInternalQuery}
                  placeholder="Find any setting…"
                />
                {trimmedInternalQuery && (
                  <div
                    className="settings-search-results"
                    role="region"
                    aria-label="Matching internal settings"
                  >
                    {internalResults.length === 0 ? (
                      <p className="p-3 text-xs text-muted-foreground" role="status">
                        No settings match &ldquo;{trimmedInternalQuery}&rdquo; for this
                        workspace setup.
                      </p>
                    ) : (
                      internalResults.map((result) => (
                        <Link
                          key={result.id}
                          to={result.href}
                          className="settings-search-result-row"
                          onClick={() => setInternalQuery("")}
                        >
                          <div className="min-w-0 space-y-0.5">
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="text-sm font-medium text-foreground">
                                {result.title}
                              </span>
                              <Badge tone="neutral">{result.sectionLabel}</Badge>
                            </div>
                            <p className="text-xs text-muted-foreground">
                              {result.description}
                            </p>
                          </div>
                          <ArrowUpRight
                            className="h-4 w-4 text-muted-foreground shrink-0 mt-0.5"
                            aria-hidden="true"
                          />
                        </Link>
                      ))
                    )}
                  </div>
                )}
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
                  description="This settings section is only available when its corresponding module is enabled. You can enable it under Apps & Features."
                  action={
                    <Link
                      to={`/org/${context.orgId}/settings/modules`}
                      className={buttonVariants({ variant: "secondary" })}
                    >
                      Go to Apps &amp; Features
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
            ) : section === "email" ? (
              <EmailSettingsCard defaultExpanded />
            ) : section === "email_templates" ? (
              <EmailTemplatesSection />
            ) : section === "billing" ? (
              <SubscriptionBillingSection />
            ) : section === "outlets" ? (
              <OutletsStaffSection />
            ) : section === "payments" ? (
              <PaymentModesSection />
            ) : section === "branding" ? (
              <BrandingSection />
            ) : section === "taxes" ? (
              <TaxesSection />
            ) : section === "workforce" ? (
              <WorkforceSettingsSection />
            ) : section === "modules" ? (
              <ModulesSection />
            ) : section === "accounting" ? (
              <AccountingSection />
            ) : section === "api" ? (
              <ApiKeysSection />
            ) : section === "account-security" ? (
              <AccountSecuritySection />
            ) : section === "security" ? (
              <SecuritySection />
            ) : section === "compliance" ? (
              <ComplianceSection />
            ) : section === "cleanup" ? (
              <CleanupSection />
            ) : section === "imports" ? (
              <ImportsSection />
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
