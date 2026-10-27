import { useEffect, useState } from "react";
import { describe, it, expect, vi } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useForm, type UseFormReturn } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { documentFormSchema, formDefaults, type DocumentForm } from "./schemas";
import { newDocument } from "./model";
import { TemplateBuilderDialog } from "./template-builder-dialog";
import {
  ACCENT_SWATCHES,
  type DocumentTemplateConfig,
} from "./template-customization";
import type { Organization } from "../../api/contracts";

const organization = {
  id: 1,
  name: "Acme Corp",
  currency: "USD",
  meta_json: {},
} as unknown as Organization;

let latestForm: UseFormReturn<DocumentForm> | undefined;

function Harness({ onClose }: { onClose?: () => void }) {
  const [open, setOpen] = useState(false);
  const doc = newDocument({ id: 1, currency: "USD", meta_json: {} }, "quote");
  const form = useForm<DocumentForm>({
    resolver: zodResolver(documentFormSchema),
    defaultValues: formDefaults(doc),
  });
  useEffect(() => {
    latestForm = form;
  }, [form]);
  return (
    <>
      <button type="button" onClick={() => setOpen(true)}>
        Open studio
      </button>
      <TemplateBuilderDialog
        open={open}
        onOpenChange={(next) => {
          setOpen(next);
          if (!next) onClose?.();
        }}
        form={form}
        organization={organization}
        kind="quote"
      />
    </>
  );
}

async function openStudio() {
  const user = userEvent.setup();
  render(<Harness />);
  const opener = screen.getByRole("button", { name: "Open studio" });
  await user.click(opener);
  const dialog = await screen.findByRole("dialog", {
    name: "Document Template Studio",
  });
  return { user, opener, dialog };
}

