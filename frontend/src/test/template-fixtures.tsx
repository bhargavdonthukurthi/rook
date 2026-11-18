import { vi } from "vitest";
import { http, HttpResponse } from "msw";
import { base, server } from "./identity-fixtures";
import { coreOrg, coreSetup } from "./core-fixtures";
import type { Role } from "../api/contracts";
import { presetConfig, type DocumentTemplateConfig } from "../features/documents/template-customization";
import { migrateLegacyTemplateToV2 } from "../features/documents/templates/template-migration";
import { createTemplate } from "../features/documents/templates/template-model";
import {
  emptyLibrary,
  writeLibrary,
  type TemplateItem,
  type TemplateKind,
  type TemplateLibrary,
} from "../features/documents/templates/template-model";

/**
 * A stateful mock of the organization record for the document template screens: the library lives in `meta_json`,
 * a PUT replaces it and the next GET returns it, so a save really changes what the screen reads back.
 */
export type TemplateWorld = {
  meta: Record<string, unknown>;
  /** Bodies of every organization update the screen sent. */
  puts: Record<string, unknown>[];
  /** Status the next PUTs answer with; anything but 200 refuses the save. */
  putStatus: number;
  extra: Record<string, unknown>;
};

export function templateWorld(
  library: TemplateLibrary = emptyLibrary(),
  extra: Record<string, unknown> = {},
): TemplateWorld {
  return {
    meta: writeLibrary({ unknown: { keep: 1 } }, library),
    puts: [],
    putStatus: 200,
    extra,
  };
}

/** The organization a template screen is opened for: Alpha (id 21) without a logo unless `extra` brings one. */
function orgOf(world: TemplateWorld) {
  const { logo_url: _logo, signature_url: _signature, ...rest } = coreOrg;
  void _logo;
  void _signature;
  return {
    ...rest,
    currency: "AED",
    name: "Alpha Trading",
    ...world.extra,
    get meta_json() {
      return world.meta;
    },
  };
}

export const ALL_DOCUMENT_MODULES = ["clients", "projects", "invoices", "quotes"];

export async function setupTemplates(
  path: string,
  {
    world = templateWorld(),
    role = "owner",
    modules = ALL_DOCUMENT_MODULES,
  }: { world?: TemplateWorld; role?: Role; modules?: string[] } = {},
) {
  server.use(
    http.put(`${base}/organizations/:id`, async ({ request }) => {
      const body = (await request.json()) as Record<string, unknown>;
      world.puts.push(body);
      if (world.putStatus !== 200)
        return HttpResponse.json(
          { detail: "meta_json must be at most 16384 bytes" },
          { status: world.putStatus },
        );
      world.meta = body.meta_json as Record<string, unknown>;
      return HttpResponse.json(orgOf(world));
    }),
  );
  const view = await coreSetup(path, role, modules, orgOf(world));
  return { ...view, world };
}

/** `window.matchMedia` for a given viewport width: only min-width queries are evaluated. */
export function setViewport(width: number) {
  window.matchMedia = ((query: string) => {
    const min = /\(min-width:\s*(\d+)px\)/.exec(query);
    return {
      matches: min ? width >= Number(min[1]) : false,
      media: query,
      onchange: null,
      addListener: () => undefined,
      removeListener: () => undefined,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
      dispatchEvent: () => true,
    };
  }) as typeof window.matchMedia;
}

/** Counting stand-ins for the object URL functions jsdom does not have. */
export function stubObjectUrls() {
  let next = 0;
  const create = vi.fn(() => `blob:preview-${++next}`);
  const revoke = vi.fn();
  Object.defineProperty(URL, "createObjectURL", { value: create, configurable: true });
  Object.defineProperty(URL, "revokeObjectURL", { value: revoke, configurable: true });
  return { create, revoke };
}

/**
 * A library template. `designId` is a built-in design (an unknown id falls back to the kind's default design). Passing
 * `overrides` instead builds the canvas the old flat settings migrate to (`basePreset` is then a legacy preset id).
 */
export function templateItem(
  id: string,
  name: string,
  kind: TemplateKind = "quote",
  designId = "",
  overrides: Partial<DocumentTemplateConfig> | undefined = undefined,
  pdfLayout?: string,
): TemplateItem {
  const base = createTemplate(name, kind, designId, {
    id,
    now: "2026-10-01T00:00:00.000Z",
    ...(pdfLayout ? { pdfLayout } : {}),
  });
  if (!overrides) return base;
  return {
    ...base,
    layoutSchemaV2: migrateLegacyTemplateToV2(
      { ...(presetConfig(designId, kind) ?? {}), ...overrides },
      kind,
    ),
  };
}

export function libraryWith(
  items: TemplateItem[],
  defaultByKind: TemplateLibrary["defaultByKind"] = {},
): TemplateLibrary {
  return { v: 1, defaultByKind, items };
}
