import { useState, type FormEvent } from "react";
import { Link, useParams } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import {
  Button,
  ErrorState,
  FormField,
  InlineAlert,
  Input,
  LoadingState,
  buttonVariants,
} from "../../design-system";
import { AuthPage } from "../../layouts";
import { useAuth } from "../../auth/provider";
import { ApiError, isAbort, safeMessage } from "../../api/errors";
import { employeePortalApi } from "../../api/employee-portal";

const MIN_LENGTH = 10;

/** Where a worker lands from the link their manager sent: set a password, then sign in. */
export default function InvitePage() {
  const { token = "" } = useParams();
  const { store } = useAuth();
  const preview = useQuery({
    queryKey: ["invite", token],
    queryFn: ({ signal }) => employeePortalApi.previewInvite(store.api, token, signal),
    retry: false,
    refetchOnWindowFocus: false,
  });
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [error, setError] = useState("");
  const [pending, setPending] = useState(false);
  const [done, setDone] = useState<{ email: string; organization: string }>();

  const invite = preview.data;
  const existing = invite?.has_login ?? false;

  async function submit(event: FormEvent) {
    event.preventDefault();
    setError("");
    if (!existing) {
      if (password.length < MIN_LENGTH)
        return setError(`Choose a password of at least ${MIN_LENGTH} characters.`);
      if (password !== confirm) return setError("The two passwords do not match.");
    } else if (!password) {
      return setError("Enter the password you already use.");
    }
    setPending(true);
    try {
      setDone(await employeePortalApi.acceptInvite(store.api, token, { password }));
    } catch (failure) {
      if (!isAbort(failure))
        setError(
          failure instanceof ApiError && failure.status === 401
            ? "That is not the right password for this email."
            : safeMessage(failure),
        );
    } finally {
      setPending(false);
    }
  }

  if (preview.isPending)
    return (
      <AuthPage title="Opening your invite" description="One moment.">
        <LoadingState label="Checking your invite" />
      </AuthPage>
    );
  if (preview.isError || !invite)
    return (
      <AuthPage
        title="This invite cannot be used"
        description="It may have expired, been cancelled or already been used."
      >
        <ErrorState
          title="Invite unavailable"
          description={safeMessage(preview.error)}
        />
        <Link className={buttonVariants({ variant: "secondary" })} to="/login">
          Go to sign in
        </Link>
      </AuthPage>
    );
  if (done)
    return (
      <AuthPage
        title="You are all set"
        description={`Sign in as ${done.email} to open your timesheet at ${done.organization}.`}
      >
        <Link className={buttonVariants({ variant: "primary" })} to="/login">
          Go to sign in
        </Link>
      </AuthPage>
    );
  return (
    <AuthPage
      title={`Welcome, ${invite.employee}`}
      description={
        existing
          ? `${invite.organization} invited ${invite.email}, which already has a login. Enter its password to add your timesheet.`
          : `${invite.organization} invited ${invite.email}. Choose a password to log your own hours.`
      }
    >
      <form onSubmit={(event) => void submit(event)} noValidate className="auth-form">
        <fieldset disabled={pending} className="field-stack">
          <legend className="sr-only">Your login</legend>
          <FormField
            label={existing ? "Your current password" : "Choose a password"}
            required
            hint={existing ? undefined : `At least ${MIN_LENGTH} characters.`}
          >
            <Input
              type="password"
              value={password}
              onChange={(event) => setPassword(event.target.value)}
              autoComplete={existing ? "current-password" : "new-password"}
            />
          </FormField>
          {!existing && (
            <FormField label="Repeat the password" required>
              <Input
                type="password"
                value={confirm}
                onChange={(event) => setConfirm(event.target.value)}
                autoComplete="new-password"
              />
            </FormField>
          )}
        </fieldset>
        {error && <InlineAlert tone="error">{error}</InlineAlert>}
        <Button type="submit" pending={pending}>
          {existing ? "Link my login" : "Create my login"}
        </Button>
      </form>
    </AuthPage>
  );
}
