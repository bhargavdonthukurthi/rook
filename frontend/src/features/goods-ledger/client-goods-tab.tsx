import { useMemo } from "react";
import {
  DataTable,
  RelatedList,
  type RelatedListState,
} from "../../design-system";
import { useGoodsList } from "../../api/goods";
import { canManage } from "../../auth/permissions";
import { useWorkspace } from "../../app/workspace-context";
import { localCalendarDate } from "../../domain/dates";
import { goodsColumns } from "./goods-columns";
import { useGoodsDialogs } from "./use-goods-dialogs";

/** A client's holdings are listed in one request; a shop rarely holds more than this for one customer. */
const CLIENT_GOODS_LIMIT = 200;
/** Embedded tables page after this many rows (design-standard 3). */
const PAGE_SIZE = 10;

/**
 * "Goods" tab on the client record: this customer's holdings with Receive and Release actions. The caller renders
 * it only when the goods_ledger module is enabled.
 */
export function ClientGoodsTab({ clientId }: { clientId: number }) {
  const { context, role } = useWorkspace();
  const base = `/org/${context.orgId}`;
  const canEdit = role !== "viewer";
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
  const today = useMemo(() => localCalendarDate(new Date()), []);
  const columns = useMemo(
    () =>
      goodsColumns({
        base,
        today,
        showCustomer: false,
        canEdit,
        canManage: manager,
        actions,
      }),
    [base, today, canEdit, manager, actions],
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
        onNew={canEdit ? actions.receive : undefined}
        newLabel="Receive goods"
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
