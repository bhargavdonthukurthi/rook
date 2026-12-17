import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { ColumnDef } from "@tanstack/react-table";
import { Eye, FileCheck2, ShieldAlert } from "lucide-react";
import { SettingsSection } from "../../layouts";
import {
  Badge,
  Button,
  DataTable,
  DateText,
  EmptyState,
  ErrorState,
  FormField,
  InlineAlert,
  Input,
  LoadingState,
  Select,
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
} from "../../design-system";
import { useAuth } from "../../auth/provider";
import { useWorkspace } from "../../app/workspace-context";
import { queryKey } from "../../auth/session";
import {
  complianceApi,
  type AuditCheckpoint,
  type AuditEventRow,
  type ConsentRecord,
  type DsarRecord,
  type LegalAcceptance,
  type LegalDocument,
  type LegalHold,
  type RetentionPolicy,
} from "../../api/compliance";
import { safeMessage } from "../../api/errors";
import { ExportButton } from "../exports/public";

const CONSENT_PURPOSES = [
  {
    id: "product_analytics",
    label: "Product usage analytics",
    description:
      "Optional telemetry to improve workspace performance. Not required to use SoloHQ.",
  },
  {
    id: "product_updates_email",
    label: "Product release & compliance updates",
    description:
      "Optional email notifications about new features and security advisories.",
  },
] as const;

