import { useState } from "react";
import { describe, expect, it } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { chooseOption } from "../../../../test/select";
import type { Organization } from "../../../../api/contracts";
import {
  createDefaultTemplateSchema,
  type PageConfig,
  type TemplateLayoutSchema,
} from "../types/template-schema";
import { DocumentPanel } from "./document-panel";

const organization = { name: "Alpha Trading" } as unknown as Organization;

function Harness({
  onState,
  initial,
}: {
  onState: (schema: TemplateLayoutSchema) => void;
  initial: TemplateLayoutSchema;
}) {
  const [schema, setSchema] = useState(initial);
  const apply = (next: TemplateLayoutSchema) => {
    setSchema(next);
    onState(next);
  };
  return (
    <DocumentPanel
      schema={schema}
      readOnly={false}
      organization={organization}
      hasLogo
      onPageConfig={(patch: Partial<PageConfig>) =>
        apply({ ...schema, pageConfig: { ...schema.pageConfig, ...patch } })
      }
      onBrandConfig={() => {}}
    />
  );
}

describe("Document tab: page style", () => {
  it("starts on Standard for a design with no chrome and writes pageConfig.chrome only", async () => {
    const initial = createDefaultTemplateSchema("quote");
    let latest = initial;
    render(<Harness initial={initial} onState={(next) => (latest = next)} />);
    const user = userEvent.setup();
    const style = screen.getByRole("combobox", { name: "Page style" });
    expect(style).toHaveValue("Standard");
    expect(screen.getByText(/Standard prints the company header on the first page/)).toBeInTheDocument();
    await chooseOption(user, style, /^Classic/);
    expect(latest.pageConfig).toEqual({ ...initial.pageConfig, chrome: "classic" });
    expect(screen.getByRole("combobox", { name: "Page style" })).toHaveValue(
      "Classic (header and footer on every page)",
    );
    expect(screen.getByText(/Classic prints the company header and a rule on every page/)).toBeInTheDocument();
    await chooseOption(user, screen.getByRole("combobox", { name: "Page style" }), "Standard");
    expect(latest.pageConfig.chrome).toBe("standard");
  });

  it("shows Classic for a classic design and is disabled for a viewer", () => {
    const base = createDefaultTemplateSchema("quote");
    const initial = { ...base, pageConfig: { ...base.pageConfig, chrome: "classic" as const } };
    render(
      <DocumentPanel
        schema={initial}
        readOnly
        organization={organization}
        hasLogo
        onPageConfig={() => {}}
        onBrandConfig={() => {}}
      />,
    );
    const style = screen.getByRole("combobox", { name: "Page style" });
    expect(style).toHaveValue("Classic (header and footer on every page)");
    expect(style).toBeDisabled();
  });
});
