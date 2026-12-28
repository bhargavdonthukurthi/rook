import { useState } from "react";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import {
  Button,
  Dialog,
  FormDialog,
  InlineAlert,
  RHFCheckbox,
  RHFField,
  RHFSelect,
  statusLabel,
} from "../../design-system";
import { useAuth } from "../../auth/provider";
import { useWorkspace } from "../../app/workspace-context";
import {
  grantableRoles,
  roleDescription,
  supportsCashierRole,
} from "../../auth/permissions";
import { mapFormError } from "../../auth/form-errors";
import { ApiError, isAbort, safeMessage } from "../../api/errors";
import { teamApi } from "../../api/team";
import type { Member } from "../../api/contracts";
import {
  addSchema,
  passwordSchema,
  roleFormSchema,
  type AddForm,
  type PasswordForm,
  type RoleForm,
} from "./schemas";

/**
 * Runs a team mutation through the page's resource action: refreshes the member list and reports the
 * success message as a notice. Resolves false when the workspace changed meanwhile; rejects with the
 * original error when the request failed.
 */
export type RunAction = (
  work: () => Promise<unknown>,
  message: string,
) => Promise<boolean>;
type DialogProps = { close: () => void; run: RunAction };

const roleOptions = (roles: readonly string[]) =>
  roles.map((role) => ({ value: role, label: statusLabel("team_role", role) }));

