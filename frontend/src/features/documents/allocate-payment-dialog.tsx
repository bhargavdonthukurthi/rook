import { useMemo, useRef, useState, type FormEvent } from "react";
import {
  Button,
  Combobox,
  DateText,
  FormDialog,
  FormField,
  InlineAlert,
  Input,
  MoneyText,
  Select,
  StatusBadge,
} from "../../design-system";
import { useWorkspace } from "../../app/workspace-context";
import { useAuth } from "../../auth/provider";
import { useClientSearch } from "../../api/record-search";
import { paymentsApi } from "../../api/documents";
import { useWriteKey } from "../../api/idempotency";
import { safeMessage } from "../../api/errors";
import { useAllocationInvoices, useInvalidateDocuments } from "./hooks";
import {
  effectiveCurrency,
  paymentMethods,
  savedMinor,
  type DocumentRow,
} from "./model";
import { decimalMoney, exponentForCurrency, sumMinor } from "../../domain/money";
import { dateOnlySchema, orgCalendarDate } from "../../domain/dates";

type CurrencyDraft = {
  totalAmount: string;
  allocMap: Record<number, string>;
};

const EMPTY_DRAFT: CurrencyDraft = { totalAmount: "", allocMap: {} };

/** Parse a user-entered unsigned decimal amount strictly using integer math (no float rounding). */
function parseExactMinor(
  raw: string,
  exponent: number,
  currency: string,
): { ok: true; minor: number | null } | { ok: false; error: string } {
  const trimmed = raw.trim();
  if (!trimmed) return { ok: true, minor: null };
  if (trimmed.startsWith("-")) {
    return { ok: false, error: "Enter a positive amount." };
  }
  if (!/^\d+(\.\d+)?$/.test(trimmed)) {
    return { ok: false, error: "Enter a valid numeric amount." };
  }
  const [intPart = "0", fracPart = ""] = trimmed.split(".");
  if (fracPart.length > exponent) {
    return {
      ok: false,
      error:
        exponent === 0
          ? `${currency} does not use decimal places.`
          : `${currency} supports up to ${exponent} decimal place${exponent === 1 ? "" : "s"}.`,
    };
  }
  const digits = intPart + fracPart.padEnd(exponent, "0");
  const value = BigInt(digits);
  if (value > BigInt(Number.MAX_SAFE_INTEGER)) {
    return { ok: false, error: "Amount is too large." };
  }
  return { ok: true, minor: Number(value) };
}

function hasDraftEntries(draft: CurrencyDraft | undefined): boolean {
  if (!draft) return false;
  if (draft.totalAmount.trim() !== "") return true;
  return Object.values(draft.allocMap).some((v) => v.trim() !== "");
}

