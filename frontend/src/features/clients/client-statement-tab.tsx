import {
  DetailGrid,
  DetailPanel,
  InlineAlert,
  LoadingState,
  MoneyText,
} from "../../design-system";
import type { ClientDocument } from "../../api/resource-schemas";
import { normalizeCurrency } from "../../domain/money";
import { statementCurrencyWarning, type StatementModel } from "./statement";
/** Quote currency stored twice with different values: the statement keeps stored document currency. */
function quoteCurrencyConflict(quotes: readonly ClientDocument[]): boolean {
  return quotes.some(
    (d) =>
      !!(d.currency || d.currency_code) &&
      typeof d.meta_json.currency === "string" &&
      !!d.meta_json.currency.trim() &&
      normalizeCurrency(d.meta_json.currency) !==
        normalizeCurrency(d.currency || d.currency_code),
  );
}
const ledgerRows = [
  ["contract", "Contracted"],
  ["billed", "Gross billed"],
  ["held", "Retention held"],
  ["released", "Retention released"],
  ["outstanding", "Net outstanding"],
] as const;

function cashPaidMinor(g: {
  billed: number;
  held: number;
  outstanding: number;
}): number {
  return Math.max(0, g.billed - g.outstanding - g.held);
}
/**
 * Statement of account: read-only per-currency ledger. Each currency keeps its own labelled
 * region ("USD summary"); amounts are never combined or converted.
 */
export function ClientStatementTab({
  invoicesEnabled,
  ready,
  loading = false,
  model,
  moneyError,
  quotes,
}: {
  invoicesEnabled: boolean;
  /** Projects and invoices modules are on and both history reads succeeded. */
  ready: boolean;
  /** True while projects/invoices statement reads are still loading. */
  loading?: boolean;
  model: StatementModel | undefined;
  moneyError: string;
  quotes: readonly ClientDocument[];
}) {
  if (!invoicesEnabled)
    return (
      <InlineAlert tone="info">
        Invoices module is disabled. Financial history is unavailable.
      </InlineAlert>
    );
  return (
    <>
      <p className="text-secondary">
        Consolidated financial ledger, billed invoices, and retention tracking.
        Amounts are grouped by currency with no exchange rates or combined
        total.
      </p>
      {loading && <LoadingState label="Loading statement totals" />}
      {!loading && !ready && (
        <InlineAlert tone="warning">
          Statement totals require the projects and invoices modules and
          successful history reads.
        </InlineAlert>
      )}
      {moneyError && <InlineAlert tone="error">{moneyError}</InlineAlert>}
      {(model?.currencyConflict || quoteCurrencyConflict(quotes)) && (
        <InlineAlert tone="warning">{statementCurrencyWarning}</InlineAlert>
      )}
      {model && model.groups.length === 0 && (
        <p className="text-secondary">
          No billing history for this client yet.
        </p>
      )}
      {model?.groups.map((g) => (
        <section key={g.currency} aria-label={`${g.currency} summary`}>
          <DetailPanel title={`${g.currency} ledger`}>
            <DetailGrid
              items={[
                {
                  label: "Contracted",
                  value: <MoneyText currency={g.currency} minor={g.contract} />,
                },
                {
                  label: "Gross billed",
                  value: <MoneyText currency={g.currency} minor={g.billed} />,
                },
                {
                  label: "Cash paid",
                  value: (
                    <MoneyText
                      currency={g.currency}
                      minor={cashPaidMinor(g)}
                    />
                  ),
                },
                ...ledgerRows.slice(2).map(([key, label]) => ({
                  label,
                  value: <MoneyText currency={g.currency} minor={g[key]} />,
                })),
              ]}
            />
          </DetailPanel>
        </section>
      ))}
    </>
  );
}
