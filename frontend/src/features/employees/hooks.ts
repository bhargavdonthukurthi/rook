import { useEffect, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useAuth } from "../../auth/provider";
import { useWorkspace } from "../../app/workspace-context";
import { queryKey } from "../../auth/session";
import { employeesApi } from "../../api/employees";
import { isAbort, safeMessage } from "../../api/errors";
import type {
  Employee,
  Compensation,
  EmployeeDocument,
  Attachment,
} from "./model";
import type { z } from "zod";
import type { assignmentSchema } from "./model";
type ResourceRows = {
  assignments: z.infer<typeof assignmentSchema>[];
  documents: EmployeeDocument[];
  attachments: Attachment[];
  compensations: Compensation[];
};
export const workforceResources = [
  "employees",
  "employee",
  "assignments",
  "employee-documents",
  "attachments",
  "compensations",
  "timesheets",
  "payroll",
  "payroll-run",
  "payslips",
  "payslip",
  "employee-finance",
  "projects",
  "profitability",
  "portfolio",
] as const;
export function useEmployees(enabled = true, q?: string) {
  const { store } = useAuth();
  const { context } = useWorkspace();
  return useQuery({
    queryKey: queryKey(context, "employees", q?.trim() ?? ""),
    queryFn: ({ signal }) => employeesApi.list(store.api, context, signal, q),
    enabled,
    retry: false,
  });
}
export function useEmployee(id: number) {
  const { store } = useAuth();
  const { context } = useWorkspace();
  return useQuery({
    queryKey: queryKey(context, "employee", id),
    queryFn: ({ signal }) => employeesApi.get(store.api, context, id, signal),
    retry: false,
  });
}
export function useEmployeeResource<
  K extends "assignments" | "documents" | "attachments" | "compensations",
>(resource: K, id: number, enabled = true) {
  const { store } = useAuth();
  const { context } = useWorkspace();
  return useQuery<ResourceRows[K]>({
    queryKey: queryKey(
      context,
      resource === "documents" ? "employee-documents" : resource,
      id,
    ),
    queryFn: ({ signal }) =>
      employeesApi[resource](store.api, context, id, signal) as Promise<
        ResourceRows[K]
      >,
    enabled,
    retry: false,
  });
}
/** Owner-local reveal. Closing/unmounting aborts the request and clears every reference. */
export function usePii(id: number) {
  const { store } = useAuth();
  const { context } = useWorkspace();
  const [revealed, setRevealed] = useState<Employee>();
  const [error, setError] = useState("");
  const [pending, setPending] = useState(false);
  const controller = useRef<AbortController | undefined>(undefined);
  useEffect(
    () => () => {
      controller.current?.abort();
      controller.current = undefined;
    },
    [id, context],
  );
  const hide = () => {
    controller.current?.abort();
    controller.current = undefined;
    setRevealed(undefined);
    setPending(false);
    setError("");
  };
  const reveal = async () => {
    if (pending) return;
    const request = new AbortController();
    controller.current = request;
    setPending(true);
    setError("");
    try {
      const full = await employeesApi.reveal(
        store.api,
        context,
        id,
        request.signal,
      );
      if (
        !request.signal.aborted &&
        controller.current === request &&
        store.isCurrent(context)
      )
        setRevealed(full);
    } catch (e) {
      if (!request.signal.aborted && store.isCurrent(context) && !isAbort(e))
        setError(safeMessage(e));
    } finally {
      if (!request.signal.aborted && store.isCurrent(context))
        setPending(false);
    }
  };
  return { revealed, error, pending, reveal, hide };
}