export function AllocatePaymentDialog({
  open,
  onOpenChange,
  defaultClientId,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  defaultClientId?: number;
}) {
  const { store } = useAuth();
  const { context, organization } = useWorkspace();
  const organizationToday = orgCalendarDate(organization.timezone).date;
  const invalidate = useInvalidateDocuments();
  const write = useWriteKey(`invoice-allocation:${context.userId}:${context.orgId}`);

  const [selectedClientId, setSelectedClientId] = useState<string>("");
  const [selectedCurrency, setSelectedCurrency] = useState<string>("");
  const inFlight = useRef(false);
  const clientId = defaultClientId ? String(defaultClientId) : selectedClientId;
  const clientsQuery = useClientSearch(open, Number(clientId) || undefined);
  const [invoiceSearch, setInvoiceSearch] = useState("");
  const [chosenInvoices, setChosenInvoices] = useState<Record<number, DocumentRow>>({});
  const invoicesQuery = useAllocationInvoices(Number(clientId) > 0 ? Number(clientId) : null, invoiceSearch, open);
  const [draftsByCurrency, setDraftsByCurrency] = useState<
    Record<string, CurrencyDraft>
  >({});
  const [paymentDate, setPaymentDate] = useState(organizationToday);
  const [method, setMethod] = useState<string>(paymentMethods[0] ?? "Bank Transfer");
  const [notes, setNotes] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const allClientOpenInvoices = useMemo<
    Array<{ invoice: DocumentRow; currency: string; dueMinor: number }>
  >(() => {
    const cid = Number(clientId);
    if (!Number.isFinite(cid) || cid <= 0) return [];
    const loaded = invoicesQuery.termPending ? [] : invoicesQuery.data?.pages.flatMap((page) => page.data) ?? [];
    const unique = new Map([...Object.values(chosenInvoices), ...loaded].map((invoice) => [invoice.id, invoice]));
    return Array.from(unique.values())
      .filter(
        (d) =>
          d.client_id === cid &&
          ["approved", "overdue", "partially_paid", "paid_retention"].includes(d.status),
      )
      .map((invoice) => {
        const invCurrency = effectiveCurrency(invoice, organization.currency);
        const dueMinor = savedMinor(
          invoice.balance_due_minor,
          invoice.balance_due,
          invCurrency,
        );
        return { invoice, currency: invCurrency, dueMinor };
      })
      .filter((item) => item.dueMinor > 0)
      .sort((a, b) =>
        (a.invoice.due_date || a.invoice.issue_date).localeCompare(
          b.invoice.due_date || b.invoice.issue_date,
        ),
      );
  }, [clientId, invoicesQuery.data, invoicesQuery.termPending, chosenInvoices, organization.currency]);

  const availableCurrencies = useMemo(() => {
    const unique = Array.from(
      new Set([...allClientOpenInvoices.map((item) => item.currency), ...(selectedCurrency ? [selectedCurrency] : [])]),
    );
    unique.sort((a, b) => {
      if (a === organization.currency) return -1;
      if (b === organization.currency) return 1;
      return a.localeCompare(b);
    });
    return unique;
  }, [allClientOpenInvoices, organization.currency, selectedCurrency]);

  const currency = useMemo(() => {
    if (selectedCurrency && availableCurrencies.includes(selectedCurrency)) {
      return selectedCurrency;
    }
    if (availableCurrencies.length > 0) return availableCurrencies[0]!;
    return organization.currency;
  }, [selectedCurrency, availableCurrencies, organization.currency]);

  const openInvoices = useMemo(
    () => allClientOpenInvoices.filter((item) => item.currency === currency),
    [allClientOpenInvoices, currency],
  );

  const exp = exponentForCurrency(currency);
  const currentDraft = draftsByCurrency[currency] ?? EMPTY_DRAFT;
  const totalAmount = currentDraft.totalAmount;
  const allocMap = currentDraft.allocMap;

  const otherDirtyCurrencies = useMemo(
    () =>
      Object.entries(draftsByCurrency)
        .filter(([cur, draft]) => cur !== currency && hasDraftEntries(draft))
        .map(([cur]) => cur),
    [draftsByCurrency, currency],
  );

  const totalParsed = useMemo(
    () => parseExactMinor(totalAmount, exp, currency),
    [totalAmount, exp, currency],
  );
  const totalMinor =
    totalParsed.ok && totalParsed.minor !== null && totalParsed.minor > 0
      ? totalParsed.minor
      : 0;

  const parsedAllocations = useMemo(() => {
    const values: number[] = [];
    const errors: Record<number, string> = {};
    for (const { invoice } of openInvoices) {
      const raw = allocMap[invoice.id] ?? "";
      const parsed = parseExactMinor(raw, exp, currency);
      if (!parsed.ok) {
        errors[invoice.id] = parsed.error;
      } else if (parsed.minor !== null && parsed.minor > 0) {
        values.push(parsed.minor);
      }
    }
    let allocatedMinor: number;
    try {
      allocatedMinor = sumMinor(values);
    } catch {
      allocatedMinor = 0;
    }
    return { allocatedMinor, errors };
  }, [allocMap, openInvoices, exp, currency]);

  const allocatedMinor = parsedAllocations.allocatedMinor;
  const hasAllocationErrors = Object.keys(parsedAllocations.errors).length > 0;

  const isDirty = useMemo(() => {
    if (notes.trim() !== "") return true;
    if (paymentDate !== organizationToday) return true;
    if (!defaultClientId && selectedClientId !== "") return true;
    return Object.values(draftsByCurrency).some(hasDraftEntries);
  }, [notes, paymentDate, defaultClientId, selectedClientId, draftsByCurrency, organizationToday]);

  function updateTotalAmount(value: string) {
    setDraftsByCurrency((prev) => ({
      ...prev,
      [currency]: {
        ...(prev[currency] ?? EMPTY_DRAFT),
        totalAmount: value,
      },
    }));
  }

  function updateAllocation(invoiceId: number, value: string) {
    const invoice = allClientOpenInvoices.find((entry) => entry.invoice.id === invoiceId)?.invoice;
    setChosenInvoices((prev) => {
      const next = { ...prev };
      if (value.trim() && invoice) next[invoiceId] = invoice;
      else delete next[invoiceId];
      return next;
    });
    setDraftsByCurrency((prev) => {
      const current = prev[currency] ?? EMPTY_DRAFT;
      return {
        ...prev,
        [currency]: {
          ...current,
          allocMap: {
            ...current.allocMap,
            [invoiceId]: value,
          },
        },
      };
    });
  }

  function resetState() {
    setDraftsByCurrency({});
    setChosenInvoices({});
    setInvoiceSearch("");
    setSelectedCurrency("");
    if (!defaultClientId) setSelectedClientId("");
    setPaymentDate(organizationToday);
    setMethod(paymentMethods[0] ?? "Bank Transfer");
    setNotes("");
    setError(null);
  }

  function handleOpenChange(nextOpen: boolean) {
    if (!nextOpen) {
      if (busy) return;
      resetState();
    }
    onOpenChange(nextOpen);
  }

  function autoDistribute() {
    if (!totalParsed.ok || totalMinor <= 0) return;
    let remaining = totalMinor;
    const next: Record<number, string> = {};
    for (const { invoice, dueMinor } of openInvoices) {
      if (remaining <= 0) break;
      const take = Math.min(dueMinor, remaining);
      if (take > 0) {
        next[invoice.id] = decimalMoney(take, exp);
        remaining -= take;
      }
    }
    setChosenInvoices((prev) => {
      const result = { ...prev };
      for (const { invoice } of openInvoices) {
        if (next[invoice.id]) result[invoice.id] = invoice;
        else delete result[invoice.id];
      }
      return result;
    });
    setDraftsByCurrency((prev) => ({
      ...prev,
      [currency]: {
        ...(prev[currency] ?? EMPTY_DRAFT),
        allocMap: next,
      },
    }));
  }

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    if (inFlight.current) return;
    setError(null);
    const cid = Number(clientId);
    if (!Number.isFinite(cid) || cid <= 0) {
      setError("Select a client.");
      return;
    }
    if (!dateOnlySchema.safeParse(paymentDate).success) {
      setError("Enter a valid payment date.");
      return;
    }
    if (!totalParsed.ok) {
      setError(totalParsed.error);
      return;
    }
    if (totalMinor <= 0) {
      setError("Enter the total amount received.");
      return;
    }

    const allocations: Array<{ invoice_id: number; amount: number }> = [];
    const allocMinors: number[] = [];
    for (const { invoice, dueMinor } of openInvoices) {
      const raw = allocMap[invoice.id] ?? "";
      const parsed = parseExactMinor(raw, exp, currency);
      if (!parsed.ok) {
        setError(`${invoice.reference}: ${parsed.error}`);
        return;
      }
      if (parsed.minor === null || parsed.minor === 0) continue;
      if (parsed.minor > dueMinor) {
        setError(
          `Allocation for ${invoice.reference} exceeds its outstanding balance.`,
        );
        return;
      }
      allocMinors.push(parsed.minor);
      allocations.push({
        invoice_id: invoice.id,
        amount: Number(decimalMoney(parsed.minor, exp)),
      });
    }

    if (allocations.length === 0) {
      setError("Allocate amounts to at least one invoice.");
      return;
    }

    const totalAllocatedMinor = sumMinor(allocMinors);
    if (totalAllocatedMinor > totalMinor) {
      setError("Allocated total cannot exceed total payment received.");
      return;
    }
    if (allocatedMinor !== totalMinor) {
      setError("Allocate the entire payment here. Record any additional amount as a customer advance.");
      return;
    }

    inFlight.current = true;
    setBusy(true);
    try {
      await paymentsApi.allocate(store.api, context, {
        client_id: cid,
        total_amount: Number(decimalMoney(totalMinor, exp)),
        payment_date: paymentDate,
        method,
        notes: notes.trim(),
        allocations,
      }, write.key());
      write.renew();
      void invalidate(context).catch(() => undefined);
      if (!store.isCurrent(context)) return;
      resetState();
      onOpenChange(false);
    } catch (err) {
      setError(safeMessage(err));
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }

  return (
    <FormDialog
      open={open}
      onOpenChange={handleOpenChange}
      dirty={isDirty}
      pending={busy}
      preventOutsideClose={busy}
      title="Record & split payment"
      description="Allocate the full payment across open invoices. If the request fails, retry unchanged or check payment history before starting again."
      submitLabel="Save payment"
      onSubmit={onSubmit}
    >
      <div className="space-y-4">
        {error && <InlineAlert tone="error">{error}</InlineAlert>}
        {error && <InlineAlert tone="warning">Check payment history before starting another allocation. If this payment was already recorded, close this dialog. <Button type="button" variant="secondary" size="sm" disabled={busy} onClick={() => { write.renew(); setError(null); }}>I checked history; start a new allocation</Button></InlineAlert>}
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <FormField label="Client" required>
            <Combobox
              aria-label="Client"
              value={clientId || null}
              onValueChange={(value) => {
                setSelectedClientId(value ?? "");
                setSelectedCurrency("");
                setDraftsByCurrency({});
                setChosenInvoices({});
                setInvoiceSearch("");
              }}
              options={clientsQuery.data.map((client) => ({
                value: String(client.id),
                label: client.name,
              }))}
              onQueryChange={clientsQuery.setQuery}
              filterOptions={false}
              loading={clientsQuery.isPending || clientsQuery.isFetching}
              emptyText={
                clientsQuery.isError
                  ? "Clients could not be loaded."
                  : "No matching clients"
              }
              placeholder="Search clients"
              disabled={busy || Boolean(defaultClientId)}
            />
          </FormField>
          {availableCurrencies.length > 0 && (
            <FormField
              label="Payment currency"
              hint={
                availableCurrencies.length > 1
                  ? `Showing ${currency} invoices only. Record separate payments for other currencies.`
                  : undefined
              }
            >
              <Select
                aria-label="Payment currency"
                value={currency}
                onChange={(e) => {
                  setSelectedCurrency(e.target.value);
                  setError(null);
                }}
                disabled={busy || availableCurrencies.length === 1}
              >
                {availableCurrencies.map((cur) => (
                  <option key={cur} value={cur}>
                    {cur}
                  </option>
                ))}
              </Select>
            </FormField>
          )}
          <FormField
            label={`Total received (${currency})`}
            required
            error={!totalParsed.ok ? totalParsed.error : undefined}
          >
            <Input
              inputMode="decimal"
              value={totalAmount}
              onChange={(e) => updateTotalAmount(e.target.value)}
              placeholder={exp === 0 ? "0" : `0.${"0".repeat(exp)}`}
              disabled={busy}
            />
          </FormField>
          <FormField label="Payment date" required>
            <Input
              type="date"
              value={paymentDate}
              onChange={(e) => setPaymentDate(e.target.value)}
              disabled={busy}
            />
          </FormField>
          <FormField label="Payment method">
            <Select
              value={method}
              onChange={(e) => setMethod(e.target.value)}
              disabled={busy}
            >
              {paymentMethods.map((m) => (
                <option key={m} value={m}>
                  {m}
                </option>
              ))}
            </Select>
          </FormField>
        </div>

        {otherDirtyCurrencies.length > 0 && (
          <InlineAlert tone="info">
            {`Entered amounts for ${otherDirtyCurrencies.join(", ")} are kept if you switch back and will not be included in this ${currency} payment.`}
          </InlineAlert>
        )}

        <FormField label="Reference / notes">
          <Input
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            placeholder="Bank transfer reference..."
            disabled={busy}
          />
        </FormField>

        <div className="space-y-2 border-t border-border pt-3">
          <div className="flex items-center justify-between gap-2">
            <p className="text-sm font-medium">
              {availableCurrencies.length > 1
                ? `Open Invoices (${currency})`
                : "Open Invoices"}
            </p>
            {openInvoices.length > 0 && totalParsed.ok && totalMinor > 0 && (
              <Button
                type="button"
                variant="secondary"
                size="sm"
                onClick={autoDistribute}
              >
                Auto-allocate loaded invoices
              </Button>
            )}
          </div>
          {clientId && <FormField label="Find invoice"><Input value={invoiceSearch} onChange={(event) => setInvoiceSearch(event.target.value)} placeholder="Search invoice number" disabled={busy} /></FormField>}
          {invoicesQuery.isError && <InlineAlert tone="error">Could not load invoices. <Button type="button" variant="secondary" size="sm" onClick={() => void invoicesQuery.refetch()}>Retry</Button></InlineAlert>}
          {invoicesQuery.searching && <p className="text-sm text-muted-foreground">Loading invoices…</p>}
          {!invoicesQuery.searching && !invoicesQuery.isError && openInvoices.length === 0 ? (
            <p className="text-sm text-muted-foreground">
              {clientId
                ? "No open invoices found for this client."
                : "Select a client to view open invoices."}
            </p>
          ) : openInvoices.length > 0 ? (
            <div className="space-y-2 max-h-60 overflow-y-auto">
              {openInvoices.map(({ invoice: inv, dueMinor }) => {
                const rowError = parsedAllocations.errors[inv.id];
                return (
                  <div
                    key={inv.id}
                    className="flex flex-wrap items-start justify-between gap-3 border border-border p-2.5 text-sm"
                  >
                    <div className="space-y-0.5">
                      <div className="flex items-center gap-2">
                        <span className="font-mono font-medium">
                          {inv.reference}
                        </span>
                        <StatusBadge domain="invoice" value={inv.status} />
                      </div>
                      <p className="text-xs text-muted-foreground">
                        Due {inv.due_date ? <DateText value={inv.due_date} /> : "—"} · Balance:{" "}
                        <MoneyText minor={dueMinor} currency={currency} />
                      </p>
                    </div>
                    <div className="w-36 space-y-1">
                      <Input
                        aria-label={`Allocate to ${inv.reference}`}
                        aria-invalid={Boolean(rowError)}
                        inputMode="decimal"
                        value={allocMap[inv.id] ?? ""}
                        onChange={(e) => updateAllocation(inv.id, e.target.value)}
                        placeholder={decimalMoney(dueMinor, exp)}
                        disabled={busy}
                      />
                      {rowError && (
                        <p className="text-xs text-destructive" role="alert">
                          {rowError}
                        </p>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          ) : null}
          {invoicesQuery.hasNextPage && <Button type="button" variant="secondary" size="sm" pending={invoicesQuery.isFetchingNextPage} disabled={busy} onClick={() => void invoicesQuery.fetchNextPage()}>Load more invoices</Button>}
          {invoicesQuery.hasNextPage && <p className="text-xs text-muted-foreground">More invoices and currencies may be available. Load them before allocating to them.</p>}
        </div>

        <div className="flex flex-wrap items-center justify-between gap-4 border-t border-border pt-3 text-sm">
          <div className="flex flex-wrap gap-4">
            <span>
              Allocated:{" "}
              {hasAllocationErrors ? (
                "—"
              ) : (
                <MoneyText minor={allocatedMinor} currency={currency} />
              )}
            </span>
            <span className="text-muted-foreground">
              Unapplied:{" "}
              {!totalParsed.ok || hasAllocationErrors ? (
                "—"
              ) : (
                <MoneyText
                  minor={Math.max(0, totalMinor - allocatedMinor)}
                  currency={currency}
                />
              )}
            </span>
          </div>
        </div>
      </div>
    </FormDialog>
  );
}
