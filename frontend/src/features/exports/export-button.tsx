import { useId } from "react";
import { ChevronDown, Download } from "lucide-react";
import {
  Button,
  ButtonGroup,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
  TextTooltip,
} from "../../design-system";
import { useCsvExport, type ExportSpec } from "../../api/exports";
import { useWorkspace } from "../../app/workspace-context";
import { can } from "../../auth/permissions";

export type ExportVariant = {
  id: string;
  label: string;
  description?: string;
  /** Explain why this format cannot match the current list filters. */
  disabledReason?: string;
  spec: ExportSpec;
};

export type ExportButtonProps = {
  /** Single export to download: the route, the screen's current filters and the file name stem. */
  spec?: ExportSpec;
  /** Multiple export formats (e.g. Standard CSV, Daybook, Tally Prime XML). */
  variants?: readonly ExportVariant[];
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
 * "Export" for a list screen: downloads the screen's current filters as CSV or Tally XML. Shown to the roles that may export (owner, admin,
 * member, viewer: `can(role, "export")`) and to nobody else, so a cashier never sees it; the server refuses a cashier too.
 * Busy while the file is being fetched; a failure is reported as a toast.
 */
export function ExportButton({
  spec,
  variants,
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

  if (variants && variants.length > 0) {
    if (spec) {
      return (
        <ButtonGroup label="Export options">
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
          <DropdownMenu modal={false}>
            <DropdownMenuTrigger asChild>
              <Button
                variant="secondary"
                disabled={disabled}
                aria-label="More export formats"
              >
                <ChevronDown className="h-3.5 w-3.5 opacity-70" aria-hidden="true" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-64">
              {variants.map((v) => (
                <DropdownMenuItem
                  key={v.id}
                  disabled={Boolean(v.disabledReason) || exporting.pending}
                  onClick={() => void exporting.start(v.spec)}
                >
                  <div className="flex flex-col gap-0.5 text-left">
                    <span className="font-medium text-sm">{v.label}</span>
                    {(v.disabledReason || v.description) && (
                      <span className="text-xs text-muted leading-tight">
                        {v.disabledReason || v.description}
                      </span>
                    )}
                  </div>
                </DropdownMenuItem>
              ))}
            </DropdownMenuContent>
          </DropdownMenu>
        </ButtonGroup>
      );
    }

    return (
      <DropdownMenu modal={false}>
        <DropdownMenuTrigger asChild>
          <Button
            variant="secondary"
            pending={exporting.pending}
            disabled={disabled}
          >
            <Download aria-hidden="true" />
            <span>{label}</span>
            <ChevronDown className="h-3.5 w-3.5 opacity-70" aria-hidden="true" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-64">
          {variants.map((v) => (
            <DropdownMenuItem
              key={v.id}
              disabled={Boolean(v.disabledReason) || exporting.pending}
              onClick={() => void exporting.start(v.spec)}
            >
              <div className="flex flex-col gap-0.5 text-left">
                <span className="font-medium text-sm">{v.label}</span>
                {(v.disabledReason || v.description) && (
                  <span className="text-xs text-muted leading-tight">
                    {v.disabledReason || v.description}
                  </span>
                )}
              </div>
            </DropdownMenuItem>
          ))}
        </DropdownMenuContent>
      </DropdownMenu>
    );
  }

  if (!spec) return null;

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
