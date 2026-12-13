import type { TimesheetPayload } from "../../api/generated";
import type { Timesheet, WeekOperation } from "./model";
import { ApiError, safeMessage, type StructuredPolicyDetail } from "../../api/errors";
export type WeekReceipt = {
  operation: WeekOperation;
  ok: boolean;
  id?: number;
  error?: string;
};
/** Individual endpoints are non-atomic. All outcomes are retained and never automatically retried. */
export async function executeWeek(
  operations: readonly WeekOperation[],
  perform: (operation: WeekOperation) => Promise<{ id: number } | void>,
): Promise<WeekReceipt[]> {
  return Promise.all(
    operations.map(async (operation) => {
      try {
        const saved = await perform(operation);
        return { operation, ok: true, id: saved?.id ?? operation.id };
      } catch (e) {
        return { operation, ok: false, error: safeMessage(e) };
      }
    }),
  );
}
/**
 * Saves a whole week through the atomic week endpoint. A response that rejects the request means
 * nothing was written (`rejected`); any other failure leaves the outcome unknown and needs a reload.
 */
export async function executeWeekAtomic(
  operations: readonly WeekOperation[],
  save: (
    entries: (TimesheetPayload & { row_index?: number })[],
    deleteIds: number[],
  ) => Promise<{ entries: readonly Pick<Timesheet, "id" | "work_date" | "project_id">[] }>,
): Promise<{
  receipts: WeekReceipt[];
  rejected: boolean;
  structuredDetail?: StructuredPolicyDetail;
}> {
  const entries: (TimesheetPayload & { row_index?: number })[] = [];
  const deleteIds: number[] = [];
  for (const op of operations) {
    if (op.kind === "delete") deleteIds.push(op.id);
    else entries.push(op.id === undefined ? op.body : { ...op.body, id: op.id });
  }
  try {
    const saved = await save(entries, deleteIds);
    return {
      rejected: false,
      receipts: operations.map((operation) => {
        if (operation.kind === "delete") return { operation, ok: true, id: operation.id };
        const match = saved.entries.find(
          (e) =>
            e.work_date === operation.body.work_date &&
            (e.project_id ?? null) === (operation.body.project_id ?? null),
        );
        return { operation, ok: true, id: operation.id ?? match?.id };
      }),
    };
  } catch (e) {
    const error = safeMessage(e);
    return {
      rejected: e instanceof ApiError,
      structuredDetail: e instanceof ApiError ? e.structuredDetail : undefined,
      receipts: operations.map((operation) => ({ operation, ok: false, error })),
    };
  }
}
