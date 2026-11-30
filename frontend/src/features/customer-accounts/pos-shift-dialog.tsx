import { useState } from "react";
import {
  Button,
  Dialog,
  FormField,
  InlineAlert,
  Input,
  MoneyInput,
  MoneyText,
  useOptionalToast,
} from "../../design-system";
import { useAuth } from "../../auth/provider";
import { useWorkspace } from "../../app/workspace-context";
import { useResourceAction } from "../../api/resource-hooks";
import { shiftsApi, useShifts } from "../../api/shifts";
import { safeMessage } from "../../api/errors";

export function PosShiftDialog({
  open,
  onOpenChange,
  outlet,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  outlet?: string;
}) {
  const { store } = useAuth();
  const { context, organization } = useWorkspace();
  const toast = useOptionalToast();
  const currency = organization.currency;

  const query = useShifts(open);
  const action = useResourceAction();

  const [openingFloat, setOpeningFloat] = useState<number | null>(0);
  const [closingCash, setClosingCash] = useState<number | null>(null);
  const [note, setNote] = useState("");
  const [error, setError] = useState<string | null>(null);

  const active = query.data?.active_shift ?? null;
  const expected = active?.expected_cash_minor ?? 0;
  const variance =
    closingCash !== null ? closingCash - expected : null;

  async function handleOpenShift() {
    setError(null);
    const ok = await action.run(
      async () => {
        await shiftsApi.open(store.api, context, {
          opening_float_minor: openingFloat ?? 0,
          outlet: outlet || undefined,
          note: note.trim() || undefined,
        });
      },
      ["shifts"],
      "",
    );
    if (!ok) {
      setError("Could not open shift.");
      return;
    }
    toast?.notify({ tone: "success", title: "Shift opened" });
    setNote("");
    onOpenChange(false);
  }

  async function handleCloseShift() {
    if (!active) return;
    if (closingCash === null || closingCash < 0) {
      setError("Enter the counted cash in drawer.");
      return;
    }
    setError(null);
    const ok = await action.run(
      async () => {
        await shiftsApi.close(store.api, context, active.id, {
          closing_cash_minor: closingCash,
          note: note.trim() || undefined,
        });
      },
      ["shifts"],
      "",
    );
    if (!ok) {
      setError("Could not close shift.");
      return;
    }
    toast?.notify({ tone: "success", title: "Shift closed & reconciled" });
    setClosingCash(null);
    setNote("");
    onOpenChange(false);
  }

  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title={active ? "Close & reconcile shift" : "Open cash drawer shift"}
      description={
        active
          ? "Count physical cash in the drawer to reconcile against expected cash."
          : "Record your starting cash float before billing."
      }
      footer={
        <>
          <Button
            type="button"
            variant="secondary"
            onClick={() => onOpenChange(false)}
          >
            Cancel
          </Button>
          {active ? (
            <Button
              type="button"
              variant="primary"
              pending={action.pending}
              onClick={() => void handleCloseShift()}
            >
              Close shift
            </Button>
          ) : (
            <Button
              type="button"
              variant="primary"
              pending={action.pending || query.isLoading}
              onClick={() => void handleOpenShift()}
            >
              Open shift
            </Button>
          )}
        </>
      }
    >
      <div className="space-y-4">
        {query.isError && (
          <InlineAlert tone="error">{safeMessage(query.error)}</InlineAlert>
        )}
        {error && <InlineAlert tone="error">{error}</InlineAlert>}

        {active ? (
          <>
            <div className="grid grid-cols-2 gap-3 rounded border border-border p-3 text-xs">
              <div>
                <div className="text-muted-foreground">Opening float</div>
                <div className="font-semibold">
                  <MoneyText
                    minor={active.opening_float_minor}
                    currency={currency}
                  />
                </div>
              </div>
              <div>
                <div className="text-muted-foreground">Cash sales</div>
                <div className="font-semibold">
                  <MoneyText
                    minor={active.cash_sales_minor ?? 0}
                    currency={currency}
                  />
                </div>
              </div>
              <div>
                <div className="text-muted-foreground">Cash refunds</div>
                <div className="font-semibold">
                  <MoneyText
                    minor={active.cash_refunds_minor ?? 0}
                    currency={currency}
                  />
                </div>
              </div>
              <div>
                <div className="text-muted-foreground">Expected in drawer</div>
                <div className="font-bold">
                  <MoneyText minor={expected} currency={currency} />
                </div>
              </div>
            </div>
            <FormField label="Counted cash in drawer" required>
              <MoneyInput
                currency={currency}
                value={closingCash}
                onChange={setClosingCash}
              />
            </FormField>
            {variance !== null && (
              <div className="flex items-center justify-between text-xs font-semibold">
                <span>Variance</span>
                <span>
                  <MoneyText minor={variance} currency={currency} />
                </span>
              </div>
            )}
          </>
        ) : (
          <FormField label="Opening cash float">
            <MoneyInput
              currency={currency}
              value={openingFloat}
              onChange={setOpeningFloat}
            />
          </FormField>
        )}

        <FormField label="Note (optional)">
          <Input
            value={note}
            onChange={(e) => setNote(e.target.value)}
            placeholder="Shift handoff or variance note"
          />
        </FormField>
      </div>
    </Dialog>
  );
}
