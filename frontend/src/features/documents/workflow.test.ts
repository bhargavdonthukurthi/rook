import { it, expect } from "vitest";
import { DocumentWorkflow } from "./workflow";
import { newDocument, documentRowSchema } from "./model";
const draft = newDocument(
  { id: 21, currency: "USD", meta_json: {} },
  "invoice",
  "2026-10-10",
);
const saved = documentRowSchema.parse({
  id: 8,
  org_id: 21,
  kind: "invoice",
  status: "draft",
  reference: "INV8",
  recipient: "Client",
  issue_date: "2026-10-10",
  currency: "USD",
});
it("adopts saved and issued record after PDF failure and retry does only PDF", async () => {
  let creates = 0,
    statuses = 0,
    uploads = 0;
  const w = new DocumentWorkflow({
    save: async () => {
      creates++;
      return saved;
    },
    status: async () => {
      statuses++;
      return { ...saved, status: "approved" };
    },
    pdf: async (r) => {
      uploads++;
      if (uploads === 1) throw Error("upload failed");
      return { ...r, storage_key: "key" };
    },
    current: () => true,
  });
  const result = await w.save(draft, null, "issue", true);
  expect(result.step).toBe("pdf");
  expect(w.saved?.id).toBe(8);
  expect(w.saved?.status).toBe("approved");
  await w.retry();
  expect([creates, statuses, uploads]).toEqual([1, 1, 2]);
});
it("member submits via save pending_approval and does not call status or PDF", async () => {
  let actual = "";
  const w = new DocumentWorkflow({
    save: async (d) => {
      actual = d.status;
      return { ...saved, status: d.status };
    },
    status: async () => {
      throw Error("member PATCH prohibited");
    },
    pdf: async () => {
      throw Error("member PDF prohibited");
    },
    current: () => true,
  });
  expect((await w.save(draft, null, "issue", false)).step).toBe("complete");
  expect(actual).toBe("pending_approval");
});
it("retains saved draft and retries transition only after issue failure", async () => {
  let saves = 0,
    statuses = 0;
  const w = new DocumentWorkflow({
    save: async () => {
      saves++;
      return saved;
    },
    status: async () => {
      if (++statuses === 1) throw Error("denied");
      return { ...saved, status: "approved" };
    },
    pdf: async (r) => r,
    current: () => true,
  });
  expect((await w.save(draft, null, "issue", true)).step).toBe("status");
  await w.retry();
  expect(saves).toBe(1);
  expect(statuses).toBe(2);
});
it("stops old-context workflow before transition and adoption", async () => {
  let active = true,
    transition = 0;
  const w = new DocumentWorkflow({
    save: async () => {
      active = false;
      return saved;
    },
    status: async () => {
      transition++;
      return saved;
    },
    pdf: async (r) => r,
    current: () => active,
  });
  expect((await w.save(draft, null, "issue", true)).step).toBe("inactive");
  expect(w.saved).toBeNull();
  expect(transition).toBe(0);
});
it("refuses a fresh persistence action while an unfinished PDF step exists", async () => {
  let writes = 0;
  const w = new DocumentWorkflow({
    save: async () => {
      writes++;
      return saved;
    },
    status: async () => ({ ...saved, status: "approved" }),
    pdf: async () => {
      throw Error("PDF failed");
    },
    current: () => true,
  });
  await w.save(draft, null, "issue", true);
  expect((await w.save(draft, null, "issue", true)).step).toBe("pdf");
  expect(writes).toBe(1);
});

it("explicit continued editing abandons only unfinished work and updates the saved identity", async () => {
  const ids: (number | null)[] = [];
  const w = new DocumentWorkflow({
    save: async (d) => {
      ids.push(d.id);
      return saved;
    },
    status: async () => ({ ...saved, status: "approved" }),
    pdf: async () => {
      throw Error("PDF failed");
    },
    current: () => true,
  });
  await w.save(draft, null, "issue", true);
  expect(w.continueEditing()).toBe(true);
  expect(w.saved?.id).toBe(8);
  await w.save({ ...draft, id: 8, status: "approved" }, "v2", "changes", true);
  expect(ids).toEqual([null, 8]);
});
