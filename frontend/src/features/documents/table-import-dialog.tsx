import { useEffect, useRef, useState } from "react";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import {
  Button,
  Dialog,
  FormField,
  Input,
  RHFField,
  RHFCheckbox,
  RHFSelect,
  InlineAlert,
} from "../../design-system";
import type { CustomTable } from "../../domain/custom-table";
import type { SpreadsheetSheets } from "../../import-engine/parser";
const schema = z.object({
  sheet: z.string().min(1),
  label: z.string(),
  firstHeader: z.boolean(),
  mode: z.enum(["replace", "append"]),
});
export function TableImportDialog({
  existing,
  onImport,
  close,
}: {
  existing?: CustomTable;
  onImport: (table: CustomTable) => void;
  close: () => void;
}) {
  const form = useForm<z.infer<typeof schema>>({
    resolver: zodResolver(schema),
    defaultValues: {
      sheet: "",
      label: existing?.label ?? "",
      firstHeader: true,
      mode: "replace",
    },
  });
  const [sheets, setSheets] = useState<SpreadsheetSheets>({});
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const abort = useRef(new AbortController());
  useEffect(() => {
    const owner = new AbortController();
    abort.current = owner;
    return () => owner.abort();
  }, []);
  return (
    <Dialog
      open
      title="Import spreadsheet"
      description="Choose a sheet and review its rows before replacing or appending."
      onOpenChange={(v) => {
        if (!v) close();
      }}
    >
      <form
        className="field-stack"
        onSubmit={(event) => {
          event.stopPropagation();
          void form.handleSubmit(async (values) => {
            const owner = abort.current;
            try {
              const { buildCustomTable } = await import("../../import-engine");
              if (owner.signal.aborted) return;
              onImport(
                buildCustomTable({
                  rawRows: sheets[values.sheet] ?? [],
                  firstRowIsHeader: values.firstHeader,
                  label: values.label,
                  existingTable: existing,
                  appendOnly: values.mode === "append",
                }),
              );
              close();
            } catch (e) {
              if (!owner.signal.aborted)
                setError(e instanceof Error ? e.message : "Import failed.");
            }
          })(event);
        }}
      >
        <FormField label="Spreadsheet file">
          <Input
            type="file"
            accept=".csv,.xlsx"
            disabled={pending}
            onChange={async (e) => {
              const file = e.target.files?.[0];
              if (!file) return;
              const owner = abort.current;
              setPending(true);
              setError("");
              try {
                const { parseSpreadsheetWorker } =
                  await import("../../import-engine");
                const result = await parseSpreadsheetWorker(
                  file.name,
                  new Uint8Array(await file.arrayBuffer()),
                  { signal: owner.signal },
                );
                if (owner.signal.aborted) return;
                setSheets(result);
                form.setValue("sheet", Object.keys(result)[0] ?? "");
              } catch (e) {
                if (!owner.signal.aborted)
                  setError(e instanceof Error ? e.message : "Import failed.");
              } finally {
                if (!owner.signal.aborted) setPending(false);
              }
            }}
          />
        </FormField>
        <RHFSelect
          control={form.control}
          name="sheet"
          label="Sheet"
          options={Object.keys(sheets).map((value) => ({
            value,
            label: value,
          }))}
        />
        <RHFField
          control={form.control}
          name="label"
          label="Imported table label"
        />
        <RHFCheckbox
          control={form.control}
          name="firstHeader"
          label="First row contains column headers"
        />
        <RHFSelect
          control={form.control}
          name="mode"
          label="Import mode"
          options={[
            { value: "replace", label: "Replace table" },
            ...(existing ? [{ value: "append", label: "Append rows" }] : []),
          ]}
        />
        <p>{sheets[form.watch("sheet")]?.length ?? 0} rows available.</p>
        <div
          className="document-grid-scroll"
          tabIndex={0}
          role="region"
          aria-label="Spreadsheet preview"
        >
          {/* design-standard §7 exemption: spreadsheet preview of a merged-cell document grid */}
          {/* eslint-disable-next-line local/feature-policy */}
          <table className="document-grid" aria-label="Import preview">
            <tbody>
              {sheets[form.watch("sheet")]?.slice(0, 20).map((row, i) => (
                <tr key={i}>
                  {row.map((cell, c) => (
                    <td key={c}>{cell}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {error && <InlineAlert tone="error">{error}</InlineAlert>}
        <Button
          type="submit"
          pending={pending}
          disabled={!Object.keys(sheets).length}
        >
          Import selected sheet
        </Button>
      </form>
    </Dialog>
  );
}
