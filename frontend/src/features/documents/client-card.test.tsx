import { describe, it, expect, vi } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { documentFormSchema, formDefaults } from "./schemas";
import { newDocument } from "./model";
import { ClientCard } from "./client-card";
import type { Client, Project } from "../../api/resource-schemas";

const mockClients: Client[] = [
  {
    id: 10,
    org_id: 1,
    name: "Acme Corp",
    email: "billing@acme.com",
    address: "123 Main St",
    created_at: "2026-01-01",
    meta_json: { display_name: "Acme Global", contact_name: "Alice" },
  },
];

const mockProjects: Project[] = [
  {
    id: 20,
    org_id: 1,
    client_id: 10,
    name: "Tower A Phase 1",
    status: "active",
    budget: 50000,
    created_at: "2026-01-01",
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
  it("renders client summary when a saved client is selected and allows switching to manual edit", () => {
    render(<TestWrapper initialClientId="10" />);

    expect(screen.getByText("Acme Corp")).toBeInTheDocument();
    expect(screen.getByText("billing@acme.com")).toBeInTheDocument();
    expect(screen.getByText("123 Main St")).toBeInTheDocument();

    const editBtn = screen.getByRole("button", {
      name: /edit these details for this invoice/i,
    });
    expect(editBtn).toBeInTheDocument();

    fireEvent.click(editBtn);

    expect(screen.getByLabelText(/client name/i)).toBeInTheDocument();
    expect(screen.getByLabelText(/client email/i)).toBeInTheDocument();
    expect(screen.getByLabelText(/client address/i)).toBeInTheDocument();

    const revertBtn = screen.getByRole("button", {
      name: /use saved client details/i,
    });
    expect(revertBtn).toBeInTheDocument();
  });

  it("adds PO number and custom fields via action chips", () => {
    render(<TestWrapper />);

    const addPoBtn = screen.getByRole("button", { name: /\+ add po number/i });
    fireEvent.click(addPoBtn);

    expect(screen.getByDisplayValue("PO number")).toBeInTheDocument();

    const addFieldBtn = screen.getByRole("button", { name: /\+ add field/i });
    fireEvent.click(addFieldBtn);

    const removeBtns = screen.getAllByRole("button", { name: /remove field/i });
    expect(removeBtns.length).toBeGreaterThanOrEqual(2);
  });
});
