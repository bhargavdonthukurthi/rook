import { useState, type ReactNode } from "react";
import { useNavigate } from "react-router-dom";
import { Clock, Pencil, User } from "lucide-react";
import type { RowActionItem } from "../../design-system";
import { useWorkspace } from "../../app/workspace-context";
import { moduleVisible } from "../../app/module-registry";
import { canEditNonRetail } from "../../auth/permissions";
import { EmployeeDialog } from "./employee-dialog";
import { LifecycleDialog } from "./lifecycle-dialog";
import { lifecycleActions, type Employee } from "./model";

export type LifecycleKind = ReturnType<typeof lifecycleActions>[number];
export const lifecycleLabel = (kind: LifecycleKind) =>
  kind === "terminate"
    ? "Terminate employment"
    : kind[0]!.toUpperCase() + kind.slice(1);
export const isDestructiveLifecycle = (kind: LifecycleKind) =>
  kind === "terminate" || kind === "archive" || kind === "delete";

/**
 * Owns the edit and lifecycle dialogs for the employee list and the profile header, so a row
 * (which can unmount on sort or paging) never hosts an open dialog. Role gating is unchanged:
 * viewers cannot edit; lifecycle actions are the existing manager-only `lifecycleActions`.
 */
export function useEmployeeActions() {
  const { role, context, modules } = useWorkspace();
  const navigate = useNavigate();
  const [edit, setEdit] = useState<Employee>();
  const [lifecycle, setLifecycle] = useState<{
    employee: Employee;
    kind: LifecycleKind;
  }>();
  const base = `/org/${context.orgId}`;

  /** Lifecycle items only (profile header overflow). */
  const lifecycleItems = (employee: Employee): RowActionItem[] =>
    lifecycleActions(role, employee.status).map((kind) => ({
      label: lifecycleLabel(kind),
      destructive: isDestructiveLifecycle(kind),
      onSelect: () => setLifecycle({ employee, kind }),
    }));

  /** Every row action except the primary Overview. */
  const rowItems = (employee: Employee): RowActionItem[] => [
    {
      label: "Profile",
      icon: <User />,
      href: `${base}/employees/${employee.id}`,
    },
    ...(moduleVisible("timesheets", modules, role)
      ? [
          {
            label: "Timesheets",
            icon: <Clock />,
            href: `${base}/timesheets?employee_id=${employee.id}`,
          },
        ]
      : []),
    ...(canEditNonRetail(role)
      ? [
          {
            label: "Edit",
            icon: <Pencil />,
            onSelect: () => setEdit(employee),
          },
        ]
      : []),
    ...lifecycleItems(employee),
  ];

  const dialogs: ReactNode = (
    <>
      {edit && (
        <EmployeeDialog
          key={edit.id}
          current={edit}
          close={() => setEdit(undefined)}
        />
      )}
      {lifecycle && (
        <LifecycleDialog
          employee={lifecycle.employee}
          kind={lifecycle.kind}
          close={() => setLifecycle(undefined)}
          onSaved={(row) => {
            if (!row) navigate(`${base}/employees`);
          }}
        />
      )}
    </>
  );

  return { rowItems, lifecycleItems, openEdit: setEdit, dialogs };
}
