import { afterAll, afterEach, beforeAll, beforeEach, expect, test, vi } from "vitest";
import { act, cleanup, screen, waitFor, within } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import type { Editor } from "@tiptap/react";
import { base, server } from "../../../test/identity-fixtures";
import { coreClient } from "../../../test/core-fixtures";
import { stubProseMirrorDom } from "../../../test/prosemirror-dom";
import { chooseOption } from "../../../test/select";
import {
  libraryWith,
  setupTemplates,
  stubObjectUrls,
  templateItem,
  templateWorld,
} from "../../../test/template-fixtures";
import { renderDocumentPdf } from "../../../api/render-document-pdf";
import { lettersApi } from "../../../api/letters";
import { letterStarterById } from "../../documents/public";
import type { Role } from "../../../api/contracts";

vi.mock("../../../api/render-document-pdf", () => ({ renderDocumentPdf: vi.fn() }));
vi.mock("../../../api/branding-assets", () => ({
  readBrandingAsset: vi.fn(async () => {
    throw new Error("no asset");
  }),
}));

beforeAll(() => {
  stubProseMirrorDom();
  server.listen({ onUnhandledFrame: "error" });
});
beforeEach(() => {
  stubObjectUrls();
  vi.mocked(renderDocumentPdf).mockReset();
  vi.mocked(renderDocumentPdf).mockImplementation(
    async () => new Blob(["%PDF-1.7"], { type: "application/pdf" }),
  );
});
afterEach(() => {
  server.resetHandlers();
  vi.restoreAllMocks();
  cleanup();
});
afterAll(() => server.close());

const ada = {
  id: 7,
  name: "Ada Lovelace",
  role: "Engineer",
  department: "Research",
  joining_date: "2024-03-01",
  passport_number: "P123456",
};
export const savedRow = {
  id: 5,
  org_id: 21,
  employee_id: 7,
  candidate_name: "Ada Lovelace",
  letter_type: "offer",
  issue_date: "2026-11-01",
  subject: "Offer of Employment",
  signatory_name: "Grace Hopper",
  signatory_title: "HR Director",
  details: "",
  storage_key: "k",
  created_at: "2026-11-01",
  body_html: "<p>Saved body text unique</p>",
  has_body: 1,
  template_id: "starter-letter-offer",
  template_version: null,
  template_name: "Offer letter",
  meta_json: {
    composer: {
      v: 1,
      values: {
        employeeName: "Ada Lovelace",
        offerRole: "Engineer",
        currency: "AED",
        subject: "Offer of Employment",
        letterDate: "2026-11-01",
        custom: ["", "", ""],
      },
      recipient: { kind: "employee", employee_id: 7, name: "Ada Lovelace" },
      salutation_html: "<p>Dear Ada,</p>",
      template_key: "s:starter-letter-offer",
    },
  },
};

async function open(
  path: string,
  options: {
    role?: Role;
    world?: ReturnType<typeof templateWorld>;
    letters?: unknown[];
    saved?: Record<string, unknown> | null;
  } = {},
) {
  server.use(
    http.get(`${base}/organizations/:id/employees`, () => HttpResponse.json([ada])),
    http.get(`${base}/organizations/:id/letters`, () => HttpResponse.json(options.letters ?? [])),
    http.get(`${base}/organizations/:id/letters/:letterId`, () =>
      options.saved
        ? HttpResponse.json(options.saved)
        : HttpResponse.json({ detail: "Resource not found" }, { status: 404 }),
    ),
  );
  return setupTemplates(path, {
    role: options.role ?? "owner",
    world: options.world,
    modules: ["letters", "employees", "clients"],
  });
}

const lastSpec = () => {
  const calls = vi.mocked(renderDocumentPdf).mock.calls;
  return JSON.stringify(calls.at(-1)?.[0].blocks ?? []);
};
const bodyEditor = async () => {
  const surface = await screen.findByRole("textbox", { name: "Letter text" }, { timeout: 15000 });
  return (surface as HTMLElement & { editor: Editor }).editor;
};

