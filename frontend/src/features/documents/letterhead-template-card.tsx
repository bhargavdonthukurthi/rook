import type { UseFormReturn } from "react-hook-form";
import { RHFCheckbox } from "../../design-system";
import type { Organization } from "../../api/contracts";
import type { DocumentForm } from "./schemas";
import { CheckCircle2, FileText, Image as ImageIcon } from "lucide-react";

export function LetterheadTemplateCard({
  form,
  organization,
}: {
  form: UseFormReturn<DocumentForm>;
  organization: Organization;
}) {
  const currentLayout = form.watch("pdfLayout") || "letterhead";
  const hasUploadedLetterhead =
    typeof organization.letterhead_url === "string" &&
    organization.letterhead_url.trim().length > 0;

  return (
    <div className="bg-card rounded-xl border border-border p-4 space-y-3">
      <div className="flex items-center gap-2">
        <FileText className="h-4 w-4 text-primary" />
        <h3 className="text-xs font-bold uppercase tracking-wider text-muted-foreground">
          PDF Template & Letterhead
        </h3>
      </div>

      <div className="space-y-3">
        <div>
          <label
            htmlFor="pdf-layout-select"
            className="text-xs font-medium text-foreground block mb-1.5"
          >
            PDF Template
          </label>
          <select
            id="pdf-layout-select"
            aria-label="PDF template"
            value={currentLayout}
            onChange={(e) =>
              form.setValue("pdfLayout", e.target.value, { shouldDirty: true })
            }
            className="w-full rounded-md border border-input bg-background px-3 py-2 text-sm ring-offset-background focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <option value="letterhead">Letterhead (image-based)</option>
            <option value="modern">Modern (data-driven)</option>
          </select>
        </div>

        {/* Dynamic Contextual Guidance */}
        {currentLayout === "letterhead" ? (
          <div className="bg-muted/30 rounded-lg border border-border p-3 space-y-1.5 text-xs">
            {hasUploadedLetterhead ? (
              <div className="flex items-center gap-1.5 text-emerald-600 dark:text-emerald-400 font-semibold">
                <CheckCircle2 className="h-4 w-4" />
                <span>Using official company letterhead</span>
              </div>
            ) : (
              <div className="flex items-center gap-1.5 text-muted-foreground font-medium">
                <ImageIcon className="h-4 w-4 text-muted-foreground" />
                <span>Default / Standard layout</span>
              </div>
            )}
            <p className="text-muted-foreground leading-relaxed">
              {hasUploadedLetterhead
                ? "Renders your uploaded high-resolution letterhead graphic as the full-bleed background for all pages."
                : "Falls back to the Modern layout until one is uploaded. You can upload an official letterhead in Settings → Branding."}
            </p>
          </div>
        ) : (
          <div className="bg-muted/30 rounded-lg border border-border p-3 space-y-1 text-xs text-muted-foreground">
            <p className="font-semibold text-foreground">Clean Modern Template</p>
            <p className="leading-relaxed">
              Renders your name, logo, and contact details directly — no image upload required.
            </p>
          </div>
        )}

        <div className="pt-1">
          <RHFCheckbox
            control={form.control}
            name="showSubtotal"
            label="Show subtotal on document"
          />
        </div>
      </div>
    </div>
  );
}
