import type { FC } from "react";
import {
  Building2,
  Heading,
  UserCheck,
  LayoutGrid,
  FileText,
  Table,
  Calculator,
  PenTool,
  Scissors,
  X,
} from "lucide-react";
import type { TemplateBlock } from "../types/template-schema";

export type AddableBlockType =
  | "company_header"
  | "document_title"
  | "party_card"
  | "key_value_grid"
  | "rich_text_section"
  | "dynamic_table"
  | "waterfall_totals"
  | "signature_matrix"
  | "page_break";

export interface AddBlockDrawerProps {
  open: boolean;
  onClose: () => void;
  onAddBlock: (blockType: AddableBlockType) => void;
}

interface BlockOption {
  type: AddableBlockType;
  title: string;
  description: string;
  icon: typeof Building2;
}

const BLOCK_OPTIONS: BlockOption[] = [
  {
    type: "company_header",
    title: "Company Header",
    description: "Bilingual 3-col or split header with logo and 15-digit TRN",
    icon: Building2,
  },
  {
    type: "document_title",
    title: "Document Title",
    description: "Primary document heading, subtitle, and reference badge",
    icon: Heading,
  },
  {
    type: "party_card",
    title: "Party / Client Card",
    description: "Main Contractor or Client address, contacts, and TRN badge",
    icon: UserCheck,
  },
  {
    type: "key_value_grid",
    title: "Key-Value Grid",
    description: "Project metadata, dates, plot numbers, and consultant",
    icon: LayoutGrid,
  },
  {
    type: "rich_text_section",
    title: "Rich Text / Scope",
    description: "Custom HTML notes, terms, or offer letter correspondence",
    icon: FileText,
  },
  {
    type: "dynamic_table",
    title: "Dynamic Table",
    description: "Multi-column BOQ or 10-column IPC progressive valuation",
    icon: Table,
  },
  {
    type: "waterfall_totals",
    title: "Waterfall Totals",
    description: "Right-aligned financial summary with advance recovery and VAT",
    icon: Calculator,
  },
  {
    type: "signature_matrix",
    title: "Signature Matrix",
    description: "1-to-4 column sign-off grid with names and official stamp box",
    icon: PenTool,
  },
  {
    type: "page_break",
    title: "Page Break Divider",
    description: "Forces a clean print page break before subsequent sections",
    icon: Scissors,
  },
];

export const AddBlockDrawer: FC<AddBlockDrawerProps> = ({
  open,
  onClose,
  onAddBlock,
}) => {
  if (!open) return null;

  return (
    <div
      style={{
        position: "fixed",
        top: 0,
        right: 0,
        bottom: 0,
        width: "360px",
        backgroundColor: "#FFFFFF",
        boxShadow: "-4px 0 24px rgba(0,0,0,0.15)",
        zIndex: 1000,
        display: "flex",
        flexDirection: "column",
      }}
    >
      <div
        style={{
          display: "flex",
          justifyContent: "space-between",
          alignItems: "center",
          padding: "16px 20px",
          borderBottom: "1px solid #E2E8F0",
        }}
      >
        <div style={{ fontWeight: 700, fontSize: "15px" }}>+ Add Section / Block</div>
        <button
          onClick={onClose}
          style={{
            border: "none",
            background: "none",
            cursor: "pointer",
            color: "#64748B",
          }}
        >
          <X size={18} />
        </button>
      </div>

      <div style={{ flex: 1, overflowY: "auto", padding: "16px" }}>
        <div style={{ display: "flex", flexDirection: "column", gap: "10px" }}>
          {BLOCK_OPTIONS.map((opt) => {
            const Icon = opt.icon;
            return (
              <button
                key={opt.type}
                onClick={() => {
                  onAddBlock(opt.type);
                  onClose();
                }}
                style={{
                  display: "flex",
                  alignItems: "flex-start",
                  gap: "12px",
                  padding: "12px",
                  borderRadius: "6px",
                  border: "1px solid #E2E8F0",
                  backgroundColor: "#FFFFFF",
                  textAlign: "left",
                  cursor: "pointer",
                  transition: "all 0.15s ease",
                }}
                onMouseEnter={(e) => {
                  e.currentTarget.style.borderColor = "#3B82F6";
                  e.currentTarget.style.backgroundColor = "#F8FAFC";
                }}
                onMouseLeave={(e) => {
                  e.currentTarget.style.borderColor = "#E2E8F0";
                  e.currentTarget.style.backgroundColor = "#FFFFFF";
                }}
              >
                <div
                  style={{
                    padding: "8px",
                    borderRadius: "6px",
                    backgroundColor: "#F1F5F9",
                    color: "#0F172A",
                  }}
                >
                  <Icon size={18} />
                </div>
                <div>
                  <div style={{ fontWeight: 600, fontSize: "13px", color: "#0F172A" }}>
                    {opt.title}
                  </div>
                  <div style={{ fontSize: "11px", color: "#64748B", marginTop: "2px" }}>
                    {opt.description}
                  </div>
                </div>
              </button>
            );
          })}
        </div>
      </div>
    </div>
  );
};
