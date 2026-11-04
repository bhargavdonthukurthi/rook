import { useId } from "react";
import { Download } from "lucide-react";
import { Button, TextTooltip } from "../../design-system";
import { useCsvExport, type ExportSpec } from "../../api/exports";
import { useWorkspace } from "../../app/workspace-context";
import { can } from "../../auth/permissions";

export type ExportButtonProps = {
  /** Which export to download: the route, the screen's current filters and the file name stem. */
  spec: ExportSpec;
  /** Defaults to "Export". */
  label?: string;
  disabled?: boolean;
  /**
   * Set while the screen shows something the export cannot reproduce (a filter the export route does not have): the button is
   * turned off and says why, so the file never silently differs from what is on screen.
   */
  unavailableReason?: string;
};

export const EXPORT_HINT = "Download as CSV for Excel";

/**
 * "Export" for a list screen: downloads the screen's current filters as a CSV. Shown to the roles that may export (owner, admin,
 * member, viewer: `can(role, "export")`) and to nobody else, so a cashier never sees it; the server refuses a cashier too.
 * Busy while the file is being fetched; a failure is reported as a toast.
 */
export function ExportButton({
  spec,
  label = "Export",
  disabled,
  unavailableReason,
}: ExportButtonProps) {
  const { role } = useWorkspace();
  const exporting = useCsvExport();
  const reasonId = useId();
  if (!can(role, "export")) return null;
  if (unavailableReason)
    return (
      <>
        <Button
          variant="secondary"
          disabled
          aria-describedby={reasonId}
          title={unavailableReason}
        >
          <Download aria-hidden="true" />
          {label}
        </Button>
        <span id={reasonId} className="sr-only">
          {unavailableReason}
        </span>
      </>
    );
  return (
    <TextTooltip text={EXPORT_HINT}>
      <Button
        variant="secondary"
        pending={exporting.pending}
        disabled={disabled}
        onClick={() => void exporting.start(spec)}
      >
        <Download aria-hidden="true" />
        {label}
      </Button>
    </TextTooltip>
  );
}
