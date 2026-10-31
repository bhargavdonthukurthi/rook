/* eslint-disable local/feature-policy -- the tests compare user-chosen document colours (user data, not theme colours) */
import { expect, test } from "vitest";
import type { Organization } from "../../../api/contracts";
import { documentDraft } from "../../../domain/document";
import { newDocument } from "../model";
import { formDefaults, formDraft } from "../schemas";
import { presetConfig } from "../template-customization";
import { designMatches, designState } from "./document-design";
import { emptyLibrary, type TemplateItem, type TemplateLibrary } from "./template-model";
import { valueOfStarter, valueOfTemplate } from "./template-value";
import { STARTERS } from "./template-model";

const org = { id: 21, name: "Alpha", currency: "AED", meta_json: {} } as unknown as Organization;
const item: TemplateItem = {
  id: "q1",
  name: "Site quote",
  kind: "quote",
  basePreset: "construction_subcontractor",
  overrides: {},
  updatedAt: "",
};
const library: TemplateLibrary = { ...emptyLibrary(), items: [item] };
const site = presetConfig("construction_subcontractor", "quote")!;
type Input = Parameters<typeof designState>[0];
/** The form holds the design as a plain record; the tests hand in typed configs. */
const state = (extra: Partial<Omit<Input, "customization">> & { customization?: object | null }) =>
  designState({
    kind: "quote",
    library,
    templateRef: null,
    pdfLayout: "letterhead",
    org,
    ...extra,
    customization: extra.customization as Record<string, unknown> | null | undefined,
  });

test("no saved design is the default design", () => {
  expect(state({}).kind).toBe("default");
  expect(state({ customization: null }).kind).toBe("default");
});

test("a design equal to the referenced template is that template, whatever the colour's spelling", () => {
  expect(state({ customization: site, templateRef: "q1" })).toEqual({ kind: "template", item });
  const spelled = { ...site, accentColor: site.accentColor.replace("#", "").toUpperCase() };
  expect(state({ customization: spelled, templateRef: "q1" }).kind).toBe("template");
});

test("a template that implies a page layout counts the layout, one that does not ignores it", () => {
  const withLayout: TemplateItem = { ...item, pdfLayout: "construction_subcontractor" };
  const lib = { ...library, items: [withLayout] };
  expect(
    state({ library: lib, customization: site, templateRef: "q1", pdfLayout: "construction_subcontractor" }).kind,
  ).toBe("template");
  expect(
    state({ library: lib, customization: site, templateRef: "q1", pdfLayout: "compact_clean" }).kind,
  ).toBe("custom");
  // Without an implied layout the document's own layout is not a difference.
  expect(state({ customization: site, templateRef: "q1", pdfLayout: "compact_clean" }).kind).toBe("template");
});

test("a template of the other kind or a deleted template is never matched", () => {
  const other: TemplateItem = { ...item, kind: "invoice" };
  // (This starter implies the construction page layout, so the layout is part of the match.)
  expect(
    state({
      library: { ...library, items: [other] },
      customization: site,
      templateRef: "q1",
      pdfLayout: "construction_subcontractor",
    }),
  ).toEqual({
    kind: "starter",
    starter: STARTERS.find((s) => s.id === "construction_subcontractor"),
  });
  const edited = { ...site, accentColor: "#123456" };
  // A reference to something gone leaves no source to reset to, even though the design came from a starter.
  expect(state({ customization: edited, templateRef: "gone" })).toEqual({ kind: "custom", source: null });
});

test("a design saved before references existed is a starter only when it equals it, otherwise custom with that starter to reset to", () => {
  expect(state({ customization: presetConfig("clean_minimal", "quote") }).kind).toBe("starter");
  const edited = { ...presetConfig("clean_minimal", "quote")!, documentTitle: "OFFER" };
  const custom = state({ customization: edited });
  expect(custom.kind).toBe("custom");
  expect(custom.kind === "custom" && custom.source?.type === "starter" && custom.source.starter.id).toBe("clean_minimal");
  expect(state({ customization: { accentColor: "#123456" } })).toEqual({ kind: "custom", source: null });
});

test("designMatches compares what prints, not the order blocks were hidden in", () => {
  const a = valueOfTemplate({ ...item, overrides: { hiddenBlocks: ["notes", "scope"] } });
  const b = { ...a, config: { ...a.config, hiddenBlocks: ["scope", "notes"] as typeof a.config.hiddenBlocks } };
  expect(designMatches(a, b, "quote")).toBe(true);
  expect(designMatches(a, valueOfStarter(STARTERS[0]!, "quote"), "quote")).toBe(false);
});

test("the template reference round-trips through the form and is only written when there is one", () => {
  const base = newDocument({ id: 21, currency: "AED", meta_json: {} }, "quote");
  const legacy = documentDraft({ ...base, metaJson: { keep: 1, template_customization: site } });
  expect(formDefaults(legacy).templateRef).toBeNull();
  expect(formDraft(legacy, formDefaults(legacy)).metaJson).not.toHaveProperty("template_ref");

  const linked = documentDraft({ ...base, metaJson: { template_ref: "q1", template_customization: site } });
  const form = formDefaults(linked);
  expect(form.templateRef).toBe("q1");
  expect(formDraft(linked, form).metaJson.template_ref).toBe("q1");
  // Choosing a starter clears it.
  expect(formDraft(linked, { ...form, templateRef: null }).metaJson).not.toHaveProperty("template_ref");
});
