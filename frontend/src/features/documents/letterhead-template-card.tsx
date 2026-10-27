import { useState, type ReactNode } from "react";
import type { UseFormReturn } from "react-hook-form";
import type { Organization } from "../../api/contracts";
import type { DocumentForm } from "./schemas";
import { Button, FormField, RHFCheckbox, Select } from "../../design-system";
import { TemplateBuilderDialog } from "./template-builder-dialog";
import {
  CheckCircle2,
  FileText,
  Image as ImageIcon,
  Building2,
  HardHat,
  Palette,
  FileCheck,
  SlidersHorizontal,
} from "lucide-react";

/** PDF layouts the backend and PDF renderer accept for `pdf_layout`. */
export const PDF_LAYOUT_OPTIONS = [
  { value: "letterhead", label: "Official Letterhead (image-based)" },
  { value: "modern", label: "Clean Modern (data-driven)" },
  {
    value: "classic_corporate",
    label: "Classic Corporate (formal & boxed)",
  },
  {
    value: "construction_subcontractor",
    label: "Construction & Subcontractor (retention & site)",
  },
  {
    value: "creative_studio",
    label: "Creative Studio (agency & consulting)",
  },
  {
    value: "compact_clean",
    label: "Compact Clean (1-page high-density)",
  },
] as const;

function Guidance({
  icon,
  title,
  children,
}: {
  icon?: ReactNode;
  title: string;
  children: ReactNode;
}) {
  return (
    <div className="document-editor-guidance">
      <p className="document-editor-guidance-title">
        {icon}
        <span>{title}</span>
      </p>
      <p>{children}</p>
    </div>
  );
}

export function LetterheadTemplateCard({
  form,
  organization,
  kind = "quote",
}: {
  form: UseFormReturn<DocumentForm>;
  organization: Organization;
  kind?: "quote" | "invoice";
}) {
  const [builderOpen, setBuilderOpen] = useState(false);
  const currentLayout = form.watch("pdfLayout") || "letterhead";
  const hasUploadedLetterhead =
    typeof organization.letterhead_url === "string" &&
    organization.letterhead_url.trim().length > 0;

  return (
    <div className="space-y-3">
      <div className="flex items-center gap-1.5 text-xs font-bold uppercase tracking-wider text-muted-foreground">
        <FileText className="h-3.5 w-3.5 text-brand" aria-hidden="true" />
        <span>PDF Template & Letterhead</span>
      </div>

      <div className="space-y-2.5">
        <FormField label="Design layout">
          <Select
            aria-label="PDF template"
            value={currentLayout}
            onChange={(e) =>
              form.setValue("pdfLayout", e.target.value, { shouldDirty: true })
            }
          >
            {PDF_LAYOUT_OPTIONS.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </Select>
        </FormField>

        <Button
          type="button"
          variant="secondary"
          size="sm"
          onClick={() => setBuilderOpen(true)}
          className="w-full"
        >
          <SlidersHorizontal className="text-brand" aria-hidden="true" />
          <span>Customize Template & Branding</span>
        </Button>

        <TemplateBuilderDialog
          open={builderOpen}
          onOpenChange={setBuilderOpen}
          form={form}
          organization={organization}
          kind={kind}
        />

        {/* Dynamic Contextual Guidance */}
        {currentLayout === "letterhead" ? (
          <Guidance
            icon={
              hasUploadedLetterhead ? (
                <CheckCircle2 className="text-success" aria-hidden="true" />
              ) : (
                <ImageIcon aria-hidden="true" />
              )
            }
            title={
              hasUploadedLetterhead
                ? "Using official company letterhead"
                : "Default template (No letterhead uploaded)"
            }
          >
            {hasUploadedLetterhead
              ? "Your high-resolution letterhead graphic is applied as the full-bleed background for all PDF pages."
              : "Falls back to the modern layout until one is uploaded. Upload an official PDF letterhead in Settings → Branding."}
          </Guidance>
        ) : currentLayout === "classic_corporate" ? (
          <Guidance
            icon={<Building2 aria-hidden="true" />}
            title="Classic Corporate Template"
          >
            Features a structured enterprise header, formal boxed totals, and
            traditional contract presentation for corporate B2B clients.
          </Guidance>
        ) : currentLayout === "construction_subcontractor" ? (
          <Guidance
            icon={<HardHat className="text-warning" aria-hidden="true" />}
            title="Construction & Subcontractor Template"
          >
            Emphasizes project and site references, interim milestone stages,
            and explicit retention held and release lines for AEC trades.
          </Guidance>
        ) : currentLayout === "creative_studio" ? (
          <Guidance
            icon={<Palette className="text-brand" aria-hidden="true" />}
            title="Creative Studio Template"
          >
            Presents an asymmetric modern agency layout with sleek margins and
            contemporary typography for digital studios and consultancies.
          </Guidance>
        ) : currentLayout === "compact_clean" ? (
          <Guidance
            icon={<FileCheck className="text-info" aria-hidden="true" />}
            title="Compact Clean Template"
          >
            Uses high information density optimized for 1-page printing, direct
            retail sales, and quick field service tickets.
          </Guidance>
        ) : (
          <Guidance title="Clean Modern Template">
            Renders your name, logo, and contact details directly without
            requiring a background image.
          </Guidance>
        )}

        <RHFCheckbox
          control={form.control}
          name="showSubtotal"
          label="Show subtotal row on document"
        />
        <RHFCheckbox
          control={form.control}
          name="hideTableHeaders"
          label="Hide table headers in PDF"
        />
      </div>
    </div>
  );
}