export function AddMemberDialog({ close, run }: DialogProps) {
  const { context, role, modules } = useWorkspace();
  const { store } = useAuth();
  const [error, setError] = useState("");
  const allowed = grantableRoles(role, modules);
  const form = useForm<AddForm>({
    resolver: zodResolver(addSchema),
    defaultValues: {
      display_name: "",
      email: "",
      role: "member",
      password: "",
      create_hr_employee: false,
      employee_role: "",
      department: "",
      salary: "0",
    },
  });
  const submitting = form.formState.isSubmitting;
  const hr = form.watch("create_hr_employee");
  const chosenRole = form.watch("role");
  async function add(values: AddForm) {
    setError("");
    try {
      if (!allowed.includes(values.role)) throw new ApiError(403);
      const done = await run(
        () =>
          teamApi.add(store.api, context, {
            ...values,
            salary: Number(values.salary),
          }),
        "Member added.",
      );
      if (done) close();
    } catch (error) {
      if (!isAbort(error)) {
        mapFormError(error, form.setError, [
          "display_name",
          "email",
          "role",
          "password",
          "create_hr_employee",
          "salary",
          "department",
          "employee_role",
        ]);
        setError(safeMessage(error));
      }
    }
  }
  return (
    <FormDialog
      open
      title="Add member"
      description="Add a login to this organization. Existing accounts keep their password."
      submitLabel="Add member"
      dirty={form.formState.isDirty}
      error={error}
      onSubmit={form.handleSubmit(add)}
      onOpenChange={(open) => {
        if (!open && !submitting) close();
      }}
    >
      <RHFField
        control={form.control}
        name="display_name"
        label="Full name"
        required
      />
      <RHFField
        control={form.control}
        name="email"
        label="Work email"
        required
      />
      <RHFSelect
        control={form.control}
        name="role"
        label="Access role"
        options={roleOptions(allowed)}
        hint={roleDescription(chosenRole)}
      />
      <RHFField
        control={form.control}
        name="password"
        label="Initial password (optional)"
        hint="Only used for a new account. Leave blank for a generated password, or use Google sign-in."
        inputProps={{ type: "password", autoComplete: "new-password" }}
      />
      <RHFCheckbox
        control={form.control}
        name="create_hr_employee"
        label="Create HR employee profile"
      />
      {hr && (
        <>
          <RHFField
            control={form.control}
            name="employee_role"
            label="Employee role"
          />
          <RHFField
            control={form.control}
            name="department"
            label="Department"
          />
          <RHFField
            control={form.control}
            name="salary"
            label="Salary"
            inputProps={{ inputMode: "decimal" }}
          />
        </>
      )}
    </FormDialog>
  );
}
export function RoleDialog({
  member,
  close,
  run,
}: { member: Member } & DialogProps) {
  const { store } = useAuth();
  const { context, role, modules } = useWorkspace();
  const [error, setError] = useState("");
  const allowed = grantableRoles(role, modules);
  const cashierDisabled = !supportsCashierRole(modules);
  const requiresExplicitReplacement =
    member.role === "employee" || (member.role === "cashier" && cashierDisabled);
  const [selectedRole, setSelectedRole] = useState<string>(
    requiresExplicitReplacement ? "" : member.role,
  );
  const form = useForm<RoleForm>({
    resolver: zodResolver(roleFormSchema),
    defaultValues: {
      role: (requiresExplicitReplacement ? "" : member.role) as RoleForm["role"],
    },
  });
  const submitting = form.formState.isSubmitting;
  const dirty = requiresExplicitReplacement
    ? selectedRole !== ""
    : selectedRole !== member.role;
  async function change(values: RoleForm) {
    setError("");
    try {
      if (!selectedRole || !allowed.includes(values.role)) {
        setError("Choose a valid replacement role before saving.");
        return;
      }
      const done = await run(async () => {
        await teamApi.role(store.api, context, member.user_id, values);
        await store.refreshOrgs();
      }, "Role updated.");
      if (done) close();
    } catch (error) {
      if (!isAbort(error)) {
        mapFormError(error, form.setError, ["role"]);
        setError(safeMessage(error));
      }
    }
  }
  const roleSelectOptions = requiresExplicitReplacement
    ? [
        { value: "", label: "Select a replacement role…" },
        ...roleOptions(allowed),
      ]
    : roleOptions(allowed);
  const selectedIsValid =
    selectedRole !== "" && allowed.includes(selectedRole as RoleForm["role"]);
  return (
    <FormDialog
      open
      title={`Change role: ${member.display_name}`}
      description="The server checks role grants and protects the final owner."
      submitLabel="Save role"
      dirty={dirty}
      error={error}
      onSubmit={(event) => {
        if (!selectedIsValid) {
          event.preventDefault();
          setError("Choose a valid replacement role before saving.");
          return;
        }
        void form.handleSubmit(change)(event);
      }}
      onOpenChange={(open) => {
        if (!open && !submitting) close();
      }}
    >
      <p className="text-xs text-muted-foreground">
        Current role:{" "}
        <strong className="text-foreground">
          {statusLabel("team_role", member.role)}
        </strong>
      </p>
      {member.role === "cashier" && cashierDisabled && (
        <p className="text-xs text-muted-foreground">
          Cashier is unavailable while counter workflows (Sales, Customer
          Accounts, or Goods Ledger) are disabled. Choosing a replacement such
          as Viewer grants back-office read access, so select the intended role
          explicitly.
        </p>
      )}
      {member.role === "employee" && (
        <p className="text-xs text-muted-foreground">
          This account uses the worker self-service role. Explicitly choose a
          replacement organization role only if this worker should gain broader
          workspace access.
        </p>
      )}
      <RHFSelect
        control={form.control}
        name="role"
        label="Organization role"
        required={requiresExplicitReplacement}
        options={roleSelectOptions}
        onValueChange={(next) => {
          setSelectedRole(next);
          setError("");
        }}
        hint={
          selectedIsValid
            ? roleDescription(selectedRole as RoleForm["role"])
            : "Select a replacement role to continue."
        }
      />
    </FormDialog>
  );
}
export function PasswordDialog({
  member,
  close,
}: {
  member: Member;
  close: () => void;
}) {
  const { store } = useAuth();
  const { context } = useWorkspace();
  const [error, setError] = useState("");
  const [password, setPassword] = useState("");
  const [copied, setCopied] = useState(false);
  const form = useForm<PasswordForm>({
    resolver: zodResolver(passwordSchema),
    defaultValues: { password: "" },
  });
  const submitting = form.formState.isSubmitting;
  async function reset(values: PasswordForm) {
    setError("");
    try {
      const response = await teamApi.password(
        store.api,
        context,
        member.user_id,
        values,
      );
      form.reset();
      setPassword(response.new_password);
    } catch (error) {
      if (!isAbort(error)) {
        mapFormError(error, form.setError, ["password"]);
        setError(safeMessage(error));
      }
    }
  }
  function dismiss() {
    setPassword("");
    form.reset();
    close();
  }
  async function copy() {
    try {
      await navigator.clipboard.writeText(password);
      setCopied(true);
    } catch {
      setError("Unable to copy. Select the password and copy it manually.");
    }
  }
  if (password)
    return (
      <Dialog
        open
        title="Password reset"
        description="Share this password now. It will not be shown again."
        footer={<Button onClick={dismiss}>Done</Button>}
        onOpenChange={(open) => {
          if (!open) dismiss();
        }}
      >
        <div className="field-stack">
          <p className="selectable-secret">{password}</p>
          <Button variant="secondary" onClick={() => void copy()}>
            {copied ? "Copied" : "Copy password"}
          </Button>
          {copied && <InlineAlert tone="success">Password copied.</InlineAlert>}
          {error && <InlineAlert tone="error">{error}</InlineAlert>}
        </div>
      </Dialog>
    );
  return (
    <FormDialog
      open
      title={`Reset password: ${member.display_name}`}
      description="Passwords belong to a global account. The server refuses resets for members of other organizations."
      submitLabel="Reset password"
      dirty={form.formState.isDirty}
      error={error}
      onSubmit={form.handleSubmit(reset)}
      onOpenChange={(open) => {
        if (!open && !submitting) dismiss();
      }}
    >
      <RHFField
        control={form.control}
        name="password"
        label="New password (optional)"
        hint="Leave blank to generate. A supplied password needs at least 8 characters."
        inputProps={{ type: "password", autoComplete: "new-password" }}
      />
    </FormDialog>
  );
}
