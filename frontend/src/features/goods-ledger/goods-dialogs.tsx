import { useRef, useState } from "react";
import { useForm, type Path } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { useQueryClient } from "@tanstack/react-query";
import type { ColumnDef } from "@tanstack/react-table";
import { Trash2 } from "lucide-react";
import { mapFormError } from "../../auth/form-errors";
import {
  Button,
  ConfirmDialog,
  DataTable,
  DateText,
  Dialog,
  FormDialog,
  FormErrorSummary,
  IconButton,
  RHFCombobox,
  RHFField,
  RHFTextarea,
} from "../../design-system";
import {
  GOODS_RESOURCE,
  goodsApi,
  type GoodsHolding,
  type GoodsRelease,
} from "../../api/goods";
import { safeMessage } from "../../api/errors";
import { useResourceAction } from "../../api/resource-hooks";
import { useClientSearch } from "../../api/record-search";
import { useAuth } from "../../auth/provider";
import { queryKey } from "../../auth/session";
import { useWorkspace } from "../../app/workspace-context";
import { useWriteKey } from "../../api/idempotency";
import { canBackdate } from "../../auth/permissions";
import { today } from "../../domain/dates";
import { normalizeUnit, unitOptions } from "../../domain/units";
import { clientDisplayName } from "../clients/public";
import { RHFQuantityField } from "./quantity-field";
import {
  OVER_RELEASE_MESSAGE,
  isConflict,
  overReleaseMessageFor,
  quantityWithUnit,
} from "./model";
import {
  editFormSchema,
  editPayload,
  receiveFormSchema,
  receivePayload,
  releaseFormSchema,
  releasePayload,
  type EditForm,
  type ReceiveForm,
  type ReleaseForm,
} from "./schemas";

const FIELD_GRID = "grid grid-cols-1 gap-4 sm:grid-cols-2";
const PINNED_DATE_HINT = "Entries are dated today for your role.";

const receiveLabels: Record<keyof ReceiveForm, string> = {
  client_id: "Customer",
  description: "Description",
  quantity_milli: "Quantity",
  unit: "Unit",
  entry_date: "Date received",
  ticket_ref: "Ticket reference",
  note: "Note",
};
const receiveFields = Object.keys(receiveLabels) as Path<ReceiveForm>[];

