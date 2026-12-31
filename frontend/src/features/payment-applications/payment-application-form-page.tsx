import { useState, useMemo, useCallback, useEffect, useRef } from "react";
import { flushSync } from "react-dom";
import { useParams, useNavigate, useSearchParams } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import {
  Button,
  FormErrorSummary,
  FormField,
  InlineAlert,
  Input,
  LoadingState,
  RHFSelect,
  RHFField,
  RHFBankDetails,
  RHFTextarea,
  Select,
  useOptionalToast,
} from "../../design-system";
import { FormPage, FormSection } from "../../layouts";
import { useAuth } from "../../auth/provider";
import { queryKey } from "../../auth/session";
import { useWorkspace } from "../../app/workspace-context";
import { canEditNonRetail } from "../../auth/permissions";
import { clientsApi } from "../../api/clients";
import { projectsApi } from "../../api/projects";
import { billingApi } from "../../api/billing";
import { useTaxes } from "../../api/resource-hooks";
import {
  paymentApplicationsApi,
} from "../../api/payment-applications";
import {
  computePaymentApplicationSummary,
  createNextApplicationDraft,
  extractWorkTables,
  newPaymentApplicationLine,
  type PaymentApplicationBaseline,
  type PaymentApplicationColumnLabels,
  type PaymentApplicationCustomColumn,
  type PaymentApplicationLine,
  type PaymentApplicationRecord,
} from "../../domain/payment-application";
import {
  paymentApplicationFieldLabels,
  paymentApplicationFormSchema,
  paymentApplicationPayload,
  type PaymentApplicationFormValues,
} from "./schemas";
import { today as shopToday } from "../../domain/dates";
import { paymentApplicationSpec } from "./payment-application-spec";
import { parseBankDetails } from "../../domain/bank-details";
import { formatMoney, normalizeCurrency } from "../../domain/money";
import { PaymentApplicationPreviewDialog } from "./payment-application-preview";
import { PaymentApplicationTable } from "./payment-application-table";
import { PaymentApplicationSummaryCard } from "./payment-application-summary-card";
import { safeMessage } from "../../api/errors";
import type { PdfDocumentSpec } from "../../document-engine";
import {
  Building2,
  Calculator,
  CreditCard,
  Eye,
  Mail,
  MapPin,
  Phone,
  Plus,
  SlidersHorizontal,
  Trash2,
  User,
} from "lucide-react";
import "./payment-applications.css";

/** Terminal states the UI must not allow editing back into a draft or claim. */
const LOCKED_STATUSES = new Set(["certified", "invoiced", "void"]);

