import { useMemo } from "react";
import {
  DataTable,
  RelatedList,
  type RelatedListState,
} from "../../design-system";
import { useGoodsList } from "../../api/goods";
import {
  canEditRecords,
  canManage,
  canUseCounter,
} from "../../auth/permissions";
import { useWorkspace } from "../../app/workspace-context";
import { today as shopToday } from "../../domain/dates";
import { goodsColumns } from "./goods-columns";
import { useGoodsDialogs } from "./use-goods-dialogs";

/** A client's holdings are listed in one request; a shop rarely holds more than this for one customer. */
const CLIENT_GOODS_LIMIT = 200;
/** Embedded tables page after this many rows (design-standard 3). */
const PAGE_SIZE = 10;

/**
 * "Goods" tab on the client record: this customer's holdings with Take in and Release actions. The caller renders
 * it only when the goods_ledger module is enabled.
 */
export function ClientGoodsTab({ clientId }: { clientId: number }) {
  const { context, organization, role, modules } = useWorkspace();
  const base = `/org/${context.orgId}`;
  const statements = modules.includes("customer_accounts");
  const canEdit = canEditRecords(role);
  const counter = canUseCounter(role);
  const manager = canManage(role);
  const query = useGoodsList({
    clientId,
    status: "all",
    limit: CLIENT_GOODS_LIMIT,
  });
  const { actions, dialogs } = useGoodsDialogs({
    clientId,
    canDeleteReleases: manager,
  });
  // Read on every render so "days held" is right after midnight too; the string is stable within a day.
  // The shop's calendar day (the organization timezone), not the browser's.
  const today = shopToday(organization);
  const columns = useMemo(
    () =>
      goodsColumns({
        customerHref: (id) =>
          statements
            ? `${base}/customer_accounts/${id}`
            : `${base}/clients/${id}`,
        today,
        showCustomer: false,
        canEdit,
        canCounter: counter,
        canManage: manager,
        actions,
      }),
    [base, statements, today, canEdit, counter, manager, actions],
  );
  const rows = query.data?.data ?? [];
  const state: RelatedListState = query.isPending
    ? "loading"
    : query.isError
      ? "error"
      : rows.length === 0
        ? "empty"
        : "ready";
  return (
    <>
      <RelatedList
        title="Goods held"
        count={query.data?.total}
        state={state}
        emptyText="No goods held for this customer."
        errorText="Could not load the goods held for this customer."
        onRetry={() => void query.refetch()}
        onNew={counter ? actions.receive : undefined}
        newLabel="Take in goods"
        flush
      >
        <DataTable
          mode="client"
          variant="embedded"
          label="Goods held for this customer"
          itemLabel={["holding", "holdings"]}
          data={rows}
          columns={columns}
          getRowId={(row) => String(row.id)}
          pageSize={PAGE_SIZE}
        />
      </RelatedList>
      {dialogs}
    </>
  );
}
