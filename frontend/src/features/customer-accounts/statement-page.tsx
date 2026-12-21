import { useState } from "react";
import { Link, useParams, useSearchParams } from "react-router-dom";
import {
  Banknote,
  ChevronDown,
  FileDown,
  HandCoins,
  MessageCircle,
  Plus,
} from "lucide-react";
import {
  Breadcrumbs,
  Button,
  buttonVariants,
  DateField,
  DateText,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
  ErrorState,
  FilterField,
  HighlightsPanel,
  InlineAlert,
  LoadingState,
  MoneyText,
  StatusBadge,
  type HighlightField,
} from "../../design-system";
import { DetailPage, RecordPage } from "../../layouts";
import { useStatement, type AccountEntry } from "../../api/accounts";
import { useClient } from "../../api/clients";
import { ApiError, safeMessage } from "../../api/errors";
import { usePriceListAssignments } from "../../api/price-lists";
import {
  can,
  canEditRecords,
  canManage,
  canReadBackOffice,
  canUseCounter,
} from "../../auth/permissions";
import { useWorkspace } from "../../app/workspace-context";
import { today as todayFor } from "../../domain/dates";
import { PriceListSelect } from "../price-book/public";
import { CreditTermsDialog } from "./credit-terms-dialog";
import { daysText } from "./credit-model";
import { EntryTable } from "./entry-table";
import { AdjustmentDialog, RefundDialog } from "./manager-dialogs";
import {
  creditDaysFor,
  customerName,
  isVoid,
  isWalkIn,
  rangeForPreset,
  rangePresets,
} from "./model";
import { openFromMenu } from "./menu-focus";
import { OpeningDialog } from "./opening-dialog";
import { PaymentDialog } from "./payment-dialog";
import { PdfPreviewDialog, usePdfPreview } from "./pdf-preview";
import { pdfOrgFromOrganization, type ReceiptSize } from "./pdf-common";
import { useDocumentTemplates } from "../../api/document-templates";
import { receiptFor, useReceiptOffer } from "./receipt-flow";
import { activeReceiptTemplateSchema } from "./receipt-template";
import { formatMoney } from "../../domain/money";
import {
  buildSaleWhatsAppMessage,
  buildStatementWhatsAppMessage,
  buildWhatsAppUrl,
} from "../../domain/whatsapp";
import { deliveryChallanPdfSpec } from "./receipt-pdf";
import { saleNewPath } from "./public";
import { ReturnDialog } from "./return-dialog";
import { balanceMessage } from "./share";
import { accountStatementPdfSpec } from "./statement-pdf";
import { VoidDialog } from "./void-dialog";
import { ExportButton } from "../exports/public";
import "./statement.css";

const FROM_PARAM = "from";
const TO_PARAM = "to";

type Dialog =
  | {
      kind: "payment" | "return" | "opening" | "adjustment" | "refund";
    }
  | { kind: "credit" }
  | { kind: "void"; entry: AccountEntry };

export default function StatementPage() {
  const { clientId } = useParams();
  const { context } = useWorkspace();
  return (
    <Statement
      key={JSON.stringify([
        context.sessionKey,
        context.userId,
        context.generation,
        context.orgId,
        clientId,
      ])}
      id={Number(clientId)}
    />
  );
}

/** Digits and a leading plus only: what a `tel:` link can dial. */
function dialable(phone: string): string {
  return phone.replace(/[^\d+]/g, "");
}

