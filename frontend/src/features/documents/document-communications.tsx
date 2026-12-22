import { useEffect, useRef, useState, type FormEvent } from "react";
import { Link } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Badge,
  Button,
  buttonVariants,
  Checkbox,
  ConfirmDialog,
  DateText,
  DetailPanel,
  Dialog,
  FormField,
  InlineAlert,
  Input,
  Select,
  Textarea,
  MoneyText,
  statusLabel,
} from "../../design-system";
import { useWorkspace } from "../../app/workspace-context";
import { useAuth } from "../../auth/provider";
import { queryKey } from "../../auth/session";
import { canManage } from "../../auth/permissions";
import { communicationsApi } from "../../api/communications";
import { documentsApi } from "../../api/documents";
import { safeMessage } from "../../api/errors";
import { formatQuoteRevision } from "../../domain/quote-revision";
import { savedMinor, toDraft, type AnyDocumentRow, type DocumentRow } from "./model";
import { useInvalidateDocuments } from "./hooks";
import { createDocumentPdf } from "./pdf";
import { Copy, Link2, Mail, MessageSquarePlus, Send, Trash2 } from "lucide-react";

function deliveryTone(status: string): "success" | "danger" | "warning" | "info" | "neutral" {
  switch (status) {
    case "delivered":
      return "success";
    case "bounced":
    case "failed":
      return "danger";
    case "sent":
      return "info";
    case "queued":
      return "warning";
    default:
      return "neutral";
  }
}

