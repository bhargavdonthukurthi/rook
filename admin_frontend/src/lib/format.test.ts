import { describe, expect, it } from "vitest";
import { AdminApiError } from "../api/admin-client";
import { formatMinor, formatShortDate } from "./format";

describe("admin formatting & error helpers", () => {
  it("formats INR and AED minor units cleanly", () => {
    expect(formatMinor(199900, "INR")).toContain("1,999");
    expect(formatMinor(25050, "AED")).toContain("250.50");
  });

  it("handles null and ISO timestamps in formatShortDate", () => {
    expect(formatShortDate(null)).toBe("—");
    expect(formatShortDate("2027-01-02T10:00:00Z")).not.toBe("—");
  });

  it("constructs AdminApiError with status and detail", () => {
    const err = new AdminApiError(403, "Forbidden");
    expect(err.status).toBe(403);
    expect(err.detail).toBe("Forbidden");
  });
});
