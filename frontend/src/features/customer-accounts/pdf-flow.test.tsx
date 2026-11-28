import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  expect,
  test,
  vi,
} from "vitest";
import { screen, waitFor, within } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import { base, server } from "../../test/identity-fixtures";
import { coreSetup } from "../../test/core-fixtures";
import { accountModules, statementResponse } from "../../test/account-fixtures";
import type { PdfDocumentSpec } from "../../document-engine/types";

const pdf = vi.hoisted(() => ({ render: vi.fn() }));
// Only the native PDF work is replaced; the route, session, API and spec builders are real.
vi.mock("../../document-engine", () => ({ renderPdf: pdf.render }));
vi.mock("../../api/document-fonts", () => ({
  loadDocumentFonts: async () => ({ regular: new Uint8Array() }),
}));
// Saving a file is a DOM side effect jsdom cannot perform.
const saved = vi.hoisted(() => ({ download: vi.fn() }));
vi.mock("./share", async (original) => ({
  ...(await original<typeof import("./share")>()),
  downloadBlob: saved.download,
}));

beforeAll(() => server.listen({ onUnhandledFrame: "error" }));
beforeEach(() => {
  pdf.render.mockReset();
  pdf.render.mockResolvedValue(new Blob(["%PDF"], { type: "application/pdf" }));
  saved.download.mockReset();
});
afterEach(() => {
  server.resetHandlers();
  vi.restoreAllMocks();
  for (const key of ["share", "canShare"])
    Reflect.deleteProperty(navigator, key);
});
afterAll(() => server.close());

async function open(role: "owner" | "viewer" = "owner") {
  vi.spyOn(URL, "createObjectURL")
    .mockReturnValueOnce("blob:first")
    .mockReturnValueOnce("blob:second");
  const revoke = vi
    .spyOn(URL, "revokeObjectURL")
    .mockImplementation(() => undefined);
  server.use(
    http.get(`${base}/organizations/21/customer-accounts/4/statement`, () =>
      HttpResponse.json(statementResponse),
    ),
  );
  const route = await coreSetup(
    "/org/21/customer_accounts/4",
    role,
    accountModules,
  );
  await screen.findByRole("heading", { name: "Short Client" });
  return { ...route, revoke };
}
const lastSpec = () => pdf.render.mock.calls.at(-1)![0] as PdfDocumentSpec;

test("the statement PDF previews, and Share downloads then offers a WhatsApp link when files cannot be shared", async () => {
  const { user } = await open("viewer");
  await user.click(
    screen.getByRole("button", { name: "Statement PDF" }),
  );
  const dialog = await screen.findByRole("dialog", {
    name: "Statement of account",
  });
  expect(lastSpec().title).toBe("STATEMENT OF ACCOUNT");
  expect(within(dialog).getByTitle("Statement of account PDF")).toHaveAttribute(
    "src",
    "blob:first",
  );
  expect(
    within(dialog).getByRole("link", { name: "Download PDF" }),
  ).toHaveAttribute(
    "download",
    expect.stringMatching(/^statement-4-\d{4}-\d{2}-\d{2}\.pdf$/),
  );
  await user.click(within(dialog).getByRole("button", { name: "Share" }));
  await waitFor(() => expect(saved.download).toHaveBeenCalledOnce());
  const link = await within(dialog).findByRole("link", {
    name: "Open WhatsApp",
  });
  const href = new URL(link.getAttribute("href")!);
  expect(href.origin + href.pathname).toBe("https://wa.me/96555551234");
  const text = href.searchParams.get("text")!;
  expect(text).toContain("Short Client");
  expect(text).toMatch(/balance due is .*17\.000/);
});

test("Share uses the Web Share API with the PDF file when the browser supports it", async () => {
  const share = vi.fn().mockResolvedValue(undefined);
  Object.defineProperty(navigator, "share", {
    value: share,
    configurable: true,
  });
  Object.defineProperty(navigator, "canShare", {
    value: () => true,
    configurable: true,
  });
  const { user } = await open();
  await user.click(
    screen.getByRole("button", { name: "Statement PDF" }),
  );
  const dialog = await screen.findByRole("dialog", {
    name: "Statement of account",
  });
  await user.click(within(dialog).getByRole("button", { name: "Share" }));
  await waitFor(() => expect(share).toHaveBeenCalledOnce());
  const sent = share.mock.calls[0]![0] as { files: File[] };
  expect(sent.files[0]!.type).toBe("application/pdf");
  expect(saved.download).not.toHaveBeenCalled();
  expect(
    within(dialog).queryByRole("link", { name: "Open WhatsApp" }),
  ).toBeNull();
});

test("closing the preview revokes its object URL", async () => {
  const { user, revoke } = await open();
  await user.click(
    screen.getByRole("button", { name: "Statement PDF" }),
  );
  const dialog = await screen.findByRole("dialog", {
    name: "Statement of account",
  });
  await user.click(
    within(dialog).getByRole("button", { name: "Close dialog" }),
  );
  await waitFor(() => expect(revoke).toHaveBeenCalledWith("blob:first"));
});

test("a payment row prints a receipt and a cash sale row prints a cash sale receipt", async () => {
  const { user } = await open();
  await user.click(screen.getByRole("button", { name: "Receipt R-000001" }));
  await screen.findByRole("dialog", { name: "Payment receipt" });
  expect(lastSpec().title).toBe("PAYMENT RECEIPT");
  expect(lastSpec().reference).toBe("R-000001");
  await user.click(screen.getByRole("button", { name: "Close dialog" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  await user.click(screen.getByRole("button", { name: "Receipt S-000005" }));
  await screen.findByRole("dialog", { name: "Sales receipt" });
  expect(lastSpec().title).toBe("SALES RECEIPT");
  expect(lastSpec().reference).toBe("S-000005");
  expect(lastSpec().page).toMatchObject({ width: 595.28 });
  await user.click(screen.getByRole("button", { name: "Close dialog" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  // Non-cash / settled statement sale rows also offer a Receipt button.
  expect(screen.getByRole("button", { name: "Receipt S-000001" })).toBeVisible();
});

test("a failed render shows the error on the page and no preview", async () => {
  pdf.render.mockRejectedValue(new Error("engine"));
  const { user } = await open();
  await user.click(
    screen.getByRole("button", { name: "Statement PDF" }),
  );
  expect(await screen.findByRole("alert")).toHaveTextContent(
    /Unable to complete/,
  );
  expect(screen.queryByRole("dialog")).toBeNull();
});
