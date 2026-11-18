import type { ChangeEvent, FC, ReactNode } from "react";
import { Button, FormField, Input, Select } from "../../../../design-system";
import type {
  TemplateFieldType,
  TemplateSigner,
} from "../types/template-schema";
import {
  PenTool,
  Type,
  Calendar,
  User,
  Mail,
  Briefcase,
  Building2,
  FileText,
  CheckSquare,
  X,
  Plus,
} from "lucide-react";
import "./studio.css";

export type SignerDef = TemplateSigner;
export type StudioFieldType = TemplateFieldType;

export interface SignersFieldDrawerProps {
  signers: SignerDef[];
  selectedSignerId: string;
  onSelectSigner: (signerId: string) => void;
  onAddField: (fieldType: StudioFieldType, signerId: string) => void;
  onAddSigner?: () => void;
  /** Renames or re-roles a signer; the page keeps the change with the template. */
  onUpdateSigner?: (
    signerId: string,
    patch: Partial<Omit<SignerDef, "id">>,
  ) => void;
  onRemoveSigner?: (signerId: string) => void;
  onClose?: () => void;
}

interface FieldItem {
  type: StudioFieldType;
  label: string;
  icon: ReactNode;
}

const SIGNATURE_FIELDS: FieldItem[] = [
  {
    type: "signature",
    label: "Signature",
    icon: <PenTool size={15} aria-hidden="true" />,
  },
  {
    type: "initials",
    label: "Initials",
    icon: <Type size={15} aria-hidden="true" />,
  },
];

const AUTOFILL_FIELDS: FieldItem[] = [
  {
    type: "date_signed",
    label: "Date Signed",
    icon: <Calendar size={15} aria-hidden="true" />,
  },
  {
    type: "full_name",
    label: "Full Name",
    icon: <User size={15} aria-hidden="true" />,
  },
  {
    type: "email_address",
    label: "Email Address",
    icon: <Mail size={15} aria-hidden="true" />,
  },
  {
    type: "title",
    label: "Title",
    icon: <Briefcase size={15} aria-hidden="true" />,
  },
  {
    type: "company",
    label: "Company",
    icon: <Building2 size={15} aria-hidden="true" />,
  },
];

const STANDARD_FIELDS: FieldItem[] = [
  {
    type: "textbox",
    label: "Textbox",
    icon: <FileText size={15} aria-hidden="true" />,
  },
  {
    type: "checkbox",
    label: "Checkbox",
    icon: <CheckSquare size={15} aria-hidden="true" />,
  },
];

export const SignersFieldDrawer: FC<SignersFieldDrawerProps> = ({
  signers,
  selectedSignerId,
  onSelectSigner,
  onAddField,
  onAddSigner,
  onUpdateSigner,
  onRemoveSigner,
  onClose,
}) => {
  const selected = signers.find((s) => s.id === selectedSignerId);
  return (
    <aside
      className="signers-field-drawer"
      aria-label="Signers and fields panel"
    >
      {/* Header */}
      <div className="signers-drawer-header">
        <h2 className="signers-drawer-title">Signers and fields</h2>
        <Button
          type="button"
          className="signers-drawer-close-btn"
          onClick={() => onClose?.()}
          aria-label="Close"
          title="Close drawer"
        >
          <X size={16} aria-hidden="true" />
        </Button>
      </div>

      <div className="signers-drawer-content">
        {/* Signer Selection */}
        <div className="signers-section">
          <div className="signers-section-top">
            <label
              htmlFor="studio-signer-select"
              className="signers-section-label"
            >
              Signer
            </label>
            <Button
              type="button"
              className="signers-add-signer-btn"
              onClick={() => onAddSigner?.()}
              aria-label="Add or edit signers"
            >
              <Plus size={13} aria-hidden="true" />
              <span>Add/Edit Signers</span>
            </Button>
          </div>
          <Select
            id="studio-signer-select"
            aria-label="Signer"
            className="signers-dropdown"
            value={selectedSignerId}
            onChange={(e: ChangeEvent<HTMLSelectElement>) =>
              onSelectSigner(e.target.value)
            }
          >
            {signers.length > 0 ? (
              signers.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))
            ) : (
              <option value="" disabled>
                No signers available
              </option>
            )}
          </Select>
          {selected && onUpdateSigner && (
            <div className="signers-edit">
              <FormField label="Signer name">
                <Input
                  type="text"
                  value={selected.name}
                  maxLength={80}
                  onChange={(e: ChangeEvent<HTMLInputElement>) =>
                    onUpdateSigner(selected.id, { name: e.target.value })
                  }
                />
              </FormField>
              <FormField label="Signer role">
                <Input
                  type="text"
                  value={selected.role}
                  maxLength={80}
                  onChange={(e: ChangeEvent<HTMLInputElement>) =>
                    onUpdateSigner(selected.id, { role: e.target.value })
                  }
                />
              </FormField>
              {onRemoveSigner && (
                <Button
                  type="button"
                  variant="secondary"
                  disabled={signers.length <= 1}
                  onClick={() => onRemoveSigner(selected.id)}
                >
                  Remove signer
                </Button>
              )}
            </div>
          )}
        </div>

        {/* Field Groups */}
        <div className="signers-fields-list">
          {/* Group 1: Signature Fields */}
          <div className="signers-group">
            <div className="signers-group-title">Signature Fields</div>
            <div className="signers-group-grid">
              {SIGNATURE_FIELDS.map((field) => (
                <Button
                  key={field.type}
                  type="button"
                  className="studio-field-token-btn"
                  onClick={() => onAddField(field.type, selectedSignerId)}
                >
                  <span className="studio-field-icon-wrap">{field.icon}</span>
                  <span className="studio-field-name">{field.label}</span>
                </Button>
              ))}
            </div>
          </div>

          {/* Group 2: Auto-fill Fields */}
          <div className="signers-group">
            <div className="signers-group-title">Auto-fill Fields</div>
            <div className="signers-group-grid">
              {AUTOFILL_FIELDS.map((field) => (
                <Button
                  key={field.type}
                  type="button"
                  className="studio-field-token-btn"
                  onClick={() => onAddField(field.type, selectedSignerId)}
                >
                  <span className="studio-field-icon-wrap">{field.icon}</span>
                  <span className="studio-field-name">{field.label}</span>
                </Button>
              ))}
            </div>
          </div>

          {/* Group 3: Standard Fields */}
          <div className="signers-group">
            <div className="signers-group-title">Standard Fields</div>
            <div className="signers-group-grid">
              {STANDARD_FIELDS.map((field) => (
                <Button
                  key={field.type}
                  type="button"
                  className="studio-field-token-btn"
                  onClick={() => onAddField(field.type, selectedSignerId)}
                >
                  <span className="studio-field-icon-wrap">{field.icon}</span>
                  <span className="studio-field-name">{field.label}</span>
                </Button>
              ))}
            </div>
          </div>
        </div>
      </div>
    </aside>
  );
};
