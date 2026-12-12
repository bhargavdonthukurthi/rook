import { useMemo, useState, type FormEvent } from "react";
import { useParams, useSearchParams } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { ColumnDef } from "@tanstack/react-table";
import {
  Badge,
  Button,
  CurrencyAmount,
  DataTable,
  DateText,
  DetailGrid,
  DetailPanel,
  ErrorState,
  FormField,
  HighlightsPanel,
  InlineAlert,
  Input,
  LoadingState,
  MoneyText,
  StatusBadge,
  Textarea,
  tableAmountColumn,
  tableTextColumn,
  tableTokenColumn,
} from "../../design-system";
import { useAuth } from "../../auth/provider";
import { communicationsApi, type PublicPortalData } from "../../api/communications";
import { safeMessage } from "../../api/errors";
import { exponentForCurrency, lineTotalMinor } from "../../domain/money";
import { Building2, CheckCircle2, CreditCard, FileText, XCircle } from "lucide-react";

type PortalLine = {
  id: string;
  description: string;
  quantity: number;
  unitPrice: number;
  type: string;
  taxCategory?: string;
  amountMinor: number;
};

type PortalStatementRow = {
  id: string;
  entry_date: string;
  entry_type: string;
  reference_no: string;
  note: string;
  amount_minor: number;
  currency: string;
};

function strVal(obj: Record<string, unknown> | undefined, key: string, fallback = ""): string {
  const v = obj?.[key];
  return typeof v === "string" ? v : fallback;
}

function numVal(obj: Record<string, unknown> | undefined, key: string, fallback = 0): number {
  const v = obj?.[key];
  return typeof v === "number" && Number.isFinite(v) ? v : fallback;
}

function parseMetaJson(doc: Record<string, unknown> | undefined): Record<string, unknown> {
  const raw = doc?.meta_json;
  if (typeof raw === "string") {
    try {
      const parsed = JSON.parse(raw);
      return parsed && typeof parsed === "object" && !Array.isArray(parsed)
        ? (parsed as Record<string, unknown>)
        : {};
    } catch {
      return {};
    }
  }
  return raw && typeof raw === "object" && !Array.isArray(raw)
    ? (raw as Record<string, unknown>)
    : {};
}

function parsePortalItems(doc: Record<string, unknown>, currency: string): PortalLine[] {
  const raw = doc.items_json;
  let parsed: unknown = raw;
  if (typeof raw === "string") {
    try {
      parsed = JSON.parse(raw);
    } catch {
      parsed = [];
    }
  }
  if (!Array.isArray(parsed)) return [];
  const exp = exponentForCurrency(currency);
  return parsed.map((row, idx) => {
    const obj = (row ?? {}) as Record<string, unknown>;
    const desc = String(obj.description ?? obj.desc ?? "");
    const qty = Number(obj.quantity ?? obj.qty ?? 1) || 0;
    const rate = Number(obj.unitPrice ?? obj.unit_price ?? obj.rate ?? 0) || 0;
    const type = String(obj.type ?? "standard");
    const cat = typeof obj.taxCategory === "string" ? obj.taxCategory : undefined;
    const amountMinor = lineTotalMinor(
      type === "flatFee" || type === "descriptionOnly" ? type : "standard",
      qty,
      rate,
      exp,
    );
    return {
      id: `${idx}-${desc}`,
      description: desc,
      quantity: qty,
      unitPrice: rate,
      type,
      taxCategory: cat,
      amountMinor,
    };
  });
}

function formatVatCategory(cat?: string) {
  switch (cat) {
    case "zero_rated":
      return "Zero-rated (0%)";
    case "exempt":
      return "Exempt";
    case "reverse_charge":
      return "Reverse charge";
    default:
      return "Standard";
  }
}