export function ComplianceSection() {
  const { store } = useAuth();
  const { context } = useWorkspace();
  const queryClient = useQueryClient();

  const [tab, setTab] = useState("overview");
  const [cursor, setCursor] = useState<number | undefined>(undefined);
  const [categoryFilter, setCategoryFilter] = useState("");
  const [outcomeFilter, setOutcomeFilter] = useState("");
  const [actionFilter, setActionFilter] = useState("");
  const [selectedEvent, setSelectedEvent] = useState<AuditEventRow | null>(
    null,
  );
  const [actionError, setActionError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);

  const auditFilters = {
    cursor,
    limit: 25,
    category: categoryFilter || undefined,
    outcome: outcomeFilter || undefined,
    action: actionFilter.trim() || undefined,
  };

  const auditQuery = useQuery({
    queryKey: queryKey(context, "compliance-audit", auditFilters),
    queryFn: ({ signal }) =>
      complianceApi.listAuditEvents(store.api, context, auditFilters, signal),
    retry: false,
  });

  const legalDocsQuery = useQuery({
    queryKey: ["compliance", "legal-docs"] as const,
    queryFn: ({ signal }) =>
      complianceApi.listLegalDocuments(store.api, context, signal),
    retry: false,
  });

  const orgAcceptancesQuery = useQuery({
    queryKey: queryKey(context, "legal-acceptances"),
    queryFn: ({ signal }) =>
      complianceApi.listOrgAcceptances(store.api, context, signal),
    retry: false,
  });

  const consentsQuery = useQuery({
    queryKey: queryKey(context, "consents"),
    queryFn: ({ signal }) =>
      complianceApi.listConsents(store.api, context, signal),
    retry: false,
  });

  const dsarsQuery = useQuery({
    queryKey: queryKey(context, "dsars"),
    queryFn: ({ signal }) => complianceApi.listDsars(store.api, context, signal),
    retry: false,
  });

  const holdsQuery = useQuery({
    queryKey: queryKey(context, "legal-holds"),
    queryFn: ({ signal }) =>
      complianceApi.listLegalHolds(store.api, context, signal),
    retry: false,
  });

  const retentionQuery = useQuery({
    queryKey: queryKey(context, "retention-policies"),
    queryFn: ({ signal }) =>
      complianceApi.listRetentionPolicies(store.api, context, signal),
    retry: false,
  });

  const checkpointsQuery = useQuery({
    queryKey: queryKey(context, "audit-checkpoints"),
    queryFn: ({ signal }) =>
      complianceApi.listCheckpoints(store.api, context, signal),
    retry: false,
  });

  const [dryRunResult, setDryRunResult] = useState<string | null>(null);
  const [checkpointVerification, setCheckpointVerification] = useState<string | null>(null);

  const handleDryRun = async () => {
    setBusyId("dry-run");
    setActionError(null);
    try {
      const res = await complianceApi.dryRunRetention(store.api, context);
      setDryRunResult(
        `Dry-run complete: ${res.results.length} policy rule(s) evaluated, ${res.active_holds_count} active hold(s). Auto-deletion disabled.`,
      );
    } catch (err) {
      setActionError(safeMessage(err));
    } finally {
      setBusyId(null);
    }
  };

  const handleVerifyCheckpoint = async (cpId: number) => {
    setBusyId(`cp-${cpId}`);
    setActionError(null);
    try {
      const res = await complianceApi.verifyCheckpoint(store.api, context, cpId);
      setCheckpointVerification(
        `Checkpoint #${res.checkpoint_id}: ${res.valid ? "VALID" : "FAILED"} (count=${res.count_matches}, hash=${res.root_hash_matches}, sig=${res.signature_matches})`,
      );
    } catch (err) {
      setActionError(safeMessage(err));
    } finally {
      setBusyId(null);
    }
  };

  const handleAcceptDoc = async (doc: LegalDocument) => {
    setBusyId(`doc-${doc.id}`);
    setActionError(null);
    try {
      await complianceApi.acceptLegalDocument(store.api, context, doc.id, {
        org_id: context.orgId ?? undefined,
        acceptance_scope: "organization",
        document_hash: doc.content_hash,
      });
      await queryClient.invalidateQueries({
        queryKey: queryKey(context, "legal-acceptances"),
      });
    } catch (err) {
      setActionError(safeMessage(err));
    } finally {
      setBusyId(null);
    }
  };

  const handleConsent = async (
    purpose: string,
    status: "granted" | "withdrawn",
  ) => {
    setBusyId(`consent-${purpose}`);
    setActionError(null);
    try {
      await complianceApi.recordConsent(store.api, context, {
        purpose,
        status,
        org_id: context.orgId ?? undefined,
      });
      await queryClient.invalidateQueries({
        queryKey: queryKey(context, "consents"),
      });
    } catch (err) {
      setActionError(safeMessage(err));
    } finally {
      setBusyId(null);
    }
  };

  const auditColumns: ColumnDef<AuditEventRow>[] = [
    {
      id: "created_at",
      header: "Timestamp",
      cell: ({ row }) => <DateText value={row.original.created_at} />,
    },
    {
      id: "event_type",
      header: "Action",
      cell: ({ row }) => (
        <span className="font-mono text-xs text-foreground">
          {row.original.event_type}
        </span>
      ),
    },
    {
      id: "category",
      header: "Category",
      cell: ({ row }) => (
        <Badge tone="neutral">{row.original.category || "legacy"}</Badge>
      ),
    },
    {
      id: "outcome",
      header: "Outcome",
      cell: ({ row }) => (
        <Badge
          tone={
            row.original.outcome === "success"
              ? "success"
              : row.original.outcome === "denied" ||
                  row.original.outcome === "failure"
                ? "danger"
                : "neutral"
          }
        >
          {row.original.outcome || "unknown"}
        </Badge>
      ),
    },
    {
      id: "actor",
      header: "Actor",
      cell: ({ row }) => (
        <span className="text-xs text-foreground">
          {row.original.actor_name || row.original.actor_type || "system"}
        </span>
      ),
    },
    {
      id: "inspect",
      header: "",
      cell: ({ row }) => (
        <div className="flex justify-end">
          <Button
            size="sm"
            variant="ghost"
            onClick={() => setSelectedEvent(row.original)}
          >
            <Eye className="h-3.5 w-3.5" aria-hidden="true" />
            Details
          </Button>
        </div>
      ),
    },
  ];

  const acceptanceColumns: ColumnDef<LegalAcceptance>[] = [
    {
      id: "document",
      header: "Document",
      cell: ({ row }) => (
        <span className="font-medium text-foreground">
          {row.original.title || row.original.document_type} (v
          {row.original.version})
        </span>
      ),
    },
    {
      id: "scope",
      header: "Scope",
      cell: ({ row }) => (
        <Badge tone="neutral">{row.original.acceptance_scope}</Badge>
      ),
    },
    {
      id: "actor",
      header: "Accepted By",
      cell: ({ row }) => (
        <span>{row.original.actor_name || `User #${row.original.user_id}`}</span>
      ),
    },
    {
      id: "accepted_at",
      header: "Accepted At",
      cell: ({ row }) => <DateText value={row.original.accepted_at} />,
    },
  ];

  const consentColumns: ColumnDef<ConsentRecord>[] = [
    {
      id: "purpose",
      header: "Purpose",
      cell: ({ row }) => (
        <span className="font-mono text-xs">{row.original.purpose}</span>
      ),
    },
    {
      id: "status",
      header: "Status",
      cell: ({ row }) => (
        <Badge tone={row.original.status === "granted" ? "success" : "neutral"}>
          {row.original.status}
        </Badge>
      ),
    },
    {
      id: "recorded_at",
      header: "Recorded At",
      cell: ({ row }) => <DateText value={row.original.recorded_at} />,
    },
  ];

  const dsarColumns: ColumnDef<DsarRecord>[] = [
    {
      id: "id",
      header: "ID",
      cell: ({ row }) => <span className="font-mono text-xs">#{row.original.id}</span>,
    },
    {
      id: "subject",
      header: "Subject",
      cell: ({ row }) => (
        <span className="text-xs">
          {row.original.subject_type} #{row.original.subject_id}
        </span>
      ),
    },
    {
      id: "request_type",
      header: "Type",
      cell: ({ row }) => <Badge tone="neutral">{row.original.request_type}</Badge>,
    },
    {
      id: "status",
      header: "Status",
      cell: ({ row }) => (
        <Badge tone={row.original.status === "completed" ? "success" : "neutral"}>
          {row.original.status}
        </Badge>
      ),
    },
    {
      id: "requested_at",
      header: "Requested",
      cell: ({ row }) => <DateText value={row.original.requested_at} />,
    },
  ];

  const holdColumns: ColumnDef<LegalHold>[] = [
    {
      id: "scope",
      header: "Scope",
      cell: ({ row }) => (
        <span className="text-xs">
          {row.original.scope}: {row.original.resource_type}
          {row.original.resource_id ? ` #${row.original.resource_id}` : ""}
        </span>
      ),
    },
    {
      id: "reason",
      header: "Reason",
      cell: ({ row }) => <span className="text-xs">{row.original.reason}</span>,
    },
    {
      id: "status",
      header: "Status",
      cell: ({ row }) => (
        <Badge tone={row.original.status === "active" ? "warning" : "neutral"}>
          {row.original.status}
        </Badge>
      ),
    },
    {
      id: "created_at",
      header: "Created",
      cell: ({ row }) => <DateText value={row.original.created_at} />,
    },
  ];

  const policyColumns: ColumnDef<RetentionPolicy>[] = [
    {
      id: "resource_type",
      header: "Resource",
      cell: ({ row }) => <span className="font-mono text-xs">{row.original.resource_type}</span>,
    },
    {
      id: "period",
      header: "Retention",
      cell: ({ row }) => (
        <span className="text-xs">
          {row.original.retention_period} {row.original.retention_unit} ({row.original.retention_trigger})
        </span>
      ),
    },
    {
      id: "disposition",
      header: "Disposition",
      cell: ({ row }) => <Badge tone="neutral">{row.original.disposition}</Badge>,
    },
  ];

  const checkpointColumns: ColumnDef<AuditCheckpoint>[] = [
    {
      id: "id",
      header: "Checkpoint",
      cell: ({ row }) => <span className="font-mono text-xs">#{row.original.id}</span>,
    },
    {
      id: "range",
      header: "Event Range",
      cell: ({ row }) => (
        <span className="font-mono text-xs">
          {row.original.first_event_id}..{row.original.last_event_id} ({row.original.event_count})
        </span>
      ),
    },
    {
      id: "key",
      header: "Key ID",
      cell: ({ row }) => <span className="font-mono text-xs">{row.original.signing_key_id}</span>,
    },
    {
      id: "verify",
      header: "",
      cell: ({ row }) => (
        <div className="flex justify-end">
          <Button
            size="sm"
            variant="secondary"
            disabled={busyId === `cp-${row.original.id}`}
            onClick={() => void handleVerifyCheckpoint(row.original.id)}
          >
            Verify
          </Button>
        </div>
      ),
    },
  ];

  const auditRows = auditQuery.data?.data ?? [];
  const nextCursor = auditQuery.data?.next_cursor ?? null;

  return (
    <div className="settings-section-stack">
      {actionError && <InlineAlert tone="error">{actionError}</InlineAlert>}

      <Tabs value={tab} onValueChange={setTab}>
        <TabsList label="Compliance sections">
          <TabsTrigger value="overview">Overview</TabsTrigger>
          <TabsTrigger value="audit">Audit Trail</TabsTrigger>
          <TabsTrigger value="legal">Legal &amp; Consent</TabsTrigger>
          <TabsTrigger value="privacy">Privacy Requests</TabsTrigger>
          <TabsTrigger value="retention">Retention &amp; Holds</TabsTrigger>
          <TabsTrigger value="evidence">Evidence</TabsTrigger>
        </TabsList>

        <TabsContent value="overview" className="mt-4">
          <SettingsSection
            title="Compliance & Governance Status"
            description="Factual operational status of SoloHQ security, audit, and privacy controls. Technical controls do not by themselves constitute regulatory certification."
          >
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div className="border border-border p-4">
                <div className="text-xs font-medium text-muted-foreground">
                  Audit Trail (Current Page)
                </div>
                <div className="mt-1 text-lg font-semibold text-foreground">
                  {auditQuery.isLoading
                    ? "Loading..."
                    : `${auditRows.length} recent record(s)`}
                </div>
                <p className="mt-1 text-xs text-muted-foreground">
                  Schema v1 structured events with actor, request ID, and
                  redacted diffs.
                </p>
              </div>
              <div className="border border-border p-4">
                <div className="text-xs font-medium text-muted-foreground">
                  Organization Legal Acceptances
                </div>
                <div className="mt-1 text-lg font-semibold text-foreground">
                  {orgAcceptancesQuery.isLoading
                    ? "Loading..."
                    : `${(orgAcceptancesQuery.data?.acceptances ?? []).length} recorded`}
                </div>
                <p className="mt-1 text-xs text-muted-foreground">
                  Append-only acceptance history linked to immutable document
                  hashes.
                </p>
              </div>
              <div className="border border-border p-4">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-medium text-muted-foreground">
                    Privacy Requests (DSAR)
                  </span>
                  <Badge tone="neutral">
                    {(dsarsQuery.data?.requests ?? []).length} total
                  </Badge>
                </div>
                <p className="mt-2 text-xs text-muted-foreground">
                  Verified data-subject access, export, and controlled erasure
                  requests.
                </p>
              </div>
              <div className="border border-border p-4">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-medium text-muted-foreground">
                    Active Legal Holds
                  </span>
                  <Badge tone="neutral">
                    {(holdsQuery.data?.holds ?? []).filter((h) => h.status === "active").length} active
                  </Badge>
                </div>
                <p className="mt-2 text-xs text-muted-foreground">
                  Retention auto-deletion is disabled by default; legal holds
                  block deletion paths.
                </p>
              </div>
            </div>
          </SettingsSection>
        </TabsContent>

        <TabsContent value="audit" className="mt-4">
          <SettingsSection
            title="Organization Audit Trail"
            description="Server-side paginated audit log with structured before/after field changes."
            actions={
              <ExportButton
                label="Export CSV"
                spec={{
                  route: "events/export",
                  name: "audit-events",
                  query: {
                    event_type: actionFilter.trim() || undefined,
                  },
                }}
              />
            }
          >
            <div className="flex flex-col gap-4">
              <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                <FormField label="Category">
                  <Select
                    id="audit-cat-filter"
                    value={categoryFilter}
                    onChange={(e) => {
                      setCursor(undefined);
                      setCategoryFilter(e.target.value);
                    }}
                  >
                    <option value="">All categories</option>
                    <option value="auth">Auth</option>
                    <option value="security">Security</option>
                    <option value="organization">Organization</option>
                    <option value="financial">Financial</option>
                    <option value="hr_payroll">HR &amp; Payroll</option>
                    <option value="privacy">Privacy</option>
                    <option value="legacy">Legacy</option>
                  </Select>
                </FormField>
                <FormField label="Outcome">
                  <Select
                    id="audit-outcome-filter"
                    value={outcomeFilter}
                    onChange={(e) => {
                      setCursor(undefined);
                      setOutcomeFilter(e.target.value);
                    }}
                  >
                    <option value="">All outcomes</option>
                    <option value="success">Success</option>
                    <option value="failure">Failure</option>
                    <option value="denied">Denied</option>
                    <option value="unknown">Unknown (Legacy)</option>
                  </Select>
                </FormField>
                <FormField label="Exact Action">
                  <Input
                    id="audit-action-filter"
                    placeholder="e.g. organization.role.changed"
                    value={actionFilter}
                    onChange={(e) => {
                      setCursor(undefined);
                      setActionFilter(e.target.value);
                    }}
                  />
                </FormField>
              </div>

              {auditQuery.isLoading ? (
                <LoadingState label="Loading audit events..." />
              ) : auditQuery.isError ? (
                <ErrorState
                  title="Could not load audit trail"
                  description={safeMessage(auditQuery.error)}
                  onRetry={() => void auditQuery.refetch()}
                />
              ) : auditRows.length === 0 ? (
                <EmptyState
                  title="No matching audit events"
                  description="Adjust your filters or check back after workspace activity occurs."
                />
              ) : (
                <>
                  <DataTable<AuditEventRow>
                    mode="client"
                    variant="embedded"
                    label="Audit events"
                    columns={auditColumns}
                    data={auditRows}
                    getRowId={(row) => String(row.id)}
                  />
                  <div className="flex items-center justify-between gap-2">
                    <Button
                      size="sm"
                      variant="secondary"
                      disabled={cursor === undefined}
                      onClick={() => setCursor(undefined)}
                    >
                      Newest page
                    </Button>
                    <Button
                      size="sm"
                      variant="secondary"
                      disabled={!auditQuery.data?.has_more || !nextCursor}
                      onClick={() => {
                        if (nextCursor) setCursor(nextCursor);
                      }}
                    >
                      Older events
                    </Button>
                  </div>
                </>
              )}
            </div>
          </SettingsSection>
        </TabsContent>

        <TabsContent value="legal" className="mt-4">
          <div className="settings-section-stack">
            <SettingsSection
              title="Published Legal Documents"
              description="Immutable published agreements available for organization acceptance."
            >
              {legalDocsQuery.isLoading ? (
                <LoadingState label="Loading legal documents..." />
              ) : legalDocsQuery.isError ? (
                <ErrorState
                  title="Could not load legal documents"
                  description={safeMessage(legalDocsQuery.error)}
                  onRetry={() => void legalDocsQuery.refetch()}
                />
              ) : (legalDocsQuery.data?.documents ?? []).length === 0 ? (
                <EmptyState
                  title="No published legal documents"
                  description="Published Terms of Service, Privacy Notices, and DPAs will appear here once published by a platform administrator."
                />
              ) : (
                <div className="flex flex-col gap-3">
                  {(legalDocsQuery.data?.documents ?? []).map((doc) => (
                    <div
                      key={doc.id}
                      className="flex flex-wrap items-center justify-between gap-3 border border-border p-4"
                    >
                      <div className="min-w-0">
                        <div className="flex items-center gap-2">
                          <FileCheck2
                            className="h-4 w-4 text-muted-foreground"
                            aria-hidden="true"
                          />
                          <span className="font-medium text-foreground">
                            {doc.title || doc.document_type}
                          </span>
                          <Badge tone="neutral">v{doc.version}</Badge>
                          <Badge tone="neutral">{doc.locale}</Badge>
                        </div>
                        <p className="mt-1 font-mono text-xs text-muted-foreground">
                          SHA-256: {doc.content_hash.slice(0, 16)}...
                        </p>
                      </div>
                      <Button
                        size="sm"
                        variant="primary"
                        disabled={busyId === `doc-${doc.id}`}
                        onClick={() => void handleAcceptDoc(doc)}
                      >
                        Accept for Organization
                      </Button>
                    </div>
                  ))}
                </div>
              )}
            </SettingsSection>

            <SettingsSection
              title="Organization Acceptance History"
              description="Append-only record of legal agreements accepted on behalf of this organization."
            >
              {orgAcceptancesQuery.isLoading ? (
                <LoadingState label="Loading acceptance history..." />
              ) : (orgAcceptancesQuery.data?.acceptances ?? []).length === 0 ? (
                <EmptyState
                  title="No recorded acceptances"
                  description="Accepted agreements will be permanently logged here."
                />
              ) : (
                <DataTable<LegalAcceptance>
                  mode="client"
                  variant="embedded"
                  label="Legal acceptances"
                  columns={acceptanceColumns}
                  data={orgAcceptancesQuery.data?.acceptances ?? []}
                  getRowId={(row) => String(row.id)}
                />
              )}
            </SettingsSection>

            <SettingsSection
              title="Optional Consent Preferences"
              description="Explicit, purpose-specific consent choices. None are pre-selected, and you may withdraw consent at any time."
            >
              <div className="flex flex-col gap-3">
                {CONSENT_PURPOSES.map((p) => {
                  const status = consentsQuery.data?.current?.[p.id];
                  return (
                    <div
                      key={p.id}
                      className="flex flex-wrap items-center justify-between gap-3 border border-border p-4"
                    >
                      <div className="min-w-0">
                        <div className="flex items-center gap-2">
                          <span className="font-medium text-foreground">
                            {p.label}
                          </span>
                          <Badge
                            tone={status === "granted" ? "success" : "neutral"}
                          >
                            {status ?? "not set"}
                          </Badge>
                        </div>
                        <p className="mt-1 text-xs text-muted-foreground">
                          {p.description}
                        </p>
                      </div>
                      <div className="flex items-center gap-2">
                        <Button
                          size="sm"
                          variant="secondary"
                          disabled={busyId === `consent-${p.id}`}
                          onClick={() => void handleConsent(p.id, "granted")}
                        >
                          Grant
                        </Button>
                        <Button
                          size="sm"
                          variant="ghost"
                          disabled={busyId === `consent-${p.id}`}
                          onClick={() => void handleConsent(p.id, "withdrawn")}
                        >
                          Withdraw
                        </Button>
                      </div>
                    </div>
                  );
                })}
                {(consentsQuery.data?.history ?? []).length > 0 && (
                  <DataTable<ConsentRecord>
                    mode="client"
                    variant="embedded"
                    label="Consent history"
                    columns={consentColumns}
                    data={consentsQuery.data?.history ?? []}
                    getRowId={(row) => String(row.id)}
                  />
                )}
              </div>
            </SettingsSection>
          </div>
        </TabsContent>

        <TabsContent value="privacy" className="mt-4">
          <SettingsSection
            title="Data Subject Requests (DSAR)"
            description="Track verified access, export, and controlled erasure requests. Destructive actions require explicit approval."
          >
            {dsarsQuery.isLoading ? (
              <LoadingState label="Loading privacy requests..." />
            ) : dsarsQuery.isError ? (
              <ErrorState
                title="Could not load privacy requests"
                description={safeMessage(dsarsQuery.error)}
                onRetry={() => void dsarsQuery.refetch()}
              />
            ) : (dsarsQuery.data?.requests ?? []).length === 0 ? (
              <EmptyState
                title="No privacy requests"
                description="Submitted data-subject access, export, and erasure requests will appear here."
              />
            ) : (
              <DataTable<DsarRecord>
                mode="client"
                variant="embedded"
                label="Data subject requests"
                columns={dsarColumns}
                data={dsarsQuery.data?.requests ?? []}
                getRowId={(row) => String(row.id)}
              />
            )}
          </SettingsSection>
        </TabsContent>

        <TabsContent value="retention" className="mt-4">
          <div className="settings-section-stack">
            <SettingsSection
              title="Retention Policies (Dry-Run)"
              description="Configured retention rules. Automated deletion is disabled by default; use dry-run to inspect eligible candidates safely."
              actions={
                <Button
                  size="sm"
                  variant="secondary"
                  disabled={busyId === "dry-run"}
                  onClick={() => void handleDryRun()}
                >
                  Run Dry-Run Evaluation
                </Button>
              }
            >
              <div className="flex flex-col gap-3">
                {dryRunResult && <InlineAlert tone="info">{dryRunResult}</InlineAlert>}
                {(retentionQuery.data?.policies ?? []).length === 0 ? (
                  <EmptyState
                    title="No retention policies configured"
                    description="Create organization retention policies via API or governance setup."
                  />
                ) : (
                  <DataTable<RetentionPolicy>
                    mode="client"
                    variant="embedded"
                    label="Retention policies"
                    columns={policyColumns}
                    data={retentionQuery.data?.policies ?? []}
                    getRowId={(row) => String(row.id)}
                  />
                )}
              </div>
            </SettingsSection>

            <SettingsSection
              title="Legal Holds"
              description="Active legal holds override retention deletion, organization purge, and DSAR erasure."
            >
              {(holdsQuery.data?.holds ?? []).length === 0 ? (
                <EmptyState
                  title="No legal holds"
                  description="Active and released legal holds for this organization appear here."
                />
              ) : (
                <DataTable<LegalHold>
                  mode="client"
                  variant="embedded"
                  label="Legal holds"
                  columns={holdColumns}
                  data={holdsQuery.data?.holds ?? []}
                  getRowId={(row) => String(row.id)}
                />
              )}
            </SettingsSection>
          </div>
        </TabsContent>

        <TabsContent value="evidence" className="mt-4">
          <SettingsSection
            title="Signed Audit Checkpoints"
            description="Periodic SHA-256 + HMAC-SHA256 batch checkpoints over organization audit events."
          >
            <div className="flex flex-col gap-3">
              {checkpointVerification && (
                <InlineAlert tone="info">{checkpointVerification}</InlineAlert>
              )}
              {(checkpointsQuery.data?.checkpoints ?? []).length === 0 ? (
                <EmptyState
                  title="No audit checkpoints yet"
                  description="Signed audit checkpoints will appear here once generated."
                />
              ) : (
                <DataTable<AuditCheckpoint>
                  mode="client"
                  variant="embedded"
                  label="Audit checkpoints"
                  columns={checkpointColumns}
                  data={checkpointsQuery.data?.checkpoints ?? []}
                  getRowId={(row) => String(row.id)}
                />
              )}
            </div>
          </SettingsSection>
        </TabsContent>
      </Tabs>

      <Sheet
        open={selectedEvent !== null}
        onOpenChange={(open) => {
          if (!open) setSelectedEvent(null);
        }}
      >
        <SheetContent>
          <SheetHeader>
            <SheetTitle>Audit Event #{selectedEvent?.id}</SheetTitle>
            <SheetDescription>
              {selectedEvent?.event_type} ({selectedEvent?.outcome ?? "unknown"})
            </SheetDescription>
          </SheetHeader>
          {selectedEvent && (
            <div className="mt-4 flex flex-col gap-3 text-xs">
              <div className="grid grid-cols-2 gap-2 border border-border p-3">
                <div>
                  <span className="text-muted-foreground">Actor:</span>{" "}
                  {selectedEvent.actor_name ||
                    selectedEvent.actor_type ||
                    "system"}
                </div>
                <div>
                  <span className="text-muted-foreground">Source:</span>{" "}
                  {selectedEvent.source || "legacy"}
                </div>
                <div>
                  <span className="text-muted-foreground">Request ID:</span>{" "}
                  <span className="font-mono">
                    {selectedEvent.request_id || "—"}
                  </span>
                </div>
                <div>
                  <span className="text-muted-foreground">IP:</span>{" "}
                  <span className="font-mono">
                    {selectedEvent.ip_address || "—"}
                  </span>
                </div>
              </div>

              {selectedEvent.changes &&
              selectedEvent.changes.changes.length > 0 ? (
                <div className="border border-border p-3">
                  <div className="mb-2 font-medium text-foreground">
                    Structured Field Changes
                  </div>
                  <div className="flex flex-col gap-2">
                    {selectedEvent.changes.changes.map((c) => (
                      <div
                        key={c.field}
                        className="border-t border-border pt-2 first:border-t-0 first:pt-0"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-mono font-medium">
                            {c.field}
                          </span>
                          <Badge tone="neutral">{c.classification}</Badge>
                        </div>
                        {c.redacted ? (
                          <div className="mt-1 flex items-center gap-1 text-muted-foreground">
                            <ShieldAlert
                              className="h-3.5 w-3.5"
                              aria-hidden="true"
                            />
                            Value changed (redacted)
                          </div>
                        ) : (
                          <div className="mt-1 font-mono text-muted-foreground">
                            {JSON.stringify(c.before)} -&gt;{" "}
                            {JSON.stringify(c.after)}
                          </div>
                        )}
                      </div>
                    ))}
                  </div>
                </div>
              ) : (
                <InlineAlert tone="info">
                  No structured field-level diff recorded for this event.
                </InlineAlert>
              )}
            </div>
          )}
        </SheetContent>
      </Sheet>
    </div>
  );
}
