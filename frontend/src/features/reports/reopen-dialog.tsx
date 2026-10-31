import { z } from "zod";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { FormDialog, RHFTextarea } from "../../design-system";
import { reopenSchemaMessage } from "./model";
import { reportResources, reportsApi } from "../../api/reports";
import { useWriteKey } from "../../api/idempotency";
import { useResourceAction } from "../../api/resource-hooks";
import { useAuth } from "../../auth/provider";
import { useWorkspace } from "../../app/workspace-context";

const reopenSchema = z.object({
  reason: z
    .string()
    .trim()
    .min(1, reopenSchemaMessage)
    .max(500, "Keep the reason under 500 characters."),
});
type ReopenForm = z.infer<typeof reopenSchema>;

/**
 * Reopen a closed day (owner or admin). The reason is required and kept on the day's record. Reopening lifts the lock, so sales,
 * payments and returns dated that day can be recorded or voided again; the day is closed again with a new count when done.
 */
export function ReopenDialog({
  date,
  dateText,
  close,
}: {
  /** `YYYY-MM-DD` of the day. */
  date: string;
  /** The day as it is shown ("15 Mar 2026"). */
  dateText: string;
  close: () => void;
}) {
  const { store } = useAuth();
  const { context } = useWorkspace();
  const write = useWriteKey();
  const form = useForm<ReopenForm>({
    resolver: zodResolver(reopenSchema),
    defaultValues: { reason: "" },
  });
  const action = useResourceAction(undefined, { waitForRefresh: false });
  return (
    <FormDialog
      open
      title={`Reopen ${dateText}`}
      description="Reopening lets you record or void sales, payments and returns dated this day again. Close the day again when you are done."
      submitLabel="Reopen day"
      dirty={form.formState.isDirty}
      pending={action.pending}
      error={action.error}
      onOpenChange={(open) => {
        if (!open && !action.pending) close();
      }}
      onSubmit={form.handleSubmit(async (values) => {
        await write.once(async () => {
          const ok = await action.run(
            () =>
              reportsApi.reopenDay(store.api, context, date, values.reason.trim(), {
                idempotencyKey: write.key(),
              }),
            reportResources,
            "Day reopened.",
          );
          if (!ok) return;
          write.renew();
          form.reset(values);
          close();
        });
      })}
    >
      <RHFTextarea control={form.control} name="reason" label="Reason" required />
    </FormDialog>
  );
}
