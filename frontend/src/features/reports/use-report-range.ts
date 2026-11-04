import { useSearchParams } from "react-router-dom";
import { useWorkspace } from "../../app/workspace-context";
import { today as shopToday } from "../../domain/dates";
import {
  DEFAULT_RANGE,
  FROM_PARAM,
  RANGE_PARAM,
  TO_PARAM,
  rangeIsReversed,
  rangeParams,
  readRange,
  type RangeKey,
} from "../sales/public";

/**
 * The date range of a report that is filtered by period (Sales by, Tax): kept in the URL like the Sales register's, read once and
 * changed by a preset or by a custom from / to. `range` is what the report request takes; `reversed` says from is after to, in
 * which case nothing is requested.
 */
export function useReportRange() {
  const { organization } = useWorkspace();
  const [params, setParams] = useSearchParams();
  const selection = readRange(params);
  const reversed = rangeIsReversed(selection);
  const range = rangeParams(selection, shopToday(organization));

  function setPreset(key: RangeKey) {
    const updated = new URLSearchParams(params);
    if (key === DEFAULT_RANGE) updated.delete(RANGE_PARAM);
    else updated.set(RANGE_PARAM, key);
    updated.delete(FROM_PARAM);
    updated.delete(TO_PARAM);
    setParams(updated, { replace: true });
  }
  function setCustom(change: { from?: string; to?: string }) {
    const updated = new URLSearchParams(params);
    updated.set(RANGE_PARAM, "custom");
    const from = change.from ?? selection.from;
    const to = change.to ?? selection.to;
    if (from) updated.set(FROM_PARAM, from);
    else updated.delete(FROM_PARAM);
    if (to) updated.set(TO_PARAM, to);
    else updated.delete(TO_PARAM);
    setParams(updated, { replace: true });
  }
  return { params, setParams, selection, reversed, range, setPreset, setCustom };
}
