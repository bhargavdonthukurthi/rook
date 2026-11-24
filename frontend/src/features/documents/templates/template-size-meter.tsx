import { useDeferredValue, useMemo } from "react";
import { InlineAlert } from "../../../design-system";
import { formatFileSize } from "../../../domain/number-format";
import {
  DESIGN_TOO_LARGE_NOTICE,
  LAYOUT_SNAPSHOT_MAX_BYTES,
  snapshotBytes,
  snapshotFit,
} from "./document-design";
import type { TemplateLayoutSchema } from "./types/template-schema";
import "./version-history.css";

export const SIZE_WARNING_NOTICE =
  "This design is getting large: a document can keep a copy of up to";

/**
 * The size of the design the way a document keeps it (`snapshotBytes`: the same compaction as `layoutSnapshot`), next to
 * what a document can hold. A design over that is not copied into documents, which then print the standard layout, so
 * the editor says so before anyone saves it instead of letting documents fall back silently.
 */
export function TemplateSizeMeter({
  schema,
}: {
  schema: TemplateLayoutSchema | undefined;
}) {
  // Measured a moment after typing stops, so a long design never slows an edit down.
  const settled = useDeferredValue(schema);
  const bytes = useMemo(() => snapshotBytes(settled), [settled]);
  if (!settled) return null;
  const fit = snapshotFit(bytes);
  const limit = formatFileSize(LAYOUT_SNAPSHOT_MAX_BYTES);
  return (
    <div className="tpl-size-meter" data-fit={fit}>
      <p className="text-secondary">{`Template size: ${formatFileSize(bytes)}; documents can keep up to ${limit}`}</p>
      {fit === "warn" && (
        <InlineAlert tone="warning">
          {`${SIZE_WARNING_NOTICE} ${limit}. Remove blocks or shorten text before it grows past that.`}
        </InlineAlert>
      )}
      {fit === "over" && (
        <InlineAlert tone="error">{DESIGN_TOO_LARGE_NOTICE}</InlineAlert>
      )}
    </div>
  );
}