test("a starter and an employee fill the letter variables in the drawn PDF", async () => {
  await open("/org/21/letters/compose?template=offer&employeeId=7");
  expect(await screen.findByLabelText("Designation")).toHaveValue("Engineer");
  expect(screen.getByLabelText("Department")).toHaveValue("Research");
  await waitFor(() => expect(lastSpec()).toContain("Ada Lovelace"));
  expect(lastSpec()).toContain("Dear Ada");
  expect(screen.getByRole("combobox", { name: "Template" })).toHaveValue("Offer letter");
  // The offered role is not filled in yet, and the form says so.
  expect(screen.getByText("Fields not filled in")).toBeVisible();
  // The field label and the list entry.
  expect(screen.getAllByText("Offered role")).toHaveLength(2);
});

test("changing the body redraws the PDF with the new text", async () => {
  await open("/org/21/letters/compose?template=offer&employeeId=7");
  const editor = await bodyEditor();
  await act(async () => void editor.commands.insertContent("UNIQUE-PHRASE-42"));
  await waitFor(() => expect(lastSpec()).toContain("UNIQUE-PHRASE-42"));
});

test("a finalized document offers saving a new copy instead of replacing it", async () => {
  const saved = {
    ...savedRow,
    meta_json: { composer: { ...savedRow.meta_json.composer, template_snapshot: {
      schema: letterStarterById("starter-letter-offer")!.build(), pdf_layout: null, type: "offer",
    } } },
  };
  await open("/org/21/letters/compose?letter=5", { saved });
  expect(await screen.findByRole("button", { name: "Save as new" })).toBeVisible();
  expect(screen.queryByRole("button", { name: "Update saved letter" })).not.toBeInTheDocument();
});

test("saves a draft without the employee document number and reopens it", async () => {
  let document: Record<string, unknown> = {};
  server.use(
    http.post(`${base}/organizations/:id/letters/drafts`, async ({ request }) => {
      const body = await request.json() as { document: Record<string, unknown> };
      document = body.document;
      return HttpResponse.json({ id: 42, revision: 1 });
    }),
    http.get(`${base}/organizations/:id/letters/drafts/42`, () => HttpResponse.json({ id: 42, title: "Draft", revision: 1, created_by: 7, updated_at: "2026-01-01", document_json: document })),
  );
  const { user, router } = await open("/org/21/letters/compose?template=offer&employeeId=7");
  const subject = await screen.findByLabelText("Subject");
  await user.clear(subject);
  await user.type(subject, "My draft");
  await user.click(screen.getByRole("button", { name: "Save draft" }));
  await waitFor(() => expect(JSON.stringify(document)).toContain("My draft"));
  expect(JSON.stringify(document)).not.toContain("P123456");
  await act(async () => { await router.navigate("/org/21/letters/compose?draft=42"); });
  expect(await screen.findByLabelText("Subject")).toHaveValue("My draft");
});

test("automatically saves edits to a draft", async () => {
  let document: Record<string, unknown> | undefined;
  server.use(http.post(`${base}/organizations/:id/letters/drafts`, async ({ request }) => {
    document = (await request.json() as { document: Record<string, unknown> }).document;
    return HttpResponse.json({ id: 55, revision: 1 });
  }));
  const { user } = await open("/org/21/letters/compose?template=starter-letter-other");
  await user.type(await screen.findByLabelText("Subject"), "Automatically saved");
  await waitFor(() => expect(JSON.stringify(document)).toContain("Automatically saved"), { timeout: 10000 });
  expect(await screen.findByText("Draft saved")).toBeVisible();
});

