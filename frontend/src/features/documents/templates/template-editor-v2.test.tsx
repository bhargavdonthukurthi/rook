import { describe, expect, it, vi } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import { useState } from "react";
import { DocumentCanvas } from "./canvas/document-canvas";
import { DndCanvasContainer } from "./dnd/dnd-canvas";
import { createDefaultTemplateSchema } from "./types/template-schema";
import { getPresetSchemaV2 } from "./template-migration";

// Component harness testing dual mode preview
function DualModePreviewHarness() {
  const [schema, setSchema] = useState(() => createDefaultTemplateSchema("quote"));
  const [mode, setMode] = useState<"canvas" | "pdf">("canvas");
  const [selectedBlockId, setSelectedBlockId] = useState<string | null>(null);

  return (
    <div>
      <div className="preview-toolbar" style={{ display: "flex", gap: "8px" }}>
        <button
          type="button"
          onClick={() => setMode("canvas")}
          className={mode === "canvas" ? "active" : ""}
        >
          Interactive Canvas
        </button>
        <button
          type="button"
          onClick={() => setMode("pdf")}
          className={mode === "pdf" ? "active" : ""}
        >
          PDF Print Preview
        </button>
        <button
          type="button"
          onClick={() => setSchema(getPresetSchemaV2("subcontractor_ipc"))}
        >
          Apply Subcontractor IPC Preset
        </button>
      </div>

      <div className="preview-content">
        {mode === "canvas" ? (
          <DocumentCanvas
            schema={schema}
            selectedBlockId={selectedBlockId}
            onSelectBlock={setSelectedBlockId}
            sampleMode={true}
          />
        ) : (
          <div data-testid="pdf-print-preview-pane">PDF Print Stream Active</div>
        )}
      </div>
    </div>
  );
}

describe("Template Editor v2 Dual-Mode Preview & Preset Integration", () => {
  it("defaults to Interactive Canvas mode rendering A4 sheet", () => {
    render(<DualModePreviewHarness />);

    expect(screen.getByText("Interactive Canvas")).toBeInTheDocument();
    expect(screen.getByText("PDF Print Preview")).toBeInTheDocument();

    // Canvas sheet is displayed
    expect(screen.getByText("QUOTATION / BILL OF QUANTITIES")).toBeInTheDocument();
  });

  it("switches to PDF Print Preview mode when toggled", () => {
    render(<DualModePreviewHarness />);

    const pdfBtn = screen.getByText("PDF Print Preview");
    fireEvent.click(pdfBtn);

    expect(screen.getByTestId("pdf-print-preview-pane")).toBeInTheDocument();
    expect(screen.queryByText("QUOTATION / BILL OF QUANTITIES")).toBeNull();
  });

  it("switches presets to Subcontractor IPC dynamically", () => {
    render(<DualModePreviewHarness />);

    const presetBtn = screen.getByText("Apply Subcontractor IPC Preset");
    fireEvent.click(presetBtn);

    expect(
      screen.getByText("INTERIM PAYMENT APPLICATION (IPC)"),
    ).toBeInTheDocument();
    expect(screen.getByText("Contract Qty")).toBeInTheDocument();
    expect(screen.getByText("Work %")).toBeInTheDocument();
  });
});
