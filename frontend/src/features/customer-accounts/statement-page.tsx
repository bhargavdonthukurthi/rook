import { useState } from "react";
import { Link, useParams, useSearchParams } from "react-router-dom";
import {
  Banknote,
  ChevronDown,
  FileDown,
  HandCoins,
  PackageOpen,
  Plus,
  Undo2,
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
import { ApiError, safeMessage } from "../../api/errors";
import { useClients } from "../../api/resource-hooks";
import { canManage } from "../../auth/permissions";
import { useWorkspace } from "../../app/workspace-context";
import { localCalendarDate } from "../../domain/dates";
import { formatMoney } from "../../domain/money";
import { EntryTable } from "./entry-table";
import { AdjustmentDialog, RefundDialog } from "./manager-dialogs";
import {
  creditDaysFor,
  customerName,
  isVoid,
  methodLabel,
} from "./model";
import { OpeningDialog } from "./opening-dialog";
import { PaymentDialog } from "./payment-dialog";
import { PdfPreviewDialog, usePdfPreview } from "./pdf-preview";
import {
  cashSaleReceiptPdfSpec,
  paymentReceiptPdfSpec,
  type ReceiptSize,
} from "./receipt-pdf";
import { ReturnDialog } from "./return-dialog";
import { SaleDialog } from "./sale-dialog";
import { balanceMessage } from "./share";
import { accountStatementPdfSpec } from "./statement-pdf";
import { VoidDialog } from "./void-dialog";

const FROM_PARAM = "from";
const TO_PARAM = "to";

type Dialog =
  | { kind: "sale" | "payment" | "return" | "opening" | "adjustment" | "refund" }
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

/** One customer identity owns the dialogs, the render cancellation and the preview URL. */
function Statement({ id }: { id: number }) {
  const { context, organization, role } = useWorkspace();
  const currency = organization.currency;
  const canEdit = role !== "viewer";
  const manager = canManage(role);
  const base = `/org/${context.orgId}/customer_accounts`;
  const [params, setParams] = useSearchParams();
  const from = params.get(FROM_PARAM) ?? "";
  const to = params.get(TO_PARAM) ?? "";
  const query = useStatement(id, { from, to });
  const clients = useClients();
  const pdf = usePdfPreview();
  const [dialog, setDialog] = useState<Dialog | null>(null);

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
    const missing = query.error instanceof ApiError && query.error.status === 404;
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
  const listed = clients.data?.find((c) => c.id === id);
  const name = listed ? customerName(listed) : statement.client.name;
  const phone = statement.client.phone || listed?.phone || "";
  const creditDays = creditDaysFor(
    listed?.meta_json,
    (organization as Record<string, unknown>).default_due_days,
  );
  const hasOpening = entries.some(
    (e) => e.entry_type === "OPENING" && !isVoid(e),
  );
  const owes = summary.balance_due_minor > 0;
  const pdfOrg = {
    id: organization.id,
    name: organization.name,
    currency,
    email: organization.email,
    phone: organization.phone,
  };
  const today = localCalendarDate(new Date());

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

  async function printReceipt(entry: AccountEntry, size: ReceiptSize) {
    const customer = { name, phone };
    const linked =
      entry.entry_type === "SALE"
        ? entries.find((e) => e.id === entry.related_entry_id)
        : undefined;
    const spec =
      entry.entry_type === "SALE" && linked
        ? cashSaleReceiptPdfSpec(pdfOrg, customer, entry, linked, currency, size)
        : paymentReceiptPdfSpec(pdfOrg, customer, entry, entries, currency, size);
    const paid = entry.entry_type === "SALE" && linked ? linked : entry;
    await pdf.show(spec, {
      title: entry.entry_type === "SALE" ? "Cash sale receipt" : "Payment receipt",
      description: `${entry.reference_no} for ${name}.`,
      filename: `receipt-${entry.reference_no || entry.id}.pdf`,
      shareText: `Receipt ${entry.reference_no} from ${organization.name}: ${formatMoney(paid.amount_minor, currency)} received on ${paid.entry_date}${paid.method ? ` (${methodLabel(paid.method)})` : ""}. Thank you, ${name}.`,
      phone,
    });
  }

  const fields: HighlightField[] = [
    owes || summary.credit_balance_minor <= 0
      ? {
          label: "Balance due",
          value: <MoneyText minor={summary.balance_due_minor} currency={currency} />,
        }
      : {
          label: "Credit on account",
          value: (
            <MoneyText minor={summary.credit_balance_minor} currency={currency} />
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
      label: "Last payment",
      value: summary.last_payment_date ? (
        <DateText value={summary.last_payment_date} />
      ) : undefined,
    },
    {
      label: "Credit days",
      value: creditDays === 1 ? "1 day" : `${creditDays} days`,
    },
    {
      label: "Total sales",
      value: <MoneyText minor={summary.total_sales_minor} currency={currency} />,
    },
    {
      label: "Total received",
      value: (
        <MoneyText minor={summary.total_received_minor} currency={currency} />
      ),
    },
    { label: "Phone", value: phone },
  ];
  // The menu closes before a dialog opens: opening in the same tick leaves pointer-events: none on the body (Radix).
  const later = (next: Dialog) => window.setTimeout(() => setDialog(next), 0);

  return (
    <RecordPage
      breadcrumbs={crumbs(name)}
      highlights={
        <HighlightsPanel
          icon={<HandCoins />}
          objectLabel="Customer account"
          title={name}
          status={
            summary.overdue_minor > 0 ? (
              <StatusBadge domain="account_entry" value="overdue" />
            ) : undefined
          }
          fields={fields}
          actions={
            <>
              {canEdit && (
                <Button onClick={() => setDialog({ kind: "sale" })}>
                  <Plus aria-hidden="true" />
                  Record sale
                </Button>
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
              {canEdit && (
                <Button
                  variant="secondary"
                  onClick={() => setDialog({ kind: "return" })}
                >
                  <Undo2 aria-hidden="true" />
                  Record return
                </Button>
              )}
              {canEdit && !hasOpening && (
                <Button
                  variant="secondary"
                  onClick={() => setDialog({ kind: "opening" })}
                >
                  <PackageOpen aria-hidden="true" />
                  Opening balance
                </Button>
              )}
              <Button
                variant="secondary"
                pending={pdf.pending}
                onClick={() => void viewStatement()}
              >
                <FileDown aria-hidden="true" />
                Download or share statement
              </Button>
            </>
          }
          overflow={
            manager ? (
              <DropdownMenu modal={false}>
                <DropdownMenuTrigger asChild>
                  <Button variant="secondary">
                    More actions
                    <ChevronDown aria-hidden="true" />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end">
                  <DropdownMenuItem
                    onSelect={() => later({ kind: "adjustment" })}
                  >
                    Adjustment
                  </DropdownMenuItem>
                  <DropdownMenuItem onSelect={() => later({ kind: "refund" })}>
                    Refund
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            ) : undefined
          }
        />
      }
    >
      {pdf.error && <InlineAlert tone="error">{pdf.error}</InlineAlert>}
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
        onVoid={(entry) => setDialog({ kind: "void", entry })}
        onReceipt={(entry, size) => void printReceipt(entry, size)}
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
          </>
        }
        isFiltered={from !== "" || to !== ""}
        onResetFilters={clearRange}
        emptyAction={
          canEdit ? (
            <Button onClick={() => setDialog({ kind: "sale" })}>
              <Plus aria-hidden="true" />
              Record sale
            </Button>
          ) : undefined
        }
      />
      {dialog?.kind === "sale" && (
        <SaleDialog
          clientId={id}
          clientName={name}
          close={() => setDialog(null)}
        />
      )}
      {dialog?.kind === "payment" && (
        <PaymentDialog
          clientId={id}
          clientName={name}
          close={() => setDialog(null)}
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
          close={() => setDialog(null)}
        />
      )}
      {dialog?.kind === "void" && (
        <VoidDialog entry={dialog.entry} close={() => setDialog(null)} />
      )}
      {pdf.preview && (
        <PdfPreviewDialog preview={pdf.preview} onClose={pdf.close} />
      )}
    </RecordPage>
  );
}
