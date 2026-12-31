import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ShieldCheck } from "lucide-react";
import {
  Button,
  Checkbox,
  DetailPanel,
  FormField,
  InlineAlert,
  Input,
  Select,
  useToast,
} from "../../design-system";
import { useAuth } from "../../auth/provider";
import { useWorkspace } from "../../app/workspace-context";
import { canManage } from "../../auth/permissions";
import { queryKey } from "../../auth/session";
import { documentsApi } from "../../api/documents";
import { safeMessage } from "../../api/errors";
import {
  exponentForCurrency,
  fromMinor,
  toMinor,
} from "../../domain/money";

export function QuoteApprovalPolicyCard() {
  const { store } = useAuth();
  const { context, organization, role } = useWorkspace();
  const { notify } = useToast();
  const queryClient = useQueryClient();

  const manage = canManage(role);
  const exponent = exponentForCurrency(organization.currency);
  const currencyLabel = organization.currency || "base currency";
  const policyQuery = useQuery({
    queryKey: queryKey(context, "quote-approval-policy"),
    queryFn: ({ signal }) =>
      documentsApi.getApprovalPolicy(store.api, context, signal),
    enabled: context.orgId !== null,
  });

  const [draft, setDraft] = useState<{
    enabled: boolean;
    thresholdMajor: string;
    requiredRole: string;
  } | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  const current = draft ?? {
    enabled: policyQuery.data?.enabled ?? false,
    thresholdMajor: String(
      fromMinor(policyQuery.data?.threshold_minor ?? 0, exponent),
    ),
    requiredRole: policyQuery.data?.required_role ?? "admin",
  };

  async function save() {
    setSaving(true);
    setError("");
    try {
      const parsed = Number(current.thresholdMajor);
      const threshold_minor =
        Number.isFinite(parsed) && parsed > 0 ? toMinor(parsed, exponent) : 0;
      await documentsApi.updateApprovalPolicy(store.api, context, {
        enabled: current.enabled,
        threshold_minor,
        required_role: current.requiredRole,
      });
      await queryClient.invalidateQueries({
        queryKey: queryKey(context, "quote-approval-policy"),
      });
      setDraft(null);
      notify({ tone: "success", title: "Quotation approval policy saved." });
    } catch (err) {
      setError(safeMessage(err));
    } finally {
      setSaving(false);
    }
  }

  return (
    <DetailPanel title="Quotation Internal Approval Policy">
      <div className="space-y-4">
        <p className="text-xs text-muted-foreground">
          Optional governance rule. When enabled, quotations at or above the value threshold
          require internal approval before non-approver team members can issue them. Cross-currency and rates-only quotations also require approval because the threshold cannot be compared directly.
        </p>
        {error && <InlineAlert tone="error">{error}</InlineAlert>}
        <Checkbox
          checked={current.enabled}
          onCheckedChange={(v) => setDraft({ ...current, enabled: v === true })}
          disabled={!manage || saving}
          label="Require internal approval for high-value quotations"
        />
        {current.enabled && (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <FormField label={`Value threshold (${currencyLabel})`}>
              <Input
                type="number"
                min="0"
                step={exponent === 0 ? "1" : exponent === 3 ? "0.001" : "0.01"}
                value={current.thresholdMajor}
                onChange={(e) =>
                  setDraft({ ...current, thresholdMajor: e.target.value })
                }
                disabled={!manage || saving}
              />
            </FormField>
            <FormField label="Required approver role">
              <Select
                value={current.requiredRole}
                onChange={(e) => setDraft({ ...current, requiredRole: e.target.value })}
                disabled={!manage || saving}
              >
                <option value="admin">Admin or Owner</option>
                <option value="owner">Owner only</option>
              </Select>
            </FormField>
          </div>
        )}
        {manage && (
          <Button
            type="button"
            variant="secondary"
            pending={saving}
            onClick={() => void save()}
          >
            <ShieldCheck aria-hidden="true" />
            Save approval policy
          </Button>
        )}
      </div>
    </DetailPanel>
  );
}
