import {
  createContext,
  useContext,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { useQueryClient, type QueryKey } from "@tanstack/react-query";
import {
  msUntilNextLocalMidnight,
  orgCalendarDate,
  type DateOnly,
} from "../domain/dates";
import { useWorkspace } from "./workspace-context";

const OrgTodayContext = createContext<DateOnly | null>(null);

/**
 * Returns the organization-local calendar date (explicit UTC fallback if missing/invalid),
 * updated when the org's local midnight passes or when a suspended tab returns to focus.
 */
export function useOrgToday(): DateOnly {
  const fromContext = useContext(OrgTodayContext);
  const { organization } = useWorkspace();
  return fromContext ?? orgCalendarDate(organization.timezone).date;
}

/**
 * Matches only date-dependent workforce queries whose scope covers the previous or new org-local
 * day (or the org policy version list whose ACTIVE/SCHEDULED lifecycle labels depend on today).
 * Purely historical or fixed future date scopes are left untouched.
 */
export function shouldInvalidateForOrgMidnight(
  key: QueryKey,
  prevDate: string,
  nextDate: string,
): boolean {
  if (!Array.isArray(key)) return false;
  if (key.includes("workforce-policies")) return true;
  const idx = key.indexOf("workforce-policy");
  if (idx < 0) return false;
  const rest = key.slice(idx + 1).map((part) => String(part ?? ""));
  if (rest.includes("today")) return true;
  const dates = rest.filter((part) => /^\d{4}-\d{2}-\d{2}$/.test(part));
  if (dates.length === 0) return true;
  if (dates.length === 1) return dates[0] === prevDate || dates[0] === nextDate;
  const start = dates[0]!;
  const end = dates[1]!;
  return (
    (start <= prevDate && prevDate <= end) ||
    (start <= nextDate && nextDate <= end)
  );
}

/**
 * Single per-workspace org-local midnight watcher.
 * - Uses the organization's IANA timezone (explicit UTC fallback; never browser timezone).
 * - Uses Intl-based DST-safe calculation for the next midnight timeout (no polling loops).
 * - Rechecks on tab visibilitychange / window focus after suspension.
 * - Cleans up timer and listeners on unmount, org switch, session switch, or timezone change.
 */
export function OrgMidnightWatcher({ children }: { children: ReactNode }) {
  const queryClient = useQueryClient();
  const { context, organization } = useWorkspace();
  const tz = typeof organization.timezone === "string" ? organization.timezone : "";
  const scopeKey = `${context.sessionKey}:${context.userId}:${context.generation}:${context.orgId}:${tz}`;
  const [todayState, setTodayState] = useState<{
    scope: string;
    date: DateOnly;
  }>(() => ({ scope: scopeKey, date: orgCalendarDate(tz).date }));
  const orgToday =
    todayState.scope === scopeKey
      ? todayState.date
      : orgCalendarDate(tz).date;
  const lastRef = useRef<{ scope: string; date: DateOnly }>({
    scope: scopeKey,
    date: orgToday,
  });

  useEffect(() => {
    const initial = orgCalendarDate(tz).date;
    lastRef.current = { scope: scopeKey, date: initial };

    let timer: ReturnType<typeof setTimeout> | undefined;
    let active = true;

    const clearTimer = () => {
      if (timer !== undefined) {
        clearTimeout(timer);
        timer = undefined;
      }
    };

    const checkRollover = () => {
      if (!active) return;
      const current = orgCalendarDate(tz).date;
      if (lastRef.current.scope !== scopeKey) {
        lastRef.current = { scope: scopeKey, date: current };
        setTodayState({ scope: scopeKey, date: current });
        return;
      }
      const prev = lastRef.current.date;
      if (current === prev) return;
      lastRef.current = { scope: scopeKey, date: current };
      setTodayState({ scope: scopeKey, date: current });
      void queryClient.invalidateQueries({
        predicate: (query) => {
          const key = query.queryKey;
          if (!Array.isArray(key) || key.length < 5) return false;
          // Match exact queryScopeKey shape: [sessionKey, userId, generation, orgId, resource, ...].
          if (
            key[0] !== context.sessionKey ||
            key[1] !== context.userId ||
            key[2] !== context.generation ||
            String(key[3]) !== String(context.orgId)
          )
            return false;
          return shouldInvalidateForOrgMidnight(key, prev, current);
        },
      });
    };

    const scheduleNext = () => {
      clearTimer();
      if (!active) return;
      const delay = msUntilNextLocalMidnight(tz, new Date()) + 500;
      timer = setTimeout(() => {
        checkRollover();
        scheduleNext();
      }, delay);
    };

    const onVisibility = () => {
      if (document.visibilityState === "visible") {
        checkRollover();
        scheduleNext();
      }
    };
    const onFocus = () => {
      checkRollover();
      scheduleNext();
    };

    scheduleNext();
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("focus", onFocus);

    return () => {
      active = false;
      clearTimer();
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("focus", onFocus);
    };
  }, [
    context.generation,
    context.orgId,
    context.sessionKey,
    context.userId,
    queryClient,
    scopeKey,
    tz,
  ]);

  return (
    <OrgTodayContext.Provider value={orgToday}>
      {children}
    </OrgTodayContext.Provider>
  );
}
