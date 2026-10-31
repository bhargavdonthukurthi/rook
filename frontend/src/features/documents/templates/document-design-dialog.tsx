import { useState } from "react";
import { Eye } from "lucide-react";
import { Button, Dialog, DialogClose } from "../../../design-system";
import { useWorkspace } from "../../../app/workspace-context";
import {
  PdfPreviewFrame,
  PreviewDialog,
  useTemplatePreview,
} from "./pdf-preview-frame";
import type { TemplateKind } from "./template-model";
import { TemplateSettingsPanel } from "./template-settings-panel";
import { valuesEqual, type TemplateValue } from "./template-value";
import { WIDE_QUERY, useMediaQuery } from "./use-media-query";
import "./templates.css";

export const DESIGN_DIALOG_TITLE = "Customise this document";

/**
 * The settings panel and the live preview for ONE document, over a local draft: nothing reaches the document until
 * "Apply to this document", and closing with edits asks first. The preview is the template preview (sample content, the
 * organization's real details): it shows the design, not this document's lines.
 * Mounted only while open, so every opening starts from the document's current design.
 */
export function DocumentDesignDialog({
  kind,
  initial,
  onApply,
  onClose,
}: {
  kind: TemplateKind;
  initial: TemplateValue;
  onApply: (value: TemplateValue) => void;
  onClose: () => void;
}) {
  const { organization } = useWorkspace();
  const [draft, setDraft] = useState(initial);
  const [previewOpen, setPreviewOpen] = useState(false);
  const wide = useMediaQuery(WIDE_QUERY);
  const dirty = !valuesEqual(draft, initial);
  const preview = useTemplatePreview({
    org: organization,
    kind,
    value: draft,
    active: wide || previewOpen,
  });
  const hasLogo =
    typeof organization.logo_url === "string" && organization.logo_url !== "";

  return (
    <>
      <Dialog
        open
        title={DESIGN_DIALOG_TITLE}
        description="Changes apply to this document only. Your saved templates stay as they are."
        size="full"
        dirty={dirty}
        onOpenChange={(open) => {
          if (!open) onClose();
        }}
        footer={
          <>
            <DialogClose>
              <Button type="button" variant="secondary">
                Cancel
              </Button>
            </DialogClose>
            <Button
              type="button"
              disabled={!dirty}
              onClick={() => onApply(draft)}
            >
              Apply to this document
            </Button>
          </>
        }
      >
        <div className="tpl-design-dialog" data-wide={wide || undefined}>
          {!wide && (
            <div>
              <Button
                type="button"
                variant="secondary"
                onClick={() => setPreviewOpen(true)}
              >
                <Eye aria-hidden="true" />
                Preview
              </Button>
            </div>
          )}
          <div className="tpl-design-settings">
            <TemplateSettingsPanel
              kind={kind}
              value={draft}
              org={organization}
              hasLogo={hasLogo}
              onChange={setDraft}
            />
          </div>
          {wide && (
            <div className="tpl-design-preview">
              <PdfPreviewFrame preview={preview} />
            </div>
          )}
        </div>
      </Dialog>
      {!wide && (
        <PreviewDialog
          open={previewOpen}
          onOpenChange={setPreviewOpen}
          preview={preview}
        />
      )}
    </>
  );
}
