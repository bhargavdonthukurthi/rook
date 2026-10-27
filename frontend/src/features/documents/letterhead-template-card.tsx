import { useState } from "react";
import type { UseFormReturn } from "react-hook-form";
import type { Organization } from "../../api/contracts";
import type { DocumentForm } from "./schemas";
import { Button } from "../../design-system/controls";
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
  const showSubtotal = form.watch("showSubtotal");
  const hideTableHeaders = form.watch("hideTableHeaders");
  const hasUploadedLetterhead =
    typeof organization.letterhead_url === "string" &&
    organization.letterhead_url.trim().length > 0;

  return (
    <div className="space-y-3">
      <div className="flex items-center gap-1.5 text-xs font-bold uppercase tracking-wider text-muted-foreground">
        <FileText className="h-3.5 w-3.5 text-brand" />
        <span>PDF Template & Letterhead</span>
      </div>

      <div className="space-y-2.5">
        <div>
          <label
            htmlFor="pdf-layout-select"
            className="text-xs font-medium text-foreground block mb-1"
          >
            Design Layout
          </label>
          <select
            id="pdf-layout-select"
            aria-label="PDF template"
            value={currentLayout}
            onChange={(e) =>
              form.setValue("pdfLayout", e.target.value, { shouldDirty: true })
            }
            className="w-full text-xs h-9 px-2.5 rounded-lg border border-border bg-surface text-foreground focus:ring-1 focus:ring-brand cursor-pointer"
          >
            <option value="letterhead">Official Letterhead (image-based)</option>
            <option value="modern">Clean Modern (data-driven)</option>
            <option value="classic_corporate">
              Classic Corporate (formal & boxed)
            </option>
            <option value="construction_subcontractor">
              Construction & Subcontractor (retention & site)
            </option>
            <option value="creative_studio">
              Creative Studio (agency & consulting)
            </option>
            <option value="compact_clean">
              Compact Clean (1-page high-density)
            </option>
          </select>
        </div>

        <Button
          type="button"
          variant="secondary"
          size="sm"
          onClick={() => setBuilderOpen(true)}
          className="w-full flex items-center justify-center gap-2 font-medium"
        >
          <SlidersHorizontal className="h-3.5 w-3.5 text-brand" />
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
          <div className="bg-surface-subtle/60 rounded-xl border border-border/70 p-3 space-y-1 text-xs">
            {hasUploadedLetterhead ? (
              <div className="flex items-center gap-1.5 text-(--success-fg) font-semibold">
                <CheckCircle2 className="h-3.5 w-3.5" />
                <span>Using official company letterhead</span>
              </div>
            ) : (
              <div className="flex items-center gap-1.5 text-muted-foreground font-medium">
                <ImageIcon className="h-3.5 w-3.5 text-muted-foreground" />
                <span>Default template (No letterhead uploaded)</span>
              </div>
            )}
            <p className="text-xs text-muted-foreground leading-relaxed">
              {hasUploadedLetterhead
                ? "Your high-resolution letterhead graphic is applied as the full-bleed background for all PDF pages."
                : "Falls back to the modern layout until one is uploaded. Upload an official PDF letterhead in Settings → Branding."}
            </p>
          </div>
        ) : currentLayout === "classic_corporate" ? (
          <div className="bg-surface-subtle/60 rounded-xl border border-border/70 p-3 space-y-1 text-xs text-muted-foreground">
            <div className="flex items-center gap-1.5 font-semibold text-foreground text-xs">
              <Building2 className="h-3.5 w-3.5 text-primary" />
              <span>Classic Corporate Template</span>
            </div>
            <p className="text-xs leading-relaxed">
              Features a structured enterprise header, formal boxed totals, and
              traditional contract presentation for corporate B2B clients.
            </p>
          </div>
        ) : currentLayout === "construction_subcontractor" ? (
          <div className="bg-surface-subtle/60 rounded-xl border border-border/70 p-3 space-y-1 text-xs text-muted-foreground">
            <div className="flex items-center gap-1.5 font-semibold text-foreground text-xs">
              <HardHat className="h-3.5 w-3.5 text-(--warning-fg)" />
              <span>Construction & Subcontractor Template</span>
            </div>
            <p className="text-xs leading-relaxed">
              Emphasizes project and site references, interim milestone stages,
              and explicit retention held and release lines for AEC trades.
            </p>
          </div>
        ) : currentLayout === "creative_studio" ? (
          <div className="bg-surface-subtle/60 rounded-xl border border-border/70 p-3 space-y-1 text-xs text-muted-foreground">
            <div className="flex items-center gap-1.5 font-semibold text-foreground text-xs">
              <Palette className="h-3.5 w-3.5 text-brand" />
              <span>Creative Studio Template</span>
            </div>
            <p className="text-xs leading-relaxed">
              Presents an asymmetric modern agency layout with sleek margins and
              contemporary typography for digital studios and consultancies.
            </p>
          </div>
        ) : currentLayout === "compact_clean" ? (
          <div className="bg-surface-subtle/60 rounded-xl border border-border/70 p-3 space-y-1 text-xs text-muted-foreground">
            <div className="flex items-center gap-1.5 font-semibold text-foreground text-xs">
              <FileCheck className="h-3.5 w-3.5 text-(--info-fg)" />
              <span>Compact Clean Template</span>
            </div>
            <p className="text-xs leading-relaxed">
              Uses high information density optimized for 1-page printing,
              direct retail sales, and quick field service tickets.
            </p>
          </div>
        ) : (
          <div className="bg-surface-subtle/60 rounded-xl border border-border/70 p-3 space-y-1 text-xs text-muted-foreground">
            <p className="font-semibold text-foreground text-xs">
              Clean Modern Template
            </p>
            <p className="text-xs leading-relaxed">
              Renders your name, logo, and contact details directly without
              requiring a background image.
            </p>
          </div>
        )}

        {/* Show Subtotal Toggle */}
        <label className="flex items-center gap-2 cursor-pointer pt-1 select-none">
          <input
            type="checkbox"
            checked={!!showSubtotal}
            onChange={(e) =>
              form.setValue("showSubtotal", e.target.checked, {
                shouldDirty: true,
              })
            }
            className="h-4 w-4 rounded border-border text-brand focus:ring-1 focus:ring-brand cursor-pointer"
          />
          <span className="text-xs font-medium text-foreground">
            Show subtotal row on document
          </span>
        </label>

        {/* Hide Table Headers Toggle */}
        <label className="flex items-center gap-2 cursor-pointer pt-1 select-none">
          <input
            type="checkbox"
            checked={!!hideTableHeaders}
            onChange={(e) =>
              form.setValue("hideTableHeaders", e.target.checked, {
                shouldDirty: true,
              })
            }
            className="h-4 w-4 rounded border-border text-brand focus:ring-1 focus:ring-brand cursor-pointer"
          />
          <span className="text-xs font-medium text-foreground">
            Hide table headers in PDF
          </span>
        </label>
      </div>
    </div>
  );
}