test("a retry of an unchanged document reuses the request key and PDF", async () => {
  const archive = vi.spyOn(lettersApi, "archive")
    .mockRejectedValueOnce(new Error("Connection lost"))
    .mockResolvedValueOnce({ ...savedRow, id: 9 } as never);
  const { user } = await open("/org/21/letters/compose?template=offer&employeeId=7");
  await screen.findByLabelText("Designation");
  await user.click(screen.getByRole("button", { name: "Save to records" }));
  await waitFor(() => expect(archive).toHaveBeenCalledTimes(1));
  await screen.findByText(/could not be saved/i);
  await user.click(screen.getByRole("button", { name: "Save to records" }));
  await waitFor(() => expect(archive).toHaveBeenCalledTimes(2));
  expect(archive.mock.calls[0]![5]).toBe(archive.mock.calls[1]![5]);
  expect(archive.mock.calls[0]![3]).toBe(archive.mock.calls[1]![3]);
});

test("adds a table to a blank document and previews its rows", async () => {
  const { user } = await open("/org/21/letters/compose?template=starter-letter-other");
  await user.click(await screen.findByRole("button", { name: "Add table" }));
  await user.clear(screen.getByLabelText("Column 1 name"));
  await user.type(screen.getByLabelText("Column 1 name"), "Equipment");
  await user.click(screen.getByRole("button", { name: "Add row to Table" }));
  await user.type(screen.getByLabelText("Equipment (row 1)"), "Helmet");
  await waitFor(() => expect(lastSpec()).toContain("Helmet"));
  await user.click(screen.getByRole("button", { name: "Add column" }));
  expect(screen.getByLabelText("Column 3 name")).toHaveValue("New column");
  await user.click(screen.getByRole("button", { name: "Remove column 1" }));
  const dialog = screen.getByRole("alertdialog", { name: "Remove column?" });
  expect(screen.getByLabelText("Equipment (row 1)")).toHaveValue("Helmet");
  await user.click(within(dialog).getByRole("button", { name: "Remove column" }));
  expect(screen.queryByLabelText("Equipment (row 1)")).not.toBeInTheDocument();
});

test("saves the edited wording as a reusable template without selected employee data", async () => {
  const world = templateWorld();
  const { user } = await open("/org/21/letters/compose?template=offer&employeeId=7", { world });
  const editor = await bodyEditor();
  await act(async () => void editor.commands.insertContent("Reusable wording"));
  await user.click(screen.getByRole("button", { name: "Save as template" }));
  const dialog = screen.getByRole("dialog", { name: "Save as template" });
  await user.type(within(dialog).getByLabelText(/Template name/), "My offer");
  await user.click(within(dialog).getByRole("button", { name: "Save template" }));
  await waitFor(() => expect(world.puts.some((entry) => entry.method === "POST")).toBe(true));
  const request = world.puts.find((entry) => entry.method === "POST")!;
  expect(JSON.stringify(request.body)).toContain("Reusable wording");
  expect(JSON.stringify(request.body)).not.toContain("Ada Lovelace");
  expect(JSON.stringify(request.body)).not.toContain("P123456");
});

test("Save to records posts the template snapshot, the body and the employee, and the letter becomes a saved one", async () => {
  const archive = vi.spyOn(lettersApi, "archive").mockResolvedValue({ ...savedRow, id: 9 } as never);
  const { user, router, queryClient } = await open("/org/21/letters/compose?template=offer");
  const invalidate = vi.spyOn(queryClient, "invalidateQueries");
  await screen.findByRole("combobox", { name: /^Employee/ });
  await chooseOption(user, screen.getByRole("combobox", { name: /^Employee/ }), "Ada Lovelace");
  await user.click(screen.getByRole("button", { name: "Save to records" }));
  await waitFor(() => expect(archive).toHaveBeenCalledTimes(1));
  const payload = archive.mock.calls[0]![2];
  expect(payload).toMatchObject({
    employee_id: 7,
    candidate_name: "Ada Lovelace",
    letter_type: "offer",
    template_id: "starter-letter-offer",
    template_name: "Offer letter",
  });
  expect(payload.body_html).toContain("offer you the position");
  // The document id is read again from the employee, never stored in the letter.
  expect(JSON.stringify(payload.meta_json)).not.toContain("P123456");
  expect(archive.mock.calls[0]![3]).toBeInstanceOf(Blob);
  await screen.findByRole("button", { name: "Update saved letter" });
  expect(router.state.location.search).toContain("letter=9");
  // The server puts the PDF on the employee's file, so the attachments list is refreshed.
  expect(JSON.stringify(invalidate.mock.calls)).toContain("attachments");
});