/** Take in goods from a customer (the API calls this a receipt). `clientId` fixes the customer (the client record's Goods tab). */
export function ReceiveGoodsDialog({
  clientId,
  close,
}: {
  clientId?: number;
  close: () => void;
}) {
  const { store } = useAuth();
  const { context, organization, role } = useWorkspace();
  // One Idempotency-Key per dialog open: a retry after an error or a timeout replays instead of taking the goods in twice.
  const write = useWriteKey();
  const form = useForm<ReceiveForm>({
    resolver: zodResolver(receiveFormSchema),
    defaultValues: {
      client_id: clientId === undefined ? "" : String(clientId),
      description: "",
      quantity_milli: null,
      unit: "",
      entry_date: today(organization),
      ticket_ref: "",
      note: "",
    },
  });
  const clients = useClientSearch(true, Number(form.watch("client_id")) || undefined);
  const action = useResourceAction((e) =>
    mapFormError(e, form.setError, receiveFields),
  );
  const unit = form.watch("unit");
  // A cashier can only record today's date (the server refuses anything else).
  const datePinned = !canBackdate(role);
  // A shop holds goods for real customers; the walk-in placeholder client cannot collect them later.
  const options = (clients.data ?? [])
    .filter((client) => client.meta_json.walk_in !== true)
    .map((client) => ({
      value: String(client.id),
      label: clientDisplayName(client),
      description:
        [client.phone, client.email].filter(Boolean).join(" · ") || undefined,
    }));
  return (
    <FormDialog
      open
      size="md"
      title="Take in goods"
      description="Record goods a customer leaves with you. They stay on the list until released."
      submitLabel="Take in goods"
      dirty={form.formState.isDirty}
      pending={action.pending}
      error={action.error}
      onOpenChange={(open) => {
        if (!open && !action.pending) close();
      }}
      onSubmit={form.handleSubmit((values) =>
        // A second click or Enter while one save is in flight sends nothing.
        write.once(async () => {
          if (
            await action.run(
              () =>
                goodsApi.receive(store.api, context, receivePayload(values), {
                  idempotencyKey: write.key(),
                }),
              [GOODS_RESOURCE],
              "Goods taken in.",
            )
          ) {
            write.renew();
            form.reset(values);
            close();
          }
        }),
      )}
    >
      {form.formState.submitCount > 0 && (
        <FormErrorSummary
          errors={form.formState.errors}
          getLabel={(path) => receiveLabels[path as keyof ReceiveForm] ?? path}
        />
      )}
      <RHFCombobox
        control={form.control}
        name="client_id"
        label={receiveLabels.client_id}
        required
        disabled={clientId !== undefined}
        options={options}
        placeholder="Search customers"
        onQueryChange={clients.setQuery}
        filterOptions={false}
        loading={clients.isFetching}
        emptyText={clients.isError ? "Could not load customers. Try again." : "No matching customers."}
      />
      <RHFField
        control={form.control}
        name="description"
        label={receiveLabels.description}
        required
        hint="What you are holding, for example “2 suitcases” or “Cloth bundle”."
      />
      <div className={FIELD_GRID}>
        <RHFQuantityField
          control={form.control}
          name="quantity_milli"
          label={receiveLabels.quantity_milli}
          unit={unit || undefined}
          required
        />
        <RHFCombobox
          control={form.control}
          name="unit"
          label={receiveLabels.unit}
          options={unitOptions([], unit)}
          clearable
          emptyText="No matching unit. Type a name to create one."
          onCreate={(query) =>
            form.setValue("unit", normalizeUnit(query), {
              shouldDirty: true,
              shouldValidate: true,
            })
          }
          hint="Optional. How you count it, for example kg or pcs. Type to add your own."
        />
        <RHFField
          control={form.control}
          name="entry_date"
          label={receiveLabels.entry_date}
          required
          hint={datePinned ? PINNED_DATE_HINT : undefined}
          inputProps={{ type: "date", disabled: datePinned }}
        />
        <RHFField
          control={form.control}
          name="ticket_ref"
          label={receiveLabels.ticket_ref}
          hint="Optional token or slip number given to the customer."
        />
      </div>
      <RHFTextarea
        control={form.control}
        name="note"
        label={receiveLabels.note}
      />
    </FormDialog>
  );
}

const releaseLabels: Record<keyof ReleaseForm, string> = {
  quantity_milli: "Quantity to release",
  entry_date: "Date released",
  note: "Note",
};
const releaseFields = Object.keys(releaseLabels) as Path<ReleaseForm>[];

/** Release part or all of what is still held. The server re-checks the quantity (409 when more than is held). */
export function ReleaseGoodsDialog({
  holding,
  close,
}: {
  holding: GoodsHolding;
  close: () => void;
}) {
  const { store } = useAuth();
  const { context, organization, role } = useWorkspace();
  const cache = useQueryClient();
  const write = useWriteKey();
  const datePinned = !canBackdate(role);
  const [conflict, setConflict] = useState("");
  // The row the dialog was opened with can go stale; after a refused release the current one is read again.
  const [fresh, setFresh] = useState<GoodsHolding | null>(null);
  const current = fresh ?? holding;
  const form = useForm<ReleaseForm>({
    resolver: zodResolver(releaseFormSchema(current)),
    defaultValues: {
      quantity_milli: null,
      entry_date: today(organization),
      note: "",
    },
  });
  const action = useResourceAction((e) => {
    mapFormError(e, form.setError, releaseFields);
    if (isConflict(e)) {
      setConflict(OVER_RELEASE_MESSAGE);
      void cache.invalidateQueries({
        queryKey: queryKey(context, GOODS_RESOURCE),
      });
      void goodsApi
        .list(store.api, context, {
          clientId: holding.client_id,
          status: "all",
          limit: 200,
        })
        .then((page) => {
          const latest = page.data.find((row) => row.id === holding.id);
          if (!latest) return;
          setFresh(latest);
          setConflict(overReleaseMessageFor(current.held_milli, latest));
        })
        .catch(() => undefined);
    }
  });
  const stillHeld = quantityWithUnit(current.held_milli, current.unit);
  return (
    <FormDialog
      open
      size="md"
      title="Release goods"
      description={`${holding.client_name}: ${holding.description}. Still held: ${stillHeld}.`}
      submitLabel="Release goods"
      dirty={form.formState.isDirty}
      pending={action.pending}
      error={conflict || action.error}
      onOpenChange={(open) => {
        if (!open && !action.pending) close();
      }}
      onSubmit={form.handleSubmit((values) =>
        write.once(async () => {
          setConflict("");
          if (
            await action.run(
              () =>
                goodsApi.release(
                  store.api,
                  context,
                  holding.id,
                  releasePayload(values),
                  { idempotencyKey: write.key() },
                ),
              [GOODS_RESOURCE],
              "Goods released.",
            )
          ) {
            write.renew();
            form.reset(values);
            close();
          }
        }),
      )}
    >
      {form.formState.submitCount > 0 && (
        <FormErrorSummary
          errors={form.formState.errors}
          getLabel={(path) => releaseLabels[path as keyof ReleaseForm] ?? path}
        />
      )}
      <RHFQuantityField
        control={form.control}
        name="quantity_milli"
        label={releaseLabels.quantity_milli}
        unit={current.unit || undefined}
        required
        hint={`Up to ${stillHeld}.`}
        action={
          <Button
            type="button"
            variant="secondary"
            onClick={() =>
              form.setValue("quantity_milli", current.held_milli, {
                shouldDirty: true,
                shouldValidate: form.formState.submitCount > 0,
              })
            }
          >
            Release all
          </Button>
        }
      />
      <RHFField
        control={form.control}
        name="entry_date"
        label={releaseLabels.entry_date}
        required
        hint={datePinned ? PINNED_DATE_HINT : undefined}
        inputProps={{ type: "date", disabled: datePinned }}
      />
      <RHFTextarea
        control={form.control}
        name="note"
        label={releaseLabels.note}
      />
    </FormDialog>
  );
}

