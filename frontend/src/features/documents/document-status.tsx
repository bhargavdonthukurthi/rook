import { useState } from "react";
import {
  FormField,
  Select,
  ConfirmDialog,
  InlineAlert,
} from "../../design-system";
import { useAuth } from "../../auth/provider";
import { useWorkspace } from "../../app/workspace-context";
import { canManage } from "../../auth/permissions";
import { documentsApi } from "../../api/documents";
import { useResourceAction } from "../../api/resource-hooks";
import { useInvalidateDocuments, useTransitions } from "./hooks";
import type { DocumentRow } from "./model";
export function DocumentStatusControl({
  row,
  disabled,
  onSaved,
}: {
  row: DocumentRow;
  disabled?: boolean;
  onSaved?: (row: DocumentRow) => void;
}) {
  const { store } = useAuth();
  const { context, role } = useWorkspace();
  const transitions = useTransitions(row.id);
  const action = useResourceAction();
  const invalidate = useInvalidateDocuments();
  const [target, setTarget] = useState("");
  if (!canManage(role)) return null;
  return (
    <>
      <FormField
        label="Document status"
        hint={disabled ? "Save your edits before changing status." : undefined}
      >
        <Select
          value={row.status}
          disabled={disabled || action.pending || !transitions.data}
          onChange={(e) => {
            if (e.target.value !== row.status) setTarget(e.target.value);
          }}
        >
          {[
            row.status,
            ...(transitions.data?.allowed.filter((v) => v !== row.status) ??
              []),
          ].map((s) => (
            <option key={s}>{s}</option>
          ))}
        </Select>
      </FormField>
      {transitions.isError && (
        <InlineAlert tone="error">Allowed statuses could not load.</InlineAlert>
      )}
      {action.error && <InlineAlert tone="error">{action.error}</InlineAlert>}
      <ConfirmDialog
        open={!!target}
        title={target === "void" ? "Void invoice" : "Change document status"}
        description={`Move ${row.reference} to ${target.replaceAll("_", " ")}? The server verifies this transition.`}
        destructive={target === "void"}
        confirmLabel="Confirm status change"
        onOpenChange={(v) => {
          if (!v) setTarget("");
        }}
        onConfirm={async () => {
          if (
            !(await action.run(
              async () => {
                const saved = await documentsApi.status(
                  store.api,
                  context,
                  row.id,
                  target,
                );
                if (!store.isCurrent(context)) return;
                onSaved?.(saved);
                await invalidate(context);
              },
              [],
              "Status updated.",
            ))
          )
            throw Error("Status failed");
          setTarget("");
        }}
      />
    </>
  );
}
