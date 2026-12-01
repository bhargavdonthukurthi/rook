import { useMemo, useState } from "react";
import { Printer } from "lucide-react";
import {
  Button,
  Dialog,
  FormField,
  Input,
  MoneyText,
} from "../../design-system";
import type { Item } from "../../api/items";
import { useWorkspace } from "../../app/workspace-context";

function codePatternBars(code: string): number[] {
  const bars: number[] = [2, 1, 2];
  for (let i = 0; i < code.length; i++) {
    const ch = code.charCodeAt(i);
    bars.push((ch % 3) + 1, ((ch >> 2) % 2) + 1, ((ch >> 4) % 3) + 1);
  }
  bars.push(2, 1, 2);
  return bars;
}

function BarcodeGraphic({ code }: { code: string }) {
  const bars = useMemo(() => codePatternBars(code), [code]);
  // Each bar starts where the previous one ended; computed up front so render never reassigns.
  const { starts, total } = useMemo(() => {
    const offsets: number[] = [];
    let at = 0;
    for (const w of bars) {
      offsets.push(at);
      at += w * 2;
    }
    return { starts: offsets, total: at };
  }, [bars]);
  return (
    <svg
      viewBox={`0 0 ${total} 28`}
      className="h-7 w-full max-w-40"
      aria-hidden="true"
    >
      {bars.map((w, idx) =>
        idx % 2 === 0 ? (
          <rect key={idx} x={starts[idx]} y={0} width={w * 2} height={28} fill="currentColor" />
        ) : null,
      )}
    </svg>
  );
}

export function BarcodeLabelsDialog({
  items,
  close,
}: {
  items: readonly Item[];
  close: () => void;
}) {
  const { organization } = useWorkspace();
  const currency = organization.currency;
  const [copies, setCopies] = useState("1");
  const repeat = Math.max(1, Math.min(20, Number.parseInt(copies, 10) || 1));

  const labels = useMemo(() => {
    const out: { key: string; item: Item; code: string }[] = [];
    for (const item of items) {
      const code = item.barcode || item.sku || `ITM-${item.id}`;
      for (let i = 0; i < repeat; i++) {
        out.push({ key: `${item.id}-${i}`, item, code });
      }
    }
    return out;
  }, [items, repeat]);

  return (
    <Dialog
      open
      size="lg"
      onOpenChange={(open) => {
        if (!open) close();
      }}
      title="Print barcode & price labels"
      description="Preview SKU/barcode stickers for the currently listed items."
      footer={
        <>
          <Button type="button" variant="secondary" onClick={close}>
            Close
          </Button>
          <Button
            type="button"
            variant="primary"
            onClick={() => window.print()}
          >
            <Printer size={16} aria-hidden="true" />
            Print labels
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <div className="max-w-44 print:hidden">
          <FormField label="Copies per item">
            <Input
              type="number"
              min={1}
              max={20}
              value={copies}
              onChange={(e) => setCopies(e.target.value)}
            />
          </FormField>
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-3 gap-3 max-h-96 overflow-y-auto print:max-h-none print:overflow-visible">
          {labels.map(({ key, item, code }) => (
            <div
              key={key}
              className="flex flex-col items-center justify-between gap-1 border border-border p-3 text-center bg-surface"
            >
              <div className="text-xs font-semibold truncate w-full">
                {item.name}
              </div>
              <BarcodeGraphic code={code} />
              <div className="text-xs font-mono text-muted-foreground">
                {code}
              </div>
              <div className="text-sm font-bold">
                <MoneyText minor={item.price_minor} currency={currency} />
              </div>
            </div>
          ))}
        </div>
      </div>
    </Dialog>
  );
}
