import { useState, useMemo } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Button,
  DataTable,
  InlineAlert,
  Input,
  Select,
  Textarea,
  FormField,
  DateText,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
  Badge,
  useOptionalToast,
} from "../../design-system";
import { ListPage } from "../../layouts";
import { useAuth } from "../../auth/provider";
import { useWorkspace } from "../../app/workspace-context";
import { projectsApi } from "../../api/projects";
import {
  paymentApplicationsApi,
  type CreatePaymentApplicationPayload,
} from "../../api/payment-applications";
import {
  computeLineProgress,
  computePaymentApplicationSummary,
  type PaymentApplicationLine,
  type PaymentApplicationRecord,
} from "../../domain/payment-application";
import { paymentApplicationSpec } from "./payment-application-spec";
import { PaymentApplicationPreviewDialog } from "./payment-application-preview";
import { safeMessage } from "../../api/errors";
import { renderDocumentPdf } from "../../api/render-document-pdf";
import { Trash2, Plus, Eye, Download } from "lucide-react";
import type { PdfDocumentSpec } from "../../document-engine";
import "./payment-applications.css";

type View = "generator" | "history";

export default function PaymentApplicationsPage() {
  const { context } = useWorkspace();
  return (
    <PaymentApplicationsOwner
      key={`${context.sessionKey}:${context.generation}:${context.orgId}`}
    />
  );
}

function PaymentApplicationsOwner() {
  const { role } = useWorkspace();
  const [view, setView] = useState<View>("generator");

  return (
    <ListPage
      title="Subcontractor Payment Applications"
      description="Automated cumulative progress tracking with previous-progress carry-over and high-fidelity NNT PDF generation."
    >
      <Tabs
        activationMode="manual"
        value={view}
        onValueChange={(next) => setView(next as View)}
      >
        <TabsList label="Payment applications views">
          <TabsTrigger value="generator" disabled={role === "viewer"}>
            Application Generator
          </TabsTrigger>
          <TabsTrigger value="history">History & Claims</TabsTrigger>
        </TabsList>

        <TabsContent value="generator">
          <Generator onSaved={() => setView("history")} />
        </TabsContent>

        <TabsContent value="history">
          <History />
        </TabsContent>
      </Tabs>
    </ListPage>
  );
}

function History() {
  const { store } = useAuth();
  const { context, organization } = useWorkspace();
  const [previewSpec, setPreviewSpec] = useState<PdfDocumentSpec | null>(null);

  const query = useQuery({
    queryKey: ["payment-applications", context.orgId],
    queryFn: ({ signal }) =>
      paymentApplicationsApi.list(store.api, context, undefined, signal),
  });

  const handleDownload = async (app: PaymentApplicationRecord) => {
    const spec = paymentApplicationSpec(organization, app);
    const blob = await renderDocumentPdf(spec, () => true);
    const { saveLocalPdf } = await import("../../api/render-branded");
    const filename = `${app.reference.replace(/[/\\?%*:|"<>]/g, "-")}.pdf`;
    await saveLocalPdf(blob, filename);
  };

  return (
    <div className="payment-apps-container">
      <DataTable<PaymentApplicationRecord>
        mode="client"
        label="Payment Applications"
        data={query.data ?? []}
        getRowId={(r) => String(r.id)}
        loading={query.isLoading}
        error={query.isError ? safeMessage(query.error) : undefined}
        onRetry={() => void query.refetch()}
        emptyTitle="No payment applications found"
        emptyDescription="Create your first cumulative payment application using the generator tab."
        columns={[
          {
            header: "App #",
            accessorFn: (row) =>
              `#${String(row.application_number).padStart(2, "0")}`,
          },
          {
            header: "Reference",
            accessorFn: (row) => row.reference,
          },
          {
            header: "Project",
            accessorFn: (row) => row.project_name,
          },
          {
            header: "Client",
            accessorFn: (row) => row.client_name,
          },
          {
            header: "Date",
            cell: ({ row }) => <DateText value={row.original.issue_date} />,
          },
          {
            header: "Claim Amount",
            accessorFn: (row) =>
              `${(row.total_amount_minor / 100).toLocaleString("en-US", {
                minimumFractionDigits: 2,
                maximumFractionDigits: 2,
              })} ${row.currency}`,
          },
          {
            header: "Status",
            cell: ({ row }) => (
              <Badge
                tone={row.original.status === "certified" ? "success" : "brand"}
              >
                {row.original.status}
              </Badge>
            ),
          },
          {
            header: "Actions",
            cell: ({ row }) => {
              const app = row.original;
              return (
                <div style={{ display: "flex", gap: "6px" }}>
                  <Button
                    variant="ghost"
                    onClick={() => {
                      const spec = paymentApplicationSpec(organization, app);
                      setPreviewSpec(spec);
                    }}
                  >
                    <Eye size={14} style={{ marginRight: 4 }} /> Preview
                  </Button>
                  <Button
                    variant="ghost"
                    onClick={() => void handleDownload(app)}
                  >
                    <Download size={14} style={{ marginRight: 4 }} /> PDF
                  </Button>
                </div>
              );
            },
          },
        ]}
      />

      <PaymentApplicationPreviewDialog
        open={Boolean(previewSpec)}
        spec={previewSpec}
        onClose={() => setPreviewSpec(null)}
      />
    </div>
  );
}

