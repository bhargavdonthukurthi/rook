import { afterEach, describe, expect, test, vi } from "vitest";
import { act, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useState } from "react";
import {
  msUntilNextLocalMidnight,
  orgCalendarDate,
} from "../domain/dates";
import {
  OrgMidnightWatcher,
  shouldInvalidateForOrgMidnight,
  useOrgToday,
} from "./use-org-midnight-refresh";
import { WorkspaceContext } from "./workspace-context";
import type { RequestContext } from "../api/client";
import type { Organization } from "../api/contracts";

afterEach(() => {
  vi.useRealTimers();
});

describe("orgCalendarDate and DST-safe midnight scheduling", () => {
  test("uses organization IANA timezone and falls back explicitly to UTC when invalid/missing", () => {
    // 2026-12-25T23:30:00Z is still 2026-12-25 in America/New_York and UTC,
    // but already 2026-12-26 in Asia/Kolkata.
    const instant = new Date("2026-12-25T23:30:00Z");
    expect(orgCalendarDate("Asia/Kolkata", instant)).toEqual({
      date: "2026-12-26",
      timeZone: "Asia/Kolkata",
      timeZoneValid: true,
    });
    expect(orgCalendarDate("America/New_York", instant)).toEqual({
      date: "2026-12-25",
      timeZone: "America/New_York",
      timeZoneValid: true,
    });
    expect(orgCalendarDate("Not/A_Zone", instant)).toEqual({
      date: "2026-12-25",
      timeZone: "UTC",
      timeZoneValid: false,
    });
    expect(orgCalendarDate(undefined, instant)).toEqual({
      date: "2026-12-25",
      timeZone: "UTC",
      timeZoneValid: false,
    });
  });

  test("msUntilNextLocalMidnight handles 23h spring-forward and 25h fall-back DST days", () => {
    // Spring forward in America/New_York (2026-03-08: 23-hour local day)
    const springStart = new Date("2026-03-08T05:00:00Z"); // 2026-03-08 00:00 EST
    const springMs = msUntilNextLocalMidnight("America/New_York", springStart);
    expect(springMs / 3_600_000).toBeCloseTo(23, 2);

    // Fall back in America/New_York (2026-11-01: 25-hour local day)
    const fallStart = new Date("2026-11-01T04:00:00Z"); // 2026-11-01 00:00 EDT
    const fallMs = msUntilNextLocalMidnight("America/New_York", fallStart);
    expect(fallMs / 3_600_000).toBeCloseTo(25, 2);
  });

  test("shouldInvalidateForOrgMidnight targets today/version-list scopes and skips historical dates", () => {
    const scope = ["s1", 1, 1, 21];
    expect(
      shouldInvalidateForOrgMidnight(
        [...scope, "workforce-policies"],
        "2026-12-25",
        "2026-12-26",
      ),
    ).toBe(true);
    expect(
      shouldInvalidateForOrgMidnight(
        [...scope, "workforce-policy", "org", "2026-12-26"],
        "2026-12-25",
        "2026-12-26",
      ),
    ).toBe(true);
    expect(
      shouldInvalidateForOrgMidnight(
        [...scope, "workforce-policy", 7, "2026-12-21", "2026-12-27"],
        "2026-12-25",
        "2026-12-26",
      ),
    ).toBe(true);
    expect(
      shouldInvalidateForOrgMidnight(
        [...scope, "workforce-policy", "org", "2025-01-01"],
        "2026-12-25",
        "2026-12-26",
      ),
    ).toBe(false);
    expect(
      shouldInvalidateForOrgMidnight(
        [...scope, "workforce-policy", 7, "2025-06-01", "2025-06-07"],
        "2026-12-25",
        "2026-12-26",
      ),
    ).toBe(false);
  });

  test("watcher rolls over on midnight & focus, cleans up timers on org switch/unmount, and keeps unsaved input", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-25T23:59:58Z"));
    const qc = new QueryClient();
    const invalidateSpy = vi.spyOn(qc, "invalidateQueries");
    const ctx = (orgId: number): RequestContext => ({
      sessionKey: "s1",
      userId: 1,
      generation: 1,
      orgId,
    });
    const org = (id: number, timezone: string) =>
      ({ id, name: `Org ${id}`, timezone, currency: "USD", meta_json: {} }) as Organization;

    function Probe() {
      const today = useOrgToday();
      const [draft, setDraft] = useState("unsaved-8h");
      return (
        <div>
          <span data-testid="org-today">{today}</span>
          <input
            aria-label="Draft hours"
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
          />
        </div>
      );
    }

    const view = render(
      <QueryClientProvider client={qc}>
        <WorkspaceContext.Provider
          value={{
            context: ctx(21),
            organization: org(21, "UTC"),
            modules: ["timesheets"],
            role: "owner",
          }}
        >
          <OrgMidnightWatcher>
            <Probe />
          </OrgMidnightWatcher>
        </WorkspaceContext.Provider>
      </QueryClientProvider>,
    );

    expect(screen.getByTestId("org-today")).toHaveTextContent("2026-12-25");
    await act(async () => {
      vi.advanceTimersByTime(3_000);
    });
    expect(screen.getByTestId("org-today")).toHaveTextContent("2026-12-26");
    expect(screen.getByLabelText("Draft hours")).toHaveValue("unsaved-8h");
    expect(invalidateSpy).toHaveBeenCalledTimes(1);

    // Suspended tab returning after another midnight advances again.
    vi.setSystemTime(new Date("2026-12-27T08:00:00Z"));
    await act(async () => {
      window.dispatchEvent(new Event("focus"));
    });
    expect(screen.getByTestId("org-today")).toHaveTextContent("2026-12-27");
    expect(invalidateSpy).toHaveBeenCalledTimes(2);

    // Org switch clears prior timer and computes new org's local date.
    view.rerender(
      <QueryClientProvider client={qc}>
        <WorkspaceContext.Provider
          value={{
            context: ctx(22),
            organization: org(22, "America/New_York"),
            modules: ["timesheets"],
            role: "owner",
          }}
        >
          <OrgMidnightWatcher>
            <Probe />
          </OrgMidnightWatcher>
        </WorkspaceContext.Provider>
      </QueryClientProvider>,
    );
    expect(screen.getByTestId("org-today")).toHaveTextContent("2026-12-27");
    view.unmount();
    expect(vi.getTimerCount()).toBe(0);
  });
});
