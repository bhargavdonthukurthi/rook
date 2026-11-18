import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import type { Organization } from "../../../../api/contracts";
import {
  AtomicBlockRenderer,
  imageBlockUrl,
  type BlockRenderContext,
} from "./atomic-blocks";
import { newBlock } from "../layout-ops";
import { createDefaultTemplateSchema, type TemplateBlock } from "../types/template-schema";

const brand = createDefaultTemplateSchema("quote").brandConfig;
const ctx = (organization?: Partial<Organization>): BlockRenderContext => ({
  brand,
  organization: organization as Organization | undefined,
});
const show = (block: TemplateBlock, organization?: Partial<Organization>) =>
  render(<AtomicBlockRenderer block={block} context={ctx(organization)} />);

describe("free-form blocks on the canvas", () => {
  it("a text block shows its text with variables filled, level and alignment", () => {
    const { container } = show(
      {
        ...newBlock("text"),
        id: "t",
        text: "Quote for {{company.name}}",
        level: "h1",
        align: "right",
        italic: true,
        color: "muted",
      } as TemplateBlock,
      { name: "Acme Ltd" },
    );
    const node = container.querySelector(".doc-text-block") as HTMLElement;
    expect(node.textContent).toBe("Quote for Acme Ltd");
    expect(node.dataset.level).toBe("h1");
    expect(node.style.textAlign).toBe("right");
    expect(node.style.fontStyle).toBe("italic");
    expect(node.style.fontWeight).toBe("700");
  });

  it("an empty text block shows a hint, a paragraph is regular weight", () => {
    const { container } = show({ ...newBlock("text"), id: "t", text: "" } as TemplateBlock);
    expect(screen.getByText("Empty text")).toBeInTheDocument();
    expect((container.querySelector(".doc-text-block") as HTMLElement).style.fontWeight).toBe("400");
  });

  it("an image block shows the organization picture, or a placeholder frame when it has none", () => {
    const block = {
      ...newBlock("image"),
      id: "i",
      source: "stamp",
      size: "small",
      align: "center",
    } as TemplateBlock;
    const { container, unmount } = show(block, { stamp_url: "https://x.test/stamp.png" });
    const img = container.querySelector("img")!;
    expect(img.getAttribute("src")).toBe("https://x.test/stamp.png");
    expect(img.getAttribute("alt")).toBe("Company stamp");
    expect(
      (container.querySelector(".doc-image-block") as HTMLElement).style.justifyContent,
    ).toBe("center");
    unmount();
    show(block, {});
    expect(screen.getByRole("img", { name: "Company stamp (not set)" })).toBeInTheDocument();
  });

  it("image sources map to the organization asset fields", () => {
    const org = { logo_url: "l", letterhead_url: "h", stamp_url: "s", signature_url: "g" } as Partial<Organization>;
    for (const [source, url] of [
      ["logo", "l"],
      ["letterhead", "h"],
      ["stamp", "s"],
      ["signature", "g"],
    ] as const)
      expect(imageBlockUrl({ type: "image", id: "i", source }, org as Organization)).toBe(url);
    expect(imageBlockUrl({ type: "image", id: "i", source: "logo" }, undefined)).toBeNull();
  });

  it("a divider is a rule with its thickness and spacing; a spacer takes its height", () => {
    const rule = show({ type: "divider", id: "d", thickness: 2, spacingMm: 5, color: "danger" })
      .container.querySelector(".doc-divider-block") as HTMLElement;
    expect(rule.getAttribute("role")).toBe("separator");
    expect(rule.style.borderTop).toContain("2pt");
    expect(rule.style.marginTop).toBe("5mm");
    expect(rule.style.marginBottom).toBe("5mm");
    const gap = show({ type: "spacer", id: "s", heightMm: 12 }).container.querySelector(
      ".doc-spacer-block",
    ) as HTMLElement;
    expect(gap.style.height).toBe("12mm");
  });
});