test("a saved letter re-opens with its text, its template name and its values", async () => {
  await open("/org/21/letters/compose?letter=5", { saved: savedRow });
  const editor = await bodyEditor();
  await waitFor(() => expect(editor.getText()).toContain("Saved body text unique"));
  expect(screen.getByText(/Saved on the template "Offer letter"/)).toBeVisible();
  expect(screen.getByLabelText("Signatory name")).toHaveValue("Grace Hopper");
  expect(screen.getByLabelText("Offered role")).toHaveValue("Engineer");
  expect(screen.queryByText(/template used was deleted/)).toBeNull();
});

test("a saved letter whose template was deleted opens its text on the default layout with a notice", async () => {
  const gone = {
    ...savedRow,
    template_id: "tpl-gone",
    template_name: "Gulf offer",
    meta_json: {
      composer: { ...savedRow.meta_json.composer, template_key: "t:tpl-gone" },
    },
  };
  await open("/org/21/letters/compose?letter=5", { saved: gone });
  expect(
    await screen.findByText(
      "The template used was deleted; your saved text is shown with the default layout",
    ),
  ).toBeVisible();
  const editor = await bodyEditor();
  await waitFor(() => expect(editor.getText()).toContain("Saved body text unique"));
});

test("a letter that cannot be opened offers a retry", async () => {
  await open("/org/21/letters/compose?letter=5", { saved: null });
  expect(await screen.findByText("This letter could not be opened")).toBeVisible();
  expect(screen.getByRole("button", { name: "Try again" })).toBeVisible();
});

test("the organization's own default template of a type is used, and an empty library offers the starters", async () => {
  const own = { ...templateItem("o1", "Gulf offer", "letter"), category: "offer" };
  const lib = libraryWith([own]);
  lib.defaultByCategory = { letter: { offer: "o1" } };
  await open("/org/21/letters/compose?template=offer", { world: templateWorld(lib) });
  expect(await screen.findByRole("combobox", { name: "Template" })).toHaveValue("Gulf offer (default)");
  cleanup();
  await open("/org/21/letters/compose");
  expect(await screen.findByText("No letter templates yet")).toBeVisible();
  expect(screen.getByRole("combobox", { name: "Template" })).toHaveValue("Blank letter");
});

test("leaving with unsaved edits asks first", async () => {
  const { user, router } = await open("/org/21/letters/compose?template=offer&employeeId=7");
  await user.type(await screen.findByLabelText("Reference (optional)"), "LTR-9");
  await act(async () => void router.navigate("/org/21/letters"));
  expect(await screen.findByRole("alertdialog")).toHaveAccessibleName("Leave without saving?");
});

test("Download PDF confirms with a toast, like Share does", async () => {
  const { user } = await open("/org/21/letters/compose?template=offer");
  await user.click(await screen.findByRole("button", { name: "Download PDF" }));
  expect(await screen.findByText("PDF downloaded")).toBeVisible();
});

test("the preview object carries an accessible name", async () => {
  await open("/org/21/letters/compose?template=offer");
  await waitFor(() => expect(document.querySelector('object[type="application/pdf"]')).not.toBeNull());
  expect(document.querySelector('object[type="application/pdf"]')).toHaveAttribute("aria-label", "Letter preview");
});

