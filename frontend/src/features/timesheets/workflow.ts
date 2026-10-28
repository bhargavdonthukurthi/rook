import type { WeekOperation } from "./model";
import { safeMessage } from "../../api/errors";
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
