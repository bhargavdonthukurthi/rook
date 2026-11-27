import { useCallback, useMemo, useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { useQueryClient } from "@tanstack/react-query";
import { useOptionalToast } from "../../design-system";
import { UnsavedChangesGuard } from "../../layouts/unsaved-changes";
import { useWorkspace } from "../../app/workspace-context";
import { moduleVisible } from "../../app/module-registry";
import { canReadBackOffice } from "../../auth/permissions";
import { queryKey } from "../../auth/session";
import { useClient } from "../../api/clients";
import type { AccountsList, AccountStatement } from "../../api/accounts";
import { customerName } from "./model";
import { useReceiptOffer } from "./receipt-flow";
import { SalePosEditor, type SaleSavedEvent } from "./sale-pos-editor";
import "./sale-pos.css";

function parsePositiveInt(raw: string | null): number | null {
  if (!raw || !/^\d{1,15}$/.test(raw)) return null;
  const parsed = Number(raw);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : null;
}

/**
 * Lazy route adapter for `/org/:orgId/sales/new`: parses `clientId` and `mode=walkin`, resolves permitted customer
 * labels from cache/query (or a safe generic fallback for cashiers), guards unsaved changes, and presents receipts.
 */
export default function SalePosPage() {
  const { context, modules, role } = useWorkspace();
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const queryClient = useQueryClient();
  const toast = useOptionalToast();
  const receipts = useReceiptOffer();
  const [dirty, setDirty] = useState(false);
  const [focusTick, setFocusTick] = useState(0);

  const initialClientId = useMemo(
    () => parsePositiveInt(params.get("clientId")),
    [params],
  );
  const initialWalkIn = params.get("mode") === "walkin";
  const clientQuery = useClient(
    initialClientId,
    initialClientId !== null && !initialWalkIn && canReadBackOffice(role),
  );

  // Read any already-loaded customer name from this tenant's query cache (works for cashiers coming from statement/accounts).
  const cachedClientLabel = useMemo(() => {
    if (initialClientId === null || initialWalkIn) return undefined;
    if (clientQuery.data) return customerName(clientQuery.data);
    const statement = queryClient.getQueryData<AccountStatement>(
      queryKey(context, "accounts", "statement", initialClientId, "", ""),
    );
    if (statement?.client?.name) return statement.client.name;
    const listQueries = queryClient.getQueriesData<AccountsList>({
      queryKey: queryKey(context, "accounts", "list"),
    });
    for (const [, data] of listQueries) {
      const match = data?.data.find((r) => r.client_id === initialClientId);
      if (match?.name) return match.name;
    }
    return undefined;
  }, [initialClientId, initialWalkIn, clientQuery.data, queryClient, context]);

  const clearClientParam = useCallback(() => {
    setParams(
      (prev) => {
        if (!prev.has("clientId")) return prev;
        const next = new URLSearchParams(prev);
        next.delete("clientId");
        return next;
      },
      { replace: true },
    );
  }, [setParams]);

  const fallbackPath = moduleVisible("sales", modules, role)
    ? `/org/${context.orgId}/sales`
    : `/org/${context.orgId}/customer_accounts`;

  const handleBack = useCallback(() => {
    void navigate(fallbackPath);
  }, [navigate, fallbackPath]);

  const handleSaved = useCallback(
    ({ result, customer, action }: SaleSavedEvent) => {
      if (action === "new") {
        toast?.notify({
          tone: "success",
          title: result.payment ? "Cash sale recorded." : "Sale recorded.",
          description: [result.sale.reference_no, customer.name]
            .filter(Boolean)
            .join(" · "),
          duration: 4_000,
        });
        return;
      }
      void receipts.previewSale(result, customer, {
        onClose: () => setFocusTick((n) => n + 1),
      });
    },
    [toast, receipts],
  );

  return (
    <div className="pos-page">
      <UnsavedChangesGuard unsaved={dirty} ignoreSearchChanges />
      <SalePosEditor
        initialClientId={initialWalkIn ? null : initialClientId}
        initialClientLabel={cachedClientLabel}
        initialWalkIn={initialWalkIn}
        receiptOpen={receipts.isOpen}
        focusTick={focusTick}
        onBack={handleBack}
        onClearClientParam={clearClientParam}
        onDirtyChange={setDirty}
        onSaved={handleSaved}
      />
      {receipts.view}
    </div>
  );
}
