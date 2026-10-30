import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { FormDialog, RHFTextarea } from "../../design-system";
import {
  accountResources,
  accountsApi,
  type AccountEntry,
} from "../../api/accounts";
import { useResourceAction } from "../../api/resource-hooks";
import { useAuth } from "../../auth/provider";
import { useWorkspace } from "../../app/workspace-context";
import { mapAccountErrors, voidFormSchema, type VoidForm } from "./schemas";

/**
 * Void an entry (managers). The reason is required and kept on the entry; the entry stays visible but no longer
 * counts. The server's refusal (for example a conflict) is shown under the field and the dialog stays open.
 */
export function VoidDialog({
  entry,
  close,
}: {
  entry: AccountEntry;
  close: () => void;
}) {
  const { store } = useAuth();
  const { context } = useWorkspace();
  const form = useForm<VoidForm>({
    resolver: zodResolver(voidFormSchema),
    defaultValues: { reason: "" },
  });
  const action = useResourceAction((error) =>
    mapAccountErrors(error, form.setError),
  );
  const what = entry.reference_no
    ? `${entry.reference_no}`
    : entry.entry_type.toLowerCase();
  return (
    <FormDialog
      open
      destructive
      title={`Void ${what}`}
      description={
        entry.related_entry_id
          ? "This entry and the payment linked to it will stop counting. Stock is put back for sold items. This cannot be undone."
          : "This entry will stop counting towards the balance. Stock is put back for sold items. This cannot be undone."
      }
      submitLabel="Void entry"
      dirty={form.formState.isDirty}
      pending={action.pending}
      error={action.error}
      onOpenChange={(open) => {
        if (!open && !action.pending) close();
      }}
      onSubmit={form.handleSubmit(async (v) => {
        const ok = await action.run(
          () => accountsApi.voidEntry(store.api, context, entry.id, v.reason.trim()),
          accountResources,
          "Entry voided.",
        );
        if (ok) {
          form.reset(v);
          close();
        }
      })}
    >
      <RHFTextarea
        control={form.control}
        name="reason"
        label="Reason"
        required
      />
    </FormDialog>
  );
}
