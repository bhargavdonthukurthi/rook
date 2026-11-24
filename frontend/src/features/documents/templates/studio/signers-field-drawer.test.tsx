/* eslint-disable local/feature-policy -- the tests type and compare user-chosen document colours (user data, not theme colours) */
import { render, screen, fireEvent, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { chooseOption } from "../../../../test/select";
import { SignersFieldDrawer } from "./signers-field-drawer";
import {
  SignatureMatrixBlockView,
  type BlockRenderContext,
} from "../canvas/atomic-blocks";
import type { SignatureMatrixBlock } from "../types/template-schema";

describe("SignersFieldDrawer", () => {
  it("renders signers selector and available field tokens", () => {
    const onAddField = vi.fn();
    render(
      <SignersFieldDrawer
        signers={[
          { id: "s1", name: "Al Rook (Subcontractor)", role: "subcontractor" },
          {
            id: "s2",
            name: "Arabtec (Main Contractor)",
            role: "main_contractor",
          },
        ]}
        selectedSignerId="s1"
        onSelectSigner={vi.fn()}
        onAddField={onAddField}
      />,
    );

    expect(screen.getByText("Signers and fields")).toBeInTheDocument();
    expect(screen.getByText("Signature")).toBeInTheDocument();
    expect(screen.getByText("Initials")).toBeInTheDocument();
    expect(screen.getByText("Date Signed")).toBeInTheDocument();
    expect(screen.getByText("Full Name")).toBeInTheDocument();
    expect(screen.getByText("Email Address")).toBeInTheDocument();
    expect(screen.getByText("Title")).toBeInTheDocument();
    expect(screen.getByText("Company")).toBeInTheDocument();
    expect(screen.getByText("Textbox")).toBeInTheDocument();
    expect(screen.getByText("Checkbox")).toBeInTheDocument();

    fireEvent.click(screen.getByText("Signature"));
    expect(onAddField).toHaveBeenCalledWith("signature", "s1");

    fireEvent.click(screen.getByText("Date Signed"));
    expect(onAddField).toHaveBeenCalledWith("date_signed", "s1");
  });

  it("calls onSelectSigner when a different signer is chosen", async () => {
    const user = userEvent.setup();
    const onSelect = vi.fn();
    render(
      <SignersFieldDrawer
        signers={[
          { id: "s1", name: "Robbi Darwis (Me)", role: "author" },
          { id: "s2", name: "Olivia Brown", role: "client" },
        ]}
        selectedSignerId="s1"
        onSelectSigner={onSelect}
        onAddField={vi.fn()}
      />,
    );

    const select = screen.getByRole("combobox", { name: /signer/i });
    await chooseOption(user, select, "Olivia Brown");
    expect(onSelect).toHaveBeenCalledWith("s2");
  });

  it("handles close button and add signers action", () => {
    const onClose = vi.fn();
    const onAddSigner = vi.fn();
    render(
      <SignersFieldDrawer
        signers={[{ id: "s1", name: "Robbi Darwis", role: "author" }]}
        selectedSignerId="s1"
        onSelectSigner={vi.fn()}
        onAddField={vi.fn()}
        onClose={onClose}
        onAddSigner={onAddSigner}
      />,
    );

    const closeBtn = screen.getByRole("button", { name: /close/i });
    fireEvent.click(closeBtn);
    expect(onClose).toHaveBeenCalled();

    const addSignerBtn = screen.getByRole("button", { name: /add.*signer/i });
    fireEvent.click(addSignerBtn);
    expect(onAddSigner).toHaveBeenCalled();
  });
});

describe("SignatureMatrixBlockView", () => {
  const sampleBlock: SignatureMatrixBlock = {
    type: "signature_matrix",
    id: "sig-block-1",
    columns: [
      {
        label: "Prepared By (Subcontractor)",
        name: "Al Rook",
        designation: "Managing Director",
        date: true,
        stamp: true,
      },
      {
        label: "Approved By (Main Contractor)",
        name: "Arabtec Construction",
        designation: "Project Manager",
        date: true,
        stamp: false,
      },
    ],
  };

  const dummyContext: BlockRenderContext = {
    brand: {
      accentColor: "#0284C7",
      secondaryTintColor: "#F8FAFC",
      headerLayout: "bilingual_3col",
      showLogo: true,
      showArabicName: false,
      showTagline: false,
      showContactDetails: false,
      showTrn: false,
      trnLabel: "TRN:",
      showCrn: false,
      crnLabel: "CRN:",
    },
  };

  it("renders signature matrix with interactive active bounding box and badges", () => {
    const { container } = render(
      <SignatureMatrixBlockView block={sampleBlock} context={dummyContext} />,
    );

    // Initial state: first slot is active
    const boundingBoxes = container.querySelectorAll(".sig-bounding-box");
    expect(boundingBoxes).toHaveLength(2);
    const firstBox = boundingBoxes[0];
    const secondBox = boundingBoxes[1];
    expect(firstBox).toBeDefined();
    expect(secondBox).toBeDefined();
    if (!firstBox || !secondBox) return;

    expect(firstBox).toHaveClass("active-signature-box");
    expect(secondBox).not.toHaveClass("active-signature-box");

    // Check presence of name, designation, date, stamp
    expect(screen.getByText("Al Rook")).toBeInTheDocument();
    expect(screen.getByText("Managing Director")).toBeInTheDocument();
    expect(screen.getAllByText("Date: 04 Nov 2026")).toHaveLength(2);
    expect(screen.getByText("Official Stamp")).toBeInTheDocument();

    // Clicking second bounding box activates it
    fireEvent.click(secondBox);
    expect(firstBox).not.toHaveClass("active-signature-box");
    expect(secondBox).toHaveClass("active-signature-box");

    // Keyboard navigation (Enter key)
    fireEvent.keyDown(firstBox, { key: "Enter" });
    expect(firstBox).toHaveClass("active-signature-box");
    expect(secondBox).not.toHaveClass("active-signature-box");
  });
});

describe("SignersFieldDrawer: read-only and placement", () => {
  const signers = [{ id: "s1", name: "Signer 1", role: "signer" }];
  const base = {
    signers,
    selectedSignerId: "s1",
    onSelectSigner: vi.fn(),
    onAddField: vi.fn(),
    onAddSigner: vi.fn(),
    onUpdateSigner: vi.fn(),
    onRemoveSigner: vi.fn(),
  };

  it("disables every input and button that changes something when read-only, and says why", () => {
    render(<SignersFieldDrawer {...base} readOnly />);
    expect(screen.getByLabelText("Signer name")).toBeDisabled();
    expect(screen.getByLabelText("Signer role")).toBeDisabled();
    expect(screen.getByRole("button", { name: "Remove signer" })).toBeDisabled();
    expect(screen.getByRole("button", { name: /add.*signer/i })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Signature" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Checkbox" })).toBeDisabled();
    expect(screen.getByText(/Only owners and admins can change them/)).toBeVisible();
    // Closing still works.
    expect(screen.getByRole("button", { name: "Close" })).toBeEnabled();
    fireEvent.click(screen.getByRole("button", { name: "Signature" }));
    expect(base.onAddField).not.toHaveBeenCalled();
  });

  it("offers the end of the page, and the selected row only when there is one", async () => {
    const user = userEvent.setup();
    const onPlacementChange = vi.fn();
    const { rerender } = render(
      <SignersFieldDrawer
        {...base}
        placement="end"
        onPlacementChange={onPlacementChange}
        selectedRowLabel={null}
      />,
    );
    const where = screen.getByRole("combobox", { name: "Add new fields" });
    expect(where).toHaveValue("At the end of the page");
    await user.click(where);
    const listbox = await screen.findByRole("listbox");
    expect(
      within(listbox).getByRole("option", { name: /After the selected row \(select a row first\)/ }),
    ).toHaveAttribute("aria-disabled", "true");
    await user.keyboard("{Escape}");

    rerender(
      <SignersFieldDrawer
        {...base}
        placement="end"
        onPlacementChange={onPlacementChange}
        selectedRowLabel="row 3: Totals"
      />,
    );
    await chooseOption(
      user,
      screen.getByRole("combobox", { name: "Add new fields" }),
      "After the selected row (row 3: Totals)",
    );
    expect(onPlacementChange).toHaveBeenCalledWith("after");
  });

  it("does not offer a placement when the page does not handle it", () => {
    render(<SignersFieldDrawer {...base} />);
    expect(screen.queryByRole("combobox", { name: "Add new fields" })).toBeNull();
  });
});
