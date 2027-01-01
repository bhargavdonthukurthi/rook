import { useEffect, useRef, useState } from "react";
import { useParams, useSearchParams } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Button,
  ErrorState,
  FormField,
  InlineAlert,
  Input,
  LoadingState,
  SkeletonCard,
  SkeletonTableRows,
} from "../../design-system";
import { useAuth } from "../../auth/provider";
import { communicationsApi } from "../../api/communications";
import { ApiError, safeMessage } from "../../api/errors";
import { PortalHeader } from "./portal-header";
import { PortalInvoiceView } from "./portal-invoice-view";
import { PortalQuoteView } from "./portal-quote-view";
import { numVal, strVal } from "./portal-helpers";
import { PortalStatementView } from "./portal-statement-view";
import "./portal.css";

function PortalLoadingSkeleton() {
  return (
    <main className="portal-shell">
      <div className="portal-container">
        <LoadingState label="Opening customer portal" />
        <SkeletonCard />
        <div className="portal-split-grid">
          <div className="portal-doc-sheet space-y-4">
            <SkeletonTableRows rows={5} />
          </div>
          <div className="portal-action-rail">
            <SkeletonCard />
          </div>
        </div>
      </div>
    </main>
  );
}

export default function PublicPortalPage() {
  const { token = "" } = useParams();
  const [searchParams] = useSearchParams();
  const { store } = useAuth();
  const queryClient = useQueryClient();

  const [responderName, setResponderName] = useState("");
  const [responderEmail, setResponderEmail] = useState("");
  const [reason, setReason] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [actionSuccess, setActionSuccess] = useState<string | null>(null);
  const [refreshWarning, setRefreshWarning] = useState<string | null>(null);
  const [accessLostError, setAccessLostError] = useState<Error | null>(null);
  const [respondedDocId, setRespondedDocId] = useState<number | null>(null);
  const [payBusy, setPayBusy] = useState(false);

  const [otpSessionToken, setOtpSessionToken] = useState<string | null>(null);
  const [otpEmail, setOtpEmail] = useState("");
  const [otpCode, setOtpCode] = useState("");
  const [otpSent, setOtpSent] = useState(false);
  const [otpBusy, setOtpBusy] = useState(false);
  const [otpError, setOtpError] = useState<string | null>(null);
  const [updateAvailable, setUpdateAvailable] = useState(false);
  const [pinnedSnapshot, setPinnedSnapshot] = useState<{
    token: string;
    otp: string | null;
    data: import("../../api/communications").PublicPortalData;
  } | null>(null);
  const responseAttemptRef = useRef<{ fingerprint: string; key: string } | null>(null);
  const lastTokenRef = useRef(token);

  // Clear sensitive verification/response state whenever the link token changes.
  useEffect(() => {
    if (lastTokenRef.current !== token) {
      lastTokenRef.current = token;
      setOtpSessionToken(null);
      setOtpEmail("");
      setOtpCode("");
      setOtpSent(false);
      setOtpError(null);
      setResponderName("");
      setResponderEmail("");
      setReason("");
      setActionError(null);
      setActionSuccess(null);
      setRefreshWarning(null);
      setAccessLostError(null);
      setRespondedDocId(null);
      setUpdateAvailable(false);
      setPinnedSnapshot(null);
      responseAttemptRef.current = null;
    }
  }, [token]);

  const portalQuery = useQuery({
    queryKey: ["public-portal", token, otpSessionToken],
    queryFn: ({ signal }) =>
      communicationsApi.getPublicPortal(store.api, token, signal, otpSessionToken),
    enabled: token.length >= 16,
    retry: false,
    // Never replace the displayed document underneath an active response form on focus/reconnect.
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });

  // Pin only verified quotation payloads for this token+OTP session so live invoices
  // and statements always reflect updated balances, payments and permissions.
  useEffect(() => {
    const incoming = portalQuery.data;
    if (!incoming) return;
    if (incoming.otp_required && !incoming.otp_verified) {
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setPinnedSnapshot(null);
      setUpdateAvailable(false);
      return;
    }
    const isQuote =
      incoming.entity_type === "document" &&
      incoming.document &&
      strVal(incoming.document, "kind", "") === "quote";
    if (!isQuote) {
      setPinnedSnapshot(null);
      setUpdateAvailable(false);
      return;
    }
    if (
      !pinnedSnapshot ||
      pinnedSnapshot.token !== token ||
      pinnedSnapshot.otp !== otpSessionToken
    ) {
      setPinnedSnapshot({
        token,
        otp: otpSessionToken,
        data: incoming,
      });
      return;
    }
    const pinnedDoc = pinnedSnapshot.data.document;
    const latestDoc = incoming.document;
    if (
      pinnedSnapshot.data.entity_type === "document" &&
      pinnedDoc &&
      latestDoc
    ) {
      const pinnedId = numVal(pinnedDoc, "id");
      const latestId = numVal(latestDoc, "id");
      if (pinnedId > 0 && latestId > 0 && latestId !== pinnedId) {
        setUpdateAvailable(true);
      }
    }
  }, [portalQuery.data, pinnedSnapshot, token, otpSessionToken]);

  const activeData =
    pinnedSnapshot &&
    pinnedSnapshot.token === token &&
    pinnedSnapshot.otp === otpSessionToken
      ? pinnedSnapshot.data
      : portalQuery.data;

  const displayedDocId =
    activeData?.entity_type === "document" && activeData.document
      ? numVal(activeData.document, "id")
      : 0;
  const displayedDocKind =
    activeData?.entity_type === "document" && activeData.document
      ? strVal(activeData.document, "kind", "invoice")
      : "";

  const isAuthoritativeAccessLoss = (err: unknown) =>
    err instanceof ApiError && [401, 403, 404, 410].includes(err.status);

  // Gentle freshness check on focus/reconnect without replacing an active quote response form,
  // while immediately clearing protected content on revoked/expired/OTP-changed responses.
  useEffect(() => {
    if (!activeData || (activeData.otp_required && !activeData.otp_verified)) return;
    let active = true;
    const checkFreshness = async () => {
      try {
        const latest = await communicationsApi.getPublicPortal(
          store.api,
          token,
          undefined,
          otpSessionToken,
        );
        if (!active) return;
        setAccessLostError(null);
        if (latest.otp_required && !latest.otp_verified) {
          setPinnedSnapshot(null);
          setUpdateAvailable(false);
          setOtpSessionToken(null);
          responseAttemptRef.current = null;
          queryClient.setQueryData(["public-portal", token, otpSessionToken], latest);
          return;
        }
        if (displayedDocKind === "quote" && displayedDocId > 0) {
          if (latest.entity_type !== "document" || !latest.document) {
            setPinnedSnapshot(null);
            setUpdateAvailable(false);
            queryClient.setQueryData(["public-portal", token, otpSessionToken], latest);
            return;
          }
          const latestId = numVal(latest.document, "id");
          if (latestId > 0 && latestId !== displayedDocId) {
            setUpdateAvailable(true);
          } else if (latestId === displayedDocId) {
            // Merge live access/permission and PDF-availability state without replacing
            // the pinned quotation commercial content or response draft.
            setPinnedSnapshot((prev) =>
              prev && prev.token === token && prev.otp === otpSessionToken
                ? {
                    ...prev,
                    data: {
                      ...prev.data,
                      portal_permissions: latest.portal_permissions,
                      allow_payment: latest.allow_payment,
                      stripe_enabled: latest.stripe_enabled,
                      expires_at: latest.expires_at,
                      quote_responses: latest.quote_responses,
                      document: prev.data.document
                        ? {
                            ...prev.data.document,
                            has_issued_pdf: latest.document?.has_issued_pdf,
                            has_saved_pdf: latest.document?.has_saved_pdf,
                          }
                        : prev.data.document,
                    },
                  }
                : prev,
            );
          }
        } else {
          // Live invoices and statements update directly on focus/reconnect.
          queryClient.setQueryData(["public-portal", token, otpSessionToken], latest);
        }
      } catch (err) {
        if (!active) return;
        if (isAuthoritativeAccessLoss(err)) {
          setPinnedSnapshot(null);
          setUpdateAvailable(false);
          responseAttemptRef.current = null;
          setAccessLostError(err instanceof Error ? err : new Error("This portal link is no longer available."));
        }
        // Transient network/5xx errors leave currently displayed content readable;
        // consequential actions always re-validate server-side.
      }
    };
    const onFocus = () => { void checkFreshness(); };
    window.addEventListener("focus", onFocus);
    window.addEventListener("online", onFocus);
    return () => {
      active = false;
      window.removeEventListener("focus", onFocus);
      window.removeEventListener("online", onFocus);
    };
  }, [store.api, queryClient, token, otpSessionToken, activeData, displayedDocKind, displayedDocId]);

  const paymentFeedback = searchParams.get("payment");

  if (token.length < 16) {
    return (
      <main className="portal-shell flex items-center justify-center">
        <div className="portal-container">
          <ErrorState
            title="Invalid portal link"
            description="This link is incomplete or malformed. Ask the sender for a fresh link."
          />
        </div>
      </main>
    );
  }

  if (portalQuery.isPending) {
    return <PortalLoadingSkeleton />;
  }

  if (accessLostError || portalQuery.isError || !activeData) {
    return (
      <main className="portal-shell flex items-center justify-center">
        <div className="portal-container">
          <ErrorState
            title="Portal link unavailable"
            description={
              safeMessage(accessLostError ?? portalQuery.error) ||
              "This share link may have expired or been revoked."
            }
          />
        </div>
      </main>
    );
  }

  const data = activeData;
  const portalLogoPath = strVal(data.organization, "portal_logo_path") || null;
  const logoSrc = communicationsApi.publicLogoUrl(store.api, portalLogoPath, token);

  if (data.otp_required && !data.otp_verified) {
    return (
      <main className="portal-shell portal-shell--quote">
        <div className="portal-container--quote">
          <PortalHeader
            organization={data.organization}
            logoSrc={logoSrc}
            variant="quote"
          />
          <section className="portal-fintech-card p-6 sm:p-8 space-y-5">
            <div className="space-y-1.5">
              <h2 className="text-base sm:text-lg font-semibold text-foreground tracking-tight">
                Verify your email to view this document
              </h2>
              <p className="text-sm text-muted-foreground leading-relaxed">
                {data.allowed_email_hint
                  ? `Enter the authorized email (${data.allowed_email_hint}) to receive a 6-digit verification code.`
                  : "Enter your email address to receive a 6-digit verification code."}
              </p>
            </div>
            <div className="space-y-4">
              {otpError && <InlineAlert tone="error">{otpError}</InlineAlert>}
              <FormField label="Email address" required>
                <Input
                  type="email"
                  autoComplete="email"
                  value={otpEmail}
                  onChange={(e) => setOtpEmail(e.target.value)}
                  placeholder="buyer@company.com"
                  disabled={otpBusy}
                />
              </FormField>
              <Button
                type="button"
                variant={otpSent ? "secondary" : "primary"}
                pending={otpBusy && !otpSent}
                disabled={otpBusy}
                onClick={async () => {
                  if (!otpEmail.trim()) {
                    setOtpError("Enter your email address.");
                    return;
                  }
                  setOtpError(null);
                  setOtpBusy(true);
                  try {
                    await communicationsApi.requestPortalOtp(
                      store.api,
                      token,
                      otpEmail.trim(),
                    );
                    setOtpSent(true);
                  } catch (err) {
                    setOtpError(safeMessage(err));
                  } finally {
                    setOtpBusy(false);
                  }
                }}
              >
                {otpSent ? "Resend verification code" : "Send verification code"}
              </Button>

              {otpSent && (
                <div className="space-y-4 pt-4 border-t border-border">
                  <InlineAlert tone="info">
                    A 6-digit verification code was sent to {otpEmail.trim()}.
                  </InlineAlert>
                  <FormField label="6-digit verification code" required>
                    <Input
                      inputMode="numeric"
                      autoComplete="one-time-code"
                      maxLength={6}
                      value={otpCode}
                      onChange={(e) => setOtpCode(e.target.value)}
                      placeholder="123456"
                      disabled={otpBusy}
                    />
                  </FormField>
                  <Button
                    type="button"
                    pending={otpBusy}
                    onClick={async () => {
                      setOtpError(null);
                      setOtpBusy(true);
                      try {
                        const res = await communicationsApi.verifyPortalOtp(
                          store.api,
                          token,
                          otpEmail.trim(),
                          otpCode.trim(),
                        );
                        setOtpSessionToken(res.otp_session_token);
                      } catch (err) {
                        setOtpError(safeMessage(err));
                      } finally {
                        setOtpBusy(false);
                      }
                    }}
                  >
                    Verify &amp; open document
                  </Button>
                </div>
              )}
            </div>
          </section>
        </div>
      </main>
    );
  }

  const isQuotePortal = data.entity_type === "document" && displayedDocKind === "quote";
  const isFintechPortal = data.entity_type === "document";

  return (
    <main className={isFintechPortal ? "portal-shell portal-shell--quote" : "portal-shell"}>
      <div className={isFintechPortal ? "portal-container--quote" : "portal-container"}>
        <PortalHeader
          organization={data.organization}
          logoSrc={logoSrc}
          variant={isFintechPortal ? "quote" : "default"}
        />

        {paymentFeedback === "success" && (
          <InlineAlert tone="info">
            Payment checkout completed — confirming your payment status with the server.
          </InlineAlert>
        )}
        {paymentFeedback === "cancelled" && (
          <InlineAlert tone="warning">
            Checkout was cancelled. No charge was made.
          </InlineAlert>
        )}
        {updateAvailable && (
          <InlineAlert
            tone="warning"
            action={
              <Button
                type="button"
                size="sm"
                variant="secondary"
                onClick={async () => {
                  setActionError(null);
                  setRefreshWarning(null);
                  try {
                    const latest = await communicationsApi.getPublicPortal(
                      store.api,
                      token,
                      undefined,
                      otpSessionToken,
                    );
                    setAccessLostError(null);
                    setUpdateAvailable(false);
                    setActionSuccess(null);
                    setRespondedDocId(null);
                    responseAttemptRef.current = null;
                    queryClient.setQueryData(
                      ["public-portal", token, otpSessionToken],
                      latest,
                    );
                    if (
                      latest.otp_required && !latest.otp_verified
                    ) {
                      setOtpSessionToken(null);
                      setPinnedSnapshot(null);
                    } else if (
                      latest.entity_type === "document" &&
                      latest.document &&
                      strVal(latest.document, "kind", "") === "quote"
                    ) {
                      setPinnedSnapshot({
                        token,
                        otp: otpSessionToken,
                        data: latest,
                      });
                    } else {
                      setPinnedSnapshot(null);
                    }
                  } catch (err) {
                    if (isAuthoritativeAccessLoss(err)) {
                      setPinnedSnapshot(null);
                      setUpdateAvailable(false);
                      responseAttemptRef.current = null;
                      setAccessLostError(
                        err instanceof Error
                          ? err
                          : new Error("This portal link is no longer available."),
                      );
                    } else {
                      setActionError(safeMessage(err));
                    }
                  }
                }}
              >
                Review updated quotation
              </Button>
            }
          >
            A newer version of this quotation is available. Your draft feedback is kept until you switch.
          </InlineAlert>
        )}
        {!isQuotePortal && actionError && <InlineAlert tone="error">{actionError}</InlineAlert>}
        {actionSuccess && <InlineAlert tone="success">{actionSuccess}</InlineAlert>}
        {refreshWarning && <InlineAlert tone="warning">{refreshWarning}</InlineAlert>}
        {data.entity_type === "document" && data.document && data.company_snapshot_available === false && <InlineAlert tone="info">Company details shown here reflect the current profile. Refer to the issued PDF for the original document.</InlineAlert>}

        {isQuotePortal && data.document && (
          <PortalQuoteView
            doc={data.document}
            organization={data.organization}
            clientTaxId={data.client_tax_id}
            quoteResponses={data.quote_responses ?? []}
            portalPermissions={
              respondedDocId === displayedDocId
                ? {
                    can_accept: false,
                    can_decline: false,
                    can_request_changes: false,
                    can_download_pdf: data.portal_permissions?.can_download_pdf ?? true,
                  }
                : data.portal_permissions
            }
            onDownloadServerPdf={
              data.document.has_issued_pdf
                ? () =>
                    communicationsApi.downloadPublicPdf(
                      store.api,
                      token,
                      otpSessionToken,
                      displayedDocId,
                    )
                : undefined
            }
            expiresAt={data.expires_at}
            responderName={responderName}
            setResponderName={setResponderName}
            responderEmail={responderEmail}
            setResponderEmail={setResponderEmail}
            reason={reason}
            setReason={setReason}
            submitting={submitting}
            actionError={actionError}
            setActionError={setActionError}
            onRespond={async (decision) => {
              if (respondedDocId === displayedDocId) return false;
              if (!responderName.trim()) {
                setActionError("Please enter your name before submitting your decision.");
                return false;
              }
              if (decision === "changes_requested" && !reason.trim()) {
                setActionError("Please describe the requested changes before submitting.");
                return false;
              }
              if (displayedDocId <= 0) {
                setActionError("Reload this quotation before submitting your response.");
                return false;
              }
              const fingerprint = JSON.stringify([
                decision,
                displayedDocId,
                responderName.trim(),
                responderEmail.trim().toLowerCase(),
                reason.trim(),
              ]);
              if (
                !responseAttemptRef.current ||
                responseAttemptRef.current.fingerprint !== fingerprint
              ) {
                responseAttemptRef.current = {
                  fingerprint,
                  key: crypto.randomUUID(),
                };
              }
              setActionError(null);
              setActionSuccess(null);
              setRefreshWarning(null);
              setSubmitting(true);
              let recorded = false;
              try {
                const res = await communicationsApi.respondPublicQuote(
                  store.api,
                  token,
                  {
                    decision,
                    responder_name: responderName.trim(),
                    responder_email: responderEmail.trim() || undefined,
                    reason: reason.trim() || undefined,
                    expected_document_id: displayedDocId,
                    idempotency_key: responseAttemptRef.current.key,
                  },
                  otpSessionToken,
                );
                recorded = true;
                setRespondedDocId(displayedDocId);
                responseAttemptRef.current = null;
                const receipt =
                  typeof res.receipt_number === "string" ? ` (Receipt: ${res.receipt_number})` : "";
                setActionSuccess(
                  decision === "accepted"
                    ? `Thank you — your quote acceptance has been recorded${receipt}.`
                    : decision === "changes_requested"
                      ? `Your change request has been sent to the sender${receipt}.`
                      : `Your response has been recorded${receipt}.`,
                );
              } catch (err) {
                if (err instanceof ApiError && err.status === 409) {
                  setUpdateAvailable(true);
                }
                setActionError(safeMessage(err));
              } finally {
                setSubmitting(false);
              }
              if (!recorded) return false;
              try {
                const refreshed = await communicationsApi.getPublicPortal(
                  store.api,
                  token,
                  undefined,
                  otpSessionToken,
                );
                queryClient.setQueryData(
                  ["public-portal", token, otpSessionToken],
                  refreshed,
                );
                if (refreshed.otp_required && !refreshed.otp_verified) {
                  setOtpSessionToken(null);
                  setPinnedSnapshot(null);
                } else if (
                  refreshed.entity_type === "document" &&
                  refreshed.document &&
                  strVal(refreshed.document, "kind", "") === "quote"
                ) {
                  setPinnedSnapshot({
                    token,
                    otp: otpSessionToken,
                    data: refreshed,
                  });
                } else {
                  setPinnedSnapshot(null);
                }
              } catch (refreshErr) {
                if (isAuthoritativeAccessLoss(refreshErr)) {
                  setPinnedSnapshot(null);
                  setUpdateAvailable(false);
                  setAccessLostError(
                    refreshErr instanceof Error
                      ? refreshErr
                      : new Error("This portal link is no longer available."),
                  );
                } else {
                  setRefreshWarning(
                    "Your response was recorded, but the updated view could not load. Reload the page to confirm the latest status.",
                  );
                }
              }
              return true;
            }}
          />
        )}

        {!isQuotePortal && data.entity_type === "document" && data.document && (
          <PortalInvoiceView
            doc={data.document}
            organization={data.organization}
            clientTaxId={data.client_tax_id}
            paidMinor={data.paid_minor}
            creditedMinor={data.credited_minor}
            payments={data.payments ?? []}
            allowPayment={data.allow_payment}
            portalPermissions={data.portal_permissions}
            onDownloadServerPdf={
              data.document.has_issued_pdf || data.document.has_saved_pdf
                ? () =>
                    communicationsApi.downloadPublicPdf(
                      store.api,
                      token,
                      otpSessionToken,
                    )
                : undefined
            }
            stripeEnabled={data.stripe_enabled}
            expiresAt={data.expires_at}
            payBusy={payBusy}
            onStartPay={async () => {
              setActionError(null);
              setPayBusy(true);
              try {
                const res = await communicationsApi.startPublicCheckout(store.api, token);
                window.location.assign(res.checkout_url);
              } catch (err) {
                setActionError(safeMessage(err));
                setPayBusy(false);
              }
            }}
          />
        )}

        {data.entity_type === "statement" && data.client && (
          <PortalStatementView
            client={data.client}
            organization={data.organization}
            rawDocuments={data.documents}
            documentsTruncated={data.documents_truncated}
            paymentsTruncated={data.payments_truncated}
            rawEntries={data.entries}
            payments={data.payments ?? []}
            currencyTotals={data.currency_totals}
            advanceTotals={data.advance_totals}
            expiresAt={data.expires_at}
          />
        )}
      </div>
    </main>
  );
}
