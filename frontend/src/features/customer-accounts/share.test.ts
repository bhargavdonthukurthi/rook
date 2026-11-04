import { describe, expect, it, vi } from "vitest";
import { balanceMessage, sharePdf } from "./share";

const blob = new Blob(["%PDF"], { type: "application/pdf" });
const request = {
  blob,
  filename: "statement-4.pdf",
  title: "Statement",
  text: "Hello",
};

describe("sharePdf", () => {
  it("shares the PDF file through the Web Share API when files can be shared", async () => {
    const share = vi.fn().mockResolvedValue(undefined);
    const download = vi.fn();
    const outcome = await sharePdf({
      ...request,
      nav: { share, canShare: () => true },
      download,
    });
    expect(outcome).toBe("shared");
    expect(download).not.toHaveBeenCalled();
    const sent = share.mock.calls[0]![0] as {
      files: File[];
      title: string;
      text: string;
    };
    expect(sent.files[0]!.name).toBe("statement-4.pdf");
    expect(sent.files[0]!.type).toBe("application/pdf");
    expect(sent).toMatchObject({ title: "Statement", text: "Hello" });
  });
  it("downloads instead when the browser has no share API", async () => {
    const download = vi.fn();
    expect(await sharePdf({ ...request, nav: {}, download })).toBe(
      "downloaded",
    );
    expect(download).toHaveBeenCalledWith(blob, "statement-4.pdf");
  });
  it("downloads when the browser cannot share files", async () => {
    const share = vi.fn();
    const download = vi.fn();
    const outcome = await sharePdf({
      ...request,
      nav: { share, canShare: () => false },
      download,
    });
    expect(outcome).toBe("downloaded");
    expect(share).not.toHaveBeenCalled();
  });
  it("treats closing the share sheet as cancelled, with no download", async () => {
    const download = vi.fn();
    const share = vi
      .fn()
      .mockRejectedValue(new DOMException("closed", "AbortError"));
    expect(
      await sharePdf({
        ...request,
        nav: { share, canShare: () => true },
        download,
      }),
    ).toBe("cancelled");
    expect(download).not.toHaveBeenCalled();
  });
  it("falls back to a download when sharing fails for another reason", async () => {
    const download = vi.fn();
    const share = vi.fn().mockRejectedValue(new Error("denied"));
    expect(
      await sharePdf({
        ...request,
        nav: { share, canShare: () => true },
        download,
      }),
    ).toBe("downloaded");
    expect(download).toHaveBeenCalledOnce();
  });
});

describe("balanceMessage", () => {
  const input = {
    organization: "Alpha",
    customer: "Short Client",
    currency: "KWD",
    date: "2026-10-30",
  };
  it("names the customer, the balance and the date", () => {
    const text = balanceMessage({ ...input, balanceMinor: 17000 });
    expect(text).toContain("Short Client");
    expect(text).toContain("2026-10-30");
    expect(text).toMatch(/balance due is .*17\.000/);
  });
  it("words a credit balance and a settled account", () => {
    expect(balanceMessage({ ...input, balanceMinor: -2000 })).toMatch(
      /credit with us/,
    );
    expect(balanceMessage({ ...input, balanceMinor: 0 })).toMatch(
      /account is settled/,
    );
  });
});
