import type { FC } from "react";
import { Button } from "../../../../design-system";
import "../studio/studio.css";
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
    <div className="add-block-drawer">
      <div className="add-block-header">
        <div className="add-block-title">+ Add Section / Block</div>
        <Button
          type="button"
          className="add-block-close-btn"
          onClick={onClose}
          aria-label="Close"
        >
          <X size={18} />
        </Button>
      </div>

      <div className="add-block-body">
        <div className="add-block-list">
          {BLOCK_OPTIONS.map((opt) => {
            const Icon = opt.icon;
            return (
              <Button
                key={opt.type}
                type="button"
                className="add-block-item"
                onClick={() => {
                  onAddBlock(opt.type);
                  onClose();
                }}
              >
                <div className="add-block-icon">
                  <Icon size={18} />
                </div>
                <div>
                  <div className="add-block-item-title">
                    {opt.title}
                  </div>
                  <div className="add-block-item-desc">
                    {opt.description}
                  </div>
                </div>
              </Button>
            );
          })}
        </div>
      </div>
    </div>
  );
};
