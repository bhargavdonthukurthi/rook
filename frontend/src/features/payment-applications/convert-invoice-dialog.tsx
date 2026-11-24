import React, { useState, useMemo } from "react";
import { useNavigate } from "react-router-dom";
import { useQueryClient } from "@tanstack/react-query";
import {
  FormDialog,
  FormField,
  Input,
  Textarea,
  useOptionalToast,
} from "../../design-system";
import { useAuth } from "../../auth/provider";
import { queryKey } from "../../auth/session";
import { useWorkspace } from "../../app/workspace-context";
import { paymentApplicationsApi } from "../../api/payment-applications";
import type { PaymentApplicationRecord } from "../../domain/payment-application";
import { exponentForCurrency, fromMinor } from "../../domain/money";
import { safeMessage } from "../../api/errors";

export interface ConvertInvoiceDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  application: PaymentApplicationRecord;
  onSuccess?: (createdInvoice: Record<string, unknown>) => void;
}

export function ConvertInvoiceDialog({
  open,
  onOpenChange,
  application,
  onSuccess,
}: ConvertInvoiceDialogProps) {
  if (!open) return null;

  return (
    <ConvertInvoiceDialogContent
      key={`${application.id}-${open}`}
      open={open}
      onOpenChange={onOpenChange}
      application={application}
      onSuccess={onSuccess}
    />
  );
}

function ConvertInvoiceDialogContent({
  open,
  onOpenChange,
  application,
  onSuccess,
}: ConvertInvoiceDialogProps) {
  const { store } = useAuth();
  const { context, organization } = useWorkspace();
  const navigate = useNavigate();
  const toast = useOptionalToast();
  const queryClient = useQueryClient();

  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string>("");

  const defaultReference = useMemo(() => {
    if (organization.invoice_number_prefix && organization.next_invoice_number) {
      return `${organization.invoice_number_prefix}${organization.next_invoice_number}`;
    }
    return `INV-${application.reference.replace(/^APP-/, "")}`;
  }, [organization, application]);

  const todayStr = useMemo(() => new Date().toISOString().slice(0, 10), []);

  const defaultDueDate = useMemo(() => {
    const d = new Date();
    const days =
      typeof (organization as { default_due_days?: number }).default_due_days === "number"
        ? (organization as { default_due_days?: number }).default_due_days!
        : 30;
    d.setDate(d.getDate() + days);
    return d.toISOString().slice(0, 10);
  }, [organization]);

  const defaultNotes = useMemo(
    () => `Payment Application #${application.application_number} (${application.reference})`,
    [application],
  );

  const [reference, setReference] = useState(defaultReference);
  const [issueDate, setIssueDate] = useState(todayStr);
  const [dueDate, setDueDate] = useState(defaultDueDate);
  const [notes, setNotes] = useState(defaultNotes);

  const handleSubmit = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (submitting) return;
    if (!reference.trim()) {
      setError("Invoice reference is required.");
      return;
    }
    if (!issueDate) {
      setError("Issue date is required.");
      return;
    }
    setSubmitting(true);
    setError("");
    try {
      const exp = exponentForCurrency(application.currency || "USD");
      const lineItems = (application.lines || [])
        .filter((l) => (l.current_amount_minor ?? 0) > 0)
        .map((l) => ({
          description: l.item_number ? `${l.item_number}. ${l.description}` : l.description,
          quantity: 1,
          unit_price: fromMinor(l.current_amount_minor, exp),
        }));

      const fallbackItems = [
        {
          description: `Progress Claim #${application.application_number} - ${application.subject || application.reference}`,
          quantity: 1,
          unit_price: fromMinor(application.current_work_minor || 0, exp),
        },
      ];

      const payload: Record<string, unknown> = {
        kind: "invoice",
        reference: reference.trim(),
        issue_date: issueDate,
        due_date: dueDate.trim() || null,
        notes: notes.trim(),
        project_id: application.project_id,
        recipient: application.client_name,
        project: application.project_name,
        currency: application.currency,
        retention_percent: application.retention_percent,
        tax_percent: application.tax_percent,
        items: lineItems.length > 0 ? lineItems : fallbackItems,
      };

      const res = await paymentApplicationsApi.convertToInvoice(
        store.api,
        context,
        application.id,
        payload,
      );

      toast?.notify({
        tone: "success",
        title: "Tax invoice generated successfully.",
      });

      await queryClient.invalidateQueries({
        queryKey: queryKey(context, "payment-application", application.id),
      });
      await queryClient.invalidateQueries({
        queryKey: queryKey(context, "payment-applications"),
      });
      await queryClient.invalidateQueries({
        queryKey: queryKey(context, "documents"),
      });

      onOpenChange(false);

      if (onSuccess) {
        onSuccess(res.invoice);
      } else {
        const invId = res.invoice?.id;
        if (invId) {
          navigate(`/org/${context.orgId}/invoices/${invId}`);
        }
      }
    } catch (err: unknown) {
      setError(safeMessage(err));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <FormDialog
      open={open}
      onOpenChange={onOpenChange}
      title="Generate Tax Invoice"
      description={`Convert Payment Application #${application.application_number} (${application.reference}) into an official tax invoice.`}
      submitLabel="Generate Invoice"
      pending={submitting}
      error={error}
      onSubmit={handleSubmit}
    >
      <div style={{ display: "flex", flexDirection: "column", gap: "16px" }}>
        <FormField label="Invoice Reference" required>
          <Input
            value={reference}
            onChange={(e) => setReference(e.target.value)}
            placeholder="e.g. INV-2026-001"
            required
          />
        </FormField>
        <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "12px" }}>
          <FormField label="Issue Date" required>
            <Input
              type="date"
              value={issueDate}
              onChange={(e) => setIssueDate(e.target.value)}
              required
            />
          </FormField>
          <FormField label="Due Date">
            <Input
              type="date"
              value={dueDate}
              onChange={(e) => setDueDate(e.target.value)}
            />
          </FormField>
        </div>
        <FormField label="Notes">
          <Textarea
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            placeholder="Add payment application terms or invoice notes..."
            rows={3}
          />
        </FormField>
      </div>
    </FormDialog>
  );
}

export default ConvertInvoiceDialog;
