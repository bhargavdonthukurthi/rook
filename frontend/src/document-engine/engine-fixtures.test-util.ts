import { readFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import {
  PDFDocument,
  PDFName,
  PDFRawStream,
  PDFRef,
  PDFStream,
  decodePDFRawStream,
} from "pdf-lib";
import type { Organization } from "../api/contracts";
import { documentPdfSpec } from "../features/documents/pdf";
import { newDocument } from "../features/documents/model";
import { resolveLetterVariables } from "../features/documents/templates/letter-variables";
import { emptyLibrary } from "../features/documents/templates/template-model";
import {
  effectiveSchema,
  emptyForm,
  letterDraft,
  resolveTemplate,
  toLetterValues,
} from "../features/letters/compose/compose-model";
import type { PdfDocumentSpec, PdfFonts, PdfTextShaper } from "./types";

/** Test-only builders shared by the engine's performance and byte-identity tests (never imported by production code). */
export const org = {
  id: 21,
  name: "Alpha Trading",
  currency: "AED",
  address: "1 Main St",
  meta_json: {},
} as unknown as Organization;

export async function loadFonts(): Promise<PdfFonts> {
  return {
    regular: new Uint8Array(await readFile("../assets/fonts/Inter.ttf")),
    bold: new Uint8Array(await readFile("public/fonts/documents/Inter-Bold-latin.woff")),
  };
}

/** The mock shaper the other PDF tests use: a fixed width per character and a 1 pixel picture. */
export const mockShaper: PdfTextShaper = {
  measure: (text, size) => text.length * size * 0.6,
  rasterize: async () => ({
    image: {
      format: "png",
      bytes: new Uint8Array(
        Buffer.from(
          "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aN1sAAAAASUVORK5CYII=",
          "base64",
        ),
      ),
    },
    width: 20,
    height: 10,
    baselineFromTop: 8,
    offsetX: 0,
  }),
};

export const SENTENCE =
  "We are pleased to confirm that your appointment as discussed will commence on the agreed date, subject to the terms of the attached policy and the usual conditions of service, which you should read carefully.";

export const paragraphs = (count: number, text = SENTENCE) =>
  Array.from({ length: count }, (_, i) => `<p>Paragraph ${i + 1}. ${text}</p>`).join("");

/** The spec the letter composer builds for a body (same path as the preview: starter, form, schema, draft, spec). */
export function letterSpec(
  bodyHtml: string,
  extra: { subject?: string; salutationHtml?: string; recipientName?: string } = {},
): PdfDocumentSpec {
  const template = resolveTemplate("s:starter-letter-offer", emptyLibrary())!;
  const form = {
    ...emptyForm(template.key, template, org, "2026-10-10"),
    recipientName: extra.recipientName ?? "Ada Lovelace",
    reference: "LTR-0001",
    bodyHtml,
    ...(extra.subject !== undefined ? { subject: extra.subject } : {}),
    ...(extra.salutationHtml !== undefined ? { salutationHtml: extra.salutationHtml } : {}),
  };
  const schema = effectiveSchema(template, form);
  const draft = letterDraft(org, form, template, schema);
  return documentPdfSpec(org, draft, undefined, resolveLetterVariables(toLetterValues(form, org)));
}

/** A plain invoice (table, totals, notes): no rich text. */
export function invoiceSpec(): PdfDocumentSpec {
  const draft = newDocument(org, "invoice", "2026-10-10");
  draft.reference = "INV-0001";
  draft.clientName = "Beta Contracting LLC";
  draft.clientAddress = "Office 4, Business Bay, Dubai";
  draft.taxPercent = 5;
  draft.notes = "Thank you for your business. Payment is due within the stated terms.";
  draft.items = Array.from({ length: 14 }, (_, i) => ({
    description: `Supply and install item number ${i + 1} including all fittings and testing`,
    quantity: i + 1,
    unitPrice: 12500 + i * 350,
    type: "standard" as const,
  }));
  return documentPdfSpec(org, draft);
}

/** A rich-text letter with bold, italic, underline, a list and a heading. */
export function richLetterSpec(): PdfDocumentSpec {
  return letterSpec(
    `<h2>Terms of appointment</h2><p>Dear team, <strong>please read</strong> the <em>following</em> and <u>sign below</u>. ${SENTENCE}</p>` +
      `<ul><li>First duty with a rather long description that wraps onto a second line of the page for sure</li><li>Second duty</li></ul>` +
      `<ol><li>Numbered one</li><li>Numbered <strong>two</strong></li></ol><p style="text-align:justify">${SENTENCE} ${SENTENCE}</p>` +
      `<p>A_very_long_unbroken_word_${"x".repeat(160)} and then the rest of the paragraph.</p>`,
  );
}

/** A bilingual letter: English with Arabic labels (needs the shaper), line breaks inside runs. */
export function bilingualLetterSpec(): PdfDocumentSpec {
  return letterSpec(
    `<p>Date / التاريخ: 10 October 2026</p><p>مرحبا بكم في شركتنا. ${SENTENCE}</p><p>Name / الاسم: Ada Lovelace<br>Role / الوظيفة: Engineer</p>`,
    { subject: "Offer / عرض عمل" },
  );
}

/**
 * SHA-256 of everything a PDF prints: every stream, decoded, in object order (page content, the embedded font programs,
 * images). The Info dictionary (its dates change on every save) is not a stream, so equal digests mean equal output.
 */
export async function pdfDigest(bytes: Uint8Array): Promise<string> {
  const doc = await PDFDocument.load(bytes);
  const hash = createHash("sha256");
  let streams = 0;
  for (const [ref, object] of doc.context.enumerateIndirectObjects()) {
    if (!(object instanceof PDFStream)) continue;
    streams++;
    hash.update(`${(ref as PDFRef).objectNumber}:`);
    const contents =
      object instanceof PDFRawStream
        ? decodePDFRawStream(object).decode()
        : object.getContents();
    hash.update(contents);
    const dict = object.dict;
    hash.update(String(dict.get(PDFName.of("Type"))) + String(dict.get(PDFName.of("Subtype"))));
  }
  return `${streams}:${hash.digest("hex")}`;
}

const WORDS =
  "agreement allowance annual approval attached benefit calendar candidate company confirm contract department designation director document effective employee employer entitlement extension first following general guidance holiday hours immediately including indicated information leave letter manager monthly notice obligations office offer payment performance period policy position probation procedure qualified receive reference regular relevant remuneration report requirement review salary schedule service signed statement subject submit supervisor terms termination training transfer verbal warning written".split(
    " ",
  );

/** Deterministic distinct paragraphs of about `chars` characters each (a seeded word picker, so every run prints the same text). */
export function variedParagraphs(count: number, chars = 100, seed = 7): string {
  let state = seed;
  const next = () => (state = (Math.imul(state, 1103515245) + 12345) >>> 0);
  const out: string[] = [];
  for (let i = 0; i < count; i++) {
    let line = "";
    while (line.length < chars) line += (line ? " " : "") + WORDS[next() % WORDS.length]!;
    out.push(`<p>${line.charAt(0).toUpperCase()}${line.slice(1)}.</p>`);
  }
  return out.join("");
}

/** SHA-256 of the decoded content stream of every page (the operators that draw the text, lines and images). */
export async function pageContentDigest(bytes: Uint8Array): Promise<string> {
  const doc = await PDFDocument.load(bytes);
  const hash = createHash("sha256");
  for (const page of doc.getPages()) {
    const contents = page.node.Contents();
    const refs = contents instanceof PDFStream ? [contents] : [];
    if (contents && !(contents instanceof PDFStream) && "size" in contents) {
      const array = contents as unknown as { size(): number; lookup(i: number): unknown };
      for (let i = 0; i < array.size(); i++) refs.push(array.lookup(i) as PDFStream);
    }
    for (const stream of refs)
      hash.update(
        stream instanceof PDFRawStream ? decodePDFRawStream(stream).decode() : stream.getContents(),
      );
    hash.update("|page|");
  }
  return `${doc.getPageCount()}:${hash.digest("hex")}`;
}
