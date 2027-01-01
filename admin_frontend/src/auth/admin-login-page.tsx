import { useEffect, useRef, useState, type FormEvent } from "react";
import { Navigate } from "react-router-dom";
import { KeyRound, ShieldCheck } from "lucide-react";
import { AdminApiError } from "../api/admin-client";
import { useAdminAuth } from "./admin-session";

const TURNSTILE_SITE_KEY = (
  import.meta.env.VITE_TURNSTILE_SITE_KEY ?? ""
).trim();
const TURNSTILE_SCRIPT_SRC =
  "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";

declare global {
  interface Window {
    turnstile?: {
      render: (
        el: HTMLElement,
        opts: {
          sitekey: string;
          theme?: "light" | "dark" | "auto";
          callback?: (t: string) => void;
          "expired-callback"?: () => void;
          "error-callback"?: () => void;
        },
      ) => string;
      reset: (id?: string) => void;
      remove: (id: string) => void;
    };
  }
}

export default function AdminLoginPage() {
  const { state, login, enrollMfa, verifyMfa, logout } = useAdminAuth();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [code, setCode] = useState("");
  const [enrollData, setEnrollData] = useState<{
    secret: string;
    otpauth_uri: string;
  } | null>(null);
  const [error, setError] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [turnstileToken, setTurnstileToken] = useState("");
  const turnstileRef = useRef<HTMLDivElement | null>(null);
  const widgetIdRef = useRef<string | null>(null);

  useEffect(() => {
    if (!TURNSTILE_SITE_KEY || state.status !== "anonymous") return;
    let cancelled = false;
    const mount = () => {
      if (cancelled || !turnstileRef.current || !window.turnstile) return;
      if (widgetIdRef.current) return;
      widgetIdRef.current = window.turnstile.render(turnstileRef.current, {
        sitekey: TURNSTILE_SITE_KEY,
        theme: "auto",
        callback: (t) => setTurnstileToken(t),
        "expired-callback": () => setTurnstileToken(""),
        "error-callback": () => setTurnstileToken(""),
      });
    };
    if (window.turnstile) {
      mount();
    } else {
      const existing = document.querySelector<HTMLScriptElement>(
        `script[src="${TURNSTILE_SCRIPT_SRC}"]`,
      );
      if (existing) {
        existing.addEventListener("load", mount);
      } else {
        const s = document.createElement("script");
        s.src = TURNSTILE_SCRIPT_SRC;
        s.async = true;
        s.defer = true;
        s.addEventListener("load", mount);
        document.head.appendChild(s);
      }
    }
    return () => {
      cancelled = true;
      if (widgetIdRef.current && window.turnstile) {
        window.turnstile.remove(widgetIdRef.current);
        widgetIdRef.current = null;
      }
    };
  }, [state.status]);

  useEffect(() => {
    if (state.status === "pending_mfa" && !state.mfaEnrolled && !enrollData) {
      enrollMfa()
        .then(setEnrollData)
        .catch((err) => {
          setError(
            err instanceof AdminApiError
              ? err.detail
              : "Failed to initialize MFA setup.",
          );
        });
    }
  }, [state, enrollData, enrollMfa]);

  if (state.status === "authenticated") {
    return <Navigate to="/" replace />;
  }

  async function handleLogin(e: FormEvent) {
    e.preventDefault();
    setError("");
    if (TURNSTILE_SITE_KEY && !turnstileToken) {
      setError("Please complete the security verification.");
      return;
    }
    setSubmitting(true);
    try {
      await login(email, password, turnstileToken || undefined);
      setPassword("");
    } catch (err) {
      if (TURNSTILE_SITE_KEY && widgetIdRef.current && window.turnstile) {
        window.turnstile.reset(widgetIdRef.current);
        setTurnstileToken("");
      }
      setError(
        err instanceof AdminApiError ? err.detail : "Unable to sign in.",
      );
    } finally {
      setSubmitting(false);
    }
  }

  async function handleVerifyMfa(e: FormEvent) {
    e.preventDefault();
    setError("");
    setSubmitting(true);
    try {
      await verifyMfa(code);
    } catch (err) {
      setError(
        err instanceof AdminApiError ? err.detail : "Invalid verification code.",
      );
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="min-h-screen flex items-center justify-center bg-[var(--bg)] p-4">
      <div className="w-full max-w-md rounded-xl border border-[var(--border)] bg-[var(--surface)] p-6 shadow-sm">
        <div className="flex items-center gap-2.5 mb-6">
          <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-[var(--primary)] text-white">
            <ShieldCheck className="h-5 w-5" />
          </div>
          <div>
            <h1 className="text-lg font-semibold tracking-tight">Rook Admin</h1>
            <p className="text-xs text-[var(--text-secondary)]">
              Platform Administration &amp; Billing Control
            </p>
          </div>
        </div>

        {state.status === "pending_mfa" ? (
          <form onSubmit={handleVerifyMfa} className="space-y-4">
            <div className="rounded-lg border border-[var(--border)] bg-[var(--surface-subtle)] p-3 text-sm">
              <div className="font-medium flex items-center gap-1.5">
                <KeyRound className="h-4 w-4 text-[var(--primary)]" />
                {state.mfaEnrolled
                  ? "Two-factor verification"
                  : "Set up Authenticator App"}
              </div>
              <p className="mt-1 text-xs text-[var(--text-secondary)]">
                Signed in as {state.admin.email} ({state.admin.role}).
              </p>
            </div>

            {!state.mfaEnrolled && enrollData && (
              <div className="space-y-2 rounded-lg border border-[var(--border)] p-3 text-xs">
                <p className="font-medium">
                  Add this secret key to Google Authenticator, 1Password, or
                  Authy:
                </p>
                <code className="block break-all rounded bg-[var(--surface-subtle)] p-2 font-mono text-xs select-all">
                  {enrollData.secret}
                </code>
                <p className="text-[var(--text-secondary)]">
                  Then enter the 6-digit code below to activate MFA.
                </p>
              </div>
            )}

            <div>
              <label className="block text-sm font-medium mb-1">
                6-digit authenticator code
              </label>
              <input
                type="text"
                inputMode="numeric"
                autoComplete="one-time-code"
                maxLength={6}
                value={code}
                onChange={(e) => setCode(e.target.value.replace(/\D/g, ""))}
                placeholder="000000"
                className="w-full rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 py-2 text-center font-mono text-lg tracking-widest focus:outline-none focus:ring-2 focus:ring-[var(--primary)]"
                required
              />
            </div>

            {error && (
              <div className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700 dark:border-red-900/50 dark:bg-red-950/30 dark:text-red-300">
                {error}
              </div>
            )}

            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => void logout()}
                className="rounded-lg border border-[var(--border)] px-3 py-2 text-sm font-medium hover:bg-[var(--surface-subtle)]"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={submitting || code.length !== 6}
                className="flex-1 rounded-lg bg-[var(--primary)] px-4 py-2 text-sm font-medium text-white hover:bg-[var(--primary-hover)] disabled:opacity-50"
              >
                {submitting ? "Verifying..." : "Verify & Enter"}
              </button>
            </div>
          </form>
        ) : (
          <form onSubmit={handleLogin} className="space-y-4">
            <div>
              <label className="block text-sm font-medium mb-1">
                Administrator email
              </label>
              <input
                type="email"
                autoComplete="username"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                className="w-full rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-[var(--primary)]"
                required
              />
            </div>
            <div>
              <label className="block text-sm font-medium mb-1">Password</label>
              <input
                type="password"
                autoComplete="current-password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                className="w-full rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-[var(--primary)]"
                required
              />
            </div>

            {TURNSTILE_SITE_KEY ? <div ref={turnstileRef} /> : null}

            {error && (
              <div className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700 dark:border-red-900/50 dark:bg-red-950/30 dark:text-red-300">
                {error}
              </div>
            )}

            <button
              type="submit"
              disabled={submitting}
              className="w-full rounded-lg bg-[var(--primary)] px-4 py-2 text-sm font-medium text-white hover:bg-[var(--primary-hover)] disabled:opacity-50"
            >
              {submitting ? "Signing in..." : "Continue"}
            </button>
          </form>
        )}
      </div>
    </div>
  );
}
