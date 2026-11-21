import React, { useState, useMemo, useCallback, useEffect } from "react";
import { useParams, useNavigate, useSearchParams } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Button,
  InlineAlert,
  Input,
  Select,
  Textarea,
  FormField,
  LoadingState,
  useOptionalToast,
} from "../../design-system";
import { FormPage, FormSection } from "../../layouts";
import { useAuth } from "../../auth/provider";
import { queryKey } from "../../auth/session";
import { useWorkspace } from "../../app/workspace-context";
import { clientsApi } from "../../api/clients";
import { projectsApi } from "../../api/projects";
import { billingApi } from "../../api/billing";
import {
  paymentApplicationsApi,
  type CreatePaymentApplicationPayload,
} from "../../api/payment-applications";
import {
  computePaymentApplicationSummary,
  type PaymentApplicationLine,
  type PaymentApplicationRecord,
} from "../../domain/payment-application";
import { paymentApplicationSpec } from "./payment-application-spec";
import { PaymentApplicationPreviewDialog } from "./payment-application-preview";
import { PaymentApplicationTable } from "./payment-application-table";
import { PaymentApplicationSummaryCard } from "./payment-application-summary-card";
import { safeMessage } from "../../api/errors";
import type { PdfDocumentSpec } from "../../document-engine";
import { Eye, Building2, User, Mail, Phone, MapPin } from "lucide-react";
import "./payment-applications.css";

export default function PaymentApplicationFormPage() {
  const { id, appId } = useParams<{ id?: string; appId?: string }>();
  const currentId = id || appId;
  const isEdit = Boolean(currentId && currentId !== "new");

  const { store } = useAuth();
  const { context } = useWorkspace();

  const editQuery = useQuery({
    queryKey: queryKey(context, "payment-application", Number(currentId)),
    queryFn: ({ signal }) =>
      paymentApplicationsApi.get(store.api, context, Number(currentId), signal),
    enabled: Boolean(isEdit && currentId && Number.isSafeInteger(Number(currentId))),
  });

  if (isEdit && editQuery.isPending) {
    return (
      <FormPage
        title="Edit Payment Application"
        onSubmit={(e) => e.preventDefault()}
        saveActions={null}
      >
        <LoadingState />
      </FormPage>
    );
  }

  return (
    <PaymentApplicationFormContent
      key={currentId ?? "new"}
      isEdit={isEdit}
      initial={editQuery.data}
    />
  );
}

