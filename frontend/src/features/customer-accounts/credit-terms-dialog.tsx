import { useState } from "react";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import {
  FormDialog,
  FormErrorSummary,
  RHFField,
  RHFMoneyInput,
} from "../../design-system";
import { accountsApi, type CreditTermsPayload } from "../../api/accounts";
import { useResourceAction } from "../../api/resource-hooks";
import { useAuth } from "../../auth/provider";
import { useWorkspace } from "../../app/workspace-context";
import {
  creditTermsDefaults,
  creditTermsFormSchema,
  creditTermsPatch,
  daysText,
  type CreditTermsForm,
  type StoredTerms,
} from "./credit-model";
import "./sale.css";

const labels: Record<string, string> = {
  credit_days: "Credit days",
  credit_limit_minor: "Credit limit",
};

/** What changing a customer's terms makes stale: their statement and the customer list (both under "accounts"), and the record. */
const termsResources = ["accounts", "clients"] as const;

/**
 * Edit one customer's credit days (the default due date of their sales) and credit limit. Opened by owners and admins (the
 * server refuses anyone else); saving sends only what this person changed. An empty limit is "No limit"; 0 is a limit of no credit at all.
 */
export function CreditTermsDialog({
  clientId,
  clientName,
  terms,
  close,
}: {
  clientId: number;
  clientName: string;
  terms: StoredTerms;
  close: () => void;
}) {
  const { store } = useAuth();
  const { context, organization } = useWorkspace();
  // The baseline is fixed when the dialog opens: a background refetch (another person saved other terms meanwhile) must not move
  // it, or the keys this person did not touch would be sent back with their old values and undo that change.
  const [defaults] = useState(() => creditTermsDefaults(terms));
  const form = useForm<CreditTermsForm>({
    resolver: zodResolver(creditTermsFormSchema),
    defaultValues: defaults,
  });
  const action = useResourceAction(undefined, { waitForRefresh: false });
  const orgDays = organization.default_due_days;
  const orgDaysText =
    typeof orgDays === "number" && Number.isInteger(orgDays) && orgDays >= 0
      ? ` (${daysText(orgDays)})`
      : "";
  return (
    <FormDialog
      open
      title={`Credit terms for ${clientName}`}
      description="How long this customer has to pay, and the most they may owe at one time."
      submitLabel="Save credit terms"
      dirty={form.formState.isDirty}
      pending={action.pending}
      error={action.error}
      onOpenChange={(open) => {
        if (!open && !action.pending) close();
      }}
      onSubmit={form.handleSubmit(async (values) => {
        const patch: CreditTermsPayload = creditTermsPatch(defaults, values);
        if (Object.keys(patch).length === 0) {
          close();
          return;
        }
        const ok = await action.run(
          () => accountsApi.setCreditTerms(store.api, context, clientId, patch),
          termsResources,
          "Credit terms saved.",
        );
        if (!ok) return;
        form.reset(values);
        close();
      })}
    >
      <div className="entry-form entry-form-compact">
        {form.formState.submitCount > 0 && (
          <FormErrorSummary
            errors={form.formState.errors}
            getLabel={(path) => labels[path] ?? path}
          />
        )}
        <RHFField
          control={form.control}
          name="credit_days"
          label={labels.credit_days!}
          hint={`The due date of a sale is this many days after the sale. Leave empty to use the organization's default${orgDaysText}.`}
          inputProps={{ inputMode: "numeric", placeholder: "Default" }}
        />
        <RHFMoneyInput
          control={form.control}
          name="credit_limit_minor"
          label={labels.credit_limit_minor!}
          currency={organization.currency}
          placeholder="No limit"
          hint="Leave empty for no limit. 0 means no credit: every sale must be paid in full. Whether a limit warns or blocks is set in Settings."
        />
      </div>
    </FormDialog>
  );
}