export default function PublicPortalPage() {
  const { token = "" } = useParams();
  const [searchParams] = useSearchParams();
  const { store } = useAuth();
  const queryClient = useQueryClient();

  const [responderName, setResponderName] = useState("");
  const [responderEmail, setResponderEmail] = useState("");
  const [reason, setReason] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [actionSuccess, setActionSuccess] = useState<string | null>(null);
  const [payBusy, setPayBusy] = useState(false);

  const portalQuery = useQuery({
    queryKey: ["public-portal", token],
    queryFn: ({ signal }) => communicationsApi.getPublicPortal(store.api, token, signal),
    enabled: token.length >= 16,
    retry: false,
  });

  const paymentFeedback = searchParams.get("payment");

  if (token.length < 16) {
    return (
      <main className="min-h-screen bg-surface-subtle p-6 flex items-center justify-center">
        <div className="max-w-lg w-full">
          <ErrorState
            title="Invalid portal link"
            description="This link is incomplete or malformed. Ask the sender for a fresh link."
          />
        </div>
      </main>
    );
  }

  if (portalQuery.isPending) {
    return (
      <main className="min-h-screen bg-surface-subtle p-6 flex items-center justify-center">
        <LoadingState label="Opening customer portal" />
      </main>
    );
  }

  if (portalQuery.isError || !portalQuery.data) {
    return (
      <main className="min-h-screen bg-surface-subtle p-6 flex items-center justify-center">
        <div className="max-w-lg w-full">
          <ErrorState
            title="Portal link unavailable"
            description={safeMessage(portalQuery.error) || "This share link may have expired or been revoked."}
          />
        </div>
      </main>
    );
  }

  return (
    <PortalContent
      data={portalQuery.data}
      token={token}
      paymentFeedback={paymentFeedback}
      responderName={responderName}
      setResponderName={setResponderName}
      responderEmail={responderEmail}
      setResponderEmail={setResponderEmail}
      reason={reason}
      setReason={setReason}
      submitting={submitting}
      actionError={actionError}
      actionSuccess={actionSuccess}
      payBusy={payBusy}
      onRespond={async (decision) => {
        if (!responderName.trim()) {
          setActionError("Please enter your name before submitting your decision.");
          return;
        }
        setActionError(null);
        setActionSuccess(null);
        setSubmitting(true);
        try {
          await communicationsApi.respondPublicQuote(store.api, token, {
            decision,
            responder_name: responderName.trim(),
            responder_email: responderEmail.trim() || undefined,
            reason: reason.trim() || undefined,
          });
          setActionSuccess(
            decision === "accepted"
              ? "Thank you — your quote acceptance has been recorded."
              : "Your response has been recorded.",
          );
          await queryClient.invalidateQueries({ queryKey: ["public-portal", token] });
        } catch (err) {
          setActionError(safeMessage(err));
        } finally {
          setSubmitting(false);
        }
      }}
      onStartPay={async () => {
        setActionError(null);
        setPayBusy(true);
        try {
          const res = await communicationsApi.startPublicCheckout(store.api, token);
          window.location.assign(res.checkout_url);
        } catch (err) {
          setActionError(safeMessage(err));
          setPayBusy(false);
        }
      }}
    />
  );
}

