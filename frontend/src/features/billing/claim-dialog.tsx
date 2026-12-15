import { useState, useRef, useEffect } from "react";
import { useQuery } from "@tanstack/react-query";
import { useNavigate } from "react-router-dom";
import {
  Badge,
  Button,
  Dialog,
  FormDialog,
  LoadingState,
  ErrorState,
  InlineAlert,
  FormField,
  Input,
  MoneyText,
  DateText,
} from "../../design-system";
import { FormSection } from "../../layouts";
import { useAuth } from "../../auth/provider";
import { useWorkspace } from "../../app/workspace-context";
import { useResourceAction } from "../../api/resource-hooks";
import { queryKey } from "../../auth/session";
import { billingApi } from "../../api/billing";
import { safeMessage } from "../../api/errors";
import { sumMinor, safeMinor } from "../../domain/money";
import {
  claimPayload,
  type Contract,
  type Unbilled,
  type ClaimSelection,
} from "./model";
import { billingResources } from "./hooks";
export function ClaimDialog({
  contract,
  close,
}: {
  contract: Contract;
  close: () => void;
}) {
  const { store } = useAuth();
  const { context } = useWorkspace();
  const [writing, setWriting] = useState(false);
  const query = useQuery({
    queryKey: queryKey(context, "unbilled", contract.id),
    queryFn: ({ signal }) =>
      billingApi.unbilled(store.api, context, contract.id, signal),
    retry: false,
  });
  const title = "Bill unbilled work";
  const description =
    "Select approved work, milestones and earned SOV progress.";
  if (query.isPending || query.isError)
    return (
      <Dialog
        open
        size="lg"
        title={title}
        description={description}
        onOpenChange={(open) => {
          if (!open) close();
        }}
      >
        {query.isPending ? (
          <LoadingState />
        ) : (
          <ErrorState
            description={safeMessage(query.error)}
            onRetry={() => void query.refetch()}
          />
        )}
      </Dialog>
    );
  return (
    <ClaimForm
      contract={contract}
      data={query.data}
      onPending={setWriting}
      title={title}
      description={description}
      onOpenChange={(open) => {
        if (!open && !writing) close();
      }}
    />
  );
}
function ClaimForm({
  contract,
  data,
  onPending,
  title,
  description,
  onOpenChange,
}: {
  contract: Contract;
  data: Unbilled;
  onPending: (value: boolean) => void;
  title: string;
  description: string;
  onOpenChange: (open: boolean) => void;
}) {
  const { store } = useAuth();
  const { context, organization } = useWorkspace();
  const navigate = useNavigate();
  const action = useResourceAction();
  const busy = useRef(false),
    alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  const [v, setV] = useState<ClaimSelection>({
    timesheets: data.unbilled_timesheets.map((r) => r.id),
    milestones: data.unbilled_milestones.map((r) => r.id),
    items: data.unbilled_sov_items.map((r) => r.id),
    progress: Object.fromEntries(
      data.unbilled_sov_items.map((r) => [String(r.id), r.progress_percent]),
    ),
    retention: true,
  });
  const [error, setError] = useState("");
  const [uncertain, setUncertain] = useState(false);
  const mismatch =
    contract.currency !== organization.currency ||
    data.unbilled_timesheets.some(
      (r) => r.currency && r.currency !== contract.currency,
    );
  const toggle = (
    kind: "timesheets" | "milestones" | "items",
    id: number,
    checked: boolean,
  ) =>
    setV((p) => ({
      ...p,
      [kind]: checked ? [...p[kind], id] : p[kind].filter((i) => i !== id),
    }));
  let subtotal: number | null = null;
  try {
    subtotal = sumMinor([
      ...data.unbilled_timesheets
        .filter((r) => v.timesheets.includes(r.id))
        .map((r) => r.billable_amount_minor),
      ...data.unbilled_milestones
        .filter((r) => v.milestones.includes(r.id))
        .map((r) => r.amount_minor),
      ...data.unbilled_sov_items
        .filter((r) => v.items.includes(r.id))
        .map((r) =>
          safeMinor(
            Math.max(
              0,
              Math.round(
                (r.total_amount_minor * (v.progress[r.id] ?? 0)) / 100,
              ) - r.billed_amount_minor,
            ),
          ),
        ),
    ]);
  } catch {
    /* Incomplete progress inputs have no fabricated preview. */
  }
  return (
    <FormDialog
      open
      size="lg"
      title={title}
      description={description}
      onOpenChange={onOpenChange}
      pending={action.pending}
      submitLabel="Generate progress invoice"
      submitDisabled={uncertain || Boolean(data.billing_blocked_reason)}
      onSubmit={async () => {
        if (busy.current || uncertain) return;
        setError("");
        if (!subtotal || subtotal <= 0) {
          setError("No billable work selected or billable amount is 0.");
          return;
        }
        let body;
        try {
          body = claimPayload(contract.id, v);
        } catch (e) {
          setError(safeMessage(e));
          return;
        }
        busy.current = true;
        onPending(true);
        const ok = await action.run(
          async () => {
            const row = await billingApi.generate(
              store.api,
              context,
              contract.id,
              body,
            );
            if (alive.current && store.isCurrent(context))
              void navigate(`/org/${context.orgId}/invoices/${row.id}`);
          },
          billingResources,
          "Progress invoice generated.",
        );
        busy.current = false;
        if (alive.current && store.isCurrent(context)) {
          onPending(false);
          if (!ok) setUncertain(true);
        }
      }}
    >
      {data.billing_blocked_reason && (
        <InlineAlert tone="warning">{data.billing_blocked_reason}</InlineAlert>
      )}
      {data.lpo_cap_minor != null && data.lpo_cap_minor > 0 && subtotal !== null && (data.billed_to_date_minor ?? 0) + subtotal >= Math.floor((data.lpo_cap_minor * 80) / 100) && (
        <InlineAlert tone="warning">
          Billed total including this invoice will be{" "}
          <MoneyText currency={contract.currency} minor={(data.billed_to_date_minor ?? 0) + subtotal} />{" "}
          against LPO cap <MoneyText currency={contract.currency} minor={data.lpo_cap_minor} />.
        </InlineAlert>
      )}
      {mismatch && (
        <InlineAlert tone="warning">
          Source work and contract currencies differ. This backend bills source
          minor amounts using {contract.currency}; no FX conversion occurs. A
          reliable combined preview is unavailable. Review source records before
          generating.
        </InlineAlert>
      )}
      <FormSection title="Client-signed & waived timesheets">
        <Button
          variant="ghost"
          onClick={() =>
            setV((p) => ({
              ...p,
              timesheets: data.unbilled_timesheets.map((r) => r.id),
            }))
          }
        >
          Select all timesheets
        </Button>
        <Button
          variant="ghost"
          onClick={() => setV((p) => ({ ...p, timesheets: [] }))}
        >
          Deselect all timesheets
        </Button>
        {data.unbilled_timesheets.map((r) => (
          <div key={r.id}>
            <FormField
              label={`${r.employee_name}${r.trade ? ` (${r.trade})` : ""} · ${r.description || r.notes}`}
            >
              <Input
                type="checkbox"
                checked={v.timesheets.includes(r.id)}
                onChange={(e) => toggle("timesheets", r.id, e.target.checked)}
              />
            </FormField>
            <p className="flex flex-wrap items-center gap-2">
              <DateText value={r.work_date} /> · {r.total_hours} hours · Billable:{" "}
              <MoneyText
                currency={r.currency || contract.currency}
                minor={r.billable_amount_minor}
              />
              {r.signature_waived ? (
                <Badge tone="warning">Signature waived</Badge>
              ) : (
                <Badge tone="success">Client signed</Badge>
              )}
              {r.is_holiday ? <Badge tone="info">Public holiday</Badge> : null}
            </p>
            {!r.currency && (
              <p>
                Backend claim interprets these source minors in{" "}
                {contract.currency}.
              </p>
            )}
          </div>
        ))}
        {data.unbilled_timesheets.length === 0 && (
          <p>No unbilled client-signed or waived timesheets.</p>
        )}
      </FormSection>
      <FormSection title="Unbilled milestones">
        <Button
          variant="ghost"
          onClick={() =>
            setV((p) => ({
              ...p,
              milestones: data.unbilled_milestones.map((r) => r.id),
            }))
          }
        >
          Select all milestones
        </Button>
        <Button
          variant="ghost"
          onClick={() => setV((p) => ({ ...p, milestones: [] }))}
        >
          Deselect all milestones
        </Button>
        {data.unbilled_milestones.map((r) => (
          <div key={r.id}>
            <FormField label={r.title}>
              <Input
                type="checkbox"
                checked={v.milestones.includes(r.id)}
                onChange={(e) => toggle("milestones", r.id, e.target.checked)}
              />
            </FormField>
            <MoneyText
              currency={organization.currency}
              minor={r.amount_minor}
            />
          </div>
        ))}
        {data.unbilled_milestones.length === 0 && (
          <p>No unbilled milestones.</p>
        )}
      </FormSection>
      <FormSection title="Earned SOV progress">
        <Button
          variant="ghost"
          onClick={() =>
            setV((p) => ({
              ...p,
              items: data.unbilled_sov_items.map((r) => r.id),
            }))
          }
        >
          Select all SOV items
        </Button>
        <Button
          variant="ghost"
          onClick={() => setV((p) => ({ ...p, items: [] }))}
        >
          Deselect all SOV items
        </Button>
        {data.unbilled_sov_items.map((r) => (
          <div key={r.id}>
            <FormField label={r.description}>
              <Input
                type="checkbox"
                checked={v.items.includes(r.id)}
                onChange={(e) => toggle("items", r.id, e.target.checked)}
              />
            </FormField>
            <FormField label={`Progress for ${r.item_number || r.description}`}>
              <Input
                type="number"
                min={0}
                max={100}
                value={v.progress[r.id] ?? ""}
                onChange={(e) =>
                  setV((p) => ({
                    ...p,
                    progress: { ...p.progress, [r.id]: Number(e.target.value) },
                  }))
                }
              />
            </FormField>
            <p>
              Previously billed:{" "}
              <MoneyText
                currency={contract.currency}
                minor={r.billed_amount_minor}
              />
            </p>
          </div>
        ))}
        {data.unbilled_sov_items.length === 0 && <p>No earned SOV progress.</p>}
      </FormSection>
      <FormField label={`Apply retention (${contract.retention_percent}% on pre-VAT net)`}>
        <Input
          type="checkbox"
          checked={v.retention}
          onChange={(e) => setV((p) => ({ ...p, retention: e.target.checked }))}
        />
      </FormField>
      {!mismatch && subtotal !== null && (() => {
        const taxPct = contract.tax_percent ?? 0;
        const taxMinor = safeMinor(Math.round((subtotal * taxPct) / 100));
        const totalMinor = sumMinor([subtotal, taxMinor]);
        const retentionMinor = safeMinor(
          Math.round((subtotal * (v.retention ? contract.retention_percent : 0)) / 100),
        );
        return (
          <p>
            Net ex-VAT: <MoneyText currency={contract.currency} minor={subtotal} /> ·{" "}
            VAT ({taxPct}%): <MoneyText currency={contract.currency} minor={taxMinor} /> ·{" "}
            Total: <MoneyText currency={contract.currency} minor={totalMinor} /> ·{" "}
            Pre-VAT retention: <MoneyText currency={contract.currency} minor={retentionMinor} /> ·{" "}
            Payable now: <MoneyText currency={contract.currency} minor={sumMinor([totalMinor, -retentionMinor])} />
          </p>
        );
      })()}
      <p>
        Saved invoice totals and billing linkage are calculated by the server.
      </p>
      {error && <InlineAlert tone="error">{error}</InlineAlert>}
      {action.error && <InlineAlert tone="error">{action.error}</InlineAlert>}
      {uncertain && (
        <InlineAlert tone="warning">
          The outcome may be uncertain. Close and refresh the contract and
          invoice list to reconcile saved records before starting another
          deliberate claim.
        </InlineAlert>
      )}
      <DateText value={contract.start_date} />
    </FormDialog>
  );
}
