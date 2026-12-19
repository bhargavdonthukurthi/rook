import { useEffect } from "react";
import { Link, Navigate, useSearchParams } from "react-router-dom";
import { Plus, Receipt } from "lucide-react";
import { buttonVariants, ListHeader } from "../../design-system";
import { ListPage } from "../../layouts";
import { ModuleReportLink, ModuleReportPage } from "../../layouts/module-report";
import { safeMessage } from "../../api/errors";
import { useSalesSummary } from "../../api/sales";
import { useWorkspace } from "../../app/workspace-context";
import { canUseCounter } from "../../auth/permissions";
import { today as shopToday } from "../../domain/dates";
import { saleNewPath, useSalesTax } from "../customer-accounts/public";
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

/** `?new=sale` redirects to the POS sale route (editors only), or cleans the URL for read-only roles. */
const NEW_PARAM = "new";
const NEW_SALE = "sale";

export default function SalesPage() {
  const { context, role } = useWorkspace();
  // The till records sales, a cashier included.
  const canEdit = canUseCounter(role);
  const base = `/org/${context.orgId}`;
  const [params, setParams] = useSearchParams();

  const wantsNew = params.get(NEW_PARAM) === NEW_SALE;
  useEffect(() => {
    if (!wantsNew || canEdit) return;
    const next = new URLSearchParams(params);
    next.delete(NEW_PARAM);
    setParams(next, { replace: true });
  }, [wantsNew, canEdit, params, setParams]);

  if (wantsNew && canEdit) {
    return <Navigate replace to={saleNewPath(context.orgId!)} />;
  }
  if (params.get("section") === "report") return <SalesReport />;

  const newSaleHref = saleNewPath(context.orgId!);
  const newSale = canEdit ? (
    <Link to={newSaleHref} className={buttonVariants()}>
      <Plus aria-hidden="true" />
      New sale
    </Link>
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
      operational
      title="Sales"
      description="Every sale in one place, with what was paid and what is still owed."
      actions={<ModuleReportLink />}
      filters={
        <ListHeader
          icon={<Receipt />}
          objectLabel="Sales"
          title="Sales register"
          primaryAction={newSale}
          actions={dayTotals}
        />
      }
    >
      <SalesRegister newSaleHref={canEdit ? newSaleHref : undefined} />
    </ListPage>
  );
}

function SalesReport() {
  const { context, organization } = useWorkspace();
  const [params, setParams] = useSearchParams();
  const selection = readRange(params);
  const reversed = rangeIsReversed(selection);
  const summary = useSalesSummary(rangeParams(selection, shopToday(organization)), !reversed);
  const taxEnabled = useSalesTax() !== null;
  const failed = summary.isError ? safeMessage(summary.error) : undefined;
  function setRange(key: RangeKey) {
    const next = new URLSearchParams(params);
    if (key === DEFAULT_RANGE) next.delete(RANGE_PARAM);
    else next.set(RANGE_PARAM, key);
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
  const reportProps = {
    summary: summary.data,
    currency: organization.currency,
    range: selection.key,
    pending: summary.isPending,
    failed,
    onRetry: () => void summary.refetch(),
    taxEnabled,
  };
  return (
    <ModuleReportPage title="Sales report">
      <SalesRangeBar
        selection={selection}
        onPreset={setRange}
        onCustom={setCustom}
      />
      {!reversed && (
        <>
          <SalesKpis {...reportProps} />
          <SalesInsights {...reportProps} base={`/org/${context.orgId}`} />
        </>
      )}
    </ModuleReportPage>
  );
}
