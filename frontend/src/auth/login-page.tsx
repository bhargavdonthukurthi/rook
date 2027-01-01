import { useEffect, useRef, useState } from "react";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import { Eye, EyeOff } from "lucide-react";
import { Link, Navigate, useSearchParams } from "react-router-dom";
import { InlineAlert, Button, RHFField } from "../design-system";
import { AuthPage } from "../layouts";
import { ApiError, isAbort, safeMessage } from "../api/errors";
import { useAuth } from "./provider";
import { mapFormError } from "./form-errors";
import { googleConfigured } from "./google";

const TURNSTILE_SITE_KEY = (
  import.meta.env.VITE_TURNSTILE_SITE_KEY ?? ""
).trim();
const TURNSTILE_SCRIPT_SRC =
  "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";

type TurnstileApi = {
  render: (
    container: HTMLElement,
    options: {
      sitekey: string;
      theme?: "light" | "dark" | "auto";
      callback?: (token: string) => void;
      "expired-callback"?: () => void;
      "error-callback"?: () => void;
    },
  ) => string;
  reset: (widgetId?: string) => void;
  remove: (widgetId: string) => void;
};

declare global {
  interface Window {
    turnstile?: TurnstileApi;
  }
}

const schema = z.object({
  email: z.string().trim().min(1, "Enter your email or username.").max(200),
  password: z.string().min(1, "Enter your password.").max(1024),
});
type LoginForm = z.infer<typeof schema>;
export function intendedDestination(
  value: string | null,
  organizations: readonly { id: number }[],
): string | null {
  if (
    !value ||
    !value.startsWith("/org/") ||
    value.includes("\\") ||
    value.includes("//") ||
    Array.from(value).some((character) => character.charCodeAt(0) < 32)
  )
    return null;
  const match = value.match(
    /^\/org\/(\d+)(?:\/(?:[a-z][a-z\d_-]*)(?:[/?].*)?)?$/,
  );
  return match && organizations.some((org) => String(org.id) === match[1])
    ? value
    : null;
}
export default function LoginPage() {
  const { store, session } = useAuth();
  const [search] = useSearchParams();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [turnstileToken, setTurnstileToken] = useState("");
  const turnstileRef = useRef<HTMLDivElement | null>(null);
  const widgetIdRef = useRef<string | null>(null);
  const form = useForm<LoginForm>({
    resolver: zodResolver(schema),
    defaultValues: { email: "", password: "" },
  });

  useEffect(() => {
    if (!TURNSTILE_SITE_KEY || session.status === "authenticated") return;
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
  }, [session.status]);

  if (session.status === "authenticated")
    return (
      <Navigate
        replace
        to={
          intendedDestination(search.get("returnTo"), session.organizations) ??
          (session.orgId !== null ? `/org/${session.orgId}` : "/organizations")
        }
      />
    );
  async function login(values: LoginForm) {
    setError("");
    if (TURNSTILE_SITE_KEY && !turnstileToken) {
      setError("Please complete the security verification.");
      return;
    }
    try {
      await store.login(
        values.email,
        values.password,
        turnstileToken || undefined,
      );
      form.reset();
    } catch (error) {
      if (TURNSTILE_SITE_KEY && widgetIdRef.current && window.turnstile) {
        window.turnstile.reset(widgetIdRef.current);
        setTurnstileToken("");
      }
      if (!isAbort(error)) {
        mapFormError(error, form.setError, ["email", "password"]);
        setError(
          error instanceof ApiError && error.status === 401
            ? "Invalid email or password. Check your credentials and try again."
            : safeMessage(error),
        );
      }
    }
  }
  async function google() {
    setPending(true);
    setError("");
    try {
      await store.googleLogin();
      form.reset();
    } catch (error) {
      if (!isAbort(error)) setError(safeMessage(error));
    } finally {
      setPending(false);
    }
  }
  return (
    <AuthPage
      title="Sign in to SoloHQ"
      description="Welcome back. Sign in to your business workspace."
    >
      <form
        onSubmit={form.handleSubmit(login)}
        noValidate
        className="auth-form"
      >
        <fieldset
          disabled={pending || form.formState.isSubmitting}
          className="field-stack"
        >
          <legend className="sr-only">Your account</legend>
          <RHFField
            control={form.control}
            name="email"
            label="Email or username"
            required
            inputProps={{ autoComplete: "username" }}
          />
          <RHFField
            control={form.control}
            name="password"
            label="Password"
            required
            inputProps={{
              type: showPassword ? "text" : "password",
              autoComplete: "current-password",
            }}
          />
          {/* Fixed label + aria-pressed: the state is announced, the name never changes. */}
          <div className="flex items-center justify-between gap-2">
            <Button
              variant="ghost"
              size="sm"
              aria-pressed={showPassword}
              onClick={() => setShowPassword((shown) => !shown)}
            >
              {showPassword ? (
                <EyeOff aria-hidden="true" />
              ) : (
                <Eye aria-hidden="true" />
              )}
              Show password
            </Button>
            <Link
              to="/forgot-password"
              className="text-sm font-medium text-secondary hover:text-foreground hover:underline"
            >
              Forgot password?
            </Link>
          </div>
        </fieldset>
        {TURNSTILE_SITE_KEY ? <div ref={turnstileRef} /> : null}
        {error && <InlineAlert tone="error">{error}</InlineAlert>}
        <Button
          type="submit"
          pending={form.formState.isSubmitting}
          disabled={pending}
        >
          Sign in
        </Button>
      </form>
      <div className="auth-alternative">
        <div className="auth-divider">
          <span>or</span>
        </div>
        <Button
          variant="secondary"
          pending={pending}
          disabled={form.formState.isSubmitting || !googleConfigured()}
          onClick={() => void google()}
        >
          Continue with Google
        </Button>
        {!googleConfigured() && (
          <p className="auth-note text-secondary">
            Google sign-in is unavailable for this installation. Use your
            password.
          </p>
        )}
      </div>
    </AuthPage>
  );
}