test("the browser leave warning is on only while the form has unsaved edits", async () => {
  const archive = vi.spyOn(lettersApi, "archive").mockResolvedValue({ ...savedRow, id: 9 } as never);
  const { user } = await open("/org/21/letters/compose?template=offer");
  const leave = () => {
    const event = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(event);
    return event.defaultPrevented;
  };
  await screen.findByLabelText("Reference (optional)");
  expect(leave()).toBe(false);
  await user.type(screen.getByLabelText("Reference (optional)"), "LTR-9");
  await waitFor(() => expect(leave()).toBe(true));
  await user.click(await screen.findByRole("button", { name: "Other or no recipient" }));
  await user.type(await screen.findByLabelText(/^Recipient name/), "Grace");
  await user.click(screen.getByRole("button", { name: "Save to records" }));
  await waitFor(() => expect(archive).toHaveBeenCalledTimes(1));
  await screen.findByRole("button", { name: "Update saved letter" });
  expect(leave()).toBe(false);
});

test("a new query string starts the composer again, after asking when there are unsaved edits", async () => {
  const { user, router } = await open("/org/21/letters/compose?letter=5", { saved: savedRow });
  await waitFor(() => expect(screen.getByLabelText("Offered role")).toHaveValue("Engineer"));
  // Clean: the address changes and the composer shows a new letter.
  await act(async () => void router.navigate("/org/21/letters/compose"));
  await waitFor(() => expect(screen.queryByLabelText("Offered role")).toBeNull(), { timeout: 15000 });
  await waitFor(() => expect(screen.getByRole("combobox", { name: "Template" })).toHaveValue("Blank letter"));
  expect(screen.queryByText(/Saved on the template/)).toBeNull();
  // Dirty: the guard asks first and the edits stay until the person agrees.
  await user.type(await screen.findByLabelText("Reference (optional)"), "LTR-1");
  await act(async () => void router.navigate("/org/21/letters/compose?template=offer"));
  expect(await screen.findByRole("alertdialog")).toHaveAccessibleName("Leave without saving?");
  expect(screen.getByLabelText("Reference (optional)")).toHaveValue("LTR-1");
  await user.click(screen.getByRole("button", { name: "Leave page" }));
  await waitFor(() => expect(screen.getByRole("combobox", { name: "Template" })).toHaveValue("Offer letter"));
  expect(screen.getByLabelText("Reference (optional)")).toHaveValue("");
});

test("Insert variable offers only letter fields with no label twice, and a saved letter's older invoice variable is not flagged", async () => {
  const old = { ...savedRow, body_html: "<p>Due {{doc.due_date}} total {{totals.total}} {{nonsense.key}}</p>" };
  const { user } = await open("/org/21/letters/compose?letter=5", { saved: old });
  await bodyEditor();
  const picker = (await screen.findAllByRole("combobox", { name: "Insert variable" }))[1]!;
  await user.click(picker);
  // The option text is the label followed by its group heading.
  const entries = within(await screen.findByRole("listbox"))
    .getAllByRole("option")
    .map((option) => option.textContent ?? "")
    .filter((text) => !text.startsWith("Insert variable"));
  await user.keyboard("{Escape}");
  const labels = entries.map((text) => text.replace(/(Person|Letter|Organization|Pay and role|Undertaking|Custom fields)$/, ""));
  expect(entries.every((text) => /(Person|Letter|Organization|Pay and role|Undertaking|Custom fields)$/.test(text))).toBe(true);
  for (const gone of ["Subtotal", "Tax", "Total", "Retention", "Balance due", "Payment terms", "Bank details", "Client tax number", "Due / valid until date"])
    expect(labels, gone).not.toContain(gone);
  expect(labels).toEqual(expect.arrayContaining(["Letter subject", "Letter reference", "Offer currency", "Employee name"]));
  expect(new Set(labels).size).toBe(labels.length);
  // Old text that used an invoice field is still valid; a real typo is still reported.
  await waitFor(() => expect(screen.getByText(/Unknown variable: \{\{nonsense\.key\}\}/)).toBeVisible());
  expect(screen.queryByText(/Unknown variable: \{\{doc\.due_date\}\}/)).toBeNull();
  expect(screen.queryByText(/Unknown variable: \{\{totals\.total\}\}/)).toBeNull();
});