const DEFAULT_SAMPLE_LINES: PaymentApplicationLine[] = [
  {
    item_number: "1",
    description: "ELECTRICAL ROOM (10th - 15th) Floor",
    quantity: 6,
    unit_of_measure: "NOS",
    unit_price_minor: 340000,
    total_amount_minor: 2040000,
    previous_progress_percent: 0,
    current_progress_percent: 50,
    overall_progress_percent: 50,
    previous_amount_minor: 0,
    current_amount_minor: 1020000,
    cumulative_amount_minor: 1020000,
  },
  {
    item_number: "2",
    description: "TEL ROOM & W/M ROOM",
    quantity: 13,
    unit_of_measure: "NOS",
    unit_price_minor: 230000,
    total_amount_minor: 2990000,
    previous_progress_percent: 0,
    current_progress_percent: 70,
    overall_progress_percent: 70,
    previous_amount_minor: 0,
    current_amount_minor: 2093000,
    cumulative_amount_minor: 2093000,
  },
  {
    item_number: "3",
    description: "CABLE TREY AND TRUNKING",
    quantity: "L/S",
    unit_of_measure: "L/S",
    unit_price_minor: 800000,
    total_amount_minor: 800000,
    previous_progress_percent: 0,
    current_progress_percent: 5,
    overall_progress_percent: 5,
    previous_amount_minor: 0,
    current_amount_minor: 40000,
    cumulative_amount_minor: 40000,
  },
  {
    item_number: "4",
    description: "PARKING LIGHT FIXING",
    quantity: 160,
    unit_of_measure: "NOS",
    unit_price_minor: 3500,
    total_amount_minor: 560000,
    previous_progress_percent: 0,
    current_progress_percent: 20,
    overall_progress_percent: 20,
    previous_amount_minor: 0,
    current_amount_minor: 70000,
    cumulative_amount_minor: 70000,
  },
  {
    item_number: "5",
    description: "Outdoor unit connection",
    quantity: 144,
    unit_of_measure: "NOS",
    unit_price_minor: 27800,
    total_amount_minor: 4003200,
    previous_progress_percent: 0,
    current_progress_percent: 50,
    overall_progress_percent: 50,
    previous_amount_minor: 0,
    current_amount_minor: 2001600,
    cumulative_amount_minor: 2001600,
  },
];

