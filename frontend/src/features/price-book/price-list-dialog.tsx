import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import {
  FormDialog,
  RHFField,
  RHFTextarea,
} from "../../design-system";
import { ApiError, safeMessage } from "../../api/errors";
import {
  useCreatePriceList,
  useUpdatePriceList,
  type PriceList,
} from "../../api/price-lists";

const priceListFormSchema = z.object({
  name: z
    .string()
    .trim()
    .min(1, "Enter a name, for example Wholesale")
    .max(100, "Use 100 characters or fewer"),
  description: z.string().trim().max(500, "Use 500 characters or fewer"),
});
type PriceListForm = z.infer<typeof priceListFormSchema>;

/** Create (no `current`) or rename a price list. The server keeps names unique among active lists. */
export function PriceListDialog({
  current,
  close,
  onSaved,
}: {
  current?: PriceList;
  close: () => void;
  onSaved?: (list: PriceList) => void;
}) {
  const create = useCreatePriceList();
  const update = useUpdatePriceList();
  const pending = create.pending || update.pending;
  const form = useForm<PriceListForm>({
    resolver: zodResolver(priceListFormSchema),
    defaultValues: {
      name: current?.name ?? "",
      description: current?.description ?? "",
    },
  });
  return (
    <FormDialog
      open
      title={current ? "Rename price list" : "New price list"}
      description="A price list is a set of prices for a kind of customer, such as Wholesale. Items without a price in the list use their base price."
      submitLabel={current ? "Save price list" : "Create price list"}
      dirty={form.formState.isDirty}
      pending={pending}
      onOpenChange={(open) => {
        if (!open && !pending) close();
      }}
      onSubmit={form.handleSubmit(async (values) => {
        const body = { name: values.name, description: values.description };
        const saved = current
          ? await update.run(current.id, body)
          : await create.run(body);
        if (saved) {
          form.reset(values);
          onSaved?.(saved);
          close();
          return;
        }
        const error = (current ? update : create).lastError.current;
        if (error instanceof ApiError && error.status === 409)
          form.setError("name", { type: "server", message: safeMessage(error) });
      })}
    >
      <div className="field-stack">
        <RHFField
          control={form.control}
          name="name"
          label="Name"
          required
          hint="For example Retail, Wholesale or Staff."
        />
        <RHFTextarea
          control={form.control}
          name="description"
          label="Description"
          hint="Optional. Who this list is for."
        />
      </div>
    </FormDialog>
  );
}
