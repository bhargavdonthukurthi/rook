import type { QueryClient } from "@tanstack/react-query";
import { z } from "zod";
import { ApiClient, type RequestContext } from "./client";
import { idSchema } from "./contracts";
import { orgPath } from "./organizations";
import { queryKey } from "../auth/session";

/**
 * Customer import adapter (docs/retail-api-contract.md, "Customer import"; modules `customer_accounts` and `clients`).
 * One request carries 1-500 rows. A dry run (the default on the server) writes nothing and reports what would happen to
 * each row; a committing request is all-or-nothing and is refused with 422 when any row is invalid. Money is integer
 * minor units in the organization currency.
 */

/** The server accepts at most this many rows per import request. */
export const CUSTOMER_IMPORT_BATCH_SIZE = 500;

export const customerImportActions = [
  "create",
  "update",
  "skip",
  "error",
] as const;
export type CustomerImportAction = (typeof customerImportActions)[number];

const issueSchema = z.object({
  index: z.number().int().nonnegative(),
  field: z
    .string()
    .nullish()
    .transform((value) => value ?? ""),
  message: z.string(),
});
export type CustomerImportIssue = z.infer<typeof issueSchema>;

export const customerImportReportSchema = z.object({
  dry_run: z.boolean(),
  created: z.number().int().nonnegative(),
  updated: z.number().int().nonnegative(),
  skipped: z.number().int().nonnegative(),
  /** How many customers get a previous balance, and what those balances add up to. */
  balances: z.number().int().nonnegative(),
  balance_total_minor: z.number().int().safe().nonnegative(),
  /** Only present when some row carried a credit term: how many customers get credit days and / or a credit limit written. */
  terms_set: z.number().int().nonnegative().optional(),
  errors: z.array(issueSchema),
  warnings: z.array(issueSchema),
  results: z.array(
    z.object({
      index: z.number().int().nonnegative(),
      action: z.enum(customerImportActions),
      client_id: idSchema.nullish(),
      balance_added: z.boolean(),
    }),
  ),
});
export type CustomerImportReport = z.infer<typeof customerImportReportSchema>;

/** One import row. Unknown fields are rejected by the server. */
export type CustomerImportRow = {
  name: string;
  phone?: string;
  email?: string;
  address?: string;
  /** What the customer owes today; zero or more. */
  opening_balance_minor?: number;
  /** YYYY-MM-DD; the server uses today (organization timezone) when absent. */
  opening_date?: string;
  due_date?: string;
  /** Whole days, 0-3650: the payment period of this customer's sales. */
  credit_days?: number;
  /** Minor units, 0 or more (0 = no credit): the most this customer may owe. */
  credit_limit_minor?: number;
};
/** What to do with a customer that already exists: leave them as they are, or fill in blank contact details only. */
export type CustomerDuplicateRule = "skip" | "update";

export const customerImportApi = {
  /** One batch (1-500 rows). A committing batch with any row error is refused with 422 and writes nothing. */
  importBatch: (
    api: ApiClient,
    context: RequestContext,
    rows: CustomerImportRow[],
    options: {
      dryRun: boolean;
      duplicates: CustomerDuplicateRule;
      /** One per committing batch (see `useBatchKeys`), so a retry after a timeout cannot add the customers twice. Not used by a dry run. */
      idempotencyKey?: string;
    },
  ) =>
    api.request(`${orgPath(context)}/customer-accounts/import`, {
      context,
      method: "POST",
      idempotencyKey: options.dryRun ? undefined : options.idempotencyKey,
      body: {
        rows,
        dry_run: options.dryRun,
        duplicates: options.duplicates,
      },
      schema: customerImportReportSchema,
    }),
};

/** What an import changes: the customer lists, the account list with its totals and overview, and the reports (receivables ageing). */
export async function refreshAfterCustomerImport(
  cache: QueryClient,
  context: RequestContext,
) {
  await Promise.all(
    ["accounts", "clients", "reports"].map((resource) =>
      cache.invalidateQueries({ queryKey: queryKey(context, resource) }),
    ),
  );
}
