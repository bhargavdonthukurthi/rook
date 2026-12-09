import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Check, Copy } from "lucide-react";
import {
  Button,
  Dialog,
  DialogClose,
  ErrorState,
  FormField,
  InlineAlert,
  Input,
  LoadingState,
} from "../../design-system";
import { useAuth } from "../../auth/provider";
import { queryKey } from "../../auth/session";
import { useWorkspace } from "../../app/workspace-context";
import { safeMessage } from "../../api/errors";
import { employeePortalApi, type CreatedInvite } from "../../api/employee-portal";
import { useOwnedAction } from "../employee-finance/hooks";
import type { Employee } from "./model";

const RESOURCES = ["employee-invite", "employees", "employee"] as const;

/** The address a worker opens to set their password. The token is shown once and never stored readably. */
export const inviteUrl = (token: string) =>
  `${window.location.origin}/invite/${encodeURIComponent(token)}`;

const when = (value: string) => value.slice(0, 10);

/**
 * Lets a manager give a worker their own login. Nothing is emailed: the manager copies the link and sends it
 * however they like, which works for every business whether or not email is set up.
 */
export function WorkerLoginDialog({
  employee,
  close,
}: {
  employee: Pick<Employee, "id" | "name" | "email">;
  close: () => void;
}) {
  const { store } = useAuth();
  const { context } = useWorkspace();
  const status = useQuery({
    queryKey: queryKey(context, "employee-invite", employee.id),
    queryFn: ({ signal }) =>
      employeePortalApi.inviteStatus(store.api, context, employee.id, signal),
    retry: false,
  });
  const action = useOwnedAction(`invite:${employee.id}`, RESOURCES);
  const [email, setEmail] = useState(employee.email ?? "");
  const [created, setCreated] = useState<CreatedInvite>();
  const [copied, setCopied] = useState(false);

  const create = () =>
    action.run(
      () => employeePortalApi.invite(store.api, context, employee.id, { email }),
      (invite) => {
        setCreated(invite);
        setCopied(false);
      },
    );
  const link = created ? inviteUrl(created.token) : "";
  const state = status.data?.status;

  return (
    <Dialog
      open
      size="md"
      title="Worker login"
      description={`Let ${employee.name} sign in and log their own hours.`}
      onOpenChange={(open) => {
        if (!open) close();
      }}
    >
      {status.isPending ? (
        <LoadingState label="Checking login" />
      ) : status.isError ? (
        <ErrorState
          description={safeMessage(status.error)}
          onRetry={() => void status.refetch()}
        />
      ) : (
        <div className="week-dialog-body">
          {state === "linked" && (
            <InlineAlert tone="success">
              {employee.name} has a login and can log their own hours.
            </InlineAlert>
          )}
          {state === "pending" && !created && (
            <InlineAlert tone="info">
              An invite for {status.data?.email} is waiting (valid until{" "}
              {when(status.data?.expires_at ?? "")}). The link is only shown when it is
              created, so make a new one to share it again.
            </InlineAlert>
          )}
          {(state === "expired" || state === "revoked") && !created && (
            <InlineAlert>
              The last invite {state === "expired" ? "expired" : "was cancelled"}. Make a
              new one.
            </InlineAlert>
          )}

          {state !== "linked" && (
            <FormField label="Their email" required hint="They sign in with this address.">
              <Input
                type="email"
                value={email}
                onChange={(event) => setEmail(event.target.value)}
                autoComplete="off"
              />
            </FormField>
          )}

          {created && (
            <div className="field-stack">
              <FormField
                label="Invite link"
                hint={`Send this to ${created.email}. It works once and expires on ${when(created.expires_at)}.`}
              >
                <Input readOnly value={link} onFocus={(event) => event.target.select()} />
              </FormField>
              <Button
                variant="secondary"
                size="sm"
                onClick={() => {
                  void navigator.clipboard
                    ?.writeText(link)
                    .then(() => setCopied(true))
                    .catch(() => setCopied(false));
                }}
              >
                {copied ? <Check aria-hidden="true" /> : <Copy aria-hidden="true" />}
                {copied ? "Copied" : "Copy link"}
              </Button>
            </div>
          )}

          {action.error && <InlineAlert tone="error">{action.error}</InlineAlert>}

          <div className="week-footer-actions">
            <DialogClose>
              <Button variant="secondary">Close</Button>
            </DialogClose>
            {state === "pending" && !created && (
              <Button
                variant="secondary"
                disabled={action.pending}
                onClick={() =>
                  void action.run(() =>
                    employeePortalApi.revokeInvite(store.api, context, employee.id),
                  )
                }
              >
                Cancel invite
              </Button>
            )}
            {state !== "linked" && (
              <Button pending={action.pending} disabled={!email.trim()} onClick={() => void create()}>
                {state === "pending" || created ? "Make a new link" : "Create invite link"}
              </Button>
            )}
          </div>
        </div>
      )}
    </Dialog>
  );
}
