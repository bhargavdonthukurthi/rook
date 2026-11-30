import { useQuery } from "@tanstack/react-query";
import { z } from "zod";
import { ApiClient, type RequestContext } from "./client";
import { orgPath } from "./organizations";
import { useAuth } from "../auth/provider";
import { useWorkspace } from "../app/workspace-context";
import { queryKey } from "../auth/session";

const minor = z.number().int().safe();

export const posShiftSchema = z.object({
  id: z.number().int(),
  org_id: z.number().int(),
  user_id: z.number().int(),
  outlet: z.string().nullish().transform((v) => v ?? ""),
  status: z.enum(["open", "closed"]),
  opening_float_minor: minor,
  closing_cash_minor: minor.nullish(),
  expected_cash_minor: minor.nullish(),
  variance_minor: minor.nullish(),
  cash_sales_minor: minor.optional(),
  cash_refunds_minor: minor.optional(),
  note: z.string().nullish().transform((v) => v ?? ""),
  opened_at: z.string(),
  closed_at: z.string().nullish(),
});
export type PosShift = z.infer<typeof posShiftSchema>;

export const shiftsResponseSchema = z.object({
  active_shift: posShiftSchema.nullable(),
  history: z.array(posShiftSchema),
});
export type ShiftsResponse = z.infer<typeof shiftsResponseSchema>;

export const shiftsApi = {
  list(api: ApiClient, context: RequestContext) {
    return api.request(`${orgPath(context)}/shifts`, {
      context,
      schema: shiftsResponseSchema,
    });
  },
  open(
    api: ApiClient,
    context: RequestContext,
    body: { opening_float_minor: number; outlet?: string; note?: string },
  ) {
    return api.request(`${orgPath(context)}/shifts/open`, {
      method: "POST",
      body,
      context,
      schema: shiftsResponseSchema,
    });
  },
  close(
    api: ApiClient,
    context: RequestContext,
    shiftId: number,
    body: { closing_cash_minor: number; note?: string },
  ) {
    return api.request(`${orgPath(context)}/shifts/${shiftId}/close`, {
      method: "POST",
      body,
      context,
      schema: shiftsResponseSchema,
    });
  },
};

export function useShifts(enabled = true) {
  const { store } = useAuth();
  const { context } = useWorkspace();
  return useQuery({
    queryKey: queryKey(context, "shifts"),
    queryFn: () => shiftsApi.list(store.api, context),
    enabled,
  });
}
