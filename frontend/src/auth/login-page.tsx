import { useState } from "react";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import { Navigate, useSearchParams } from "react-router-dom";
import { InlineAlert, Button, RHFField } from "../design-system";
import { FormPage, FormSection } from "../layouts";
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
  const match = value.match(/^\/org\/(\d+)\/(?:[a-z][a-z\d_-]*)(?:[/?].*)?$/);
  return match && organizations.some((org) => String(org.id) === match[1])
    ? value
    : null;
}
export default function LoginPage() {
  const { store, session } = useAuth();
  const [search] = useSearchParams();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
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
          (session.orgId !== null
            ? `/org/${session.orgId}/team`
            : "/organizations")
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
    <main id="main-content">
      <FormPage
        title="Sign in to SoloHQ"
        description="Use the account your organization administrator created."
        onSubmit={form.handleSubmit(login)}
        saveActions={
          <Button
            type="submit"
            pending={form.formState.isSubmitting}
            disabled={pending}
          >
            Sign in
          </Button>
        }
      >
        <FormSection title="Your account">
          <fieldset
            disabled={pending || form.formState.isSubmitting}
            className="field-stack"
          >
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
                type: "password",
                autoComplete: "current-password",
              }}
            />
          </fieldset>
          {error && <InlineAlert tone="error">{error}</InlineAlert>}
          <Button
            variant="secondary"
            pending={pending}
            disabled={form.formState.isSubmitting || !googleConfigured()}
            onClick={() => void google()}
          >
            Continue with Google
          </Button>
          {!googleConfigured() && (
            <p className="text-secondary">
              Google sign-in is unavailable for this installation. Use your
              password.
            </p>
          )}
        </FormSection>
      </FormPage>
    </main>
  );
}
