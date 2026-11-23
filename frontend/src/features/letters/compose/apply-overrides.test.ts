import { expect, test } from "vitest";
import { letterStarterFor } from "../../documents/templates/letter-starters";
import type { TemplateLayoutSchema } from "../../documents/templates/types/template-schema";
import {
  applyLetterOverrides,
  bodyBlockOf,
  salutationBlockOf,
  titleBlockOf,
} from "./apply-overrides";

const offer = () => letterStarterFor("offer")!.build();

test("replaces the body, salutation and subject and leaves the input untouched", () => {
  const schema = offer();
  const before = JSON.stringify(schema);
  const next = applyLetterOverrides(schema, {
    bodyHtml: "<p>New body</p>",
    salutationHtml: "<p>Hello,</p>",
    subject: "Our offer",
  });
  expect(bodyBlockOf(next)?.contentHtml).toBe("<p>New body</p>");
  expect(salutationBlockOf(next)?.contentHtml).toBe("<p>Hello,</p>");
  expect(titleBlockOf(next)?.title).toBe("Our offer");
  expect(JSON.stringify(schema)).toBe(before);
  expect(next).not.toBe(schema);
});

test("a field left out keeps the template's own text", () => {
  const schema = offer();
  const next = applyLetterOverrides(schema, { bodyHtml: "<p>x</p>" });
  expect(salutationBlockOf(next)?.contentHtml).toBe(
    salutationBlockOf(schema)?.contentHtml,
  );
  expect(titleBlockOf(next)?.title).toBe("Offer of Employment");
  expect(applyLetterOverrides(schema, {})).toEqual(schema);
});

test("an empty reference hides the Ref badge; a filled one changes nothing", () => {
  const schema = offer();
  expect(
    titleBlockOf(applyLetterOverrides(schema, { reference: "  " }))
      ?.showReferenceBadge,
  ).toBe(false);
  expect(
    titleBlockOf(applyLetterOverrides(schema, { reference: "LTR-1" }))
      ?.showReferenceBadge,
  ).toBe(true);
});

test("a template without the starter ids edits its last rich-text block as the body", () => {
  const schema = offer();
  for (const row of schema.rows)
    for (const column of row.columns)
      if (column.block.type === "rich_text_section")
        column.block.id = `own_${column.block.id}`;
  expect(salutationBlockOf(schema)).toBeUndefined();
  const next = applyLetterOverrides(schema, {
    bodyHtml: "<p>Body</p>",
    salutationHtml: "<p>ignored</p>",
  });
  expect(bodyBlockOf(next)?.contentHtml).toBe("<p>Body</p>");
  // The earlier rich-text block (the old salutation) is untouched.
  const rich = next.rows
    .flatMap((row) => row.columns)
    .filter((column) => column.block.type === "rich_text_section");
  expect(rich).toHaveLength(2);
  expect(JSON.stringify(rich[0])).toContain("Dear");
});

test("a template with no rich-text block gets a body row above the signature", () => {
  const schema: TemplateLayoutSchema = offer();
  schema.rows = schema.rows.filter(
    (row) => !row.columns.some((c) => c.block.type === "rich_text_section"),
  );
  expect(bodyBlockOf(schema)).toBeUndefined();
  const next = applyLetterOverrides(schema, { bodyHtml: "<p>Typed</p>" });
  expect(bodyBlockOf(next)?.contentHtml).toBe("<p>Typed</p>");
  const types = next.rows.map((row) => row.columns[0]!.block.type);
  expect(types.indexOf("rich_text_section")).toBe(
    types.indexOf("signature_matrix") - 1,
  );
});

test("without a title block the subject is ignored", () => {
  const schema = offer();
  schema.rows = schema.rows.filter(
    (row) => !row.columns.some((c) => c.block.type === "document_title"),
  );
  expect(() => applyLetterOverrides(schema, { subject: "S" })).not.toThrow();
});
