import { useState } from "react";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import { Eye, EyeOff } from "lucide-react";
import { Navigate, useSearchParams } from "react-router-dom";
import { InlineAlert, Button, RHFField } from "../design-system";
import { AuthPage } from "../layouts";
import { ApiError, isAbort, safeMessage } from "../api/errors";
import { useAuth } from "./provider";
import { mapFormError } from "./form-errors";
import { googleConfigured } from "./google";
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
  const form = useForm<LoginForm>({
    resolver: zodResolver(schema),
    defaultValues: { email: "", password: "" },
  });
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
    try {
      await store.login(values.email, values.password);
      form.reset();
    } catch (error) {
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
        </fieldset>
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
