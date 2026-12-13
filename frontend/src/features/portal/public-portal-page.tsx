import { useState } from "react";
import { useParams, useSearchParams } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  ErrorState,
  InlineAlert,
  LoadingState,
  SkeletonCard,
  SkeletonTableRows,
} from "../../design-system";
import { useAuth } from "../../auth/provider";
import { communicationsApi } from "../../api/communications";
import { safeMessage } from "../../api/errors";
import { PortalDocumentView } from "./portal-document-view";
import { PortalHeader } from "./portal-header";
import { strVal } from "./portal-helpers";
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
  const [payBusy, setPayBusy] = useState(false);

  const portalQuery = useQuery({
    queryKey: ["public-portal", token],
    queryFn: ({ signal }) => communicationsApi.getPublicPortal(store.api, token, signal),
    enabled: token.length >= 16,
    retry: false,
  });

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

  if (portalQuery.isError || !portalQuery.data) {
    return (
      <main className="portal-shell flex items-center justify-center">
        <div className="portal-container">
          <ErrorState
            title="Portal link unavailable"
            description={
              safeMessage(portalQuery.error) ||
              "This share link may have expired or been revoked."
            }
          />
        </div>
      </main>
    );
  }

  const data = portalQuery.data;
  const portalLogoPath = strVal(data.organization, "portal_logo_path") || null;
  const logoSrc = communicationsApi.publicLogoUrl(store.api, portalLogoPath, token);

  return (
    <main className="portal-shell">
      <div className="portal-container">
        <PortalHeader organization={data.organization} logoSrc={logoSrc} />

        {paymentFeedback === "success" && (
          <InlineAlert tone="success">
            Payment submitted! Your receipt is being finalized automatically.
          </InlineAlert>
        )}
        {paymentFeedback === "cancelled" && (
          <InlineAlert tone="warning">
            Checkout was cancelled. No charge was made.
          </InlineAlert>
        )}
        {actionError && <InlineAlert tone="error">{actionError}</InlineAlert>}
        {actionSuccess && <InlineAlert tone="success">{actionSuccess}</InlineAlert>}

        {data.entity_type === "document" && data.document && (
          <PortalDocumentView
            doc={data.document}
            organization={data.organization}
            clientTaxId={data.client_tax_id}
            paidMinor={data.paid_minor}
            creditedMinor={data.credited_minor}
            payments={data.payments ?? []}
            quoteResponses={data.quote_responses ?? []}
            allowPayment={data.allow_payment}
            stripeEnabled={data.stripe_enabled}
            expiresAt={data.expires_at}
            responderName={responderName}
            setResponderName={setResponderName}
            responderEmail={responderEmail}
            setResponderEmail={setResponderEmail}
            reason={reason}
            setReason={setReason}
            submitting={submitting}
            payBusy={payBusy}
            onRespond={async (decision) => {
              if (!responderName.trim()) {
                setActionError("Please enter your name before submitting your decision.");
                return;
              }
              setActionError(null);
              setActionSuccess(null);
              setSubmitting(true);
              try {
                await communicationsApi.respondPublicQuote(store.api, token, {
                  decision,
                  responder_name: responderName.trim(),
                  responder_email: responderEmail.trim() || undefined,
                  reason: reason.trim() || undefined,
                });
                setActionSuccess(
                  decision === "accepted"
                    ? "Thank you — your quote acceptance has been recorded."
                    : "Your response has been recorded.",
                );
                await queryClient.invalidateQueries({ queryKey: ["public-portal", token] });
              } catch (err) {
                setActionError(safeMessage(err));
              } finally {
                setSubmitting(false);
              }
            }}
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
            rawEntries={data.entries}
            payments={data.payments ?? []}
            currencyTotals={data.currency_totals}
            expiresAt={data.expires_at}
          />
        )}
      </div>
    </main>
  );
}
