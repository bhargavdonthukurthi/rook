/**
 * The public entry point of the Sales feature: the ONLY file other features import from this folder (AGENTS.md rule 13, no
 * cross-feature screen-internal imports). Reports reuse the Sales date-range bar (and its URL parameters) so both screens
 * pick a period the same way.
 *
 * - `SalesRangeBar`: Today / 7 days / This month / Last month plus custom From and To.
 * - `readRange` / `rangeParams` / `rangeIsReversed`: the range the URL asks for, the dates the server takes, and the
 *   "end before start" check. `RANGE_PARAM`, `FROM_PARAM`, `TO_PARAM`, `DEFAULT_RANGE`: the URL parameter names and default.
 * - `barRects`: the geometry of the sales-by-day bars.
 */
export { SalesRangeBar } from "./sales-summary";
export {
  DEFAULT_RANGE,
  FROM_PARAM,
  RANGE_PARAM,
  TO_PARAM,
  barRects,
  rangeIsReversed,
  rangeLabels,
  rangeParams,
  readRange,
  type RangeKey,
  type RangeSelection,
} from "./model";