function PortalContent({
  data,
  paymentFeedback,
  responderName,
  setResponderName,
  responderEmail,
  setResponderEmail,
  reason,
  setReason,
  submitting,
  actionError,
  actionSuccess,
  payBusy,
  onRespond,
  onStartPay,
}: {
  data: PublicPortalData;
  token: string;
  paymentFeedback: string | null;
  responderName: string;
  setResponderName: (v: string) => void;
  responderEmail: string;
  setResponderEmail: (v: string) => void;
  reason: string;
  setReason: (v: string) => void;
  submitting: boolean;
  actionError: string | null;
  actionSuccess: string | null;
  payBusy: boolean;
  onRespond: (decision: "accepted" | "rejected") => Promise<void>;
  onStartPay: () => Promise<void>;
}) {
  const org = data.organization;
  const orgName = strVal(org, "name", "Organization");
  const orgArabic = strVal(org, "name_arabic");
  const orgTrn = strVal(org, "tax_id");
  const orgAddress = strVal(org, "address");
  const orgEmail = strVal(org, "email");
  const orgPhone = strVal(org, "phone");
  const orgBank = strVal(org, "bank_details");
  const defaultCurrency = strVal(org, "currency", "AED");

  const doc = data.document;
  const docKind = strVal(doc, "kind", "invoice");
  const docStatus = strVal(doc, "status", "draft");
  const currency = strVal(doc, "currency", defaultCurrency) || defaultCurrency;

  const docMeta = useMemo(() => parseMetaJson(doc), [doc]);
  const hiddenColumns = useMemo(() => {
    const raw = docMeta.hidden_columns;
    return new Set(
      Array.isArray(raw) ? raw.filter((c): c is string => typeof c === "string") : [],
    );
  }, [docMeta]);

  const lines = useMemo(
    () => (doc ? parsePortalItems(doc, currency) : []),
    [doc, currency],
  );

  const lineColumns = useMemo<ColumnDef<PortalLine>[]>(
    () => [
      tableTextColumn<PortalLine>({
        id: "description",
        header: "Description",
        enableSorting: false,
        cell: ({ row }) => (
          <div>
            <p className="font-medium text-foreground">{row.original.description}</p>
            {row.original.taxCategory && (
              <p className="text-xs text-muted-foreground">
                VAT: {formatVatCategory(row.original.taxCategory)}
              </p>
            )}
          </div>
        ),
      }),
      ...(!hiddenColumns.has("quantity") && !hiddenColumns.has("qty")
        ? [
            tableTokenColumn<PortalLine>({
              id: "qty",
              header: "Qty",
              enableSorting: false,
              cell: ({ row }) =>
                row.original.type === "descriptionOnly"
                  ? "—"
                  : String(row.original.quantity),
            }),
          ]
        : []),
      ...(!hiddenColumns.has("amount")
        ? [
            tableAmountColumn<PortalLine>({
              id: "amount",
              header: "Amount",
              enableSorting: false,
              cell: ({ row }) =>
                row.original.type === "descriptionOnly" ? (
                  <span>—</span>
                ) : (
                  <CurrencyAmount
                    minor={row.original.amountMinor}
                    currency={currency}
                  />
                ),
            }),
          ]
        : []),
    ],
    [currency, hiddenColumns],
  );

  const statementEntries: PortalStatementRow[] = useMemo(
    () =>
      (data.entries ?? []).map((e, i) => ({
        id: String(e.id ?? i),
        entry_date: strVal(e, "entry_date"),
        entry_type: strVal(e, "entry_type"),
        reference_no: strVal(e, "reference_no"),
        note: strVal(e, "note"),
        amount_minor: numVal(e, "amount_minor"),
        currency: strVal(e, "currency", defaultCurrency),
      })),
    [data.entries, defaultCurrency],
  );

  const statementColumns = useMemo<ColumnDef<PortalStatementRow>[]>(
    () => [
      tableTokenColumn({
        id: "date",
        header: "Date",
        enableSorting: false,
        cell: ({ row }) => <DateText value={row.original.entry_date} />,
      }),
      tableTokenColumn({
        id: "ref",
        header: "Reference",
        enableSorting: false,
        cell: ({ row }) => row.original.reference_no || "—",
      }),
      tableTextColumn({
        id: "note",
        header: "Details",
        enableSorting: false,
        cell: ({ row }) => row.original.note || row.original.entry_type,
      }),
      tableAmountColumn({
        id: "amount",
        header: "Amount",
        enableSorting: false,
        cell: ({ row }) => (
          <CurrencyAmount minor={row.original.amount_minor} currency={row.original.currency} />
        ),
      }),
    ],
    [],
  );

  const canRespondQuote =
    docKind === "quote" &&
    ["draft", "open", "pending_approval"].includes(docStatus);
  const balanceMinor = numVal(doc, "balance_due_minor");
  const canPayOnline =
    docKind === "invoice" &&
    data.allow_payment &&
    data.stripe_enabled &&
    balanceMinor > 0 &&
    docStatus !== "void" &&
    docStatus !== "draft";

  const handleFormSubmit = (e: FormEvent, decision: "accepted" | "rejected") => {
    e.preventDefault();
    void onRespond(decision);
  };

  return (
    <main className="portal-shell">
      <div className="portal-container">
        <div className="portal-header">
          <div className="space-y-1">
            <div className="flex items-center gap-2">
              <Building2 className="h-5 w-5 text-brand" aria-hidden="true" />
              <h1 className="text-xl font-semibold text-foreground">{orgName}</h1>
            </div>
            {orgArabic && <p className="text-sm text-muted-foreground">{orgArabic}</p>}
            {orgTrn && <p className="text-xs text-muted-foreground">TRN / Tax ID: {orgTrn}</p>}
          </div>
          <div className="text-xs text-muted-foreground sm:text-right space-y-0.5">
            {orgAddress && <p>{orgAddress}</p>}
            {orgEmail && <p>{orgEmail}</p>}
            {orgPhone && <p>{orgPhone}</p>}
          </div>
        </div>

        {paymentFeedback === "success" && (
          <InlineAlert tone="success">
            Payment submitted! Your receipt is being finalized automatically.
          </InlineAlert>
        )}
        {paymentFeedback === "cancelled" && (
          <InlineAlert tone="warning">
            Checkout was cancelled. No charge was made.
          </InlineAlert>
        )}
        {actionError && <InlineAlert tone="error">{actionError}</InlineAlert>}
        {actionSuccess && <InlineAlert tone="success">{actionSuccess}</InlineAlert>}

        {doc && (
          <>
            <HighlightsPanel
              icon={<FileText />}
              objectLabel={
                docKind === "credit_note"
                  ? "Tax Credit Note"
                  : docKind === "quote"
                    ? "Quotation"
                    : orgTrn
                      ? "Tax Invoice"
                      : "Invoice"
              }
              title={strVal(doc, "reference", "Document")}
              status={
                <StatusBadge
                  domain={docKind === "quote" ? "quote" : "invoice"}
                  value={docStatus === "void" || docStatus === "rejected" || docStatus === "approved" || docStatus === "paid" || docStatus === "partially_paid" || docStatus === "overdue" || docStatus === "open" ? docStatus : "draft"}
                />
              }
              fields={[
                { label: "Issued to", value: strVal(doc, "recipient") },
                {
                  label: "Issue date",
                  value: strVal(doc, "issue_date") ? (
                    <DateText value={strVal(doc, "issue_date")} />
                  ) : (
                    "—"
                  ),
                },
                {
                  label: docKind === "quote" ? "Valid until" : "Due date",
                  value: strVal(doc, "due_date") ? (
                    <DateText value={strVal(doc, "due_date")} />
                  ) : (
                    "—"
                  ),
                },
                {
                  label: "Total",
                  value: <MoneyText minor={numVal(doc, "total_minor")} currency={currency} />,
                },
                ...(docKind === "invoice"
                  ? [
                      {
                        label: "Balance due",
                        value: (
                          <MoneyText minor={balanceMinor} currency={currency} />
                        ),
                      },
                    ]
                  : []),
              ]}
              actions={
                canPayOnline ? (
                  <Button pending={payBusy} onClick={() => void onStartPay()}>
                    <CreditCard aria-hidden="true" />
                    Pay Online
                  </Button>
                ) : undefined
              }
            />

            {lines.length > 0 && (
              <DetailPanel title="Line items">
                <DataTable
                  mode="client"
                  variant="embedded"
                  label="Document line items"
                  data={lines}
                  columns={lineColumns}
                  getRowId={(r) => r.id}
                />
                <div className="mt-4 pt-4 border-t border-border flex flex-col items-end gap-1.5 text-sm">
                  <div className="flex gap-8">
                    <span className="text-muted-foreground">Subtotal</span>
                    <MoneyText minor={numVal(doc, "subtotal_minor")} currency={currency} />
                  </div>
                  {numVal(doc, "discount_amount_minor") > 0 && (
                    <div className="flex gap-8">
                      <span className="text-muted-foreground">Discount</span>
                      <MoneyText
                        minor={-numVal(doc, "discount_amount_minor")}
                        currency={currency}
                      />
                    </div>
                  )}
                  {numVal(doc, "tax_amount_minor") > 0 && (
                    <div className="flex gap-8">
                      <span className="text-muted-foreground">
                        {orgTrn ? "VAT" : "Tax"} ({numVal(doc, "tax_percent")}%)
                      </span>
                      <MoneyText minor={numVal(doc, "tax_amount_minor")} currency={currency} />
                    </div>
                  )}
                  {numVal(doc, "shipping_charges_minor") !== 0 && (
                    <div className="flex gap-8">
                      <span className="text-muted-foreground">Shipping</span>
                      <MoneyText
                        minor={numVal(doc, "shipping_charges_minor")}
                        currency={currency}
                      />
                    </div>
                  )}
                  {numVal(doc, "adjustment_minor") !== 0 && (
                    <div className="flex gap-8">
                      <span className="text-muted-foreground">Adjustment</span>
                      <MoneyText minor={numVal(doc, "adjustment_minor")} currency={currency} />
                    </div>
                  )}
                  {numVal(doc, "round_off_minor") !== 0 && (
                    <div className="flex gap-8">
                      <span className="text-muted-foreground">Round off</span>
                      <MoneyText minor={numVal(doc, "round_off_minor")} currency={currency} />
                    </div>
                  )}
                  <div className="flex gap-8 font-semibold text-foreground">
                    <span>Total</span>
                    <MoneyText minor={numVal(doc, "total_minor")} currency={currency} />
                  </div>
                  {numVal(doc, "retention_amount_minor") > 0 && (
                    <div className="flex gap-8">
                      <span className="text-muted-foreground">
                        Retention withheld ({numVal(doc, "retention_percent")}%)
                      </span>
                      <MoneyText
                        minor={-numVal(doc, "retention_amount_minor")}
                        currency={currency}
                      />
                    </div>
                  )}
                  {docKind === "invoice" &&
                    balanceMinor > 0 &&
                    balanceMinor !== numVal(doc, "total_minor") && (
                      <div className="flex gap-8 font-medium text-foreground">
                        <span>Balance due</span>
                        <MoneyText minor={balanceMinor} currency={currency} />
                      </div>
                    )}
                </div>
              </DetailPanel>
            )}

            {(strVal(doc, "bank_details") || orgBank || strVal(doc, "notes") || strVal(doc, "payment_terms")) && (
              <DetailPanel title="Terms & payment instructions">
                <DetailGrid
                  items={[
                    ...(strVal(doc, "payment_terms")
                      ? [{ label: "Payment terms", value: strVal(doc, "payment_terms") }]
                      : []),
                    ...(strVal(doc, "bank_details") || orgBank
                      ? [
                          {
                            label: "Bank transfer / IBAN",
                            value: (
                              <span className="whitespace-pre-line font-mono text-xs">
                                {strVal(doc, "bank_details") || orgBank}
                              </span>
                            ),
                          },
                        ]
                      : []),
                    ...(strVal(doc, "notes")
                      ? [{ label: "Notes", value: strVal(doc, "notes") }]
                      : []),
                  ]}
                />
              </DetailPanel>
            )}

            {canRespondQuote && (
              <DetailPanel title="Respond to this quote">
                <form className="space-y-4">
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                    <FormField label="Your name" required>
                      <Input
                        value={responderName}
                        onChange={(e) => setResponderName(e.target.value)}
                        placeholder="Full name"
                        disabled={submitting}
                      />
                    </FormField>
                    <FormField label="Email (optional)">
                      <Input
                        type="email"
                        value={responderEmail}
                        onChange={(e) => setResponderEmail(e.target.value)}
                        placeholder="you@company.com"
                        disabled={submitting}
                      />
                    </FormField>
                  </div>
                  <FormField label="Notes or reason (optional)">
                    <Textarea
                      rows={2}
                      value={reason}
                      onChange={(e) => setReason(e.target.value)}
                      placeholder="PO number, scope notes, or feedback..."
                      disabled={submitting}
                    />
                  </FormField>
                  <div className="flex flex-wrap gap-3">
                    <Button
                      type="button"
                      pending={submitting}
                      onClick={(e) => handleFormSubmit(e, "accepted")}
                    >
                      <CheckCircle2 aria-hidden="true" />
                      Accept quote
                    </Button>
                    <Button
                      type="button"
                      variant="secondary"
                      pending={submitting}
                      onClick={(e) => handleFormSubmit(e, "rejected")}
                    >
                      <XCircle aria-hidden="true" />
                      Decline quote
                    </Button>
                  </div>
                </form>
              </DetailPanel>
            )}

            {(data.quote_responses?.length ?? 0) > 0 && (
              <DetailPanel title="Recorded responses">
                <div className="space-y-2">
                  {data.quote_responses!.map((resp, idx) => (
                    <div
                      key={`${resp.responded_at}-${idx}`}
                      className="flex flex-wrap items-center justify-between gap-2 border border-border p-3 text-sm"
                    >
                      <div className="flex items-center gap-2">
                        <Badge tone={resp.decision === "accepted" ? "success" : "danger"}>
                          {resp.decision}
                        </Badge>
                        <span className="font-medium">{resp.responder_name}</span>
                        {resp.reason && (
                          <span className="text-muted-foreground">— {resp.reason}</span>
                        )}
                      </div>
                      <DateText value={resp.responded_at} />
                    </div>
                  ))}
                </div>
              </DetailPanel>
            )}
          </>
        )}

        {data.entity_type === "statement" && data.client && (
          <DetailPanel title={`Account Statement — ${strVal(data.client, "name")}`}>
            <DataTable
              mode="client"
              variant="embedded"
              label="Statement entries"
              data={statementEntries}
              columns={statementColumns}
              getRowId={(r) => r.id}
            />
          </DetailPanel>
        )}
      </div>
    </main>
  );
}
