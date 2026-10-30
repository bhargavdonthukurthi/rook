import { describe, it, expect } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { chooseOption } from "../../test/select";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { documentFormSchema, formDefaults } from "./schemas";
import { newDocument } from "./model";
import { LetterheadTemplateCard } from "./letterhead-template-card";
import type { Organization } from "../../api/contracts";

function TestWrapper({
  letterheadUrl = "",
  initialLayout = "letterhead",
}: {
  letterheadUrl?: string;
  initialLayout?: string;
}) {
  const doc = newDocument({ id: 1, currency: "USD", meta_json: {} }, "invoice");
  const form = useForm({
    resolver: zodResolver(documentFormSchema),
    defaultValues: {
      ...formDefaults(doc),
      pdfLayout: initialLayout,
      showSubtotal: true,
    },
  });

  const org: Organization = {
    id: 1,
    name: "Acme Corp",
    currency: "USD",
    meta_json: {},
    letterhead_url: letterheadUrl,
    logo_url: "",
  } as unknown as Organization;

  return <LetterheadTemplateCard form={form} organization={org} />;
}

describe("LetterheadTemplateCard", () => {
  it("renders letterhead layout option and shows fallback note when no letterhead is uploaded", () => {
    render(<TestWrapper letterheadUrl="" initialLayout="letterhead" />);

    expect(screen.getByText("PDF Template & Letterhead")).toBeInTheDocument();
    expect(
      screen.getByText(/falls back to the modern layout until one is uploaded/i),
    ).toBeInTheDocument();
  });

  it("shows active official letterhead badge when letterheadUrl is present", () => {
    render(
      <TestWrapper
        letterheadUrl="https://storage.example.com/letterhead.png"
        initialLayout="letterhead"
      />,
    );

    expect(
      screen.getByText(/using official company letterhead/i),
    ).toBeInTheDocument();
  });

  it("switches to modern template and updates contextual description", async () => {
    const user = userEvent.setup();
    render(<TestWrapper letterheadUrl="" initialLayout="letterhead" />);

    const select = screen.getByLabelText(/pdf template/i);
    await chooseOption(user, select, /^Clean Modern/);

    expect(
      screen.getByText(/renders your name, logo, and contact details directly/i),
    ).toBeInTheDocument();
  });

  it("toggles hide table headers in PDF option", () => {
    render(<TestWrapper letterheadUrl="" initialLayout="letterhead" />);

    const checkbox = screen.getByLabelText(/hide table headers in pdf/i);
    expect(checkbox).not.toBeChecked();

    fireEvent.click(checkbox);
    expect(checkbox).toBeChecked();
  });
});
