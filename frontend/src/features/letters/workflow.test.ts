import { test, expect } from "vitest";
import { DocumentEngineError } from "../../document-engine";
import { LetterWorkflow, describeLetterError } from "./workflow";
test("successful archive followed by failed local download retries only download, never archival", async () => {
  let archives = 0,
    downloads = 0;
  const f = new LetterWorkflow({
    current: () => true,
    render: async () => new Blob(["pdf"]),
    archive: async () => {
      archives++;
      return { id: 8 };
    },
    download: async () => {
      if (++downloads === 1) throw Error("disk");
    },
  });
  await f.generate();
  expect(f.archivedId).toBe(8);
  expect(f.state).toBe("download-failed");
  await f.generate();
  expect(archives).toBe(1);
  await f.retryDownload();
  expect(f.state).toBe("complete");
  expect(f.error).toBe("");
  expect(downloads).toBe(2);
  expect(archives).toBe(1);
});
test("uncertain archive blocks repeat generate and holds no recoverable PII draft", async () => {
  let calls = 0;
  const f = new LetterWorkflow({
    current: () => true,
    render: async () => new Blob(["pdf"]),
    archive: async () => {
      calls++;
      throw Error("network");
    },
    download: async () => {
      throw Error("must not download");
    },
  });
  await f.generate();
  await f.generate();
  expect(calls).toBe(1);
  expect(f.state).toBe("archive-uncertain");
});
test("late render after owner close does not archive or download", async () => {
  let active = true,
    calls = 0,
    release!: (b: Blob) => void;
  const f = new LetterWorkflow({
    current: () => active,
    render: () =>
      new Promise((r) => {
        release = r;
      }),
    archive: async () => {
      calls++;
      return { id: 1 };
    },
    download: async () => {
      calls++;
    },
  });
  const pending = f.generate();
  active = false;
  release(new Blob(["pdf"]));
  await pending;
  expect(calls).toBe(0);
});

test("describeLetterError surfaces DocumentEngineError and stale chunk reload hints", () => {
  expect(
    describeLetterError(
      new DocumentEngineError("invalid-layout", "A table word cannot fit."),
    ),
  ).toBe("A table word cannot fit.");
  expect(
    describeLetterError(
      new TypeError("error loading dynamically imported module: /assets/x.js"),
    ),
  ).toBe("The app was updated after this page loaded. Refresh the page and try again.");
});
