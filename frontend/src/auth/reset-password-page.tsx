import { useState } from "react";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import { Eye, EyeOff } from "lucide-react";
import { Link, useSearchParams } from "react-router-dom";
import { Button, InlineAlert, RHFField } from "../design-system";
import { AuthPage } from "../layouts";
import { isAbort, safeMessage } from "../api/errors";
import { useAuth } from "./provider";

const schema = z
  .object({
    newPassword: z
      .string()
      .min(8, "Password must be at least 8 characters.")
      .max(1024),
    confirmPassword: z.string().min(1, "Confirm your new password.").max(1024),
  })
  .refine((data) => data.newPassword === data.confirmPassword, {
    message: "Passwords do not match.",
    path: ["confirmPassword"],
  });

type ResetPasswordForm = z.infer<typeof schema>;

export default function ResetPasswordPage() {
  const { store } = useAuth();
  const [search] = useSearchParams();
  const token = (search.get("token") ?? "").trim();
  const [error, setError] = useState("");
  const [successMessage, setSuccessMessage] = useState("");
  const [showPassword, setShowPassword] = useState(false);

  const form = useForm<ResetPasswordForm>({
    resolver: zodResolver(schema),
    defaultValues: { newPassword: "", confirmPassword: "" },
  });

  async function onSubmit(values: ResetPasswordForm) {
    setError("");
    if (!token) {
      setError("This password reset link is missing its token.");
      return;
    }
    try {
      const res = await store.confirmPasswordReset(token, values.newPassword);
      setSuccessMessage(res.message);
      form.reset();
    } catch (err) {
      if (!isAbort(err)) {
        setError(safeMessage(err));
      }
    }
  }

  return (
    <AuthPage
      title="Choose a new password"
      description="Enter a strong password of at least 8 characters."
    >
      {!token ? (
        <div className="space-y-4">
          <InlineAlert tone="error">
            This password reset link is invalid or incomplete. Request a new
            reset link to continue.
          </InlineAlert>
          <Link
            to="/forgot-password"
            className="inline-flex text-sm font-medium text-primary hover:underline"
          >
            Request a new reset link
          </Link>
        </div>
      ) : successMessage ? (
        <div className="space-y-4">
          <InlineAlert tone="success">{successMessage}</InlineAlert>
          <Link
            to="/login"
            className="inline-flex text-sm font-medium text-primary hover:underline"
          >
            Sign in with your new password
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
              name="newPassword"
              label="New password"
              required
              inputProps={{
                type: showPassword ? "text" : "password",
                autoComplete: "new-password",
              }}
            />
            <RHFField
              control={form.control}
              name="confirmPassword"
              label="Confirm new password"
              required
              inputProps={{
                type: showPassword ? "text" : "password",
                autoComplete: "new-password",
              }}
            />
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
          <Button type="submit" pending={form.formState.isSubmitting}>
            Reset password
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
