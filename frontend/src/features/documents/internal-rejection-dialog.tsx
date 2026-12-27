import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import { useQueryClient } from "@tanstack/react-query";
import { FormDialog, RHFTextarea } from "../../design-system";
import { useAuth } from "../../auth/provider";
import { useWorkspace } from "../../app/workspace-context";
import { queryKey } from "../../auth/session";
import { useResourceAction } from "../../api/resource-hooks";
import { documentsApi } from "../../api/documents";
import { useInvalidateDocuments } from "./hooks";

const rejectionSchema = z.object({ note: z.string().trim().min(1, "Explain what needs to change.").max(2000) });

export function InternalRejectionDialog({ quoteId, close }: { quoteId: number; close: () => void }) {
  const { store } = useAuth();
  const { context } = useWorkspace();
  const invalidate = useInvalidateDocuments();
  const cache = useQueryClient();
  const action = useResourceAction();
  const form = useForm({ resolver: zodResolver(rejectionSchema), defaultValues: { note: "" } });

  return (
    <FormDialog
      open
      title="Return quotation for changes"
      description="The quotation returns to draft so it can be edited and submitted again. The customer is not notified."
      submitLabel="Return to draft"
      dirty={form.formState.isDirty}
      pending={action.pending}
      error={action.error}
      onOpenChange={(open) => { if (!open && !action.pending) close(); }}
      onSubmit={form.handleSubmit(async ({ note }) => {
        const saved = await action.run(async () => {
          await documentsApi.internalReject(store.api, context, quoteId, note);
          void invalidate(context).catch(() => undefined);
          void cache.invalidateQueries({ queryKey: queryKey(context, "quote-revisions", quoteId) }).catch(() => undefined);
        }, [], "Quotation returned to draft.");
        if (saved) close();
      })}
    >
      <RHFTextarea control={form.control} name="note" label="What needs to change?" />
    </FormDialog>
  );
}
