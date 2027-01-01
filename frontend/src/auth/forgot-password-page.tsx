import { useEffect, useRef, useState } from "react";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import { Link } from "react-router-dom";
import { Button, InlineAlert, RHFField } from "../design-system";
import { AuthPage } from "../layouts";
import { isAbort, safeMessage } from "../api/errors";
import { useAuth } from "./provider";

const TURNSTILE_SITE_KEY = (
  import.meta.env.VITE_TURNSTILE_SITE_KEY ?? ""
).trim();
const TURNSTILE_SCRIPT_SRC =
  "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";

const schema = z.object({
  email: z.string().trim().email("Enter a valid email address.").max(200),
});
type ForgotPasswordForm = z.infer<typeof schema>;

export default function ForgotPasswordPage() {
  const { store } = useAuth();
  const [error, setError] = useState("");
  const [submittedMessage, setSubmittedMessage] = useState("");
  const [turnstileToken, setTurnstileToken] = useState("");
  const turnstileRef = useRef<HTMLDivElement | null>(null);
  const widgetIdRef = useRef<string | null>(null);

  const form = useForm<ForgotPasswordForm>({
    resolver: zodResolver(schema),
    defaultValues: { email: "" },
  });

  useEffect(() => {
    if (!TURNSTILE_SITE_KEY || submittedMessage) return;
    let cancelled = false;

    const mountWidget = () => {
      if (cancelled || !turnstileRef.current || !window.turnstile) return;
      if (widgetIdRef.current) return;
      widgetIdRef.current = window.turnstile.render(turnstileRef.current, {
        sitekey: TURNSTILE_SITE_KEY,
        theme: "auto",
        callback: (token) => setTurnstileToken(token),
        "expired-callback": () => setTurnstileToken(""),
        "error-callback": () => setTurnstileToken(""),
      });
    };

    if (window.turnstile) {
      mountWidget();
    } else {
      const existing = document.querySelector<HTMLScriptElement>(
        `script[src="${TURNSTILE_SCRIPT_SRC}"]`,
      );
      if (existing) {
        existing.addEventListener("load", mountWidget);
      } else {
        const script = document.createElement("script");
        script.src = TURNSTILE_SCRIPT_SRC;
        script.async = true;
        script.defer = true;
        script.addEventListener("load", mountWidget);
        document.head.appendChild(script);
      }
    }

    return () => {
      cancelled = true;
      if (widgetIdRef.current && window.turnstile) {
        window.turnstile.remove(widgetIdRef.current);
        widgetIdRef.current = null;
      }
    };
  }, [submittedMessage]);

  async function onSubmit(values: ForgotPasswordForm) {
    setError("");
    if (TURNSTILE_SITE_KEY && !turnstileToken) {
      setError("Please complete the security verification.");
      return;
    }
    try {
      const res = await store.requestPasswordReset(
        values.email,
        turnstileToken || undefined,
      );
      setSubmittedMessage(res.message);
      form.reset();
    } catch (err) {
      if (TURNSTILE_SITE_KEY && widgetIdRef.current && window.turnstile) {
        window.turnstile.reset(widgetIdRef.current);
        setTurnstileToken("");
      }
      if (!isAbort(err)) {
        setError(safeMessage(err));
      }
    }
  }

  return (
    <AuthPage
      title="Reset your password"
      description="Enter your account email and we'll send you a reset link."
    >
      {submittedMessage ? (
        <div className="space-y-4">
          <InlineAlert tone="success">{submittedMessage}</InlineAlert>
          <p className="text-sm text-secondary">
            Check your inbox (and spam folder) for a link that expires in 30
            minutes.
          </p>
          <Link
            to="/login"
            className="inline-flex text-sm font-medium text-primary hover:underline"
          >
            Back to sign in
          </Link>
        </div>
      ) : (
        <form
          className="auth-form"
          onSubmit={form.handleSubmit(onSubmit)}
          noValidate
        >
          <fieldset
            disabled={form.formState.isSubmitting}
            className="auth-fields"
          >
            <RHFField
              control={form.control}
              name="email"
              label="Email address"
              required
              inputProps={{ type: "email", autoComplete: "email" }}
            />
          </fieldset>
          {TURNSTILE_SITE_KEY ? <div ref={turnstileRef} /> : null}
          {error && <InlineAlert tone="error">{error}</InlineAlert>}
          <Button type="submit" pending={form.formState.isSubmitting}>
            Send reset link
          </Button>
          <div className="pt-2 text-center">
            <Link
              to="/login"
              className="text-sm font-medium text-secondary hover:text-foreground hover:underline"
            >
              Back to sign in
            </Link>
          </div>
        </form>
      )}
    </AuthPage>
  );
}