/** One customer identity owns the dialogs, the render cancellation and the preview URL. */
function Statement({ id }: { id: number }) {
  const { context, organization, role, modules } = useWorkspace();
  const currency = organization.currency;
  const canEdit = canUseCounter(role);
  const editRecords = canEditRecords(role);
  const manager = canManage(role);
  const base = `/org/${context.orgId}/customer_accounts`;
  const [params, setParams] = useSearchParams();
  const from = params.get(FROM_PARAM) ?? "";
  const to = params.get(TO_PARAM) ?? "";
  const query = useStatement(id, { from, to });
  // The customer overview is a back-office read: a cashier's statement carries the name and phone it needs.
  const customer = useClient(id, canReadBackOffice(role));
  const hasPriceBook = modules.includes("price_book");
  const assignment = usePriceListAssignments({ client_id: id }, hasPriceBook);
  const pdf = usePdfPreview();
  const { library } = useDocumentTemplates();
  const receipts = useReceiptOffer();
  const [dialog, setDialog] = useState<Dialog | null>(null);
  const today = todayFor(organization);

  function setRange(key: string, value: string) {
    const updated = new URLSearchParams(params);
    if (value) updated.set(key, value);
    else updated.delete(key);
    setParams(updated, { replace: true });
  }
  function clearRange() {
    const updated = new URLSearchParams(params);
    updated.delete(FROM_PARAM);
    updated.delete(TO_PARAM);
    setParams(updated, { replace: true });
  }
  function applyPreset(id: (typeof rangePresets)[number]["id"]) {
    const range = rangeForPreset(id, today);
    const updated = new URLSearchParams(params);
    for (const [key, value] of [
      [FROM_PARAM, range.from],
      [TO_PARAM, range.to],
    ] as const) {
      if (value) updated.set(key, value);
      else updated.delete(key);
    }
    setParams(updated, { replace: true });
  }

  const crumbs = (current: string) => (
    <Breadcrumbs
      bare
      items={[{ label: "Customer accounts", href: base }, { label: current }]}
    />
  );
  if (query.isPending)
    return (
      <DetailPage title="Customer" breadcrumbs={crumbs("Customer")}>
        <LoadingState label="Loading statement" />
      </DetailPage>
    );
  if (query.isError || !query.data) {
    const missing =
      query.error instanceof ApiError && query.error.status === 404;
    return (
      <DetailPage
        title="Statement unavailable"
        breadcrumbs={crumbs("Customer")}
      >
        <ErrorState
          title={missing ? "Customer not found" : "Could not load statement"}
          description={
            missing
              ? "This customer does not exist or is no longer available in this organization."
              : safeMessage(query.error)
          }
          onRetry={() => void query.refetch()}
          action={
            <Link
              to={base}
              className={buttonVariants({ variant: "secondary" })}
            >
              Back to Customer accounts
            </Link>
          }
        />
      </DetailPage>
    );
  }

  const statement = query.data;
  const { summary, entries } = statement;
  const listed = customer.data;
  const name = listed ? customerName(listed) : statement.client.name;
  const phone = statement.client.phone || listed?.phone || "";
  const creditDays = creditDaysFor(
    listed?.meta_json,
    organization.default_due_days,
    statement.client.credit_days,
  );
  // Credit terms (docs/retail-api-contract.md, "Credit terms and limits"): the server sends the limit figures only for a
  // customer with a limit, so a customer without one keeps the fields they always had.
  const limit = statement.client.credit_limit_minor ?? null;
  const overLimit = statement.client.over_limit === true;
  const hasOpening = entries.some(
    (e) => e.entry_type === "OPENING" && !isVoid(e),
  );
  const owes = summary.balance_due_minor > 0;
  // What the customer owes now (negative: credit). The summary is as of the range's end, so with a past end date it is
  // not the current balance and the dialogs do not quote it.
  const balanceNow =
    to === ""
      ? summary.balance_due_minor - summary.credit_balance_minor
      : undefined;
  const pdfOrg = pdfOrgFromOrganization(
    organization,
    currency,
    statement.tax
      ? {
          label: statement.tax.label || "GST",
          registrationNumber: statement.tax.registration_number,
        }
      : undefined,
  );
  const clientMeta =
    customer.data?.meta_json && typeof customer.data.meta_json === "object"
      ? (customer.data.meta_json as Record<string, unknown>)
      : null;
  const clientGstin =
    typeof clientMeta?.gstin === "string"
      ? clientMeta.gstin
      : typeof clientMeta?.tax_id === "string"
        ? clientMeta.tax_id
        : undefined;
  const tel = dialable(phone);
  const priceListId = assignment.data?.data[0]?.price_list_id ?? null;

  async function viewStatement() {
    await pdf.show(
      accountStatementPdfSpec(
        pdfOrg,
        { ...statement, client: { ...statement.client, name } },
        today,
      ),
      {
        title: "Statement of account",
        description: `${name}, as of ${today}.`,
        filename: `statement-${id}-${today}.pdf`,
        shareText: balanceMessage({
          organization: organization.name,
          customer: name,
          balanceMinor: statement.closing_balance_minor,
          currency,
          date: today,
        }),
        phone,
      },
    );
  }

  async function printReceipt(entry: AccountEntry, size: ReceiptSize = "a4") {
    const isSale = entry.entry_type === "SALE";
    const templateSchema = activeReceiptTemplateSchema(
      library,
      isSale ? "sale" : "payment",
    );
    const { spec, meta } = receiptFor({
      org: pdfOrg,
      organizationName: organization.name,
      currency,
      customer: { name, phone, gstin: clientGstin },
      entry,
      linkedPayment: isSale
        ? entries.find((e) => e.id === entry.related_entry_id && !isVoid(e))
        : undefined,
      entries,
      size,
      templateSchema,
    });
    await pdf.show(spec, meta);
  }

  async function printChallan(entry: AccountEntry, size: ReceiptSize = "a4") {
    const challanNo = entry.reference_no
      ? `DC-${entry.reference_no}`
      : `DC-${entry.id}`;
    await pdf.show(
      deliveryChallanPdfSpec(
        pdfOrg,
        {
          name,
          phone,
          gstin: clientGstin,
        },
        entry,
        currency,
        undefined,
        size,
      ),
      {
        title: "Delivery Challan / Packing Slip",
        description: `${challanNo} for ${name}.`,
        filename: `delivery-challan-${entry.reference_no || entry.id}.pdf`,
        shareText: `Delivery Challan ${challanNo} from ${organization.name} for ${name}. Total items value: ${formatMoney(entry.amount_minor, currency)}.`,
        phone,
      },
    );
  }

  function shareSaleWhatsApp(entry: AccountEntry) {
    const linkedPayment =
      entry.entry_type === "SALE"
        ? entries.find((e) => e.id === entry.related_entry_id && !isVoid(e))
        : undefined;
    const paidMinor = linkedPayment ? linkedPayment.amount_minor : (entry.settled_minor ?? 0);
    const balanceMinor = Math.max(0, entry.amount_minor - paidMinor);

    const message = buildSaleWhatsAppMessage({
      customerName: name,
      customerPhone: phone,
      orgName: organization.name,
      billNumber: entry.reference_no || `Sale #${entry.id}`,
      date: entry.entry_date,
      totalFormatted: formatMoney(entry.amount_minor, currency),
      paidFormatted: formatMoney(paidMinor, currency),
      balanceFormatted: formatMoney(balanceMinor, currency),
    });

    const url = buildWhatsAppUrl(phone, message);
    window.open(url, "_blank", "noopener,noreferrer");
  }

  function shareStatementWhatsApp() {
    const msg = buildStatementWhatsAppMessage({
      customerName: name,
      customerPhone: phone,
      orgName: organization.name,
      totalInvoiced: formatMoney(summary.total_sales_minor, currency),
      totalPaid: formatMoney(summary.total_received_minor, currency),
      balanceDue: formatMoney(summary.balance_due_minor, currency),
    });
    const url = buildWhatsAppUrl(phone, msg);
    window.open(url, "_blank", "noopener,noreferrer");
  }

  const fields: HighlightField[] = [
    owes || summary.credit_balance_minor <= 0
      ? {
          label: "Balance due", kind: "financial" as const,
          value: (
            <MoneyText minor={summary.balance_due_minor} currency={currency} />
          ),
        }
      : {
          label: "Credit on account", kind: "financial" as const,
          value: (
            <MoneyText
              minor={summary.credit_balance_minor}
              currency={currency}
            />
          ),
        },
    {
      label: "Overdue",
      value:
        summary.overdue_minor > 0 ? (
          <span>
            <MoneyText minor={summary.overdue_minor} currency={currency} />
            {summary.oldest_overdue_days !== null && (
              <span className="text-secondary">
                {" · oldest "}
                {summary.oldest_overdue_days === 1
                  ? "1 day"
                  : `${summary.oldest_overdue_days} days`}
              </span>
            )}
          </span>
        ) : (
          "Nothing overdue"
        ),
    },
    {
      label: "Last payment", omitWhenEmpty: true,
      value: summary.last_payment_date ? (
        <DateText value={summary.last_payment_date} />
      ) : undefined,
    },
    {
      label: "Credit days",
      value: daysText(creditDays),
    },
    ...(limit !== null
      ? [
          {
            label: "Credit limit", kind: "financial" as const,
            value: <MoneyText minor={limit} currency={currency} />,
          },
          {
            label: "Available", kind: "financial" as const,
            value: (
              <MoneyText
                minor={statement.client.credit_available_minor ?? 0}
                currency={currency}
              />
            ),
          },
        ]
      : []),
    {
      label: "Total sales", kind: "financial" as const,
      value: (
        <MoneyText minor={summary.total_sales_minor} currency={currency} />
      ),
    },
    {
      label: "Total received", kind: "financial" as const,
      value: (
        <MoneyText minor={summary.total_received_minor} currency={currency} />
      ),
    },
    // Only a statement that carries tax says so; the others keep their seven fields.
    ...((summary.total_tax_minor ?? 0) > 0
      ? [
          {
            label: "Tax charged", kind: "financial" as const,
            value: (
              <MoneyText
                minor={summary.total_tax_minor ?? 0}
                currency={currency}
              />
            ),
          },
        ]
      : []),
    {
      label: "Phone",
      value: tel ? <a href={`tel:${tel}`}>{phone}</a> : phone,
    },
  ];
  // Opens once the menu has closed, and gives focus back to "More actions" when the dialog closes.
  const later = (next: Dialog) => openFromMenu(() => setDialog(next));

  return (
    <RecordPage
      breadcrumbs={crumbs(name)}
      highlights={
        <HighlightsPanel
          icon={<HandCoins />}
          objectLabel={
            statement.client.account_code
              ? `Customer account · ${statement.client.account_code}`
              : "Customer account"
          }
          title={name}
          status={
            summary.overdue_minor > 0 || overLimit ? (
              <>
                {summary.overdue_minor > 0 && (
                  <StatusBadge domain="account_entry" value="overdue" />
                )}
                {overLimit && (
                  <StatusBadge domain="account_entry" value="over_limit" />
                )}
              </>
            ) : undefined
          }
          fields={fields}
          actions={
            <>
              {canEdit && (
                <Link
                  to={saleNewPath(context.orgId!, { clientId: id })}
                  className={buttonVariants()}
                >
                  <Plus aria-hidden="true" />
                  Record sale
                </Link>
              )}
              {canEdit && (
                <Button
                  variant="secondary"
                  onClick={() => setDialog({ kind: "payment" })}
                >
                  <Banknote aria-hidden="true" />
                  Record payment
                </Button>
              )}
              <Button
                variant="secondary"
                pending={pdf.pending}
                onClick={() => void viewStatement()}
              >
                <FileDown aria-hidden="true" />
                Statement PDF
              </Button>
              <Button
                variant="secondary"
                onClick={shareStatementWhatsApp}
                title="Share statement summary on WhatsApp"
              >
                <MessageCircle aria-hidden="true" />
                WhatsApp
              </Button>
              <ExportButton
                spec={{
                  route: `customer-accounts/${id}/statement/export`,
                  name: `statement-${name}`,
                  query: { from, to },
                }}
              />
            </>
          }
          overflow={
            canEdit ? (
              <DropdownMenu modal={false}>
                <DropdownMenuTrigger asChild>
                  <Button variant="secondary">
                    More actions
                    <ChevronDown aria-hidden="true" />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end">
                  <DropdownMenuItem onSelect={() => later({ kind: "return" })}>
                    Record return
                  </DropdownMenuItem>
                  {editRecords && (
                    <DropdownMenuItem
                      disabled={hasOpening}
                      description={
                        hasOpening
                          ? "Already recorded for this customer"
                          : undefined
                      }
                      onSelect={() => later({ kind: "opening" })}
                    >
                      Previous balance
                    </DropdownMenuItem>
                  )}
                  {/* The walk-in customer has no credit terms (the server refuses them with 422). */}
                  {can(role, "editCreditTerms") &&
                    !isWalkIn(customer.data?.meta_json) && (
                      <DropdownMenuItem
                        onSelect={() => later({ kind: "credit" })}
                      >
                        Edit credit terms
                      </DropdownMenuItem>
                    )}
                  {manager && (
                    <DropdownMenuItem
                      onSelect={() => later({ kind: "adjustment" })}
                    >
                      Adjustment
                    </DropdownMenuItem>
                  )}
                  {manager && (
                    <DropdownMenuItem
                      onSelect={() => later({ kind: "refund" })}
                    >
                      Refund
                    </DropdownMenuItem>
                  )}
                </DropdownMenuContent>
              </DropdownMenu>
            ) : undefined
          }
        />
      }
    >
      {pdf.error && <InlineAlert tone="error">{pdf.error}</InlineAlert>}
      {hasPriceBook && assignment.isSuccess && (
        <p className="statement-price-list">
          <span className="text-secondary">Price list</span>{" "}
          <PriceListSelect clientId={id} value={priceListId} />
        </p>
      )}
      {statement.from && (
        <p className="text-secondary">
          Balance brought forward from before {statement.from}:{" "}
          <MoneyText
            minor={statement.opening_balance_minor}
            currency={currency}
          />
        </p>
      )}
      <EntryTable
        entries={entries}
        currency={currency}
        canManage={manager}
        saleHref={
          modules.includes("sales")
            ? (entryId) => `/org/${context.orgId}/sales/${entryId}`
            : undefined
        }
        onVoid={(entry) => setDialog({ kind: "void", entry })}
        onReceipt={(entry, size) => void printReceipt(entry, size)}
        onChallan={(entry) => void printChallan(entry)}
        onWhatsApp={(entry) => shareSaleWhatsApp(entry)}
        filters={
          <>
            <FilterField label="From">
              <DateField
                value={from}
                onValueChange={(value) => setRange(FROM_PARAM, value)}
              />
            </FilterField>
            <FilterField label="To">
              <DateField
                value={to}
                onValueChange={(value) => setRange(TO_PARAM, value)}
              />
            </FilterField>
            <div
              className="statement-presets"
              role="group"
              aria-label="Date range presets"
            >
              {rangePresets.map((preset) => {
                const range = rangeForPreset(preset.id, today);
                return (
                  <Button
                    key={preset.id}
                    variant="secondary"
                    size="xs"
                    aria-pressed={range.from === from && range.to === to}
                    onClick={() => applyPreset(preset.id)}
                  >
                    {preset.label}
                  </Button>
                );
              })}
            </div>
          </>
        }
        isFiltered={from !== "" || to !== ""}
        onResetFilters={clearRange}
        emptyAction={
          canEdit ? (
            <Link
              to={saleNewPath(context.orgId!, { clientId: id })}
              className={buttonVariants()}
            >
              <Plus aria-hidden="true" />
              Record sale
            </Link>
          ) : undefined
        }
      />
      {dialog?.kind === "payment" && (
        <PaymentDialog
          clientId={id}
          clientName={name}
          balanceMinor={balanceNow}
          close={() => setDialog(null)}
          quiet
          onRecorded={(entry) =>
            receipts.announcePayment(entry, name, phone, entries)
          }
        />
      )}
      {dialog?.kind === "return" && (
        <ReturnDialog
          clientId={id}
          clientName={name}
          close={() => setDialog(null)}
        />
      )}
      {dialog?.kind === "opening" && (
        <OpeningDialog
          clientId={id}
          clientName={name}
          close={() => setDialog(null)}
        />
      )}
      {dialog?.kind === "credit" && (
        <CreditTermsDialog
          clientId={id}
          clientName={name}
          terms={statement.client}
          close={() => setDialog(null)}
        />
      )}
      {dialog?.kind === "adjustment" && (
        <AdjustmentDialog
          clientId={id}
          clientName={name}
          close={() => setDialog(null)}
        />
      )}
      {dialog?.kind === "refund" && (
        <RefundDialog
          clientId={id}
          clientName={name}
          creditMinor={
            balanceNow === undefined ? undefined : Math.max(0, -balanceNow)
          }
          close={() => setDialog(null)}
        />
      )}
      {dialog?.kind === "void" && (
        <VoidDialog
          entry={dialog.entry}
          customerName={name}
          balanceMinor={balanceNow}
          close={() => setDialog(null)}
        />
      )}
      {pdf.preview && (
        <PdfPreviewDialog preview={pdf.preview} onClose={pdf.close} />
      )}
      {receipts.view}
    </RecordPage>
  );
}
