import { useEffect, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { Plus } from "lucide-react";
import { Button, buttonVariants } from "../../design-system";
import { ListPage } from "../../layouts";
import { safeMessage } from "../../api/errors";
import { useSalesSummary } from "../../api/sales";
import { useWorkspace } from "../../app/workspace-context";
import { canUseCounter } from "../../auth/permissions";
import { today as shopToday } from "../../domain/dates";
import {
  SaleDialog,
  useReceiptOffer,
  useSalesTax,
} from "../customer-accounts/public";
import {
  FROM_PARAM,
  RANGE_PARAM,
  TO_PARAM,
  DEFAULT_RANGE,
  rangeIsReversed,
  rangeParams,
  readRange,
  type RangeKey,
} from "./model";
import { SalesInsights } from "./sales-insights";
import { SalesRegister } from "./sales-register";
import { SalesKpis, SalesRangeBar } from "./sales-summary";
import "./sales.css";

/** `?new=sale` opens the Record sale dialog on arrival (a link from the dashboard or a shortcut), then leaves the URL clean. */
const NEW_PARAM = "new";
const NEW_SALE = "sale";

/**
 * Sales: the register of every sale with its KPIs and insights. The date range (URL: `range`, `from`, `to`) drives the
 * figures and panels; the register below lists all sales and has its own filters. New sales are recorded with the
 * Customer accounts Record sale dialog, so the sale, its stock and its payment behave exactly as there.
 */
export default function SalesPage() {
  const { context, organization, role } = useWorkspace();
  // The till records sales, a cashier included.
  const canEdit = canUseCounter(role);
  const currency = organization.currency;
  const taxEnabled = useSalesTax() !== null;
  const receipts = useReceiptOffer();
  const base = `/org/${context.orgId}`;
  const [params, setParams] = useSearchParams();
  const [saleOpen, setSaleOpen] = useState(false);

  // Consume `?new=sale`: open the dialog (editors only) once, then remove the parameter. The state is adjusted while
  // rendering (React's pattern for state that follows a prop) so the dialog is open on the very first paint.
  const wantsNew = params.get(NEW_PARAM) === NEW_SALE;
  const [consumed, setConsumed] = useState(false);
  if (wantsNew !== consumed) {
    setConsumed(wantsNew);
    if (wantsNew && canEdit) setSaleOpen(true);
  }
  useEffect(() => {
    if (!wantsNew) return;
    const next = new URLSearchParams(params);
    next.delete(NEW_PARAM);
    setParams(next, { replace: true });
  }, [wantsNew, params, setParams]);

  const selection = readRange(params);
  const reversed = rangeIsReversed(selection);
  // The shop's calendar day (the organization timezone), not the browser's.
  const today = shopToday(organization);
  const summary = useSalesSummary(rangeParams(selection, today), !reversed);

  function setRange(key: RangeKey) {
    const next = new URLSearchParams(params);
    if (key === DEFAULT_RANGE) next.delete(RANGE_PARAM);
    else next.set(RANGE_PARAM, key);
    // Dates belong to the custom range only.
    next.delete(FROM_PARAM);
    next.delete(TO_PARAM);
    setParams(next, { replace: true });
  }
  function setCustom(change: { from?: string; to?: string }) {
    const next = new URLSearchParams(params);
    next.set(RANGE_PARAM, "custom");
    const from = change.from ?? selection.from;
    const to = change.to ?? selection.to;
    if (from) next.set(FROM_PARAM, from);
    else next.delete(FROM_PARAM);
    if (to) next.set(TO_PARAM, to);
    else next.delete(TO_PARAM);
    setParams(next, { replace: true });
  }

  const failed = summary.isError ? safeMessage(summary.error) : undefined;
  const newSale = canEdit ? (
    <Button onClick={() => setSaleOpen(true)}>
      <Plus aria-hidden="true" />
      New sale
    </Button>
  ) : undefined;

  // A cashier has no Reports menu entry: today's totals at the till are one link away (the only report it may open).
  const dayTotals =
    role === "cashier" ? (
      <Link
        to={`${base}/sales/reports/day-close`}
        className={buttonVariants({ variant: "secondary" })}
      >
        Today&apos;s totals
      </Link>
    ) : undefined;

  return (
    <ListPage
      title="Sales"
      description="Every sale in one place, with what was paid and what is still owed."
      actions={
        dayTotals || newSale ? (
          <>
            {dayTotals}
            {newSale}
          </>
        ) : undefined
      }
    >
      <SalesRangeBar
        selection={selection}
        onPreset={setRange}
        onCustom={setCustom}
      />
      <SalesKpis
        summary={reversed ? undefined : summary.data}
        currency={currency}
        range={selection.key}
        pending={!reversed && summary.isPending}
        failed={failed}
        onRetry={() => void summary.refetch()}
        taxEnabled={taxEnabled}
      />
      <SalesInsights
        summary={reversed ? undefined : summary.data}
        currency={currency}
        base={base}
        range={selection.key}
        pending={!reversed && summary.isPending}
        failed={failed}
        onRetry={() => void summary.refetch()}
        taxEnabled={taxEnabled}
      />
      <SalesRegister
        onNewSale={canEdit ? () => setSaleOpen(true) : undefined}
      />
      {saleOpen && (
        <SaleDialog
          close={() => setSaleOpen(false)}
          quiet
          onRecorded={(result, name) => receipts.announceSale(result, name)}
        />
      )}
      {receipts.view}
    </ListPage>
  );
}