const editLabels: Record<keyof EditForm, string> = {
  description: "Description",
  unit: "Unit",
  ticket_ref: "Ticket reference",
  note: "Note",
};
const editFields = Object.keys(editLabels) as Path<EditForm>[];

/** Edit a holding. Description and unit are locked once goods have been released against it. */
export function EditGoodsDialog({
  holding,
  close,
}: {
  holding: GoodsHolding;
  close: () => void;
}) {
  const { store } = useAuth();
  const { context } = useWorkspace();
  const locked = holding.releases.length > 0;
  const form = useForm<EditForm>({
    resolver: zodResolver(editFormSchema),
    defaultValues: {
      description: holding.description,
      unit: holding.unit,
      ticket_ref: holding.ticket_ref,
      note: holding.note,
    },
  });
  const action = useResourceAction((e) =>
    mapFormError(e, form.setError, editFields),
  );
  return (
    <FormDialog
      open
      size="md"
      title="Edit holding"
      description={`${holding.client_name}: received ${quantityWithUnit(holding.quantity_milli, holding.unit)}.`}
      submitLabel="Save changes"
      dirty={form.formState.isDirty}
      pending={action.pending}
      error={action.error}
      onOpenChange={(open) => {
        if (!open && !action.pending) close();
      }}
      onSubmit={form.handleSubmit(async (values) => {
        if (
          await action.run(
            () =>
              goodsApi.update(
                store.api,
                context,
                holding.id,
                editPayload(values, holding),
              ),
            [GOODS_RESOURCE],
            "Holding updated.",
          )
        ) {
          form.reset(values);
          close();
        }
      })}
    >
      {form.formState.submitCount > 0 && (
        <FormErrorSummary
          errors={form.formState.errors}
          getLabel={(path) => editLabels[path as keyof EditForm] ?? path}
        />
      )}
      <RHFField
        control={form.control}
        name="description"
        label={editLabels.description}
        required
        hint={
          locked
            ? "Locked because goods have already been released from this holding."
            : undefined
        }
        inputProps={{ disabled: locked }}
      />
      <div className={FIELD_GRID}>
        <RHFCombobox
          control={form.control}
          name="unit"
          label={editLabels.unit}
          disabled={locked}
          options={unitOptions([], holding.unit)}
          clearable={!locked}
          emptyText="No matching unit. Type a name to create one."
          onCreate={(query) =>
            form.setValue("unit", normalizeUnit(query), {
              shouldDirty: true,
              shouldValidate: true,
            })
          }
          hint={
            locked
              ? "The unit cannot change once goods have been released."
              : "Type to add your own."
          }
        />
        <RHFField
          control={form.control}
          name="ticket_ref"
          label={editLabels.ticket_ref}
        />
      </div>
      <RHFTextarea control={form.control} name="note" label={editLabels.note} />
    </FormDialog>
  );
}