test("custom template generates custom field inputs and per-document fillable table rows into rendered PDF", async () => {
  const baseSchema = letterStarterById("starter-letter-other")!.build();
  const customSchema = {
    ...baseSchema,
    customFields: [
      { key: "vehicle_no", label: "Vehicle number", type: "text" as const, required: true },
    ],
    rows: [
      ...baseSchema.rows.slice(0, 2),
      {
        id: "r3",
        visible: true,
        columns: [
          {
            id: "c3",
            widthPct: 100,
            block: {
              type: "rich_text_section" as const,
              id: "rich_text_body",
              contentHtml: "<p>Vehicle {{custom.vehicle_no}} cleared for {{employee.name}}.</p>",
            },
          },
        ],
      },
      {
        id: "r4",
        visible: true,
        columns: [
          {
            id: "c4",
            widthPct: 100,
            block: {
              type: "custom_table" as const,
              id: "gate_items",
              title: "Equipment list",
              fillMode: "per_document" as const,
              columns: [{ id: "col_item", label: "Equipment", widthPct: 100, align: "left" as const }],
              rows: [{ id: "row_1", cells: { col_item: "Default item" } }],
              density: "standard" as const,
              gridStyle: "bordered" as const,
              headerStyle: "solid" as const,
            },
          },
        ],
      },
    ],
  };

  const gatePassItem = {
    ...templateItem("gate-pass-1", "Gate Pass", "letter"),
    category: "other",
    layoutSchemaV2: customSchema,
  };
  const world = templateWorld(libraryWith([gatePassItem]));
  const { user } = await open("/org/21/letters/compose?template=gate-pass-1", { world });

  const vehicleInput = await screen.findByLabelText(/Vehicle number/);
  await user.click(screen.getByRole("button", { name: "Save to records" }));
  expect(await screen.findByText(/Fill in the required details before saving: Vehicle number/)).toBeVisible();
  await user.type(vehicleInput, "DXB-4421");
  const eqInput = screen.getByLabelText("Equipment (row 1)");
  await user.clear(eqInput);
  await user.type(eqInput, "Safety Harness");

  await user.click(screen.getByRole("button", { name: "Add row to Equipment list" }));
  await user.type(screen.getByLabelText("Equipment (row 2)"), "Helmet");
  await user.click(screen.getByRole("button", { name: "Move row 2 up" }));
  expect(screen.getByLabelText("Equipment (row 1)")).toHaveValue("Helmet");
  expect(screen.getByLabelText("Equipment (row 2)")).toHaveValue("Safety Harness");

  await waitFor(() => {
    const specText = lastSpec();
    expect(specText).toContain("DXB-4421");
    expect(specText).toContain("Safety Harness");
  });
});


test("searches customers when composing a letter and keeps the selected recipient", async () => {
  const { user } = await open("/org/21/letters/compose?letter=5", { saved: savedRow });
  const subject = await screen.findByLabelText("Subject");
  await user.clear(subject);
  await user.type(subject, "Unsaved subject");
  let searched = "";
  server.use(http.get(`${base}/organizations/:id/clients/search`, ({ request }) => {
    const params = new URL(request.url).searchParams;
    searched = params.get("q") ?? "";
    const client = { ...coreClient, id: 99, name: "Distant Customer", address: "Far Street", meta_json: {} };
    const data = params.get("id") === "99" || searched.toLowerCase().includes("distant") ? [client] : [];
    return HttpResponse.json({ data, total: data.length, limit: 50, offset: 0 });
  }));
  await user.click(await screen.findByRole("button", { name: "Customer" }));
  const picker = screen.getByRole("combobox", { name: /^Customer/ });
  await user.click(picker);
  await user.type(picker, "Distant");
  await waitFor(() => expect(searched).toBe("Distant"));
  await user.click(await screen.findByRole("option", { name: /Distant Customer/ }));
  expect(picker).toHaveValue("Distant Customer");
  expect(screen.getByLabelText("Address")).toHaveValue("Far Street");
  expect(screen.getByLabelText("Subject")).toHaveValue("Unsaved subject");
});
