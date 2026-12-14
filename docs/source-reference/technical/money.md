# Document money helpers

This reference covers the frontend money helpers and corresponding Rust
document helpers. It does not assert that every retail, payroll, loan, PDF, or
worker calculation uses these functions.

## Currency and units

Amounts represented as minor units use a currency exponent: JPY, KRW, and VND
use 0; KWD, BHD, and OMR use 3; other codes default to 2. Thus the default
scale is 100 minor units per major unit, but this is not universal. Both
implementations recognize a set of currency symbols and otherwise accept
three-letter alphabetic currency codes after normalization. An unknown
three-letter code is not proof that the currency is officially supported.

`toMinor`/`to_minor` multiplies by the currency scale and rounds half away
from zero. The frontend rejects non-finite numbers, unsupported exponents,
and results outside the JavaScript safe-integer range. The Rust helper's
conversion and integer limits are not identical to those frontend checks.

## Percentages and lines

`pctMilli`/`pct_milli` converts a percentage to thousandths of one percent,
rounded half away from zero. Applying a percentage multiplies the minor-unit
base by that integer, divides by 100,000, and rounds half away from zero.
Rust clamps the result to the `i64` range; the frontend throws if the result
is not a safe integer.

For line totals, `descriptionOnly` is zero, `flatFee` uses the unit price,
and other types use quantity times unit price. The result is converted to
minor units with the currency exponent.

## Frontend breakdown

The frontend `computeBreakdown` helper calculates, in order:

1. Discount as either a percentage of subtotal or a fixed major-unit amount.
2. Net as subtotal less discount; tax as a percentage of net.
3. Total as net plus tax, shipping, adjustment, and round-off.
4. Retention as a percentage of total; balance as total less retention.

This is the helper's calculation, not a complete account of all document
server branches, inclusive-tax handling, payment allocations, or persisted
status transitions. Those require separate workflow audits.

## Evidence

- [Frontend money helpers](../../../frontend/src/domain/money.ts) and
  [fixture-based tests](../../../frontend/src/domain/money.test.ts).
- [Rust document money helpers](../../../rust_api/src/db/documents.rs).