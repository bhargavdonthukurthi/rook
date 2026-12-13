import { useState } from "react";
import { Check, Copy, Landmark } from "lucide-react";
import { IconButton } from "../../design-system";
import { isBankCopyable, normalizePortalBankRows } from "./portal-helpers";

export function PortalBankCard({
  bankDetailsRaw,
  title = "Bank transfer & wire instructions",
}: {
  bankDetailsRaw: string;
  title?: string;
}) {
  const [copiedIndex, setCopiedIndex] = useState<number | null>(null);
  const rows = normalizePortalBankRows(bankDetailsRaw);
  if (rows.length === 0) return null;

  const copyValue = async (val: string, idx: number) => {
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(val);
      }
      setCopiedIndex(idx);
      window.setTimeout(() => {
        setCopiedIndex((cur) => (cur === idx ? null : cur));
      }, 2000);
    } catch {
      // Clipboard may be unavailable inside restricted iframes or older tests.
    }
  };

  return (
    <div className="portal-rail-card space-y-3">
      <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
        <Landmark className="h-4 w-4 text-brand" aria-hidden="true" />
        <span>{title}</span>
      </div>
      <div className="space-y-2 border-t border-border pt-3">
        {rows.map((row, idx) => {
          const copyTarget = row.value;
          const canCopy = copyTarget.length > 0 && isBankCopyable(row.label, copyTarget);
          const copied = copiedIndex === idx;
          return (
            <div
              key={`${row.label}-${idx}`}
              className="flex items-start justify-between gap-2 text-xs"
            >
              <div className="min-w-0">
                {row.label && (
                  <p className="text-muted-foreground">{row.label}</p>
                )}
                <p className="font-mono text-foreground break-all">
                  {row.value || row.label}
                </p>
              </div>
              {canCopy && (
                <IconButton
                  type="button"
                  size="icon-sm"
                  variant="ghost"
                  label={copied ? `Copied ${row.label || "bank value"}` : `Copy ${row.label || "bank value"}`}
                  className="portal-no-print shrink-0"
                  onClick={() => void copyValue(copyTarget, idx)}
                >
                  {copied ? (
                    <Check className="h-3.5 w-3.5 text-brand" aria-hidden="true" />
                  ) : (
                    <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                  )}
                </IconButton>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}
