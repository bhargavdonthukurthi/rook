import { parseSpreadsheetWorker } from "../../src/import-engine";
import { renderPdf } from "../../src/document-engine";
import { createBrowserTextShaper } from "../../src/document-engine/browser-text-shaper";
// Test-only harness for built worker/PDF entry points; never referenced by production bootstrap.
const root = document.body;
const output = document.createElement("pre");
output.setAttribute("role", "status");
root.append(output);
const input = document.createElement("input");
input.type = "file";
input.setAttribute("aria-label", "Spreadsheet");
root.append(input);
input.addEventListener("change", () => {
  void (async () => {
    const file = input.files?.[0];
    if (!file) return;
    try {
      output.textContent = JSON.stringify(
        await parseSpreadsheetWorker(
          file.name,
          new Uint8Array(await file.arrayBuffer()),
        ),
      );
    } catch (e) {
      output.textContent = e instanceof Error ? e.message : "Import failed";
    }
  })();
});
const cancel = document.createElement("button");
cancel.textContent = "Cancel import";
root.append(cancel);
cancel.addEventListener("click", () => {
  void (async () => {
    const controller = new AbortController();
    const result = parseSpreadsheetWorker(
      "cancel.csv",
      new TextEncoder().encode("Item,Amount\nWork,1"),
      { signal: controller.signal },
    );
    controller.abort();
    try {
      await result;
      output.textContent = "Unexpected result";
    } catch (e) {
      output.textContent = e instanceof DOMException ? e.name : "Error";
    }
  })();
});
const pdf = document.createElement("button");
pdf.textContent = "Render Arabic PDF";
root.append(pdf);
pdf.addEventListener("click", () => {
  void (async () => {
    try {
      const regular = new Uint8Array(
          await (await fetch("/fonts/documents/Inter.ttf")).arrayBuffer(),
        ),
        arabic = new Uint8Array(
          await (
            await fetch("/fonts/documents/NotoNaskhArabic-Regular.ttf")
          ).arrayBuffer(),
        );
      const shaper = await createBrowserTextShaper(arabic);
      const spec = {
        orgId: 1,
        title: "INVOICE",
        reference: "INV-Arabic",
        branding: {
          orgId: 1,
          name: "شركة الاختبار العربية",
          details: ["اختبار التشكيل: مُحَمَّد"],
        },
        fonts: { regular, arabic },
        blocks: [{ type: "text" as const, text: "أهلاً وسهلاً بكم في شركتنا" }],
        shaper,
      };
      const blob = await renderPdf(spec);
      shaper.dispose();
      const url = URL.createObjectURL(blob),
        link = document.createElement("a");
      link.href = url;
      link.download = "arabic-native.pdf";
      link.textContent = "Download Arabic PDF";
      root.append(link);
      output.textContent = String(blob.size);
      link.addEventListener("click", () =>
        window.setTimeout(() => URL.revokeObjectURL(url), 1000),
      );
    } catch (e) {
      output.textContent = e instanceof Error ? e.message : "PDF failed";
    }
  })();
});