/** What the delete confirmation is about: a whole holding (IN) or one release (OUT). */
export type GoodsDeleteTarget =
  | { kind: "holding"; holding: GoodsHolding }
  | { kind: "release"; holding: GoodsHolding; release: GoodsRelease };

/** Manager-only delete. A holding that still has releases is refused by the server with a 409. */
export function GoodsDeleteDialog({
  target,
  close,
}: {
  target: GoodsDeleteTarget;
  close: () => void;
}) {
  const { store } = useAuth();
  const { context } = useWorkspace();
  const failure = useRef("");
  const action = useResourceAction((e) => {
    failure.current = safeMessage(e);
  });
  const { holding } = target;
  const release = target.kind === "release" ? target.release : undefined;
  return (
    <ConfirmDialog
      open
      title={release ? "Archive release" : "Archive holding"}
      description={
        release
          ? `Archive the release of ${quantityWithUnit(release.quantity_milli, holding.unit)} from “${holding.description}”? It remains included in the held balance.`
          : `Archive the holding “${holding.description}” for ${holding.client_name}? Its quantities remain in reports.`
      }
      confirmLabel={release ? "Archive release" : "Archive holding"}
      onConfirm={async () => {
        failure.current = "";
        const deleted = await action.run(
          () => goodsApi.archive(store.api, context, release?.id ?? holding.id),
          [GOODS_RESOURCE],
          release ? "Release archived." : "Holding archived.",
        );
        // ConfirmDialog keeps itself open and shows this message.
        if (!deleted)
          throw new Error(
            failure.current || "This entry could not be archived.",
          );
      }}
      onOpenChange={(open) => {
        if (!open) close();
      }}
    />
  );
}

/** The releases recorded against one holding, newest first; managers can delete one. */
export function ReleasesDialog({
  holding,
  canDelete,
  onDelete,
  close,
}: {
  holding: GoodsHolding;
  canDelete: boolean;
  onDelete: (release: GoodsRelease) => void;
  close: () => void;
}) {
  const columns: ColumnDef<GoodsRelease>[] = [
    {
      id: "entry_date",
      header: "Date",
      enableSorting: false,
      cell: ({ row }) => <DateText value={row.original.entry_date} />,
    },
    {
      id: "quantity",
      header: "Released",
      enableSorting: false,
      meta: { align: "right" },
      cell: ({ row }) =>
        quantityWithUnit(row.original.quantity_milli, holding.unit),
    },
    {
      id: "note",
      header: "Note",
      enableSorting: false,
      cell: ({ row }) => row.original.note || "—",
    },
  ];
  if (canDelete)
    columns.push({
      id: "actions",
      header: () => <span className="sr-only">Actions</span>,
      enableSorting: false,
      enableHiding: false,
      meta: { align: "right" },
      cell: ({ row }) => (
        <IconButton
          label={`Archive release of ${quantityWithUnit(row.original.quantity_milli, holding.unit)} on ${row.original.entry_date}`}
          variant="ghost"
          onClick={() => onDelete(row.original)}
        >
          <Trash2 aria-hidden="true" />
        </IconButton>
      ),
    });
  const rows = holding.releases.filter((release) => !release.archived_at).sort((a, b) =>
    a.entry_date === b.entry_date
      ? b.id - a.id
      : b.entry_date.localeCompare(a.entry_date),
  );
  return (
    <Dialog
      open
      size="md"
      title="Releases"
      description={`${holding.client_name}: ${holding.description}. Received ${quantityWithUnit(holding.quantity_milli, holding.unit)}, still held ${quantityWithUnit(holding.held_milli, holding.unit)}.`}
      onOpenChange={(open) => {
        if (!open) close();
      }}
      footer={
        <Button variant="secondary" onClick={close}>
          Close
        </Button>
      }
    >
      <DataTable
        mode="client"
        variant="embedded"
        label="Releases"
        itemLabel={["release", "releases"]}
        data={rows}
        columns={columns}
        getRowId={(row) => String(row.id)}
        pageSize={10}
        emptyTitle="Nothing released yet"
        emptyDescription="Releases appear here once goods are handed back."
      />
    </Dialog>
  );
}
