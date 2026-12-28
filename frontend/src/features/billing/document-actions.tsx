import { isRatesOnly } from "../../domain/quote-pricing";
import { useState, useRef, useEffect } from "react";
import { Link, useNavigate } from "react-router-dom";
import {
  Button,
  Dialog,
  FormField,
  Input,
  InlineAlert,
  Select,
  buttonVariants,
} from "../../design-system";
import { ArrowRight, FolderPlus, Plus, Trash2 } from "lucide-react";
import { useAuth } from "../../auth/provider";
import { useWorkspaceCapabilities } from "../../app/capabilities";
import { useWorkspace } from "../../app/workspace-context";
import { canEditNonRetail, canManage, canReadBackOffice } from "../../auth/permissions";
import { billingApi, type TradeRateInput } from "../../api/billing";
import { useWriteKey } from "../../api/idempotency";
import { documentsApi } from "../../api/documents";
import { safeMessage } from "../../api/errors";
import { exponentForCurrency, toMinor } from "../../domain/money";
import { orgCalendarDate } from "../../domain/dates";
import { useInvalidateDocuments } from "../documents/public";
import {
  documentPayload,
  effectiveCurrency,
  type DocumentRow,
} from "../documents/public";
import { quoteInvoiceDraft, retentionEligible } from "./model";
export function DocumentBillingActions({
  row,
  presentation,
}: {
  row: DocumentRow;
  presentation?: "detail";
}) {
  const { role, context, organization } = useWorkspace();
  const capabilities = useWorkspaceCapabilities();
  const [now] = useState(() => Date.now());
  const writable = !row.archived_at && canEditNonRetail(role);
  if (row.kind === "invoice") {
    if (row.retention_release_invoice_id) return (
      <Link className={presentation === "detail" ? buttonVariants({ variant: "secondary", size: "sm" }) : undefined} to={`/org/${context.orgId}/invoices/${row.retention_release_invoice_id}`}>
        {presentation === "detail" && <ArrowRight aria-hidden="true" />}
        Open retention invoice
      </Link>
    );
    return writable && capabilities.progressiveInvoices && row.retention_remaining_minor !== 0 &&
      retentionEligible(row, now) ? (
      <Link
        className={
          presentation === "detail"
            ? buttonVariants({ variant: "secondary", size: "sm" })
            : undefined
        }
        to={`/org/${context.orgId}/invoices/linked/retention/${row.id}`}
      >
        {presentation === "detail" && <ArrowRight aria-hidden="true" />}
        Claim retention release
      </Link>
    ) : null;
  }
  return (
    <QuoteActions
      key={JSON.stringify([context, row.id])}
      row={row}
      invoiceEnabled={writable && capabilities.invoices}
      projectEnabled={writable && capabilities.projects}
      canOpenProject={canReadBackOffice(role) && capabilities.projects}
      orgCurrency={organization.currency}
      presentation={presentation}
    />
  );
}
function QuoteActions({
  row,
  invoiceEnabled,
  projectEnabled,
  canOpenProject,
  orgCurrency,
  presentation,
}: {
  row: DocumentRow;
  invoiceEnabled: boolean;
  projectEnabled: boolean;
  canOpenProject: boolean;
  orgCurrency: string;
  presentation?: "detail";
}) {
  const { store } = useAuth();
  const { context, role } = useWorkspace();
  const navigate = useNavigate();
  const invalidate = useInvalidateDocuments();
  const conversionKey = useWriteKey(`quote-conversion:${context.userId}:${context.orgId}:${row.id}`);
  const conversionBody = useRef<ReturnType<typeof documentPayload> | null>(null);
  const [open, setOpen] = useState(false),
    [project, setProject] = useState(false),
    [billingModel, setBillingModel] = useState<"HOURLY" | "DAILY" | "MONTHLY">("HOURLY"),
    [lumpSumSource, setLumpSumSource] = useState<"MILESTONES" | "SOV">("MILESTONES"),
    [estimatedValue, setEstimatedValue] = useState(""),
    [lpoCap, setLpoCap] = useState(""),
    [rates, setRates] = useState<
      Array<{
        trade: string;
        normal: string;
        overtime: string;
        holiday: string;
        minHours: string;
      }>
    >([{ trade: "General Technician", normal: "0", overtime: "0", holiday: "0", minHours: "0" }]),
    [reference, setReference] = useState(""),
    [pending, setPending] = useState(false),
    [error, setError] = useState(""),
    [uncertain, setUncertain] = useState(false),
    [saved, setSaved] = useState<DocumentRow | null>(null);
  const busy = useRef(false),
    alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  const approved = row.status === "approved";
  const ratesOnly = isRatesOnly(row.kind, row.meta_json);
  const active = () => alive.current && store.isCurrent(context);
  async function convert() {
    if (
      busy.current ||
      saved ||
      !canManage(role) ||
      !approved ||
      ratesOnly
    )
      return;
    busy.current = true;
    setPending(true);
    setError("");
    let created: DocumentRow | null = null;
    try {
      const result = await billingApi.convertQuote(
        store.api,
        context,
        row.id,
        conversionBody.current ??= documentPayload(quoteInvoiceDraft(row, orgCurrency, reference, orgCalendarDate(organization.timezone).date)),
        conversionKey.key(),
      );
      if (!active()) return;
      created = result.invoice;
      setSaved(created);
      conversionKey.renew();
      conversionBody.current = null;
      void invalidate(context).catch(() => undefined);
      if (active()) void navigate(`/org/${context.orgId}/invoices/${created.id}/edit`);
    } catch (e) {
      if (active()) {
        setError(safeMessage(e));
        if (!created) setUncertain(true);
      }
    } finally {
      busy.current = false;
      if (active()) setPending(false);
    }
  }
  return (
    <>
      {approved && invoiceEnabled && (
        <Button
          size={presentation === "detail" ? "sm" : undefined}
          onClick={() => {
            if (!approved) return;
            setOpen(true);
            setError("");
          }}
        >
          {presentation === "detail" && <ArrowRight aria-hidden="true" />}
          Convert to invoice
        </Button>
      )}
      {canOpenProject && row.project_id ? (
        <Link
          className={buttonVariants({
            variant: presentation === "detail" ? "secondary" : "ghost",
            size: presentation === "detail" ? "sm" : undefined,
          })}
          to={`/org/${context.orgId}/projects/${row.project_id}`}
        >
          <FolderPlus aria-hidden="true" />
          Open converted project
        </Link>
      ) : approved && projectEnabled ? (
        <Button
          variant={invoiceEnabled ? "secondary" : "primary"}
          size={presentation === "detail" ? "sm" : undefined}
          onClick={() => {
            if (approved) {
              setError("");
              setProject(true);
            }
          }}
        >
          {presentation === "detail" && <FolderPlus aria-hidden="true" />}
          Create project from quote
        </Button>
      ) : null}
      {open && (
        <Dialog
          open
          title="Convert quote to invoice"
          description={
            ratesOnly
              ? "Review actual billable quantities and amounts. Reference quantities are copied for editing; confirm them before saving."
              : "Create a draft invoice to review before issuing. Repeated conversions create separate records."
          }
          onOpenChange={(value) => {
            if (!value && !pending) setOpen(false);
          }}
        >
          {saved ? (
            <>
              <InlineAlert tone="info">Draft invoice {saved.reference} is saved (#{saved.id}) and ready for review.</InlineAlert>
              <Link to={`/org/${context.orgId}/invoices/${saved.id}/edit`}>
                Review draft invoice
              </Link>
            </>
          ) : (
            <>
              <FormField
                label="Invoice reference"
                hint="Leave blank for server numbering."
              >
                <Input
                  value={reference}
                  onChange={(e) => setReference(e.target.value)}
                  disabled={pending || uncertain}
                />
              </FormField>
              <div className="page-actions">
                <Button
                  variant="secondary"
                  disabled={pending || !approved}
                  onClick={() =>
                    approved &&
                    void navigate(
                      `/org/${context.orgId}/invoices/linked/quote/${row.id}?${new URLSearchParams({ reference })}`,
                    )
                  }
                >
                  Review &amp; Edit
                </Button>
                {canManage(role) && !ratesOnly && (
                  <Button
                    pending={pending}
                    disabled={!approved}
                    onClick={() => void convert()}
                  >
                    {uncertain ? "Retry conversion" : "Create draft invoice"}
                  </Button>
                )}
              </div>
              {uncertain && (
                <InlineAlert tone="warning">
                  The result is uncertain. Retry the same conversion safely, or check the invoice list before starting a new one.
                  <Button type="button" variant="secondary" size="sm" disabled={pending} onClick={() => { conversionKey.renew(); conversionBody.current = null; setUncertain(false); setError(""); }}>
                    I checked history; start a new conversion
                  </Button>
                </InlineAlert>
              )}
            </>
          )}
          {error && <InlineAlert tone="error">{error}</InlineAlert>}
        </Dialog>
      )}
      {project && (
        <Dialog
          open
          size={ratesOnly ? "lg" : "md"}
          title="Create project from quote"
          description={
            ratesOnly
              ? `Convert this rates-only quote into a Pending contract project, DRAFT contract, rate card, and project budget (${effectiveCurrency(row, orgCurrency)}).`
              : `Creates 1 Pending contract project, 1 DRAFT contract (ex-VAT value + Schedule of Values in ${effectiveCurrency(row, orgCurrency)}), and 1 budget. Safe to retry without creating duplicates.`
          }
          onOpenChange={(value) => {
            if (!value && !pending) setProject(false);
          }}
        >
          <div className="grid gap-4">
            {ratesOnly ? (
              <>
                <FormField label="Billing type" required>
                  <Select
                    value={billingModel}
                    onChange={(e) =>
                      setBillingModel(e.target.value as "HOURLY" | "DAILY" | "MONTHLY")
                    }
                    disabled={pending}
                  >
                    <option value="HOURLY">Hourly</option>
                    <option value="DAILY">Daily (Phase 3 billing)</option>
                    <option value="MONTHLY">Monthly (Phase 3 billing)</option>
                  </Select>
                </FormField>
                <div className="grid gap-2">
                  <div className="flex items-center justify-between">
                    <span className="text-sm font-medium">Trade rate card</span>
                    <Button
                      size="sm"
                      variant="ghost"
                      disabled={pending}
                      onClick={() =>
                        setRates((prev) => [
                          ...prev,
                          { trade: "", normal: "0", overtime: "0", holiday: "0", minHours: "0" },
                        ])
                      }
                    >
                      <Plus aria-hidden="true" />
                      Add trade
                    </Button>
                  </div>
                  {rates.map((r, idx) => (
                    <div key={idx} className="grid grid-cols-1 gap-2 border p-3 md:grid-cols-6">
                      <FormField label="Trade" required>
                        <Input
                          value={r.trade}
                          disabled={pending}
                          onChange={(e) =>
                            setRates((prev) =>
                              prev.map((item, i) =>
                                i === idx ? { ...item, trade: e.target.value } : item,
                              ),
                            )
                          }
                        />
                      </FormField>
                      <FormField label="Normal rate" required>
                        <Input
                          type="number"
                          min="0"
                          value={r.normal}
                          disabled={pending}
                          onChange={(e) =>
                            setRates((prev) =>
                              prev.map((item, i) =>
                                i === idx ? { ...item, normal: e.target.value } : item,
                              ),
                            )
                          }
                        />
                      </FormField>
                      <FormField label="OT / hr">
                        <Input
                          type="number"
                          min="0"
                          value={r.overtime}
                          disabled={pending}
                          onChange={(e) =>
                            setRates((prev) =>
                              prev.map((item, i) =>
                                i === idx ? { ...item, overtime: e.target.value } : item,
                              ),
                            )
                          }
                        />
                      </FormField>
                      <FormField label="Holiday rate">
                        <Input
                          type="number"
                          min="0"
                          value={r.holiday}
                          disabled={pending}
                          onChange={(e) =>
                            setRates((prev) =>
                              prev.map((item, i) =>
                                i === idx ? { ...item, holiday: e.target.value } : item,
                              ),
                            )
                          }
                        />
                      </FormField>
                      <FormField label="Min hrs">
                        <Input
                          type="number"
                          min="0"
                          value={r.minHours}
                          disabled={pending}
                          onChange={(e) =>
                            setRates((prev) =>
                              prev.map((item, i) =>
                                i === idx ? { ...item, minHours: e.target.value } : item,
                              ),
                            )
                          }
                        />
                      </FormField>
                      {rates.length > 1 && (
                        <div className="flex items-end">
                          <Button
                            size="sm"
                            variant="ghost"
                            disabled={pending}
                            onClick={() =>
                              setRates((prev) => prev.filter((_, i) => i !== idx))
                            }
                          >
                            <Trash2 aria-hidden="true" />
                          </Button>
                        </div>
                      )}
                    </div>
                  ))}
                </div>
                <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                  <FormField label="Optional estimated value" hint="Planning only">
                    <Input
                      type="number"
                      min="0"
                      value={estimatedValue}
                      disabled={pending}
                      onChange={(e) => setEstimatedValue(e.target.value)}
                    />
                  </FormField>
                  <FormField label="Optional LPO cap" hint="Soft warning when nearing/over cap">
                    <Input
                      type="number"
                      min="0"
                      value={lpoCap}
                      disabled={pending}
                      onChange={(e) => setLpoCap(e.target.value)}
                    />
                  </FormField>
                </div>
              </>
            ) : (
              <FormField
                label="Lump-sum billing source"
                hint="A lump-sum contract bills from either milestones OR Schedule of Values (one source only)."
              >
                <Select
                  value={lumpSumSource}
                  onChange={(e) =>
                    setLumpSumSource(e.target.value as "MILESTONES" | "SOV")
                  }
                  disabled={pending}
                >
                  <option value="MILESTONES">Milestones</option>
                  <option value="SOV">Schedule of Values (SOV)</option>
                </Select>
              </FormField>
            )}
            {error && <InlineAlert tone="error">{error}</InlineAlert>}
            <div className="page-actions">
              <Button
                variant="secondary"
                disabled={pending}
                onClick={() => setProject(false)}
              >
                Cancel
              </Button>
              <Button
                pending={pending}
                disabled={uncertain || !approved}
                onClick={() => {
                  void (async () => {
                    if (!approved) return;
                    if (busy.current || uncertain) {
                      setError("Reconcile the previous outcome before retrying.");
                      return;
                    }
                    const cur = effectiveCurrency(row, orgCurrency);
                    const exp = exponentForCurrency(cur);
                    let tradeRatesPayload: TradeRateInput[] | undefined;
                    if (ratesOnly) {
                      const validRates = rates.filter((r) => r.trade.trim().length > 0);
                      if (validRates.length === 0) {
                        setError("Add at least one trade with a name.");
                        return;
                      }
                      tradeRatesPayload = validRates.map((r) => ({
                        trade: r.trade.trim(),
                        billing_unit: billingModel,
                        normal_rate_minor: toMinor(Number(r.normal || "0"), exp),
                        overtime_rate_minor: toMinor(Number(r.overtime || "0"), exp),
                        holiday_rate_minor: toMinor(Number(r.holiday || "0"), exp),
                        minimum_hours_milli: Math.round(Number(r.minHours || "0") * 1000),
                        currency: cur,
                      }));
                    }
                    busy.current = true;
                    setPending(true);
                    setError("");
                    try {
                      const result = await billingApi.quoteProject(
                        store.api,
                        context,
                        row.id,
                        ratesOnly
                          ? {
                              billing_model: billingModel,
                              estimated_value_minor: estimatedValue.trim()
                                ? toMinor(Number(estimatedValue), exp)
                                : null,
                              lpo_cap_minor: lpoCap.trim()
                                ? toMinor(Number(lpoCap), exp)
                                : null,
                              trade_rates: tradeRatesPayload,
                            }
                          : {
                              billing_model: "LUMP_SUM",
                              lump_sum_billing_source: lumpSumSource,
                            },
                      );
                      await invalidate(context);
                      if (active()) {
                        setProject(false);
                        void navigate(
                          `/org/${context.orgId}/projects/${result.project.id}`,
                        );
                      }
                    } catch (e) {
                      if (active()) {
                        setUncertain(true);
                        setError(safeMessage(e));
                      }
                    } finally {
                      busy.current = false;
                      if (active()) setPending(false);
                    }
                  })();
                }}
              >
                Create project
              </Button>
            </div>
          </div>
        </Dialog>
      )}
      {!open && error && <InlineAlert tone="error">{error}</InlineAlert>}
      {!open && uncertain && (
        <InlineAlert tone="warning">
          Refresh and reconcile the source project link before another
          deliberate conversion.
        </InlineAlert>
      )}
    </>
  );
}