export function SendDocumentEmailDialog({
  open,
  onOpenChange,
  documentId,
  reference,
  kind,
  defaultEmail,
  defaultSubject,
  recipientName,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  documentId: number;
  reference: string;
  kind: "quote" | "invoice" | "credit_note";
  defaultEmail: string;
  defaultSubject?: string;
  recipientName: string;
}) {
  const { store } = useAuth();
  const { context, organization } = useWorkspace();
  const queryClient = useQueryClient();
  const invalidateDocuments = useInvalidateDocuments();

  const label = kind === "quote" ? "Quote" : kind === "credit_note" ? "Credit Note" : "Invoice";
  const defaultSubjectText = defaultSubject ?? `${label} ${reference} from ${organization.name}`;
  const defaultMessage = `Dear ${recipientName || "Customer"},\n\nPlease review ${label.toLowerCase()} ${reference} from ${organization.name}.`;
  const [email, setEmail] = useState(defaultEmail);
  const [subject, setSubject] = useState(defaultSubjectText);
  const [message, setMessage] = useState(defaultMessage);
  const [includePortal, setIncludePortal] = useState(false);
  const [allowPay, setAllowPay] = useState(kind === "invoice");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [doneUrl, setDoneUrl] = useState<string | null>(null);

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    if (!email.trim()) {
      setError("Enter a recipient email address.");
      return;
    }
    setBusy(true);
    setError(null);
    setDoneUrl(null);
    try {
      const current = await documentsApi.prepareReference(store.api, context, documentId);
      await invalidateDocuments(context);
      if (!store.isCurrent(context)) return;
      if (current.storage_key && current.pdf_reference !== current.reference) {
        const pdfRow: DocumentRow = {
          ...current,
          kind: current.kind === "quote" ? "quote" : "invoice",
        };
        const pdf = await createDocumentPdf(
          organization,
          toDraft(current, organization.currency),
          context,
          (captured) => store.isCurrent(captured),
          new AbortController().signal,
          pdfRow,
        );
        if (!store.isCurrent(context)) return;
        await documentsApi.uploadPdf(store.api, context, documentId, pdf, current.reference);
      }
      if (!store.isCurrent(context)) return;
      const finalSubject = !defaultSubject && subject === defaultSubjectText
        ? `${label} ${current.reference} from ${organization.name}`
        : subject;
      const finalMessage = message === defaultMessage
        ? `Dear ${recipientName || "Customer"},\n\nPlease review ${label.toLowerCase()} ${current.reference} from ${organization.name}.`
        : message;
      const res = await communicationsApi.sendDocumentEmail(store.api, context, documentId, {
        recipient_email: email.trim(),
        subject: finalSubject.trim() || `${label} ${current.reference}`,
        message: finalMessage.trim(),
        include_portal_link: includePortal,
        allow_payment: kind === "invoice" ? allowPay : false,
      });
      await queryClient.invalidateQueries({
        queryKey: queryKey(context, "doc-timeline", String(documentId)),
      });
      await queryClient.invalidateQueries({
        queryKey: queryKey(context, "share-links", "document", String(documentId)),
      });
      const portalUrl = typeof res.portal_url === "string" ? res.portal_url : "";
      if (portalUrl) {
        setDoneUrl(portalUrl);
      } else {
        onOpenChange(false);
      }
    } catch (err) {
      setError(safeMessage(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title={`Send ${label} by Email`}
      description={`Email ${label.toLowerCase()} ${reference || "draft"} to the customer.`}
    >
      <form className="space-y-4" onSubmit={(e) => void onSubmit(e)}>
        {error && <InlineAlert tone="error">{error}</InlineAlert>}
        {doneUrl && (
          <InlineAlert tone="success">
            Email queued &amp; sent cleanly. Customer portal link:{" "}
            <span className="font-mono text-xs break-all">{doneUrl}</span>
          </InlineAlert>
        )}
        <FormField label="Recipient email" required>
          <Input
            type="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            placeholder="accounts@client.com"
            disabled={busy}
          />
        </FormField>
        <FormField label="Subject" required>
          <Input
            value={subject}
            onChange={(e) => setSubject(e.target.value)}
            disabled={busy}
          />
        </FormField>
        <FormField label="Message">
          <Textarea
            rows={4}
            value={message}
            onChange={(e) => setMessage(e.target.value)}
            disabled={busy}
          />
        </FormField>
        <div className="space-y-2">
          <Checkbox
            checked={includePortal}
            onCheckedChange={(v) => setIncludePortal(v === true)}
            label="Include secure Customer Portal link in email"
            disabled={busy}
          />
          {kind === "invoice" && includePortal && (
            <Checkbox
              checked={allowPay}
              onCheckedChange={(v) => setAllowPay(v === true)}
              label="Allow online payment on Customer Portal"
              disabled={busy}
            />
          )}
        </div>
        <div className="flex justify-end gap-2 pt-2">
          <Button
            type="button"
            variant="secondary"
            onClick={() => onOpenChange(false)}
            disabled={busy}
          >
            {doneUrl ? "Close" : "Cancel"}
          </Button>
          {!doneUrl && (
            <Button type="submit" pending={busy}>
              <Send aria-hidden="true" />
              Send Email
            </Button>
          )}
        </div>
      </form>
    </Dialog>
  );
}

export function SharePortalDialog({
  open,
  onOpenChange,
  entityType,
  entityId,
  title,
  allowPaymentOption = false,
  beforeCreate,
  prepareMessage,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  entityType: "document" | "statement";
  entityId: number;
  title: string;
  allowPaymentOption?: boolean;
  beforeCreate?: () => Promise<void>;
  prepareMessage?: string;
}) {
  const { store } = useAuth();
  const { context, role } = useWorkspace();
  const queryClient = useQueryClient();
  const invalidateDocuments = useInvalidateDocuments();
  const manage = canManage(role);

  const [allowPayment, setAllowPayment] = useState(allowPaymentOption);
  const [canAccept, setCanAccept] = useState(true);
  const [canDecline, setCanDecline] = useState(true);
  const [canRequestChanges, setCanRequestChanges] = useState(true);
  const [canDownloadPdf, setCanDownloadPdf] = useState(true);
  const [requireOtp, setRequireOtp] = useState(false);
  const [allowedEmail, setAllowedEmail] = useState("");
  const [expiresInDays, setExpiresInDays] = useState("30");
  const [createdUrl, setCreatedUrl] = useState<string | null>(null);
  const [replaceConfirmOpen, setReplaceConfirmOpen] = useState(false);
  const [revokeId, setRevokeId] = useState<number | null>(null);
  const [copied, setCopied] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saveMessage, setSaveMessage] = useState<string | null>(null);

  const linksQuery = useQuery({
    queryKey: queryKey(context, "share-links", entityType, String(entityId)),
    queryFn: ({ signal }) =>
      communicationsApi.listShareLinks(store.api, context, entityType, entityId, signal),
    enabled: open,
  });

  const [nowMs, setNowMs] = useState(0);
  useEffect(() => {
    if (!open) return;
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setNowMs(Date.now());
  }, [open, linksQuery.dataUpdatedAt]);

  const activeLink = (linksQuery.data ?? []).find((link) => {
    const expired =
      !!link.expires_at && nowMs > 0 && Date.parse(link.expires_at) <= nowMs;
    return !link.revoked_at && !expired;
  });
  const activeLinkId = activeLink?.id;
  const historyLinks = (linksQuery.data ?? []).filter(
    (link) => link.id !== activeLinkId,
  );
  const publishedContext =
    (activeLink?.published_context ?? linksQuery.data?.[0]?.published_context) ||
    null;

  const activeUrlQuery = useQuery({
    queryKey: queryKey(context, "share-link-url", String(activeLinkId ?? 0)),
    queryFn: () =>
      communicationsApi.retrieveShareLinkUrl(store.api, context, activeLinkId!),
    enabled: open && Boolean(activeLinkId) && !createdUrl,
    retry: false,
  });

  const retrievedUrl =
    activeUrlQuery.data?.recoverable && activeUrlQuery.data.portal_url
      ? activeUrlQuery.data.portal_url
      : null;
  const unrecoverableLegacy =
    activeUrlQuery.data?.recoverable === false &&
    activeUrlQuery.data.reason === "legacy_unencrypted";
  const retrieving = activeUrlQuery.isPending && Boolean(activeLinkId) && !createdUrl;
  const retrieveError = activeUrlQuery.isError
    ? safeMessage(activeUrlQuery.error)
    : activeUrlQuery.data?.recoverable === false && !unrecoverableLegacy
      ? "Could not retrieve the portal link URL."
      : null;

  // Preserve the active link's access, permissions, and expiry when opening the dialog
  // so editing or replacing a link never silently reverts it to defaults.
  const hydratedLinkIdRef = useRef<number | null>(null);
  useEffect(() => {
    if (!open) {
      hydratedLinkIdRef.current = null;
      return;
    }
    if (!activeLink) {
      if (hydratedLinkIdRef.current !== null) {
        hydratedLinkIdRef.current = null;
        // eslint-disable-next-line react-hooks/set-state-in-effect
        setExpiresInDays("30");
      }
      return;
    }
    if (hydratedLinkIdRef.current === activeLink.id) return;
    hydratedLinkIdRef.current = activeLink.id;
    setAllowPayment(allowPaymentOption ? Boolean(activeLink.allow_payment) : false);
    setRequireOtp(Boolean(activeLink.require_otp));
    setAllowedEmail(activeLink.allowed_email ?? "");
    // Default expiry dropdown to "keep" when managing an existing link so admins
    // only extend/reset expiry intentionally.
    setExpiresInDays("keep");
    const perms = activeLink.portal_permissions_json;
    if (perms && typeof perms === "object") {
      if (typeof perms.can_accept === "boolean") setCanAccept(perms.can_accept);
      if (typeof perms.can_decline === "boolean") setCanDecline(perms.can_decline);
      if (typeof perms.can_request_changes === "boolean") setCanRequestChanges(perms.can_request_changes);
      if (typeof perms.can_download_pdf === "boolean") setCanDownloadPdf(perms.can_download_pdf);
    }
  }, [open, activeLink, allowPaymentOption]);

  async function saveLinkSettings() {
    if (busy || !activeLink) return;
    if (entityType === "document" && requireOtp) {
      const emailInput = document.createElement("input");
      emailInput.type = "email";
      emailInput.required = true;
      emailInput.value = allowedEmail.trim();
      if (!emailInput.checkValidity()) {
        setError("Enter the recipient email address for this private link.");
        return;
      }
    }
    setBusy(true);
    setError(null);
    setSaveMessage(null);
    try {
      const days = expiresInDays === "keep" ? undefined : Number(expiresInDays) || 30;
      await communicationsApi.updateShareLink(store.api, context, activeLink.id, {
        allow_payment: allowPaymentOption ? allowPayment : false,
        ...(days ? { expires_in_days: days } : {}),
        ...(entityType === "document"
          ? {
              permissions: {
                can_accept: canAccept,
                can_decline: canDecline,
                can_request_changes: canRequestChanges,
                can_download_pdf: canDownloadPdf,
              },
              require_otp: requireOtp,
              allowed_email: requireOtp ? allowedEmail.trim() : "",
            }
          : {}),
      });
      if (!store.isCurrent(context)) return;
      await queryClient.invalidateQueries({
        queryKey: queryKey(context, "share-links", entityType, String(entityId)),
      });
      setExpiresInDays("keep");
      setSaveMessage("Changes saved. The existing portal link URL stays the same.");
    } catch (err) {
      if (store.isCurrent(context)) setError(safeMessage(err));
    } finally {
      setBusy(false);
    }
  }

  async function createLink() {
    if (busy) return;
    if (entityType === "document" && requireOtp) {
      const emailInput = document.createElement("input");
      emailInput.type = "email";
      emailInput.required = true;
      emailInput.value = allowedEmail.trim();
      if (!emailInput.checkValidity()) {
        setError("Enter the recipient email address for this private link.");
        return;
      }
    }
    setBusy(true);
    setError(null);
    setSaveMessage(null);
    setCopied(false);
    let prepared = false;
    try {
      await beforeCreate?.();
      prepared = Boolean(beforeCreate);
      if (!store.isCurrent(context)) return;
      const days = expiresInDays === "keep" ? 30 : Number(expiresInDays) || 30;
      const created = await communicationsApi.createShareLink(store.api, context, {
        entity_type: entityType,
        entity_id: entityId,
        allow_payment: allowPaymentOption ? allowPayment : false,
        expires_in_days: days,
        ...(entityType === "document"
          ? {
              permissions: {
                can_accept: canAccept,
                can_decline: canDecline,
                can_request_changes: canRequestChanges,
                can_download_pdf: canDownloadPdf,
              },
              require_otp: requireOtp,
              ...(requireOtp && allowedEmail.trim()
                ? { allowed_email: allowedEmail.trim() }
                : {}),
            }
          : {}),
      });
      if (!store.isCurrent(context)) return;
      const localUrl = `${window.location.origin}${created.portal_path}`;
      setCreatedUrl(localUrl);
      if (entityType === "document") await invalidateDocuments(context);
      await queryClient.invalidateQueries({
        queryKey: queryKey(context, "share-links", entityType, String(entityId)),
      });
    } catch (err) {
      if (store.isCurrent(context)) setError(`${prepared ? "Document preparation completed, but link creation did not finish. Retry creating the link. " : ""}${safeMessage(err)}`);
    } finally {
      setBusy(false);
    }
  }

  async function revokeLink(linkId: number) {
    setBusy(true);
    setError(null);
    setSaveMessage(null);
    try {
      await communicationsApi.revokeShareLink(store.api, context, linkId);
      setCreatedUrl(null);
      hydratedLinkIdRef.current = null;
      setExpiresInDays("30");
      await Promise.all([
        queryClient.invalidateQueries({
          queryKey: queryKey(context, "share-links", entityType, String(entityId)),
        }),
        queryClient.removeQueries({
          queryKey: queryKey(context, "share-link-url", String(linkId)),
        }),
      ]);
    } catch (err) {
      setError(safeMessage(err));
    } finally {
      setBusy(false);
    }
  }

  async function copyUrl(url: string) {
    try {
      await navigator.clipboard.writeText(url);
      setCopied(true);
    } catch {
      setError("Copy the link manually from the Portal URL field.");
    }
  }

  const displayUrl = createdUrl ?? retrievedUrl;
  const isCheckingLinks = linksQuery.isPending;
  const linksFailed = linksQuery.isError;
  const isManageMode = Boolean(activeLink);

  return (
    <>
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (busy && !next) return;
        if (!next) {
          setCreatedUrl(null);
          setReplaceConfirmOpen(false);
          setCopied(false);
          setError(null);
          setSaveMessage(null);
        }
        onOpenChange(next);
      }}
      title={`Portal link — ${title}`}
      description={
        isManageMode
          ? "Update access, permissions, or expiry while keeping the exact same portal link."
          : "Create a single persistent customer portal link for this record."
      }
    >
      <div className="space-y-4">
        {error && <InlineAlert tone="error">{error}</InlineAlert>}
        {saveMessage && <InlineAlert tone="success">{saveMessage}</InlineAlert>}
        {!isManageMode && prepareMessage && <InlineAlert tone="info">{prepareMessage}</InlineAlert>}

        {isCheckingLinks && (
          <div className="border border-border p-4 text-xs text-muted-foreground">
            Checking for an existing portal link...
          </div>
        )}

        {linksFailed && (
          <InlineAlert
            tone="error"
            action={
              <Button
                size="sm"
                variant="secondary"
                onClick={() => void linksQuery.refetch()}
              >
                Retry
              </Button>
            }
          >
            Could not check existing portal links. Retry before creating a new link.
          </InlineAlert>
        )}

        {!isCheckingLinks && !linksFailed && (
          <>
            {publishedContext && (
              <InlineAlert tone={publishedContext.available ? "info" : "warning"}>
                <div className="space-y-1 text-xs">
                  {publishedContext.available ? (
                    <p>
                      Customers currently see{" "}
                      <strong>
                        {publishedContext.published_reference || "this quotation"} (
                        {formatQuoteRevision(publishedContext.published_revision_number)})
                      </strong>
                      .
                    </p>
                  ) : (
                    <p>
                      The customer portal is currently unavailable:{" "}
                      {publishedContext.unavailable_reason === "archived"
                        ? "this quotation is archived."
                        : publishedContext.unavailable_reason === "withdrawn"
                          ? "this quotation was withdrawn."
                          : publishedContext.unavailable_reason === "superseded"
                            ? "this quotation was superseded."
                            : publishedContext.unavailable_reason === "pending_approval"
                              ? "the revision is awaiting internal approval and has not been published."
                              : "no revision has been issued yet."}
                    </p>
                  )}
                  {publishedContext.has_newer_draft && (
                    <p>
                      A newer draft (
                      {formatQuoteRevision(publishedContext.newer_revision_number)})
                      is saved internally and not yet visible to customers.
                    </p>
                  )}
                  {publishedContext.has_newer_pending_approval && (
                    <p>
                      A newer revision (
                      {formatQuoteRevision(publishedContext.newer_revision_number)})
                      is pending internal approval and not yet visible to customers.
                    </p>
                  )}
                </div>
              </InlineAlert>
            )}

            {/* Active link card when a link already exists */}
            {activeLink && (
              <div className="border border-border p-3 bg-surface-subtle space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-2 text-xs">
                    <Badge tone="success">Active</Badge>
                    {activeLink.allow_payment && <Badge tone="info">Pay enabled</Badge>}
                    <Badge tone="neutral">
                      {activeLink.require_otp
                        ? activeLink.allowed_email
                          ? "Private link"
                          : "Email verification required"
                        : "Public link"}
                    </Badge>
                  </div>
                  {manage && (
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      onClick={() => setRevokeId(activeLink.id)}
                      disabled={busy}
                    >
                      <Trash2 aria-hidden="true" />
                      Revoke
                    </Button>
                  )}
                </div>

                {displayUrl ? (
                  <div className="space-y-2">
                    <Input
                      readOnly
                      value={displayUrl}
                      aria-label="Portal URL"
                    />
                    <div className="flex flex-wrap items-center gap-2">
                      <Button
                        type="button"
                        variant="secondary"
                        size="sm"
                        onClick={() => void copyUrl(displayUrl)}
                      >
                        <Copy aria-hidden="true" />
                        {copied ? "Copied" : "Copy link"}
                      </Button>
                      <a
                        href={displayUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className={buttonVariants({ variant: "secondary", size: "sm" })}
                      >
                        Open portal
                      </a>
                    </div>
                  </div>
                ) : retrieving ? (
                  <p className="text-xs text-muted-foreground">Loading portal URL...</p>
                ) : unrecoverableLegacy ? (
                  <InlineAlert tone="warning">
                    Created before link recovery was enabled — use Replace link to generate a retrievable URL.
                  </InlineAlert>
                ) : retrieveError ? (
                  <InlineAlert
                    tone="error"
                    action={
                      <Button
                        type="button"
                        size="sm"
                        variant="secondary"
                        onClick={() => void activeUrlQuery.refetch()}
                      >
                        Retry
                      </Button>
                    }
                  >
                    {retrieveError}
                  </InlineAlert>
                ) : null}

                <p className="text-xs text-muted-foreground">
                  Created <DateText value={activeLink.created_at} />
                  {activeLink.expires_at && (
                    <> · Expires <DateText value={activeLink.expires_at} kind="timestamp" /></>
                  )}
                  {activeLink.last_viewed_at && (
                    <> · Viewed <DateText value={activeLink.last_viewed_at} /></>
                  )}
                </p>
              </div>
            )}

            {/* Settings section (editable in place for admins, or for creating a new link) */}
            {(manage || !activeLink) && (
              <>
                {allowPaymentOption && (
                  <Checkbox
                    checked={allowPayment}
                    onCheckedChange={(v) => {
                      setAllowPayment(v === true);
                      setSaveMessage(null);
                    }}
                    label="Enable Pay Online button on this portal link"
                    disabled={busy}
                  />
                )}
                {entityType === "document" && (
                  <div className="space-y-3 border border-border p-3">
                    <div className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                      Customer permissions
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                      <Checkbox
                        checked={canAccept}
                        onCheckedChange={(v) => {
                          setCanAccept(v === true);
                          setSaveMessage(null);
                        }}
                        label="Allow customer acceptance"
                        disabled={busy}
                      />
                      <Checkbox
                        checked={canDecline}
                        onCheckedChange={(v) => {
                          setCanDecline(v === true);
                          setSaveMessage(null);
                        }}
                        label="Allow customer decline"
                        disabled={busy}
                      />
                      <Checkbox
                        checked={canRequestChanges}
                        onCheckedChange={(v) => {
                          setCanRequestChanges(v === true);
                          setSaveMessage(null);
                        }}
                        label="Allow change requests"
                        disabled={busy}
                      />
                      <Checkbox
                        checked={canDownloadPdf}
                        onCheckedChange={(v) => {
                          setCanDownloadPdf(v === true);
                          setSaveMessage(null);
                        }}
                        label="Allow PDF download"
                        disabled={busy}
                      />
                    </div>
                    <FormField label="Link access">
                      <Select
                        value={requireOtp ? "private" : "public"}
                        onChange={(event) => {
                          setRequireOtp(event.target.value === "private");
                          setSaveMessage(null);
                        }}
                        disabled={busy}
                      >
                        <option value="public">Public link — anyone with the link</option>
                        <option value="private">Private link — verify recipient email</option>
                      </Select>
                    </FormField>
                    <p className="text-xs text-muted-foreground">
                      {requireOtp
                        ? "Only the recipient below can open this link after verifying a code sent to their email."
                        : "Anyone with this link can view the document until it expires or is revoked."}
                    </p>
                    {requireOtp && (
                      <FormField label="Recipient email" required>
                        <Input
                          type="email"
                          value={allowedEmail}
                          onChange={(e) => {
                            setAllowedEmail(e.target.value);
                            setSaveMessage(null);
                          }}
                          placeholder="buyer@client.com"
                          disabled={busy}
                        />
                      </FormField>
                    )}
                    <FormField label={activeLink ? "Update expiry" : "Link expiry"}>
                      <Select
                        value={expiresInDays}
                        onChange={(e) => {
                          setExpiresInDays(e.target.value);
                          setSaveMessage(null);
                        }}
                        disabled={busy}
                      >
                        {activeLink && (
                          <option value="keep">Keep current expiry</option>
                        )}
                        <option value="7">7 days from today</option>
                        <option value="14">14 days from today</option>
                        <option value="30">30 days from today</option>
                        <option value="60">60 days from today</option>
                        <option value="90">90 days from today</option>
                      </Select>
                    </FormField>
                  </div>
                )}
              </>
            )}

            {/* Action bar */}
            <div className="flex flex-wrap justify-between items-center gap-2">
              {activeLink ? (
                manage ? (
                  <>
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      disabled={busy}
                      onClick={() => setReplaceConfirmOpen(true)}
                    >
                      Replace link
                    </Button>
                    {entityType === "document" && (
                      <Button
                        type="button"
                        pending={busy}
                        onClick={() => void saveLinkSettings()}
                      >
                        Save changes
                      </Button>
                    )}
                  </>
                ) : (
                  <span className="text-xs text-muted-foreground">
                    Only admins or owners can update, replace, or revoke this portal link.
                  </span>
                )
              ) : (
                <>
                  <span className="text-xs text-muted-foreground">
                    {entityType === "document"
                      ? "Creates a single active portal link that stays updated across revisions."
                      : "Anyone with the statement link can view it for 30 days, unless revoked earlier."}
                  </span>
                  <Button type="button" pending={busy} onClick={() => void createLink()}>
                    <Link2 aria-hidden="true" />
                    Create link
                  </Button>
                </>
              )}
            </div>

            {historyLinks.length > 0 && (
              <div className="space-y-2 pt-2 border-t border-border">
                <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                  Previous Links
                </p>
                {historyLinks.map((link) => {
                  const expired =
                    !!link.expires_at &&
                    nowMs > 0 &&
                    Date.parse(link.expires_at) <= nowMs;
                  return (
                    <div
                      key={link.id}
                      className="flex flex-wrap items-center justify-between gap-3 border-b border-border py-2 text-xs"
                    >
                      <div className="space-y-0.5">
                        <div className="flex flex-wrap items-center gap-2">
                          <Badge tone={link.revoked_at || expired ? "neutral" : "success"}>
                            {link.revoked_at ? "Revoked" : expired ? "Expired" : "Active"}
                          </Badge>
                          <Badge tone="neutral">
                            {link.require_otp
                              ? link.allowed_email
                                ? "Private link"
                                : "Email verification required"
                              : "Public link"}
                          </Badge>
                        </div>
                        <p className="text-muted-foreground">
                          Created <DateText value={link.created_at} />
                          {link.expires_at && (
                            <> · {expired ? "Expired" : "Expires"} <DateText value={link.expires_at} kind="timestamp" /></>
                          )}
                          {link.last_viewed_at && (
                            <> · Viewed <DateText value={link.last_viewed_at} /></>
                          )}
                        </p>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </>
        )}
      </div>
    </Dialog>
    <ConfirmDialog
      open={replaceConfirmOpen}
      title="Replace active portal link?"
      description="The previous portal URL will stop working immediately. Customers will need the new link to open this record."
      confirmLabel="Replace link"
      onOpenChange={(next) => { if (!next) setReplaceConfirmOpen(false); }}
      onConfirm={async () => {
        setReplaceConfirmOpen(false);
        await createLink();
      }}
    />
    <ConfirmDialog open={revokeId !== null} title="Revoke portal link?" description="Customers will no longer be able to use this link." confirmLabel="Revoke link" onOpenChange={(next) => { if (!next) setRevokeId(null); }} onConfirm={async () => {
      if (revokeId !== null) await revokeLink(revokeId);
      setRevokeId(null);
    }} />
    </>
  );
}

export function IssueCreditNoteDialog({
  open,
  onOpenChange,
  invoice,
  currency,
  onCreated,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  invoice: AnyDocumentRow;
  currency: string;
  onCreated: (creditNoteId: number) => void;
}) {
  const { store } = useAuth();
  const { context, role } = useWorkspace();
  const invalidate = useInvalidateDocuments();
  const manage = canManage(role);

  const [mode, setMode] = useState<"full" | "partial">("full");
  const [partialAmount, setPartialAmount] = useState("");
  const [partialDesc, setPartialDesc] = useState(`Adjustment credit for ${invoice.reference}`);
  const [notes, setNotes] = useState(`Credit note against ${invoice.reference}`);
  const [issueImmediately, setIssueImmediately] = useState(manage);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    let items:
      | Array<{ description: string; quantity: number; unitPrice: number }>
      | undefined;
    if (mode === "partial") {
      const amt = Number(partialAmount);
      if (!Number.isFinite(amt) || amt <= 0) {
        setError("Enter a positive credit amount.");
        return;
      }
      items = [
        {
          description: partialDesc.trim() || `Credit for ${invoice.reference}`,
          quantity: 1,
          unitPrice: amt,
        },
      ];
    }

    setBusy(true);
    try {
      const created = await documentsApi.createCreditNote(store.api, context, invoice.id, {
        notes: notes.trim(),
        status: issueImmediately && manage ? "approved" : "draft",
        items,
      });
      await invalidate(context);
      onOpenChange(false);
      onCreated(created.id);
    } catch (err) {
      setError(safeMessage(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title={`Issue Credit Note for ${invoice.reference}`}
      description="Create a partial or full credit note against this invoice."
    >
      <form className="space-y-4" onSubmit={(e) => void onSubmit(e)}>
        {error && <InlineAlert tone="error">{error}</InlineAlert>}
        <div className="border border-border bg-surface-subtle/50 p-3 space-y-2 text-sm">
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div>
              <p className="text-xs text-muted-foreground">Original invoice</p>
              <p className="font-semibold text-foreground">{invoice.reference}</p>
              <p className="text-xs text-muted-foreground">
                Total:{" "}
                <MoneyText
                  currency={currency}
                  minor={savedMinor(invoice.total_minor, invoice.total, currency)}
                />
              </p>
            </div>
            <div>
              <p className="text-xs text-muted-foreground">Current balance due</p>
              <p className="font-semibold text-foreground tabular-nums">
                <MoneyText
                  currency={currency}
                  minor={savedMinor(invoice.balance_due_minor, invoice.balance_due, currency)}
                />
              </p>
            </div>
            <div>
              <p className="text-xs text-muted-foreground">
                {mode === "full" ? "Credit scope" : "Entered credit (before tax)"}
              </p>
              <p className="font-semibold text-foreground tabular-nums">
                {mode === "full" ? (
                  <MoneyText
                    currency={currency}
                    minor={savedMinor(invoice.total_minor, invoice.total, currency)}
                  />
                ) : Number.isFinite(Number(partialAmount)) && Number(partialAmount) > 0 ? (
                  `${currency} ${partialAmount.trim()}`
                ) : (
                  "—"
                )}
              </p>
            </div>
          </div>
          <p className="text-xs text-muted-foreground border-t border-border pt-2">
            {issueImmediately && manage
              ? "When issued, the server calculates final tax and updates the invoice balance."
              : "Saving as a draft does not change the invoice balance until the credit note is issued."}
          </p>
        </div>
        <FormField label="Credit scope">
          <Select
            value={mode}
            onChange={(e) => setMode(e.target.value as "full" | "partial")}
            disabled={busy}
          >
            <option value="full">Full credit (copy all invoice line items)</option>
            <option value="partial">Custom / partial credit line</option>
          </Select>
        </FormField>
        {mode === "partial" && (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <FormField label="Description" required>
              <Input
                value={partialDesc}
                onChange={(e) => setPartialDesc(e.target.value)}
                disabled={busy}
              />
            </FormField>
            <FormField label={`Amount before tax (${currency})`} required>
              <Input
                inputMode="decimal"
                value={partialAmount}
                onChange={(e) => setPartialAmount(e.target.value)}
                placeholder="0.00"
                disabled={busy}
              />
            </FormField>
          </div>
        )}
        <FormField label="Reason / notes">
          <Textarea
            rows={2}
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            disabled={busy}
          />
        </FormField>
        {manage && (
          <Checkbox
            checked={issueImmediately}
            onCheckedChange={(v) => setIssueImmediately(v === true)}
            label="Approve and apply credit note immediately to invoice balance"
            disabled={busy}
          />
        )}
        <div className="flex justify-end gap-2 pt-2">
          <Button
            type="button"
            variant="secondary"
            onClick={() => onOpenChange(false)}
            disabled={busy}
          >
            Cancel
          </Button>
          <Button type="submit" pending={busy}>
            {issueImmediately && manage
              ? "Issue and apply credit"
              : "Create draft credit note"}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

export function DocumentActivityTimelinePanel({
  documentId,
  documentKind,
  canEdit,
}: {
  documentId: number;
  documentKind: "quote" | "invoice" | "credit_note";
  canEdit: boolean;
}) {
  const { store } = useAuth();
  const { context, role } = useWorkspace();
  const queryClient = useQueryClient();
  const [channel, setChannel] = useState("note");
  const [note, setNote] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const section = documentKind === "quote" ? "quotes" : documentKind === "credit_note" ? "credit-notes" : "invoices";

  const timeline = useQuery({
    queryKey: queryKey(context, "doc-timeline", String(documentId)),
    queryFn: ({ signal }) =>
      communicationsApi.getDocumentTimeline(store.api, context, documentId, signal),
  });

  async function addFollowUp(e: FormEvent) {
    e.preventDefault();
    if (!note.trim()) return;
    setSaving(true);
    setError(null);
    try {
      await communicationsApi.addFollowUp(store.api, context, documentId, {
        channel,
        note: note.trim(),
      });
      setNote("");
      await queryClient.invalidateQueries({
        queryKey: queryKey(context, "doc-timeline", String(documentId)),
      });
    } catch (err) {
      setError(safeMessage(err));
    } finally {
      setSaving(false);
    }
  }

  const deliveries = timeline.data?.deliveries ?? [];
  const followUps = timeline.data?.follow_ups ?? [];
  const responses = timeline.data?.quote_responses ?? [];

  return (
    <DetailPanel title="Deliveries, customer responses & follow-ups">
      <div className="space-y-4">
        {timeline.isError && (
          <InlineAlert tone="error">{safeMessage(timeline.error)}</InlineAlert>
        )}
        {responses.length > 0 && (
          <div className="space-y-2">
            <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
              Customer Portal Responses
            </p>
            {responses.map((r, i) => (
              <div
                key={`${r.responded_at}-${i}`}
                className="flex flex-wrap items-center justify-between gap-2 border border-border p-2.5 text-sm"
              >
                <div className="flex items-center gap-2">
                  <Badge tone={r.decision === "accepted" ? "success" : "danger"}>
                    {statusLabel("quote", r.decision === "accepted" ? "approved" : r.decision)}
                  </Badge>
                  <span className="font-medium">{r.responder_name}</span>
                  {r.reason && <span className="text-muted-foreground">— {r.reason}</span>}
                </div>
                <DateText value={r.responded_at} />
              </div>
            ))}
          </div>
        )}

        {deliveries.length > 0 && (
          <div className="space-y-2">
            <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
              Email Deliveries
            </p>
            {deliveries.map((d) => {
              const failed = d.status === "failed" || d.status === "bounced";
              return (
                <div
                  key={d.id}
                  className="flex flex-col gap-2 border border-border p-2.5 text-sm"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <Mail className="h-4 w-4 text-muted-foreground" aria-hidden="true" />
                      <span className="font-medium">{d.recipient_email}</span>
                      <span className="text-muted-foreground">{d.subject}</span>
                    </div>
                    <div className="flex items-center gap-2">
                      <Badge tone={deliveryTone(d.status)}>{d.status}</Badge>
                      <DateText value={d.sent_at || d.created_at} />
                    </div>
                  </div>
                  {failed && (
                    <InlineAlert
                      tone="error"
                      action={
                        <>
                          {canEdit && (
                            <Link
                              className={buttonVariants({ variant: "secondary", size: "sm" })}
                              to={`/org/${context.orgId}/${section}/${documentId}/compose-email`}
                              state={{ recipientEmail: d.recipient_email, subject: d.subject }}
                            >
                              Review and retry
                            </Link>
                          )}
                          {canManage(role) && (
                            <Link
                              className={buttonVariants({ variant: "ghost", size: "sm" })}
                              to={`/org/${context.orgId}/settings/email`}
                            >
                              Check email settings
                            </Link>
                          )}
                        </>
                      }
                    >
                      {d.error_message ||
                        "Email delivery failed. Verify your email provider settings or recipient address."}
                    </InlineAlert>
                  )}
                </div>
              );
            })}
          </div>
        )}

        <div className="space-y-2">
          <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
            Follow-Up History
          </p>
          {followUps.length === 0 && deliveries.length === 0 && responses.length === 0 ? (
            <p className="text-sm text-muted-foreground">
              No emails sent or follow-ups recorded yet.
            </p>
          ) : (
            followUps.map((f) => (
              <div
                key={f.id}
                className="flex flex-wrap items-center justify-between gap-2 border border-border p-2.5 text-sm"
              >
                <div className="flex items-center gap-2">
                  <Badge tone="neutral">{f.channel}</Badge>
                  <span>{f.note}</span>
                  <span className="text-xs text-muted-foreground">({f.actor_name})</span>
                </div>
                <DateText value={f.created_at} />
              </div>
            ))
          )}
        </div>

        {canEdit && (
          <form onSubmit={(e) => void addFollowUp(e)} className="pt-2 border-t border-border space-y-2">
            {error && <InlineAlert tone="error">{error}</InlineAlert>}
            <div className="flex flex-col sm:flex-row gap-2">
              <div className="sm:w-36">
                <Select
                  aria-label="Follow-up channel"
                  value={channel}
                  onChange={(e) => setChannel(e.target.value)}
                  disabled={saving}
                >
                  <option value="note">Note</option>
                  <option value="call">Call</option>
                  <option value="whatsapp">WhatsApp</option>
                  <option value="email">Email</option>
                </Select>
              </div>
              <div className="flex-1">
                <Input
                  aria-label="Follow-up note"
                  value={note}
                  onChange={(e) => setNote(e.target.value)}
                  placeholder="Log a call, reminder, or promise-to-pay date..."
                  disabled={saving}
                />
              </div>
              <Button type="submit" variant="secondary" pending={saving} disabled={!note.trim()}>
                <MessageSquarePlus aria-hidden="true" />
                Log Follow-Up
              </Button>
            </div>
          </form>
        )}
      </div>
    </DetailPanel>
  );
}