describe("TemplateBuilderDialog", () => {
  it("renders nothing while closed", () => {
    render(<Harness />);
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("uses the shared Dialog (modal role, no hand-rolled fixed overlay) and restores focus on close", async () => {
    const { user, opener, dialog } = await openStudio();
    expect(dialog).toHaveClass("dialog-content", "dialog-full");
    // The old custom markup was a fixed inset-0 div; the shared Dialog owns positioning now.
    expect(document.querySelector('[class*="inset-0"]')).toBeNull();
    expect(document.querySelectorAll('[role="dialog"]')).toHaveLength(1);

    await user.keyboard("{Escape}");
    await waitFor(() =>
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument(),
    );
    await waitFor(() => expect(opener).toHaveFocus());
  });

  it("closes from Back to Editor without prompting when nothing changed", async () => {
    const { user, opener } = await openStudio();
    await user.click(screen.getByRole("button", { name: "Back to Editor" }));
    await waitFor(() =>
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument(),
    );
    expect(screen.queryByText("Discard changes?")).not.toBeInTheDocument();
    await waitFor(() => expect(opener).toHaveFocus());
  });

  it("exposes the six settings as real tabs with arrow-key navigation", async () => {
    const { user, dialog } = await openStudio();
    const tablist = within(dialog).getByRole("tablist", {
      name: "Template settings",
    });
    const tabs = within(tablist).getAllByRole("tab");
    expect(tabs.map((tab) => tab.textContent)).toEqual([
      "Sections",
      "Branding",
      "Titles",
      "Table",
      "Totals",
      "Stamps",
    ]);
    expect(tabs[0]).toHaveAttribute("aria-selected", "true");
    expect(within(dialog).getByRole("tabpanel")).toBeInTheDocument();

    tabs[0]!.focus();
    await user.keyboard("{ArrowRight}");
    expect(tabs[1]).toHaveAttribute("aria-selected", "true");
    expect(tabs[1]).toHaveFocus();
    expect(
      within(dialog).getByRole("group", { name: "Brand Accent Color" }),
    ).toBeInTheDocument();

    await user.keyboard("{End}");
    expect(tabs[5]).toHaveAttribute("aria-selected", "true");
    await user.keyboard("{ArrowRight}");
    // Roving focus wraps around to the first tab.
    expect(tabs[0]).toHaveAttribute("aria-selected", "true");
  });

  it("asks before discarding changes: Escape opens a prompt, Keep editing stays, Discard closes", async () => {
    const { user, dialog } = await openStudio();
    await user.click(within(dialog).getByRole("tab", { name: "Titles" }));
    const title = within(dialog).getByLabelText("Document Title Heading");
    await user.clear(title);
    await user.type(title, "PROFORMA");

    await user.keyboard("{Escape}");
    const prompt = await screen.findByRole("alertdialog", {
      name: "Discard changes?",
    });
    await user.click(
      within(prompt).getByRole("button", { name: "Keep editing" }),
    );
    await waitFor(() =>
      expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument(),
    );
    expect(
      screen.getByRole("dialog", { name: "Document Template Studio" }),
    ).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Back to Editor" }));
    const again = await screen.findByRole("alertdialog", {
      name: "Discard changes?",
    });
    await user.click(within(again).getByRole("button", { name: "Discard" }));
    await waitFor(() =>
      expect(
        screen.queryByRole("dialog", { name: "Document Template Studio" }),
      ).not.toBeInTheDocument(),
    );
    // Discarded edits never reach the form.
    expect(latestForm?.getValues("templateCustomization")).toBeFalsy();
  });

  it("applies the draft to the form without a discard prompt", async () => {
    const onClose = vi.fn();
    const user = userEvent.setup();
    render(<Harness onClose={onClose} />);
    await user.click(screen.getByRole("button", { name: "Open studio" }));
    const dialog = await screen.findByRole("dialog", {
      name: "Document Template Studio",
    });

    await user.click(within(dialog).getByRole("tab", { name: "Titles" }));
    const title = within(dialog).getByLabelText("Document Title Heading");
    await user.clear(title);
    await user.type(title, "PROFORMA");
    await user.click(
      within(dialog).getByRole("button", { name: "Apply to Document" }),
    );

    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
    expect(screen.queryByText("Discard changes?")).not.toBeInTheDocument();
    const saved = latestForm?.getValues("templateCustomization") as
      DocumentTemplateConfig | undefined;
    expect(saved?.documentTitle).toBe("PROFORMA");
    expect(saved?.blockOrder?.[0]).toBe("header");
  });

  it("labels every toggle and keeps the swatch and checkbox controls operable", async () => {
    const { user, dialog } = await openStudio();
    await user.click(within(dialog).getByRole("tab", { name: "Branding" }));

    const logo = within(dialog).getByLabelText("Show Company Logo");
    expect(logo).toBeChecked();
    await user.click(logo);
    expect(logo).not.toBeChecked();

    const navy = within(dialog).getByRole("button", { name: "Navy Blue" });
    expect(navy).toHaveAttribute("aria-pressed", "false");
    await user.click(navy);
    expect(navy).toHaveAttribute("aria-pressed", "true");
    expect(within(dialog).getByLabelText("Accent color hex value")).toHaveValue(
      ACCENT_SWATCHES.find((swatch) => swatch.label === "Navy Blue")?.hex,
    );
  });

  it("reorders and hides sections with keyboard-operable buttons", async () => {
    const { user, dialog } = await openStudio();
    const list = within(dialog).getByRole("list", {
      name: "Document sections",
    });
    const names = () =>
      within(list)
        .getAllByRole("listitem")
        .map((item) => item.querySelector(".tb-block-name span")?.textContent);
    expect(names().slice(0, 2)).toEqual([
      "Company Branding & From",
      "Document Details & Dates",
    ]);

    await user.click(
      within(list).getByRole("button", {
        name: "Move Company Branding & From down",
      }),
    );
    expect(names().slice(0, 2)).toEqual([
      "Document Details & Dates",
      "Company Branding & From",
    ]);
    expect(
      within(list).getByRole("button", {
        name: "Move Document Details & Dates up",
      }),
    ).toBeDisabled();

    await user.click(
      within(list).getByRole("button", {
        name: "Hide Project & Scope Reference",
      }),
    );
    expect(
      within(list).getByRole("button", {
        name: "Show Project & Scope Reference",
      }),
    ).toBeInTheDocument();
    expect(within(list).getByText("Hidden")).toBeInTheDocument();
  });
});