export default function PaymentApplicationFormPage() {
  const { id, appId } = useParams<{ id?: string; appId?: string }>();
  const currentId = id || appId;
  const isEdit = Boolean(currentId && currentId !== "new");

  const { store } = useAuth();
  const { context, role } = useWorkspace();
  const canModify = canEditNonRetail(role);

  const editQuery = useQuery({
    queryKey: queryKey(context, "payment-application", Number(currentId)),
    queryFn: ({ signal }) =>
      paymentApplicationsApi.get(store.api, context, Number(currentId), signal),
    enabled: Boolean(
      canModify && isEdit && currentId && Number.isSafeInteger(Number(currentId)),
    ),
  });

  if (!canModify) {
    return (
      <FormPage
        title={isEdit ? "Edit Payment Application" : "New Payment Application"}
        onSubmit={(e) => e.preventDefault()}
        saveActions={null}
      >
        <InlineAlert tone="error">
          Editing access is required to create or edit payment applications.
        </InlineAlert>
      </FormPage>
    );
  }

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

function defaultValues(options: {
  initial?: PaymentApplicationRecord;
  orgPaymentTerms: string;
  orgCurrency: string;
  today: string;
}): PaymentApplicationFormValues {
  const { initial, orgPaymentTerms, orgCurrency, today } = options;
  return {
    clientId: "",
    projectId: initial?.project_id ? String(initial.project_id) : "",
    contractId: initial?.contract_id ? String(initial.contract_id) : "",
    reference: initial?.reference ?? `APP-${today.slice(0, 4)}-001`,
    applicationNumber: String(initial?.application_number ?? 1),
    issueDate: initial?.issue_date?.slice(0, 10) ?? today,
    subject: initial?.subject ?? "Subcontractor Payment Application",
    attention: initial?.attention ?? "",
    clientName: initial?.client_name ?? "",
    clientAddress: initial?.client_address ?? "",
    projectName: initial?.project_name ?? "",
    retentionPercent: String(initial?.retention_percent ?? 10),
    taxPercent: String(initial?.tax_percent ?? 5),
    currency: initial?.currency ?? orgCurrency,
    paymentTerms: initial?.payment_terms ?? orgPaymentTerms,
    bankDetails: initial?.bank_details ?? "",
  };
}

function baselineValues(
  baseline: PaymentApplicationBaseline,
  today: string,
  orgCurrency: string,
): PaymentApplicationFormValues {
  return {
    clientId: "",
    projectId: String(baseline.project_id),
    contractId: String(baseline.contract_id),
    reference: baseline.reference,
    applicationNumber: String(baseline.application_number),
    issueDate: today,
    subject: baseline.subject,
    attention: baseline.attention ?? "",
    clientName: baseline.client_name,
    clientAddress: baseline.client_address ?? "",
    projectName: baseline.project_name,
    retentionPercent: String(baseline.retention_percent),
    taxPercent: String(baseline.tax_percent),
    currency: normalizeCurrency(baseline.currency) || orgCurrency,
    paymentTerms: baseline.payment_terms ?? "",
    bankDetails: baseline.bank_details ?? "",
  };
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
  const [tables, setTables] = useState<
    Array<{
      id: string;
      title: string;
      lines: PaymentApplicationLine[];
      customColumns: PaymentApplicationCustomColumn[];
      hideTotalInPdf: boolean;
      columnLabels: PaymentApplicationColumnLabels;
      autoMergeColumns: string[];
    }>
  >(() =>
    extractWorkTables(initial?.lines ?? [], initial?.meta_json).map((t, idx) => ({
      id: `table-${idx + 1}`,
      title: t.title,
      lines: t.lines,
      customColumns: t.customColumns,
      hideTotalInPdf: t.hideTotalInPdf,
      columnLabels: t.columnLabels,
      autoMergeColumns: t.autoMergeColumns,
    })),
  );
  const lines = useMemo(() => tables.flatMap((t) => t.lines), [tables]);
  const [linesDirty, setLinesDirty] = useState(false);
  const [showRetentionInput, setShowRetentionInput] = useState(false);
  const [editingBankOverride, setEditingBankOverride] = useState(
    Boolean(initial?.bank_details?.trim()),
  );
  // Set only on the post-save navigation: the guard reads it at block time, so the
  // navigate call does not have to wait for a re-render to see clean state.
  const allowNavigation = useRef(false);

  const locked =
    Boolean(isEdit && initial && LOCKED_STATUSES.has(initial.status));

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

  const orgCurrency = normalizeCurrency(organization.currency) || "AED";
  const formToday = shopToday(organization);
  const form = useForm<PaymentApplicationFormValues>({
    resolver: zodResolver(paymentApplicationFormSchema),
    defaultValues: defaultValues({
      initial,
      orgPaymentTerms,
      orgCurrency,
      today: formToday,
    }),
  });

  const handleTableLinesChange = (tableIndex: number, nextLines: PaymentApplicationLine[]) => {
    setTables((prev) =>
      prev.map((t, i) => (i === tableIndex ? { ...t, lines: nextLines } : t)),
    );
    setLinesDirty(true);
  };

  const handleTableCustomColumnsChange = (
    tableIndex: number,
    customColumns: PaymentApplicationCustomColumn[],
  ) => {
    setTables((prev) =>
      prev.map((t, i) => (i === tableIndex ? { ...t, customColumns } : t)),
    );
    setLinesDirty(true);
  };

  const handleTableTitleChange = (tableIndex: number, title: string) => {
    setTables((prev) =>
      prev.map((t, i) => (i === tableIndex ? { ...t, title } : t)),
    );
    setLinesDirty(true);
  };

  const handleTableHideTotalChange = (tableIndex: number, hideTotalInPdf: boolean) => {
    setTables((prev) =>
      prev.map((t, i) => (i === tableIndex ? { ...t, hideTotalInPdf } : t)),
    );
    setLinesDirty(true);
  };

  const handleTableColumnLabelsChange = (
    tableIndex: number,
    columnLabels: PaymentApplicationColumnLabels,
  ) => {
    setTables((prev) =>
      prev.map((t, i) => (i === tableIndex ? { ...t, columnLabels } : t)),
    );
    setLinesDirty(true);
  };

  const handleTableAutoMergeChange = (
    tableIndex: number,
    autoMergeColumns: string[],
  ) => {
    setTables((prev) =>
      prev.map((t, i) => (i === tableIndex ? { ...t, autoMergeColumns } : t)),
    );
    setLinesDirty(true);
  };

  const handleAddTable = () => {
    setTables((prev) => [
      ...prev,
      {
        id: `table-${Date.now()}-${prev.length + 1}`,
        title: `Table ${prev.length + 1}`,
        lines: [newPaymentApplicationLine("1")],
        customColumns: [],
        hideTotalInPdf: false,
        columnLabels: {},
        autoMergeColumns: [],
      },
    ]);
    setLinesDirty(true);
  };

  const handleRemoveTable = (tableIndex: number) => {
    setTables((prev) => {
      if (prev.length <= 1) return prev;
      return prev.filter((_, i) => i !== tableIndex);
    });
    setLinesDirty(true);
  };

  // Queries
  const clientsQuery = useQuery({
    queryKey: queryKey(context, "clients"),
    queryFn: ({ signal }) => clientsApi.list(store.api, context, signal),
    select: (rows) => rows.filter((row) => !row.archived_at),
  });

  const projectsQuery = useQuery({
    queryKey: queryKey(context, "projects"),
    queryFn: ({ signal }) => projectsApi.list(store.api, context, signal),
    select: (rows) => rows.filter((row) => !row.archived_at),
  });

  const contractsQuery = useQuery({
    queryKey: queryKey(context, "contracts"),
    queryFn: ({ signal }) => billingApi.contracts(store.api, context, undefined, signal),
  });

  const taxesQuery = useTaxes();

  const [progressiveSourceRef, setProgressiveSourceRef] = useState<string>("");
  const [duplicateSourceRef, setDuplicateSourceRef] = useState<string>("");
  const [duplicatedMeta, setDuplicatedMeta] = useState<Record<string, unknown> | undefined>(undefined);

  // Contract baseline applicator: one-shot per contract selection; latest selection wins if a slower request resolves late.
  const baselineSeqRef = useRef(0);
  const applyContractBaseline = useCallback(
    async (cId: number) => {
      const seq = ++baselineSeqRef.current;
      try {
        setError("");
        const baseline = await paymentApplicationsApi.nextBaseline(
          store.api,
          context,
          cId,
        );
        if (seq !== baselineSeqRef.current) return;
        form.reset(baselineValues(baseline, formToday, orgCurrency));
        setTables([
          {
            id: "table-1",
            title: "",
            lines: baseline.lines,
            customColumns: [],
            hideTotalInPdf: false,
            columnLabels: {},
            autoMergeColumns: [],
          },
        ]);
        setLinesDirty(true);
      } catch (err) {
        if (seq !== baselineSeqRef.current) return;
        setError(safeMessage(err));
      }
    },
    [store.api, context, form, formToday, orgCurrency],
  );

  // Initial baseline from ?contractId=, applied exactly once per contract id.
  const qContractId = useMemo(() => {
    const raw = searchParams.get("contractId");
    const parsed = Number(raw);
    return raw && Number.isSafeInteger(parsed) && parsed > 0 ? parsed : null;
  }, [searchParams]);
  const appliedContractRef = useRef<number | null>(null);
  useEffect(() => {
    if (isEdit || qContractId === null) return;
    if (appliedContractRef.current === qContractId) return;
    appliedContractRef.current = qContractId;
    void applyContractBaseline(qContractId);
  }, [isEdit, qContractId, applyContractBaseline]);

  // Pre-fill client from ?clientId= when creating from Client detail page.
  const qClientId = useMemo(() => {
    const raw = searchParams.get("clientId");
    const parsed = Number(raw);
    return raw && Number.isSafeInteger(parsed) && parsed > 0 ? parsed : null;
  }, [searchParams]);
  const appliedClientRef = useRef<number | null>(null);
  useEffect(() => {
    if (isEdit || qClientId === null || qContractId !== null) return;
    if (appliedClientRef.current === qClientId) return;
    const matched = clientsQuery.data?.find((c) => c.id === qClientId);
    if (!matched) return;
    appliedClientRef.current = qClientId;
    form.setValue("clientId", String(matched.id), { shouldDirty: false });
    form.setValue("clientName", matched.name, { shouldDirty: false });
    form.setValue("clientAddress", matched.address ?? "", { shouldDirty: false });
  }, [isEdit, qClientId, qContractId, clientsQuery.data, form]);

  // Pre-fill project (and its client) from ?projectId= when creating from Project detail page.
  const qProjectId = useMemo(() => {
    const raw = searchParams.get("projectId");
    const parsed = Number(raw);
    return raw && Number.isSafeInteger(parsed) && parsed > 0 ? parsed : null;
  }, [searchParams]);
  const appliedProjectRef = useRef<number | null>(null);
  useEffect(() => {
    if (isEdit || qProjectId === null || qContractId !== null) return;
    if (appliedProjectRef.current === qProjectId) return;
    const matchedProj = projectsQuery.data?.find((p) => p.id === qProjectId);
    if (!matchedProj) return;
    appliedProjectRef.current = qProjectId;
    form.setValue("projectId", String(matchedProj.id), { shouldDirty: false });
    form.setValue("projectName", matchedProj.name, { shouldDirty: false });
    if (matchedProj.client_id && clientsQuery.data) {
      const matchedClient = clientsQuery.data.find((c) => c.id === matchedProj.client_id);
      if (matchedClient) {
        form.setValue("clientId", String(matchedClient.id), { shouldDirty: false });
        form.setValue("clientName", matchedClient.name, { shouldDirty: false });
        form.setValue("clientAddress", matchedClient.address ?? "", { shouldDirty: false });
      }
    }
  }, [isEdit, qProjectId, qContractId, projectsQuery.data, clientsQuery.data, form]);

  // Progressive claim from ?fromApp=, carrying over cumulative work & table structure.
  const qFromAppId = useMemo(() => {
    const raw = searchParams.get("fromApp");
    const parsed = Number(raw);
    return raw && Number.isSafeInteger(parsed) && parsed > 0 ? parsed : null;
  }, [searchParams]);
  const appliedFromAppRef = useRef<number | null>(null);
  useEffect(() => {
    if (isEdit || qFromAppId === null) return;
    if (appliedFromAppRef.current === qFromAppId) return;
    appliedFromAppRef.current = qFromAppId;
    void (async () => {
      try {
        setError("");
        const prevApp = await paymentApplicationsApi.get(store.api, context, qFromAppId);
        const nextClaim = createNextApplicationDraft(prevApp, formToday);
        form.reset({
          clientId: "",
          projectId: nextClaim.project_id ? String(nextClaim.project_id) : "",
          contractId: nextClaim.contract_id ? String(nextClaim.contract_id) : "",
          reference: nextClaim.reference,
          applicationNumber: String(nextClaim.application_number),
          issueDate: nextClaim.issue_date,
          subject: nextClaim.subject,
          attention: nextClaim.attention ?? "",
          clientName: nextClaim.client_name,
          clientAddress: nextClaim.client_address ?? "",
          projectName: nextClaim.project_name ?? "",
          retentionPercent: String(nextClaim.retention_percent),
          taxPercent: String(nextClaim.tax_percent),
          currency: normalizeCurrency(nextClaim.currency) || orgCurrency,
          paymentTerms: nextClaim.payment_terms ?? orgPaymentTerms,
          bankDetails: nextClaim.bank_details ?? "",
        });
        setTables(
          extractWorkTables(nextClaim.lines, prevApp.meta_json).map((t, idx) => ({
            id: `table-${idx + 1}`,
            title: t.title,
            lines: t.lines,
            customColumns: t.customColumns,
            hideTotalInPdf: t.hideTotalInPdf,
            columnLabels: t.columnLabels,
            autoMergeColumns: t.autoMergeColumns,
          })),
        );
        setProgressiveSourceRef(prevApp.reference);
        setLinesDirty(true);
      } catch (err) {
        setError(safeMessage(err));
      }
    })();
  }, [isEdit, qFromAppId, store.api, context, form, formToday, orgCurrency, orgPaymentTerms]);

  // Duplicate as new draft from ?duplicateFrom=, copying all fields, tables, and lines.
  const qDuplicateFromId = useMemo(() => {
    const raw = searchParams.get("duplicateFrom");
    const parsed = Number(raw);
    return raw && Number.isSafeInteger(parsed) && parsed > 0 ? parsed : null;
  }, [searchParams]);
  const appliedDuplicateRef = useRef<number | null>(null);
  useEffect(() => {
    if (isEdit || qDuplicateFromId === null) return;
    if (appliedDuplicateRef.current === qDuplicateFromId) return;
    appliedDuplicateRef.current = qDuplicateFromId;
    void (async () => {
      try {
        setError("");
        const sourceApp = await paymentApplicationsApi.get(
          store.api,
          context,
          qDuplicateFromId,
        );
        form.reset({
          clientId: "",
          projectId: sourceApp.project_id ? String(sourceApp.project_id) : "",
          contractId: sourceApp.contract_id ? String(sourceApp.contract_id) : "",
          reference: `${sourceApp.reference}-COPY`,
          applicationNumber: String((sourceApp.application_number || 0) + 1),
          issueDate: formToday,
          subject: sourceApp.subject,
          attention: sourceApp.attention ?? "",
          clientName: sourceApp.client_name,
          clientAddress: sourceApp.client_address ?? "",
          projectName: sourceApp.project_name ?? "",
          retentionPercent: String(sourceApp.retention_percent),
          taxPercent: String(sourceApp.tax_percent),
          currency: normalizeCurrency(sourceApp.currency) || orgCurrency,
          paymentTerms: sourceApp.payment_terms ?? orgPaymentTerms,
          bankDetails: sourceApp.bank_details ?? "",
        });
        setTables(
          extractWorkTables(sourceApp.lines, sourceApp.meta_json).map((t, idx) => ({
            id: `table-${idx + 1}`,
            title: t.title,
            lines: t.lines,
            customColumns: t.customColumns,
            hideTotalInPdf: t.hideTotalInPdf,
            columnLabels: t.columnLabels,
            autoMergeColumns: t.autoMergeColumns,
          })),
        );
        setDuplicatedMeta(sourceApp.meta_json);
        setDuplicateSourceRef(sourceApp.reference);
        setLinesDirty(true);
      } catch (err) {
        setError(safeMessage(err));
      }
    })();
  }, [
    isEdit,
    qDuplicateFromId,
    store.api,
    context,
    form,
    formToday,
    orgCurrency,
    orgPaymentTerms,
  ]);

  // Single-project orgs: preselect the only project instead of fabricating an id at save.
  const projectAutoFilled = useRef(false);
  useEffect(() => {
    if (projectAutoFilled.current) return;
    const current = form.getValues("projectId");
    if (current !== "") {
      projectAutoFilled.current = true;
      return;
    }
    const only = projectsQuery.data?.length === 1 ? projectsQuery.data[0] : undefined;
    if (only) {
      projectAutoFilled.current = true;
      form.setValue("projectId", String(only.id));
      if (!form.getValues("projectName")) form.setValue("projectName", only.name);
    }
  }, [projectsQuery.data, form]);

  // Match the current client name to the clients list so the select reflects a client
  // pulled in by a project, contract baseline or an existing record. Only fills an empty
  // selection; the user's explicit pick is never overridden.
  const clientIdValue = form.watch("clientId");
  const clientNameValue = form.watch("clientName");
  useEffect(() => {
    if (clientIdValue !== "") return;
    const name = (clientNameValue ?? "").trim().toLowerCase();
    if (!name) return;
    const matched = clientsQuery.data?.find(
      (c) => c.name.trim().toLowerCase() === name,
    );
    if (matched) form.setValue("clientId", String(matched.id));
  }, [clientsQuery.data, clientIdValue, clientNameValue, form]);

  // Manual client pick: autofill contact fields.
  const handleClientPicked = (clientId: string) => {
    if (!clientId) return;
    const client = clientsQuery.data?.find((c) => c.id === Number(clientId));
    if (!client) return;
    form.setValue("clientName", client.name);
    if (client.address) form.setValue("clientAddress", client.address);
    const salutation = (client.meta_json as Record<string, unknown> | undefined)
      ?.salutation as string | undefined;
    form.setValue("attention", client.contact_name || salutation || "");
  };

  // Manual project pick: autofill project name and, when no client is chosen, its client.
  const handleProjectPicked = (projectId: string) => {
    if (!projectId) return;
    const proj = projectsQuery.data?.find((p) => p.id === Number(projectId));
    if (!proj) return;
    form.setValue("projectName", proj.name);
    if (proj.client_id && !form.getValues("clientId")) {
      const client = clientsQuery.data?.find((c) => c.id === proj.client_id);
      form.setValue("clientId", String(proj.client_id));
      if (client) {
        form.setValue("clientName", client.name);
        if (client.address) form.setValue("clientAddress", client.address);
        form.setValue("attention", client.contact_name || "");
      }
    }
  };

  const handleContractPicked = (contractId: string) => {
    if (!contractId) return;
    void applyContractBaseline(Number(contractId));
  };

  // Calculations
  const retentionPercent = Number(form.watch("retentionPercent")) || 0;
  const taxPercent = Number(form.watch("taxPercent")) || 0;
  const summary = useMemo(() => {
    return computePaymentApplicationSummary(lines, retentionPercent, taxPercent);
  }, [lines, retentionPercent, taxPercent]);

  // Validation
  const hasOverClaim = useMemo(() => {
    return lines.some((l) => l.overall_progress_percent > 100);
  }, [lines]);

  const buildMetaJson = (): Record<string, unknown> => {
    const hasCustomCols = tables.some((t) => t.customColumns.length > 0);
    const hasHiddenTotal = tables.some((t) => t.hideTotalInPdf);
    const hasColumnLabels = tables.some(
      (t) => Object.keys(t.columnLabels).length > 0,
    );
    const hasAutoMerge = tables.some((t) => t.autoMergeColumns.length > 0);
    const workTablesMeta =
      tables.length > 1 ||
      tables[0]?.title.trim() ||
      hasCustomCols ||
      hasHiddenTotal ||
      hasColumnLabels ||
      hasAutoMerge
        ? tables.map((t) => ({
            title: t.title.trim(),
            count: t.lines.length,
            custom_columns: t.customColumns,
            hide_total_in_pdf: t.hideTotalInPdf,
            column_labels: t.columnLabels,
            auto_merge_columns: t.autoMergeColumns,
          }))
        : [];
    return {
      ...(duplicatedMeta ?? initial?.meta_json ?? {}),
      custom_columns: tables[0]?.customColumns ?? [],
      hide_table_totals_pdf: Boolean(tables[0]?.hideTotalInPdf),
      column_labels: tables[0]?.columnLabels ?? {},
      auto_merge_columns: tables[0]?.autoMergeColumns ?? [],
      work_tables: workTablesMeta,
    };
  };

  const listPath = `/org/${context.orgId}/payment-applications`;

  const handleSave = (status: "draft" | "submitted") =>
    form.handleSubmit(async (values) => {
      if (locked) return;
      if (status === "submitted" && hasOverClaim) {
        setError("Cannot submit claim: one or more lines exceed 100% total progress.");
        return;
      }
      if (status === "submitted") {
        const hasLine = lines.some(
          (l) => l.unit_of_measure !== "HEADING" && l.description.trim().length > 0,
        );
        if (!hasLine || summary.current_work_minor <= 0 || summary.total_amount_minor <= 0) {
          setError(
            "Add at least one line item with a description and a positive claim amount before submitting.",
          );
          return;
        }
      }
      try {
        setSaving(true);
        setSaveMode(status);
        setError("");
        const payload = paymentApplicationPayload(values, status, lines, buildMetaJson());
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
        // Clean state before navigating so the unsaved-changes guard stays quiet.
        // The guard's blocker closes over the last rendered `unsaved` value, so the
        // reset must be flushed to the DOM before navigate() runs.
        allowNavigation.current = true;
        flushSync(() => {
          form.reset(values);
          setLinesDirty(false);
        });
        navigate(listPath);
      } catch (err) {
        setError(safeMessage(err));
      } finally {
        setSaving(false);
        setSaveMode(null);
      }
    });

  const handlePreview = () => {
    const parsed = paymentApplicationFormSchema.safeParse(form.getValues());
    if (!parsed.success) {
      setError("Fix the highlighted fields before previewing the document.");
      return;
    }
    const payload = paymentApplicationPayload(parsed.data, "draft", lines, buildMetaJson());
    setPreviewSpec(paymentApplicationSpec(organization, payload));
    setError("");
  };

  const pageTitle = isEdit ? "Edit Payment Application" : "New Payment Application";

  const clientOptions = useMemo(
    () => [
      { value: "", label: "Select a client..." },
      ...(clientsQuery.data?.map((c) => ({ value: String(c.id), label: c.name })) ?? []),
    ],
    [clientsQuery.data],
  );
  const projectOptions = useMemo(
    () => [
      { value: "", label: "Select a project..." },
      ...(projectsQuery.data?.map((p) => ({ value: String(p.id), label: p.name })) ?? []),
    ],
    [projectsQuery.data],
  );
  const contractOptions = useMemo(
    () => [
      { value: "", label: "Select contract baseline..." },
      ...(contractsQuery.data?.map((c) => ({
        value: String(c.id),
        label: c.contract_number ? `${c.contract_number} - ${c.title}` : c.title,
      })) ?? []),
    ],
    [contractsQuery.data],
  );

  // Selected client record for the client card preview
  const selectedClient = useMemo(() => {
    if (clientIdValue) {
      return clientsQuery.data?.find((c) => c.id === Number(clientIdValue)) ?? null;
    }
    if (clientNameValue) {
      return (
        clientsQuery.data?.find(
          (c) => c.name.toLowerCase() === clientNameValue.toLowerCase(),
        ) ?? null
      );
    }
    return null;
  }, [clientIdValue, clientNameValue, clientsQuery.data]);

  return (
    <FormPage
      title={pageTitle}
      description="Subcontractor cumulative progress tracking, baseline integration, and AIA/NNT progress claims."
      wide
      unsaved={
        (form.formState.isDirty || linesDirty) && !locked && !allowNavigation.current
      }
      actions={
        <div className="payment-apps-actions">
          <Button
            type="button"
            variant="ghost"
            onClick={() => navigate(listPath)}
            disabled={saving}
          >
            Discard
          </Button>
          <Button type="button" variant="secondary" onClick={handlePreview} disabled={saving}>
            <Eye size={14} aria-hidden="true" />
            Preview PDF
          </Button>
          {!locked && (
            <>
              <Button
                type="button"
                variant="secondary"
                pending={saving && saveMode === "draft"}
                onClick={() => void handleSave("draft")()}
              >
                Save as Draft
              </Button>
              <Button
                type="button"
                variant="primary"
                disabled={hasOverClaim || saving}
                pending={saving && saveMode === "submitted"}
                onClick={() => void handleSave("submitted")()}
              >
                Submit Claim
              </Button>
            </>
          )}
        </div>
      }
      saveActions={null}
      onSubmit={(e) => {
        e.preventDefault();
        if (!locked) void handleSave("draft")();
      }}
    >
      <div className="payment-apps-container">
        {error && <InlineAlert tone="error">{error}</InlineAlert>}

        {locked && (
          <InlineAlert tone="info">
            This payment application is <strong>{initial?.status}</strong> and can no
            longer be edited.
          </InlineAlert>
        )}

        {progressiveSourceRef && (
          <InlineAlert tone="info">
            Progressive claim based on <strong>{progressiveSourceRef}</strong>. Previous work is carried forward as baseline—enter only the new work completed in <strong>CURR WORK</strong> until items reach 100%.
          </InlineAlert>
        )}

        {duplicateSourceRef && (
          <InlineAlert tone="info">
            Duplicating <strong>{duplicateSourceRef}</strong> as a new draft. Review the reference, application number, and amounts, then click <strong>Save Draft</strong>.
          </InlineAlert>
        )}

        {hasOverClaim && (
          <InlineAlert tone="warning">
            One or more lines exceed 100% total progress. Subcontractor payment
            applications cannot claim more than 100% of the contracted scope.
          </InlineAlert>
        )}

        <FormErrorSummary
          errors={form.formState.errors}
          getLabel={(path) =>
            paymentApplicationFieldLabels[
              path as keyof PaymentApplicationFormValues
            ] ?? path
          }
        />

        <fieldset className="payment-apps-fieldset" disabled={locked}>
          {/* Section 1: Project, Contract & Client Details */}
          <FormSection
            title="Contract & Counterparty"
            description="Link to an active subcontract baseline to pull cumulative historical work automatically."
          >
            <div className="grid grid-cols-1 md:grid-cols-3 gap-4 mb-4">
              <RHFSelect
                control={form.control}
                name="clientId"
                label="Client"
                options={clientOptions}
                onValueChange={handleClientPicked}
              />
              <RHFSelect
                control={form.control}
                name="projectId"
                label="Project (optional)"
                options={projectOptions}
                onValueChange={handleProjectPicked}
              />
              <RHFSelect
                control={form.control}
                name="contractId"
                label="Contract (optional)"
                options={contractOptions}
                onValueChange={handleContractPicked}
              />
              <RHFField
                control={form.control}
                name="reference"
                label="Application Reference"
                required
              />
              <RHFField
                control={form.control}
                name="applicationNumber"
                label="Application Number"
                required
                inputProps={{ inputMode: "numeric" }}
              />
              <RHFField
                control={form.control}
                name="issueDate"
                label="Issue Date"
                required
                inputProps={{ type: "date" }}
              />
              <div className="md:col-span-3">
                <RHFField
                  control={form.control}
                  name="subject"
                  label="Subject"
                  required
                />
              </div>
            </div>

            {/* Client Card & Contact Info Autofill */}
            {selectedClient && (
              <div
                data-testid="payment-apps-client-card"
                className="detail-panel payment-apps-client-card"
              >
                <div className="payment-apps-client-card-row">
                  <Building2 size={15} className="text-secondary" aria-hidden="true" />
                  <strong>Client:</strong> {selectedClient.name}
                </div>
                {selectedClient.contact_name && (
                  <div className="payment-apps-client-card-row">
                    <User size={15} className="text-secondary" aria-hidden="true" />
                    <strong>Contact:</strong> {selectedClient.contact_name}
                  </div>
                )}
                {selectedClient.email && (
                  <div className="payment-apps-client-card-row">
                    <Mail size={15} className="text-secondary" aria-hidden="true" />
                    <strong>Email:</strong> {selectedClient.email}
                  </div>
                )}
                {selectedClient.phone && (
                  <div className="payment-apps-client-card-row">
                    <Phone size={15} className="text-secondary" aria-hidden="true" />
                    <strong>Phone:</strong> {selectedClient.phone}
                  </div>
                )}
                {selectedClient.address && (
                  <div className="payment-apps-client-card-row payment-apps-client-card-wide">
                    <MapPin size={15} className="text-secondary" aria-hidden="true" />
                    <strong>Address:</strong> {selectedClient.address}
                  </div>
                )}
                {Boolean(
                  selectedClient.meta_json?.tax_id ||
                    selectedClient.meta_json?.tax_number ||
                    selectedClient.meta_json?.trn,
                ) && (
                  <div className="payment-apps-client-card-row payment-apps-client-card-wide">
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

            <details
              className="rounded-md border border-border p-3"
              open={!selectedClient || !form.watch("clientName")?.trim()}
            >
              <summary className="cursor-pointer text-xs font-medium text-muted-foreground">
                Customize printed client &amp; project details (optional)
              </summary>
              <div className="grid grid-cols-1 md:grid-cols-3 gap-4 mt-3">
                <RHFField
                  control={form.control}
                  name="clientName"
                  label="Client Name"
                  required
                />
                <RHFField control={form.control} name="attention" label="Attention" />
                <RHFField
                  control={form.control}
                  name="projectName"
                  label="Project Name (optional)"
                />
                <div className="payment-apps-field-wide">
                  <RHFTextarea
                    control={form.control}
                    name="clientAddress"
                    label="Client Address"
                    inputProps={{
                      rows: 3,
                      autoComplete: "street-address",
                      placeholder: "Building, street\nCity, Country",
                    }}
                  />
                </div>
              </div>
            </details>
          </FormSection>

          {/* Section 2: Progress Spreadsheet (supports single or multiple tables) */}
          <FormSection
            title="Work progress"
            description="Detailed schedule of values, completed previous work, and current progress."
          >
            <div className="space-y-6">
              {tables.map((table, tIdx) => (
                <div key={table.id} className="space-y-2">
                  {(tables.length > 1 || table.title.trim() !== "") && (
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex-1 min-w-48 max-w-md">
                        <Input
                          aria-label={`Table ${tIdx + 1} title`}
                          placeholder={`Table ${tIdx + 1} title (e.g. Electrical Works)`}
                          value={table.title}
                          disabled={locked}
                          onChange={(e) => handleTableTitleChange(tIdx, e.target.value)}
                        />
                      </div>
                      {!locked && tables.length > 1 && (
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          onClick={() => handleRemoveTable(tIdx)}
                        >
                          <Trash2 size={14} aria-hidden="true" />
                          Remove Table
                        </Button>
                      )}
                    </div>
                  )}
                  <PaymentApplicationTable
                    lines={table.lines}
                    onChange={
                      locked ? undefined : (next) => handleTableLinesChange(tIdx, next)
                    }
                    customColumns={table.customColumns}
                    onCustomColumnsChange={
                      locked
                        ? undefined
                        : (cols) => handleTableCustomColumnsChange(tIdx, cols)
                    }
                    hideTotalInPdf={table.hideTotalInPdf}
                    onHideTotalInPdfChange={
                      locked
                        ? undefined
                        : (hide) => handleTableHideTotalChange(tIdx, hide)
                    }
                    columnLabels={table.columnLabels}
                    onColumnLabelsChange={
                      locked
                        ? undefined
                        : (labels) => handleTableColumnLabelsChange(tIdx, labels)
                    }
                    autoMergeColumns={table.autoMergeColumns}
                    onAutoMergeColumnsChange={
                      locked
                        ? undefined
                        : (cols) => handleTableAutoMergeChange(tIdx, cols)
                    }
                    currency={form.watch("currency") || orgCurrency}
                    readOnly={locked}
                  />
                </div>
              ))}

              {tables.length > 1 && (
                <div className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-border bg-surface-subtle px-4 py-2 text-xs">
                  <span className="font-semibold text-foreground">
                    Combined Total ({tables.length} tables, {lines.length} items)
                  </span>
                  <div className="flex flex-wrap gap-4 tabular-nums">
                    <span>
                      Contract:{" "}
                      <strong>
                        {formatMoney(
                          summary.contract_total_minor,
                          form.watch("currency") || orgCurrency,
                        )}
                      </strong>
                    </span>
                    <span>
                      Prev:{" "}
                      <strong>
                        {formatMoney(
                          summary.previous_work_minor,
                          form.watch("currency") || orgCurrency,
                        )}
                      </strong>
                    </span>
                    <span>
                      Curr:{" "}
                      <strong>
                        {formatMoney(
                          summary.current_work_minor,
                          form.watch("currency") || orgCurrency,
                        )}
                      </strong>
                    </span>
                    <span>
                      Cumulative:{" "}
                      <strong>
                        {formatMoney(
                          summary.cumulative_work_minor,
                          form.watch("currency") || orgCurrency,
                        )}
                      </strong>
                    </span>
                  </div>
                </div>
              )}

              {!locked && (
                <div>
                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    onClick={handleAddTable}
                  >
                    <Plus size={14} aria-hidden="true" />
                    Add Table
                  </Button>
                </div>
              )}
            </div>
          </FormSection>

          {/* Section 3: Tax & Withholding + Summary (Invoice/Quote editor style) */}
          <div className="payment-apps-financial-grid">
            <section
              className="payment-apps-section"
              aria-label="Tax & adjustments"
            >
              <div className="flex items-center gap-2">
                <SlidersHorizontal className="h-4 w-4 text-brand" aria-hidden="true" />
                <h3 className="payment-apps-section-title">Tax &amp; adjustments</h3>
              </div>
              <div className="space-y-4 pt-1 text-xs">
                {(() => {
                  const currentTax = Number(form.watch("taxPercent") ?? 0);
                  const taxList = taxesQuery.data ?? [];
                  const matchedTax = taxList.find((t) => Number(t.percent) === currentTax);
                  const selectVal =
                    currentTax === 0
                      ? "0"
                      : matchedTax
                        ? String(matchedTax.percent)
                        : "custom";
                  return (
                    <div className="space-y-3">
                      <div className="max-w-xs">
                        <FormField
                          label="Tax"
                          hint={currentTax > 0 ? `Rate: ${currentTax}%` : undefined}
                        >
                          <Select
                            aria-label="Tax"
                            value={selectVal}
                            disabled={locked}
                            onChange={(e) => {
                              const v = e.target.value;
                              if (v === "custom") return;
                              form.setValue("taxPercent", v, { shouldDirty: true });
                            }}
                          >
                            <option value="0">No tax</option>
                            {taxList.map((t) => (
                              <option key={t.id} value={String(t.percent)}>
                                {t.name} ({t.percent}%)
                              </option>
                            ))}
                            {selectVal === "custom" && (
                              <option value="custom">Custom ({currentTax}%)</option>
                            )}
                          </Select>
                        </FormField>
                      </div>
                      {selectVal === "custom" && (
                        <div className="max-w-xs">
                          <RHFField
                            control={form.control}
                            name="taxPercent"
                            label="Custom VAT / Tax %"
                            required
                            inputProps={{ inputMode: "decimal" }}
                          />
                        </div>
                      )}
                    </div>
                  );
                })()}

                <div className="pt-3 border-t border-border/60 space-y-3">
                  <p className="text-xs font-medium text-muted-foreground">
                    More adjustments
                  </p>
                  {retentionPercent > 0 || showRetentionInput ? (
                    <div className="rounded-md border border-border bg-surface-subtle p-3 space-y-2">
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-semibold text-foreground text-xs">
                          Retention Withholding
                        </span>
                        {!locked && (
                          <Button
                            type="button"
                            variant="ghost"
                            size="sm"
                            aria-label="Remove retention"
                            onClick={() => {
                              setShowRetentionInput(false);
                              form.setValue("retentionPercent", "0", {
                                shouldDirty: true,
                              });
                            }}
                          >
                            Remove
                          </Button>
                        )}
                      </div>
                      <div className="max-w-xs">
                        <RHFField
                          control={form.control}
                          name="retentionPercent"
                          label="Retention %"
                          inputProps={{
                            type: "number",
                            step: "any",
                            min: "0",
                            max: "100",
                            "aria-label": "Retention %",
                          }}
                        />
                      </div>
                    </div>
                  ) : (
                    !locked && (
                      <div>
                        <Button
                          type="button"
                          variant="secondary"
                          size="sm"
                          onClick={() => {
                            setShowRetentionInput(true);
                            form.setValue("retentionPercent", "10", {
                              shouldDirty: true,
                            });
                          }}
                        >
                          <Plus size={14} aria-hidden="true" />
                          <span>Add retention</span>
                        </Button>
                      </div>
                    )
                  )}
                </div>

                <details className="pt-2 border-t border-border/60">
                  <summary className="text-xs font-semibold text-muted-foreground hover:text-foreground cursor-pointer">
                    Currency ({form.watch("currency") || orgCurrency})
                  </summary>
                  <div className="pt-3 max-w-xs">
                    <RHFField
                      control={form.control}
                      name="currency"
                      label="Currency"
                      required
                    />
                  </div>
                </details>
              </div>
            </section>

            <section
              className="payment-apps-section"
              aria-label="Payment application summary"
            >
              <div className="flex items-center gap-2">
                <Calculator className="h-4 w-4 text-brand" aria-hidden="true" />
                <h3 className="payment-apps-section-title">Summary</h3>
              </div>
              <div className="pt-1">
                <PaymentApplicationSummaryCard
                  summary={summary}
                  currency={form.watch("currency") || orgCurrency}
                  retentionPercent={retentionPercent}
                  taxPercent={taxPercent}
                  hideTitle
                  className="payment-apps-summary-card--embedded"
                />
              </div>
            </section>
          </div>

          {/* Section 4: Payment terms & bank details (Invoice/Quote editor style) */}
          <section
            className="payment-apps-section"
            aria-label="Payment terms and bank details"
          >
            <div className="flex items-center gap-2">
              <CreditCard className="h-4 w-4 text-brand" aria-hidden="true" />
              <h3 className="payment-apps-section-title">
                Payment terms &amp; bank details
              </h3>
            </div>
            <div className="space-y-4 pt-1">
              <RHFTextarea
                control={form.control}
                name="paymentTerms"
                label="Payment Terms"
                inputProps={{ rows: 3 }}
              />
              {(() => {
                const currentBank = form.watch("bankDetails") ?? "";
                const isOverridden = currentBank.trim().length > 0;
                const hasShared = orgBankDetails.trim().length > 0;
                const sharedFields = hasShared ? parseBankDetails(orgBankDetails) : [];

                return (
                  <details
                    className="mt-3 pt-3 border-t border-border/60"
                    open={isOverridden || editingBankOverride}
                  >
                    <summary className="text-xs font-semibold text-muted-foreground hover:text-foreground cursor-pointer">
                      Bank details{" "}
                      {!isOverridden && hasShared
                        ? "(Inherited from Organization Settings)"
                        : ""}
                    </summary>
                    <div className="space-y-3 pt-3">
                      {!isOverridden && !editingBankOverride && hasShared ? (
                        <div className="space-y-2">
                          <p className="text-xs text-muted-foreground">
                            Using shared Organization Settings bank details automatically.
                          </p>
                          <div className="border border-border bg-surface-subtle p-3 space-y-1 text-xs">
                            {sharedFields.length > 0 ? (
                              sharedFields.map((field, idx) => (
                                <div key={idx} className="flex justify-between gap-3">
                                  <span className="text-muted-foreground">{field.label}</span>
                                  <span className="font-mono text-foreground">{field.value}</span>
                                </div>
                              ))
                            ) : (
                              <pre className="whitespace-pre-wrap font-mono text-xs text-foreground">
                                {orgBankDetails}
                              </pre>
                            )}
                          </div>
                          {!locked && (
                            <Button
                              type="button"
                              variant="secondary"
                              size="sm"
                              onClick={() => {
                                form.setValue("bankDetails", orgBankDetails, {
                                  shouldDirty: true,
                                });
                                setEditingBankOverride(true);
                              }}
                            >
                              Override for this application
                            </Button>
                          )}
                        </div>
                      ) : (
                        <div className="space-y-2">
                          {hasShared && !locked && (
                            <div className="flex items-center justify-between gap-2">
                              <span className="text-xs text-muted-foreground">
                                Custom bank details for this payment application
                              </span>
                              <Button
                                type="button"
                                variant="ghost"
                                size="sm"
                                onClick={() => {
                                  form.setValue("bankDetails", "", {
                                    shouldDirty: true,
                                  });
                                  setEditingBankOverride(false);
                                }}
                              >
                                Reset to shared bank details
                              </Button>
                            </div>
                          )}
                          <RHFBankDetails
                            key={isOverridden ? "override" : "empty"}
                            control={form.control}
                            name="bankDetails"
                            disabled={locked}
                          />
                        </div>
                      )}
                    </div>
                  </details>
                );
              })()}
            </div>
          </section>
        </fieldset>
      </div>

      <PaymentApplicationPreviewDialog
        open={Boolean(previewSpec)}
        spec={previewSpec}
        onClose={() => setPreviewSpec(null)}
      />
    </FormPage>
  );
}