function Generator({ onSaved }: { onSaved: () => void }) {
  const { store } = useAuth();
  const { context, organization } = useWorkspace();
  const toast = useOptionalToast();
  const queryClient = useQueryClient();

  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [previewSpec, setPreviewSpec] = useState<PdfDocumentSpec | null>(null);

  // Form Header State
  const [projectId, setProjectId] = useState<number | null>(null);
  const [contractId, setContractId] = useState<number | null>(null);
  const [applicationNumber, setApplicationNumber] = useState<number>(1);
  const [reference, setReference] = useState<string>("NNT/2026/008");
  const [issueDate, setIssueDate] = useState<string>(
    new Date().toISOString().slice(0, 10),
  );
  const [subject, setSubject] = useState<string>("ELECTRICAL SUBCONTRACT WORK");
  const [attention, setAttention] = useState<string>("THE MANAGER");
  const [clientName, setClientName] = useState<string>(
    "M /S M.A.G. international electromechanical",
  );
  const [clientAddress, setClientAddress] = useState<string>(
    "P.B. box no.120960, Dubai\nUnited Arab Emirates",
  );
  const [projectName, setProjectName] = useState<string>("MAG G+15 AL FURJON");
  const [retentionPercent, setRetentionPercent] = useState<number>(10.0);
  const [taxPercent, setTaxPercent] = useState<number>(5.0);
  const [currency, setCurrency] = useState<string>(
    organization.currency || "AED",
  );
  const [paymentTerms, setPaymentTerms] = useState<string>(
    "• 90% Payment is due within 30 days from payment Application.\n• 10% Retention upon final inspection & handover.",
  );
  const [bankDetails, setBankDetails] = useState<string>(
    `Direct Transfer of funds can also be made to our account which is furnished below:\nAccount Name: ${organization.name}\nAccount No: 14462214520001\nIBAN: AE62 0030 0144 6221 4920 001\nBank: Commercial Bank of Dubai (CBD)`,
  );

  // 11-Column Spreadsheet Line Items
  const [lines, setLines] =
    useState<PaymentApplicationLine[]>(DEFAULT_SAMPLE_LINES);

  // New item draft inputs
  const [newItemDesc, setNewItemDesc] = useState("");
  const [newItemQty, setNewItemQty] = useState("1");
  const [newItemUnit, setNewItemUnit] = useState("NOS");
  const [newItemRate, setNewItemRate] = useState("1000");

  // Fetch projects list
  const projectsQuery = useQuery({
    queryKey: ["projects", context.orgId],
    queryFn: ({ signal }) => projectsApi.list(store.api, context, signal),
  });

  // Calculate live summary
  const summary = useMemo(() => {
    return computePaymentApplicationSummary(
      lines,
      retentionPercent,
      taxPercent,
    );
  }, [lines, retentionPercent, taxPercent]);

  // Handle baseline selection
  const handleSelectContract = async (cId: number) => {
    try {
      setContractId(cId);
      const baseline = await paymentApplicationsApi.nextBaseline(
        store.api,
        context,
        cId,
      );
      setProjectId(baseline.project_id);
      setApplicationNumber(baseline.application_number);
      setReference(baseline.reference);
      setSubject(baseline.subject);
      setClientName(baseline.client_name);
      if (baseline.client_address) setClientAddress(baseline.client_address);
      setProjectName(baseline.project_name);
      setRetentionPercent(baseline.retention_percent);
      setTaxPercent(baseline.tax_percent);
      setCurrency(baseline.currency);
      setLines(baseline.lines);
      setPaymentTerms(baseline.payment_terms);
      setBankDetails(baseline.bank_details);
    } catch (err) {
      setError(safeMessage(err));
    }
  };

  const handleUpdateCurrentPct = (index: number, newPctStr: string) => {
    const val = parseFloat(newPctStr) || 0;
    setLines((prev) =>
      prev.map((line, i) => {
        if (i !== index) return line;
        return computeLineProgress(line, val);
      }),
    );
  };

  const handleRemoveLine = (index: number) => {
    setLines((prev) => prev.filter((_, i) => i !== index));
  };

  const handleAddLine = () => {
    if (!newItemDesc.trim()) return;
    const qty = parseFloat(newItemQty) || 1;
    const rate = parseFloat(newItemRate) || 0;
    const rateMinor = Math.round(rate * 100);
    const totalMinor = Math.round(qty * rate * 100);

    const newLine: PaymentApplicationLine = {
      item_number: String(lines.length + 1),
      description: newItemDesc.trim(),
      quantity: qty,
      unit_of_measure: newItemUnit,
      unit_price_minor: rateMinor,
      total_amount_minor: totalMinor,
      previous_progress_percent: 0,
      current_progress_percent: 0,
      overall_progress_percent: 0,
      previous_amount_minor: 0,
      current_amount_minor: 0,
      cumulative_amount_minor: 0,
    };

    setLines((prev) => [...prev, newLine]);
    setNewItemDesc("");
    setNewItemQty("1");
    setNewItemRate("1000");
  };

  const constructPayload = (): CreatePaymentApplicationPayload => {
    return {
      project_id: projectId || 1,
      contract_id: contractId,
      application_number: applicationNumber,
      reference,
      issue_date: issueDate,
      subject,
      attention,
      client_name: clientName,
      client_address: clientAddress,
      project_name: projectName,
      retention_percent: retentionPercent,
      tax_percent: taxPercent,
      currency,
      status: "submitted",
      lines,
      payment_terms: paymentTerms,
      bank_details: bankDetails,
    };
  };

  const handlePreview = () => {
    const payload = constructPayload();
    const spec = paymentApplicationSpec(organization, payload);
    setPreviewSpec(spec);
  };

  const handleSave = async () => {
    try {
      setSaving(true);
      setError("");
      const payload = constructPayload();
      await paymentApplicationsApi.create(store.api, context, payload);
      toast?.notify({
        tone: "success",
        title: "Payment application created successfully",
      });
      await queryClient.invalidateQueries({
        queryKey: ["payment-applications", context.orgId],
      });
      onSaved();
    } catch (err) {
      setError(safeMessage(err));
    } finally {
      setSaving(false);
    }
  };

  const handleDirectDownload = async () => {
    try {
      const payload = constructPayload();
      const spec = paymentApplicationSpec(organization, payload);
      const blob = await renderDocumentPdf(spec, () => true);
      const { saveLocalPdf } = await import("../../api/render-branded");
      const filename = `${reference.replace(/[/\\?%*:|"<>]/g, "-")}.pdf`;
      await saveLocalPdf(blob, filename);
    } catch (err) {
      setError(safeMessage(err));
    }
  };

  const hasOverClaim = lines.some((l) => l.overall_progress_percent > 100);

  return (
    <div className="payment-apps-container">
      {error && <InlineAlert tone="error">{error}</InlineAlert>}
      {hasOverClaim && (
        <InlineAlert tone="warning">
          One or more lines exceed 100% total progress. Subcontractor payment
          applications cannot claim more than 100% of the contracted scope.
        </InlineAlert>
      )}

      {/* Contract & Baseline Selector */}
      <div
        className="payment-apps-form-grid"
        style={{ gridTemplateColumns: "repeat(auto-fit, minmax(200px, 1fr))" }}
      >
        <FormField label="Link to Project Contract (Optional)">
          <Select
            value={contractId ? String(contractId) : ""}
            onChange={(e) => {
              const val = e.target.value;
              if (val) void handleSelectContract(Number(val));
            }}
          >
            <option value="">Manual Project Scope (Standalone)</option>
            {projectsQuery.data?.map((p) => (
              <option key={p.id} value={String(p.id)}>
                {p.name}
              </option>
            ))}
          </Select>
        </FormField>

        <FormField label="Application Number">
          <Input
            type="number"
            value={String(applicationNumber)}
            onChange={(e) =>
              setApplicationNumber(Number(e.target.value) || 1)
            }
          />
        </FormField>

        <FormField label="Application Reference">
          <Input
            value={reference}
            onChange={(e) => setReference(e.target.value)}
          />
        </FormField>

        <FormField label="Issue Date">
          <Input
            type="date"
            value={issueDate}
            onChange={(e) => setIssueDate(e.target.value)}
          />
        </FormField>
      </div>

      {/* Project & Client Metadata */}
      <div className="payment-apps-form-grid">
        <FormField label="Project Name">
          <Input
            value={projectName}
            onChange={(e) => setProjectName(e.target.value)}
          />
        </FormField>

        <FormField label="Subject">
          <Input
            value={subject}
            onChange={(e) => setSubject(e.target.value)}
          />
        </FormField>

        <FormField label="Attention">
          <Input
            value={attention}
            onChange={(e) => setAttention(e.target.value)}
          />
        </FormField>

        <FormField label="Client Name">
          <Input
            value={clientName}
            onChange={(e) => setClientName(e.target.value)}
          />
        </FormField>

        <FormField label="Client Address & P.O. Box">
          <Input
            value={clientAddress}
            onChange={(e) => setClientAddress(e.target.value)}
          />
        </FormField>

        <FormField label="Retention %">
          <Input
            type="number"
            step="0.5"
            value={String(retentionPercent)}
            onChange={(e) =>
              setRetentionPercent(parseFloat(e.target.value) || 0)
            }
          />
        </FormField>

        <FormField label="VAT / Tax %">
          <Input
            type="number"
            step="0.5"
            value={String(taxPercent)}
            onChange={(e) => setTaxPercent(parseFloat(e.target.value) || 0)}
          />
        </FormField>

        <FormField label="Currency">
          <Input
            value={currency}
            onChange={(e) => setCurrency(e.target.value)}
          />
        </FormField>
      </div>

      {/* 11-Column Spreadsheet Table */}
      <div
        style={{
          display: "flex",
          justifyContent: "space-between",
          alignItems: "center",
          marginBottom: 6,
        }}
      >
        <h3 style={{ fontSize: "0.95rem", fontWeight: 600, margin: 0 }}>
          Scope of Work & Progress (11-Column Spreadsheet)
        </h3>
        <span className="payment-apps-text-muted" style={{ fontSize: "0.8rem" }}>
          Every subsequent application pulls cumulative amounts from the
          previous baseline.
        </span>
      </div>

      <div className="payment-apps-grid-wrapper">
        <table className="payment-apps-spreadsheet">
          <thead>
            <tr>
              <th className="text-center" style={{ width: 35 }}>
                SN
              </th>
              <th style={{ minWidth: 180 }}>DESCRIPTION</th>
              <th className="text-center" style={{ width: 60 }}>
                QTY
              </th>
              <th className="text-right" style={{ width: 85 }}>
                UNIT PRICE
              </th>
              <th className="text-right" style={{ width: 100 }}>
                TOTAL ({currency})
              </th>
              <th className="text-right col-prev" style={{ width: 85 }}>
                PREV WORK %
              </th>
              <th className="text-right col-curr" style={{ width: 95 }}>
                CURR WORK %
              </th>
              <th className="text-right" style={{ width: 85 }}>
                OVERALL %
              </th>
              <th className="text-right col-prev" style={{ width: 95 }}>
                PREV ({currency})
              </th>
              <th className="text-right col-curr" style={{ width: 95 }}>
                CURR ({currency})
              </th>
              <th className="text-right col-cum" style={{ width: 105 }}>
                CUMULATIVE
              </th>
              <th className="text-center" style={{ width: 45 }}></th>
            </tr>
          </thead>
          <tbody>
            {lines.map((line, idx) => {
              const isOver = line.overall_progress_percent > 100;
              return (
                <tr key={idx}>
                  <td className="text-center" style={{ fontWeight: 500 }}>
                    {line.item_number || idx + 1}
                  </td>
                  <td>
                    <Input
                      aria-label={`Description line ${idx + 1}`}
                      value={line.description}
                      onChange={(e) => {
                        const val = e.target.value;
                        setLines((prev) =>
                          prev.map((l, i) =>
                            i === idx ? { ...l, description: val } : l,
                          ),
                        );
                      }}
                    />
                  </td>
                  <td className="text-center">
                    {line.quantity}{" "}
                    {line.unit_of_measure && line.unit_of_measure !== "NOS"
                      ? line.unit_of_measure
                      : ""}
                  </td>
                  <td className="text-right">
                    {(line.unit_price_minor / 100).toLocaleString("en-US", {
                      minimumFractionDigits: 2,
                    })}
                  </td>
                  <td className="text-right" style={{ fontWeight: 500 }}>
                    {(line.total_amount_minor / 100).toLocaleString("en-US", {
                      minimumFractionDigits: 2,
                    })}
                  </td>
                  <td className="text-right col-prev">
                    {line.previous_progress_percent}%
                  </td>
                  <td className="text-right col-curr">
                    <Input
                      type="number"
                      step="any"
                      min="0"
                      max={100 - line.previous_progress_percent}
                      className="payment-apps-input-compact"
                      aria-label={`Current work percent line ${idx + 1}`}
                      value={String(line.current_progress_percent)}
                      onChange={(e) =>
                        handleUpdateCurrentPct(idx, e.target.value)
                      }
                    />
                  </td>
                  <td className="text-right">
                    {isOver ? (
                      <span className="payment-apps-badge-over">
                        {line.overall_progress_percent}% !
                      </span>
                    ) : (
                      <span style={{ fontWeight: 600 }}>
                        {line.overall_progress_percent}%
                      </span>
                    )}
                  </td>
                  <td className="text-right col-prev">
                    {(line.previous_amount_minor / 100).toLocaleString(
                      "en-US",
                      {
                        minimumFractionDigits: 2,
                      },
                    )}
                  </td>
                  <td className="text-right col-curr">
                    {(line.current_amount_minor / 100).toLocaleString("en-US", {
                      minimumFractionDigits: 2,
                    })}
                  </td>
                  <td className="text-right col-cum">
                    {(line.cumulative_amount_minor / 100).toLocaleString(
                      "en-US",
                      {
                        minimumFractionDigits: 2,
                      },
                    )}
                  </td>
                  <td className="text-center">
                    <Button
                      variant="ghost"
                      onClick={() => handleRemoveLine(idx)}
                      aria-label="Remove line item"
                    >
                      <Trash2
                        size={14}
                        className="payment-apps-text-danger"
                      />
                    </Button>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      {/* Add New Line Toolbar */}
      <div
        style={{
          display: "flex",
          gap: "8px",
          alignItems: "flex-end",
          flexWrap: "wrap",
          marginTop: 4,
        }}
      >
        <div style={{ flex: "2 1 200px" }}>
          <FormField label="New Item Description">
            <Input
              placeholder="e.g. ELECTRICAL ROOM LIGHT FIXING"
              value={newItemDesc}
              onChange={(e) => setNewItemDesc(e.target.value)}
            />
          </FormField>
        </div>
        <div style={{ flex: "1 1 70px" }}>
          <FormField label="Qty">
            <Input
              value={newItemQty}
              onChange={(e) => setNewItemQty(e.target.value)}
            />
          </FormField>
        </div>
        <div style={{ flex: "1 1 80px" }}>
          <FormField label="Unit">
            <Input
              value={newItemUnit}
              onChange={(e) => setNewItemUnit(e.target.value)}
            />
          </FormField>
        </div>
        <div style={{ flex: "1 1 100px" }}>
          <FormField label={`Unit Rate (${currency})`}>
            <Input
              value={newItemRate}
              onChange={(e) => setNewItemRate(e.target.value)}
            />
          </FormField>
        </div>
        <Button variant="secondary" onClick={handleAddLine}>
          <Plus size={14} style={{ marginRight: 4 }} /> Add Scope Item
        </Button>
      </div>

      {/* Live Summary Calculation Box */}
      <div
        style={{
          display: "grid",
          gridTemplateColumns: "repeat(auto-fit, minmax(320px, 1fr))",
          gap: 16,
          marginTop: 16,
        }}
      >
        <div>
          <FormField label="Payment Terms">
            <Textarea
              rows={3}
              className="payment-apps-grid-wrapper"
              style={{
                width: "100%",
                padding: 8,
                fontSize: "0.8rem",
                fontFamily: "inherit",
              }}
              value={paymentTerms}
              onChange={(e) => setPaymentTerms(e.target.value)}
            />
          </FormField>

          <FormField label="Bank Account Details">
            <Textarea
              rows={4}
              className="payment-apps-grid-wrapper"
              style={{
                width: "100%",
                padding: 8,
                fontSize: "0.8rem",
                fontFamily: "inherit",
              }}
              value={bankDetails}
              onChange={(e) => setBankDetails(e.target.value)}
            />
          </FormField>
        </div>

        <div className="payment-apps-summary-card">
          <div
            style={{
              fontWeight: 600,
              fontSize: "0.95rem",
              marginBottom: 4,
            }}
          >
            Payment Application Calculations
          </div>

          <div className="payment-apps-summary-row">
            <span>A | PREVIOUS WORK DONE</span>
            <span style={{ fontWeight: 500 }}>
              {(summary.previous_work_minor / 100).toLocaleString("en-US", {
                minimumFractionDigits: 2,
              })}{" "}
              {currency}
            </span>
          </div>

          <div className="payment-apps-summary-row">
            <span>B | CURRENT WORK DONE</span>
            <span className="payment-apps-text-brand" style={{ fontWeight: 600 }}>
              {(summary.current_work_minor / 100).toLocaleString("en-US", {
                minimumFractionDigits: 2,
              })}{" "}
              {currency}
            </span>
          </div>

          <div className="payment-apps-summary-row">
            <span>C | CUMMULATIVE WORK DONE (A + B)</span>
            <span style={{ fontWeight: 500 }}>
              {(summary.cumulative_work_minor / 100).toLocaleString("en-US", {
                minimumFractionDigits: 2,
              })}{" "}
              {currency}
            </span>
          </div>

          <div className="payment-apps-summary-row">
            <span>SUB TOTAL OF CURRENT MONTH (B)</span>
            <span>
              {(summary.current_work_minor / 100).toLocaleString("en-US", {
                minimumFractionDigits: 2,
              })}{" "}
              {currency}
            </span>
          </div>

          <div className="payment-apps-summary-row">
            <span>RETENTION ({retentionPercent}%)</span>
            <span className="payment-apps-text-danger">
              -
              {(summary.retention_amount_minor / 100).toLocaleString("en-US", {
                minimumFractionDigits: 2,
              })}{" "}
              {currency}
            </span>
          </div>

          <div className="payment-apps-summary-row">
            <span>OVERALL AMOUNT OF CURRENT MONTH</span>
            <span style={{ fontWeight: 500 }}>
              {(summary.overall_current_minor / 100).toLocaleString("en-US", {
                minimumFractionDigits: 2,
              })}{" "}
              {currency}
            </span>
          </div>

          <div className="payment-apps-summary-row">
            <span>VAT / TAX ({taxPercent}%)</span>
            <span className="payment-apps-text-success">
              +
              {(summary.tax_amount_minor / 100).toLocaleString("en-US", {
                minimumFractionDigits: 2,
              })}{" "}
              {currency}
            </span>
          </div>

          <div className="payment-apps-summary-row highlight">
            <span>TOTAL PAYMENT CLAIM</span>
            <span>
              {(summary.total_amount_minor / 100).toLocaleString("en-US", {
                minimumFractionDigits: 2,
              })}{" "}
              {currency}
            </span>
          </div>
        </div>
      </div>

      {/* Action Footer */}
      <div
        style={{
          display: "flex",
          justifyContent: "flex-end",
          gap: 12,
          marginTop: 16,
        }}
      >
        <Button variant="secondary" onClick={handlePreview}>
          <Eye size={16} style={{ marginRight: 6 }} /> Preview Letterhead PDF
        </Button>
        <Button
          variant="secondary"
          onClick={() => void handleDirectDownload()}
        >
          <Download size={16} style={{ marginRight: 6 }} /> Download PDF
        </Button>
        <Button
          pending={saving}
          disabled={hasOverClaim}
          onClick={() => void handleSave()}
        >
          Save Application
        </Button>
      </div>

      <PaymentApplicationPreviewDialog
        open={Boolean(previewSpec)}
        spec={previewSpec}
        onClose={() => setPreviewSpec(null)}
      />
    </div>
  );
}