function PaymentApplicationFormContent({
  isEdit,
  initial,
}: {
  isEdit: boolean;
  initial?: PaymentApplicationRecord;
}) {
  const { store } = useAuth();
  const { context, organization } = useWorkspace();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const toast = useOptionalToast();
  const [searchParams] = useSearchParams();

  const [saving, setSaving] = useState(false);
  const [saveMode, setSaveMode] = useState<"draft" | "submitted" | null>(null);
  const [error, setError] = useState<string>("");
  const [previewSpec, setPreviewSpec] = useState<PdfDocumentSpec | null>(null);

  // Loaded org defaults
  const orgBankDetails = useMemo(() => {
    const orgRecord = organization as Record<string, unknown>;
    const meta = organization.meta_json as Record<string, unknown> | undefined;
    if (typeof orgRecord.bank_details === "string" && orgRecord.bank_details) {
      return orgRecord.bank_details;
    }
    if (typeof meta?.bank_details === "string" && meta.bank_details) {
      return meta.bank_details;
    }
    if (typeof meta?.bank_wire === "string" && meta.bank_wire) {
      return meta.bank_wire;
    }
    if (typeof meta?.wire_details === "string" && meta.wire_details) {
      return meta.wire_details;
    }
    return "";
  }, [organization]);

  const orgPaymentTerms = useMemo(() => {
    const orgRecord = organization as Record<string, unknown>;
    const meta = organization.meta_json as Record<string, unknown> | undefined;
    if (typeof orgRecord.default_payment_terms === "string" && orgRecord.default_payment_terms) {
      return orgRecord.default_payment_terms;
    }
    if (typeof meta?.default_payment_terms === "string" && meta.default_payment_terms) {
      return meta.default_payment_terms;
    }
    if (typeof meta?.payment_terms === "string" && meta.payment_terms) {
      return meta.payment_terms;
    }
    return "";
  }, [organization]);

  // Form State initialized synchronously from initial or defaults
  const [selectedClientId, setSelectedClientId] = useState<number | null>(null);
  const [projectId, setProjectId] = useState<number | null>(() => {
    if (initial?.project_id) return initial.project_id;
    const qProject = searchParams.get("projectId");
    return qProject ? Number(qProject) || null : null;
  });
  const [contractId, setContractId] = useState<number | null>(() => {
    if (initial?.contract_id) return initial.contract_id;
    const qContract = searchParams.get("contractId");
    return qContract ? Number(qContract) || null : null;
  });
  const [applicationNumber, setApplicationNumber] = useState<number>(
    () => initial?.application_number ?? 1,
  );
  const [reference, setReference] = useState<string>(
    () => initial?.reference ?? `APP-${new Date().getFullYear()}-001`,
  );
  const [issueDate, setIssueDate] = useState<string>(
    () => initial?.issue_date?.slice(0, 10) ?? new Date().toISOString().slice(0, 10),
  );
  const [subject, setSubject] = useState<string>(
    () => initial?.subject ?? "Subcontractor Payment Application",
  );
  const [attention, setAttention] = useState<string>(() => initial?.attention ?? "");
  const [clientName, setClientName] = useState<string>(() => initial?.client_name ?? "");
  const [clientAddress, setClientAddress] = useState<string>(() => initial?.client_address ?? "");
  const [projectName, setProjectName] = useState<string>(() => initial?.project_name ?? "");
  const [retentionPercent, setRetentionPercent] = useState<number>(
    () => initial?.retention_percent ?? 10.0,
  );
  const [taxPercent, setTaxPercent] = useState<number>(() => initial?.tax_percent ?? 5.0);
  const [currency, setCurrency] = useState<string>(
    () => initial?.currency ?? organization.currency ?? "USD",
  );
  const [paymentTerms, setPaymentTerms] = useState<string>(
    () => initial?.payment_terms ?? orgPaymentTerms,
  );
  const [bankDetails, setBankDetails] = useState<string>(
    () => initial?.bank_details ?? orgBankDetails,
  );
  const [lines, setLines] = useState<PaymentApplicationLine[]>(() => initial?.lines ?? []);

  // Queries
  const clientsQuery = useQuery({
    queryKey: queryKey(context, "clients"),
    queryFn: ({ signal }) => clientsApi.list(store.api, context, signal),
  });

  const projectsQuery = useQuery({
    queryKey: queryKey(context, "projects"),
    queryFn: ({ signal }) => projectsApi.list(store.api, context, signal),
  });

  const contractsQuery = useQuery({
    queryKey: queryKey(context, "contracts"),
    queryFn: ({ signal }) => billingApi.contracts(store.api, context, undefined, signal),
  });

  // Selected client record for client card preview
  const selectedClient = useMemo(() => {
    if (selectedClientId) {
      return clientsQuery.data?.find((c) => c.id === selectedClientId) ?? null;
    }
    if (clientName) {
      return (
        clientsQuery.data?.find(
          (c) => c.name.toLowerCase() === clientName.toLowerCase(),
        ) ?? null
      );
    }
    return null;
  }, [selectedClientId, clientName, clientsQuery.data]);

  // Client dropdown handler
  const handleClientChange = (e: React.ChangeEvent<HTMLSelectElement>) => {
    const val = e.target.value;
    if (!val) {
      setSelectedClientId(null);
      return;
    }
    const cId = Number(val);
    setSelectedClientId(cId);
    const client = clientsQuery.data?.find((c) => c.id === cId);
    if (client) {
      setClientName(client.name);
      if (client.address) {
        setClientAddress(client.address);
      }
      const salutation = (client.meta_json as Record<string, unknown> | undefined)?.salutation as
        | string
        | undefined;
      setAttention(client.contact_name || salutation || "");
    }
  };

  // Project dropdown handler
  const handleProjectChange = (e: React.ChangeEvent<HTMLSelectElement>) => {
    const val = e.target.value;
    if (!val) {
      setProjectId(null);
      return;
    }
    const pId = Number(val);
    setProjectId(pId);
    const proj = projectsQuery.data?.find((p) => p.id === pId);
    if (proj) {
      setProjectName(proj.name);
      if (proj.client_id && !selectedClientId) {
        setSelectedClientId(proj.client_id);
        const client = clientsQuery.data?.find((c) => c.id === proj.client_id);
        if (client) {
          setClientName(client.name);
          if (client.address) setClientAddress(client.address);
          setAttention(client.contact_name || "");
        }
      }
    }
  };

  // Contract baseline applicator
  const applyContractBaseline = useCallback(
    async (cId: number) => {
      setContractId(cId);
      try {
        setError("");
        const baseline = await paymentApplicationsApi.nextBaseline(
          store.api,
          context,
          cId,
        );
        setApplicationNumber(baseline.application_number);
        setReference(baseline.reference);
        setClientName(baseline.client_name);
        if (baseline.client_address !== undefined) {
          setClientAddress(baseline.client_address);
        }
        setProjectName(baseline.project_name);
        setProjectId(baseline.project_id);
        setCurrency(baseline.currency);
        setRetentionPercent(baseline.retention_percent);
        setTaxPercent(baseline.tax_percent);
        setLines(baseline.lines);
        setPaymentTerms(baseline.payment_terms);
        setBankDetails(baseline.bank_details);
        setSubject(baseline.subject);
        if (baseline.attention !== undefined) {
          setAttention(baseline.attention);
        }

        // Match client in clients list if available
        const matchedClient = clientsQuery.data?.find(
          (c) => c.name.toLowerCase() === baseline.client_name.toLowerCase(),
        );
        if (matchedClient) {
          setSelectedClientId(matchedClient.id);
        }
      } catch (err) {
        setError(safeMessage(err));
      }
    },
    [clientsQuery.data, context, store.api],
  );

  // Contract dropdown handler
  const handleContractChange = (e: React.ChangeEvent<HTMLSelectElement>) => {
    const val = e.target.value;
    if (!val) {
      setContractId(null);
      return;
    }
    void applyContractBaseline(Number(val));
  };

  useEffect(() => {
    const qContract = searchParams.get("contractId");
    if (!isEdit && qContract) {
      const cId = Number(qContract);
      if (!isNaN(cId) && cId > 0) {
        let active = true;
        paymentApplicationsApi
          .nextBaseline(store.api, context, cId)
          .then((baseline) => {
            if (!active) return;
            setApplicationNumber(baseline.application_number);
            setReference(baseline.reference);
            setClientName(baseline.client_name);
            if (baseline.client_address !== undefined) {
              setClientAddress(baseline.client_address);
            }
            setProjectName(baseline.project_name);
            setProjectId(baseline.project_id);
            setCurrency(baseline.currency);
            setRetentionPercent(baseline.retention_percent);
            setTaxPercent(baseline.tax_percent);
            setLines(baseline.lines);
            setPaymentTerms(baseline.payment_terms);
            setBankDetails(baseline.bank_details);
            setSubject(baseline.subject);
            if (baseline.attention !== undefined) {
              setAttention(baseline.attention);
            }
            const matchedClient = clientsQuery.data?.find(
              (c) => c.name.toLowerCase() === baseline.client_name.toLowerCase(),
            );
            if (matchedClient) {
              setSelectedClientId(matchedClient.id);
            }
          })
          .catch((err) => {
            if (!active) return;
            setError(safeMessage(err));
          });
        return () => {
          active = false;
        };
      }
    }
  }, [isEdit, searchParams, store.api, context, clientsQuery.data]);

  // Calculations
  const summary = useMemo(() => {
    return computePaymentApplicationSummary(lines, retentionPercent, taxPercent);
  }, [lines, retentionPercent, taxPercent]);

  // Validation
  const hasOverClaim = useMemo(() => {
    return lines.some((l) => l.overall_progress_percent > 100);
  }, [lines]);

  const constructPayload = (status: "draft" | "submitted"): CreatePaymentApplicationPayload => {
    return {
      project_id: projectId || (projectsQuery.data?.[0]?.id ?? 1),
      contract_id: contractId || null,
      application_number: applicationNumber,
      reference,
      issue_date: issueDate,
      subject,
      attention: attention || undefined,
      client_name: clientName || "Client",
      client_address: clientAddress || undefined,
      project_name: projectName || "Project",
      retention_percent: retentionPercent,
      tax_percent: taxPercent,
      currency,
      status,
      lines,
      payment_terms: paymentTerms || undefined,
      bank_details: bankDetails || undefined,
    };
  };

  const handlePreview = () => {
    const payload = constructPayload("draft");
    const spec = paymentApplicationSpec(organization, payload);
    setPreviewSpec(spec);
  };

  const listPath = `/org/${context.orgId}/payment-applications`;

  const handleDiscard = () => {
    navigate(listPath);
  };

  const handleSave = async (status: "draft" | "submitted") => {
    if (status === "submitted" && hasOverClaim) {
      setError("Cannot submit claim: one or more lines exceed 100% total progress.");
      return;
    }

    try {
      setSaving(true);
      setSaveMode(status);
      setError("");
      const payload = constructPayload(status);
      if (isEdit && initial) {
        await paymentApplicationsApi.update(store.api, context, initial.id, payload);
      } else {
        await paymentApplicationsApi.create(store.api, context, payload);
      }
      toast?.notify({
        tone: "success",
        title:
          isEdit
            ? "Payment application updated successfully"
            : status === "submitted"
              ? "Payment application claim submitted successfully"
              : "Payment application draft saved successfully",
      });
      await queryClient.invalidateQueries({
        queryKey: queryKey(context, "payment-applications"),
      });
      if (initial?.id) {
        await queryClient.invalidateQueries({
          queryKey: queryKey(context, "payment-application", initial.id),
        });
      }
      navigate(listPath);
    } catch (err) {
      setError(safeMessage(err));
    } finally {
      setSaving(false);
      setSaveMode(null);
    }
  };

  const pageTitle = isEdit ? "Edit Payment Application" : "New Payment Application";

  return (
    <FormPage
      title={pageTitle}
      description="Subcontractor cumulative progress tracking, baseline integration, and AIA/NNT progress claims."
      wide
      actions={
        <div style={{ display: "flex", gap: "var(--space-8)", alignItems: "center" }}>
          <Button type="button" variant="ghost" onClick={handleDiscard}>
            Discard
          </Button>
          <Button type="button" variant="secondary" onClick={handlePreview}>
            <Eye size={14} style={{ marginRight: 6 }} />
            Preview PDF
          </Button>
          <Button
            type="button"
            variant="secondary"
            pending={saving && saveMode === "draft"}
            onClick={() => void handleSave("draft")}
          >
            Save as Draft
          </Button>
          <Button
            type="button"
            variant="primary"
            disabled={hasOverClaim || saving}
            pending={saving && saveMode === "submitted"}
            onClick={() => void handleSave("submitted")}
          >
            Submit Claim
          </Button>
        </div>
      }
      saveActions={null}
      onSubmit={(e) => {
        e.preventDefault();
        void handleSave("draft");
      }}
    >
      <div className="payment-apps-container">
        {error && <InlineAlert tone="error">{error}</InlineAlert>}

        {hasOverClaim && (
          <InlineAlert tone="warning">
            One or more lines exceed 100% total progress. Subcontractor payment
            applications cannot claim more than 100% of the contracted scope.
          </InlineAlert>
        )}

        {/* Section 1: Project, Contract & Client Details */}
        <FormSection
          title="Contract & Counterparty"
          description="Link to an active subcontract baseline to pull cumulative historical work automatically."
        >
          <div className="payment-apps-form-grid">
            <FormField label="Client">
              <Select
                value={
                  selectedClientId
                    ? String(selectedClientId)
                    : selectedClient
                      ? String(selectedClient.id)
                      : ""
                }
                onChange={handleClientChange}
                aria-label="Client"
              >
                <option value="">Select a client...</option>
                {clientsQuery.data?.map((c) => (
                  <option key={c.id} value={String(c.id)}>
                    {c.name}
                  </option>
                ))}
              </Select>
            </FormField>

            <FormField label="Project">
              <Select
                value={projectId ? String(projectId) : ""}
                onChange={handleProjectChange}
                aria-label="Project"
              >
                <option value="">Select a project...</option>
                {projectsQuery.data?.map((p) => (
                  <option key={p.id} value={String(p.id)}>
                    {p.name}
                  </option>
                ))}
              </Select>
            </FormField>

            <FormField label="Contract">
              <Select
                value={contractId ? String(contractId) : ""}
                onChange={(e) => void handleContractChange(e)}
                aria-label="Contract"
              >
                <option value="">Select contract baseline...</option>
                {contractsQuery.data?.map((c) => (
                  <option key={c.id} value={String(c.id)}>
                    {c.contract_number ? `${c.contract_number} - ${c.title}` : c.title}
                  </option>
                ))}
              </Select>
            </FormField>

            <FormField label="Application Reference">
              <Input
                value={reference}
                onChange={(e) => setReference(e.target.value)}
                aria-label="Application Reference"
              />
            </FormField>

            <FormField label="Application Number">
              <Input
                type="number"
                min="1"
                value={String(applicationNumber)}
                onChange={(e) => setApplicationNumber(Number(e.target.value) || 1)}
                aria-label="Application Number"
              />
            </FormField>

            <FormField label="Issue Date">
              <Input
                type="date"
                value={issueDate}
                onChange={(e) => setIssueDate(e.target.value)}
                aria-label="Issue Date"
              />
            </FormField>
          </div>

          {/* Client Card & Contact Info Autofill */}
          {selectedClient && (
            <div
              data-testid="payment-apps-client-card"
              className="detail-panel"
              style={{
                marginTop: "var(--space-4)",
                marginBottom: "var(--space-16)",
                padding: "var(--space-12) var(--space-16)",
                display: "grid",
                gridTemplateColumns: "repeat(auto-fit, minmax(200px, 1fr))",
                gap: "var(--space-8)",
                fontSize: "0.85rem",
              }}
            >
              <div style={{ display: "flex", alignItems: "center", gap: "var(--space-8)" }}>
                <Building2 size={15} className="text-secondary" />
                <strong>Client:</strong> {selectedClient.name}
              </div>
              {selectedClient.contact_name && (
                <div style={{ display: "flex", alignItems: "center", gap: "var(--space-8)" }}>
                  <User size={15} className="text-secondary" />
                  <strong>Contact:</strong> {selectedClient.contact_name}
                </div>
              )}
              {selectedClient.email && (
                <div style={{ display: "flex", alignItems: "center", gap: "var(--space-8)" }}>
                  <Mail size={15} className="text-secondary" />
                  <strong>Email:</strong> {selectedClient.email}
                </div>
              )}
              {selectedClient.phone && (
                <div style={{ display: "flex", alignItems: "center", gap: "var(--space-8)" }}>
                  <Phone size={15} className="text-secondary" />
                  <strong>Phone:</strong> {selectedClient.phone}
                </div>
              )}
              {selectedClient.address && (
                <div style={{ display: "flex", alignItems: "center", gap: "var(--space-8)", gridColumn: "1 / -1" }}>
                  <MapPin size={15} className="text-secondary" />
                  <strong>Address:</strong> {selectedClient.address}
                </div>
              )}
              {Boolean(
                selectedClient.meta_json?.tax_id ||
                  selectedClient.meta_json?.tax_number ||
                  selectedClient.meta_json?.trn,
              ) && (
                <div style={{ display: "flex", alignItems: "center", gap: "var(--space-8)", gridColumn: "1 / -1" }}>
                  <strong>Tax ID / TRN:</strong>{" "}
                  {String(
                    selectedClient.meta_json?.tax_id ||
                      selectedClient.meta_json?.tax_number ||
                      selectedClient.meta_json?.trn,
                  )}
                </div>
              )}
            </div>
          )}

          <div className="payment-apps-form-grid">
            <FormField label="Client Name">
              <Input
                value={clientName}
                onChange={(e) => setClientName(e.target.value)}
                aria-label="Client Name"
              />
            </FormField>

            <FormField label="Attention">
              <Input
                value={attention}
                onChange={(e) => setAttention(e.target.value)}
                aria-label="Attention"
              />
            </FormField>

            <FormField label="Project Name">
              <Input
                value={projectName}
                onChange={(e) => setProjectName(e.target.value)}
                aria-label="Project Name"
              />
            </FormField>

            <FormField label="Subject">
              <Input
                value={subject}
                onChange={(e) => setSubject(e.target.value)}
                aria-label="Subject"
              />
            </FormField>

            <div style={{ gridColumn: "1 / -1" }}>
              <FormField label="Client Address">
                <Textarea
                  rows={2}
                  value={clientAddress}
                  onChange={(e) => setClientAddress(e.target.value)}
                  aria-label="Client Address"
                />
              </FormField>
            </div>
          </div>
        </FormSection>

        {/* Section 2: Progress Spreadsheet */}
        <FormSection
          title="Scope of Work & Progress (11-Column Spreadsheet)"
          description="Detailed schedule of values, completed previous work, and current progress percentages."
        >
          <PaymentApplicationTable
            lines={lines}
            onChange={setLines}
            currency={currency}
          />
        </FormSection>

        {/* Section 3: Commercial Terms & Calculations */}
        <FormSection
          title="Calculations & Withholding"
          description="Configure contract currency, retention withholding, and VAT rates."
        >
          <div
            style={{
              display: "grid",
              gridTemplateColumns: "repeat(auto-fit, minmax(300px, 1fr))",
              gap: "var(--space-24)",
              alignItems: "start",
            }}
          >
            <div className="payment-apps-form-grid" style={{ marginBottom: 0 }}>
              <FormField label="Currency">
                <Input
                  value={currency}
                  onChange={(e) => setCurrency(e.target.value)}
                  aria-label="Currency"
                />
              </FormField>

              <FormField label="Retention %">
                <Input
                  type="number"
                  step="0.5"
                  min="0"
                  max="100"
                  value={String(retentionPercent)}
                  onChange={(e) => setRetentionPercent(parseFloat(e.target.value) || 0)}
                  aria-label="Retention %"
                />
              </FormField>

              <FormField label="VAT / Tax %">
                <Input
                  type="number"
                  step="0.5"
                  min="0"
                  max="100"
                  value={String(taxPercent)}
                  onChange={(e) => setTaxPercent(parseFloat(e.target.value) || 0)}
                  aria-label="VAT / Tax %"
                />
              </FormField>
            </div>

            <div>
              <PaymentApplicationSummaryCard
                summary={summary}
                currency={currency}
                retentionPercent={retentionPercent}
                taxPercent={taxPercent}
              />
            </div>
          </div>
        </FormSection>

        {/* Section 4: Settlement Terms & Bank Wire */}
        <FormSection
          title="Settlement & Payment Terms"
          description="Organization payment terms and bank wire settlement information."
        >
          <div className="payment-apps-form-grid">
            <div style={{ gridColumn: "1 / -1" }}>
              <FormField label="Payment Terms">
                <Textarea
                  rows={3}
                  value={paymentTerms}
                  onChange={(e) => setPaymentTerms(e.target.value)}
                  aria-label="Payment Terms"
                />
              </FormField>
            </div>

            <div style={{ gridColumn: "1 / -1" }}>
              <FormField label="Bank Wire Details">
                <Textarea
                  rows={4}
                  value={bankDetails}
                  onChange={(e) => setBankDetails(e.target.value)}
                  aria-label="Bank Wire Details"
                />
              </FormField>
            </div>
          </div>
        </FormSection>
      </div>

      <PaymentApplicationPreviewDialog
        open={Boolean(previewSpec)}
        spec={previewSpec}
        onClose={() => setPreviewSpec(null)}
      />
    </FormPage>
  );
}
