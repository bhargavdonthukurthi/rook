import { describe, it, expect } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { documentFormSchema, formDefaults } from "./schemas";
import { newDocument } from "./model";
import { ClientCard } from "./client-card";
import type { Client, Project } from "../../api/resource-schemas";

const mockClients: Client[] = [
  {
    id: 10,
    name: "Acme Corp",
    contact_name: "Alice",
    email: "billing@acme.com",
    phone: "123456789",
    address: "123 Main St",
    industry: "Tech",
    website: "https://acme.com",
    notes: "",
    tax_id: "29ABCDE1234F1Z5",
    status: "active",
    created_at: "2026-01-01",
    updated_at: "2026-01-01",
    meta_json: { display_name: "Acme Global", contact_name: "Alice" },
  },
];

const mockProjects: Project[] = [
  {
    id: 20,
    org_id: 1,
    client_id: 10,
    name: "Tower A Phase 1",
    tagline: "",
    contract_value: 50000,
    status: "active",
    start_date: "2026-01-01",
    meta_json: {},
  },
];

function TestWrapper({
  initialClientId = "",
  initialProject = "",
  locked = false,
}: {
  initialClientId?: string;
  initialProject?: string;
  locked?: boolean;
}) {
  const doc = newDocument({ id: 1, currency: "USD", meta_json: {} }, "invoice");
  const form = useForm({
    resolver: zodResolver(documentFormSchema),
    defaultValues: {
      ...formDefaults(doc),
      clientId: initialClientId,
      clientName: initialClientId ? "Acme Corp" : "",
      clientEmail: initialClientId ? "billing@acme.com" : "",
      clientAddress: initialClientId ? "123 Main St" : "",
      project: initialProject,
      projectId: initialProject ? "20" : "",
    },
  });

  return (
    <ClientCard
      form={form}
      locked={locked}
      clients={mockClients}
      projects={mockProjects}
      hasClientsModule={true}
      hasProjectsModule={true}
    />
  );
}

describe("ClientCard", () => {
  it("renders client summary when a saved client is selected and updates manual fields", () => {
    render(<TestWrapper initialClientId="10" />);

    expect(screen.getAllByText("Acme Corp").length).toBeGreaterThanOrEqual(1);
    expect(
      screen.getAllByText("billing@acme.com").length,
    ).toBeGreaterThanOrEqual(1);
    fireEvent.click(screen.getByRole("button", { name: "Edit details" }));
    expect(screen.getByLabelText(/client \/ business name/i)).toHaveValue(
      "Acme Corp",
    );
    expect(screen.getByLabelText(/client email/i)).toHaveValue(
      "billing@acme.com",
    );
    expect(screen.getByLabelText(/billing address/i)).toHaveValue(
      "123 Main St",
    );

    fireEvent.change(screen.getByLabelText(/client \/ business name/i), {
      target: { value: "Document-specific customer" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Done / Collapse" }));
    expect(screen.getByText("Document-specific customer")).toBeInTheDocument();
    fireEvent.click(
      screen.getByRole("button", { name: "Remove selected client" }),
    );
    expect(screen.getByLabelText(/client \/ business name/i)).toHaveValue(
      "Document-specific customer",
    );
    expect(screen.getByRole("combobox")).toHaveValue("");
  });

  it("copies the saved client's tax number into the document and lets the document override it", async () => {
    const user = userEvent.setup();
    render(<TestWrapper />);
    await user.click(screen.getByRole("combobox"));
    await user.click(screen.getByRole("option", { name: /acme corp/i }));
    expect(screen.getByLabelText(/client tax number/i)).toHaveValue(
      "29ABCDE1234F1Z5",
    );
    fireEvent.change(screen.getByLabelText(/client tax number/i), {
      target: { value: "TRN-OVERRIDE" },
    });
    expect(screen.getByLabelText(/client tax number/i)).toHaveValue(
      "TRN-OVERRIDE",
    );
  });

  it("adds PO number and custom fields via action chips", () => {
    render(<TestWrapper />);

    const addPoBtn = screen.getByRole("button", { name: /add po # \/ field/i });
    fireEvent.click(addPoBtn);

    expect(screen.getByDisplayValue("PO Number")).toBeInTheDocument();

    const addFieldBtn = screen.getByRole("button", {
      name: /add po # \/ field/i,
    });
    fireEvent.click(addFieldBtn);

    const removeBtns = screen.getAllByRole("button", { name: /remove field/i });
    expect(removeBtns.length).toBeGreaterThanOrEqual(2);
  });
});
