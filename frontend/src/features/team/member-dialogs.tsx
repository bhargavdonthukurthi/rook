import { useState } from "react";
import { Controller, useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import {
  InlineAlert,
  Button,
  Dialog,
  FormField,
  Input,
  RHFField,
  Select,
} from "../../design-system";
import { useAuth } from "../../auth/provider";
import { useWorkspace } from "../../app/workspace-context";
import { grantableRoles } from "../../auth/permissions";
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
type DialogProps = { close: () => void; saved: () => Promise<void> };
export function AddMemberDialog({ close, saved }: DialogProps) {
  const { store } = useAuth();
  const { context, role } = useWorkspace();
  const [error, setError] = useState("");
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
  const hr = form.watch("create_hr_employee");
  async function add(values: AddForm) {
    setError("");
    try {
      if (!grantableRoles(role).includes(values.role)) throw new ApiError(403);
      await teamApi.add(store.api, context, {
        ...values,
        salary: Number(values.salary),
      });
      await saved();
      close();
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
    <Dialog
      open
      title="Add member"
      description="Add a login to this organization. Existing accounts keep their password."
      onOpenChange={(open) => {
        if (!open && !form.formState.isSubmitting) close();
      }}
    >
      <form className="field-stack" onSubmit={form.handleSubmit(add)}>
        <fieldset
          disabled={form.formState.isSubmitting}
          className="field-stack"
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
          <Controller
            control={form.control}
            name="role"
            render={({ field, fieldState }) => (
              <FormField label="Access role" error={fieldState.error?.message}>
                <Select {...field}>
                  {grantableRoles(role).map((role) => (
                    <option key={role} value={role}>
                      {role}
                    </option>
                  ))}
                </Select>
              </FormField>
            )}
          />
          <RHFField
            control={form.control}
            name="password"
            label="Initial password (optional)"
            hint="Only used for a new account. Leave blank for a generated password, or use Google sign-in."
            inputProps={{ type: "password", autoComplete: "new-password" }}
          />
          <Controller
            control={form.control}
            name="create_hr_employee"
            render={({ field }) => (
              <FormField label="Create HR employee profile">
                <Input
                  type="checkbox"
                  className="module-checkbox"
                  checked={field.value}
                  onChange={(event) => field.onChange(event.target.checked)}
                />
              </FormField>
            )}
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
        </fieldset>
        {error && <InlineAlert tone="error">{error}</InlineAlert>}
        <div className="dialog-footer">
          <Button
            variant="secondary"
            disabled={form.formState.isSubmitting}
            onClick={close}
          >
            Cancel
          </Button>
          <Button type="submit" pending={form.formState.isSubmitting}>
            Add member
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
export function RoleDialog({
  member,
  close,
  saved,
}: { member: Member } & DialogProps) {
  const { store } = useAuth();
  const { context, role } = useWorkspace();
  const [error, setError] = useState("");
  const allowed = grantableRoles(role);
  const form = useForm<RoleForm>({
    resolver: zodResolver(roleFormSchema),
    defaultValues: { role: member.role },
  });
  async function change(values: RoleForm) {
    setError("");
    try {
      if (!allowed.includes(values.role)) throw new ApiError(403);
      await teamApi.role(store.api, context, member.user_id, values);
      await store.refreshOrgs();
      if (store.isCurrent(context)) await saved();
      close();
    } catch (error) {
      if (!isAbort(error)) {
        mapFormError(error, form.setError, ["role"]);
        setError(safeMessage(error));
      }
    }
  }
  return (
    <Dialog
      open
      title={`Change role: ${member.display_name}`}
      description="The server checks role grants and protects the final owner."
      onOpenChange={(open) => {
        if (!open && !form.formState.isSubmitting) close();
      }}
    >
      <form className="field-stack" onSubmit={form.handleSubmit(change)}>
        <Controller
          control={form.control}
          name="role"
          render={({ field, fieldState }) => (
            <FormField
              label="Organization role"
              error={fieldState.error?.message}
            >
              <Select {...field} disabled={form.formState.isSubmitting}>
                {allowed.map((role) => (
                  <option key={role} value={role}>
                    {role}
                  </option>
                ))}
              </Select>
            </FormField>
          )}
        />
        {error && <InlineAlert tone="error">{error}</InlineAlert>}
        <div className="dialog-footer">
          <Button
            variant="secondary"
            disabled={form.formState.isSubmitting}
            onClick={close}
          >
            Cancel
          </Button>
          <Button type="submit" pending={form.formState.isSubmitting}>
            Save role
          </Button>
        </div>
      </form>
    </Dialog>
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
  return (
    <Dialog
      open
      title={
        password ? "Password reset" : `Reset password: ${member.display_name}`
      }
      description={
        password
          ? "Share this password now. It will not be shown again."
          : "Passwords belong to a global account. The server refuses resets for members of other organizations."
      }
      onOpenChange={(open) => {
        if (!open && !form.formState.isSubmitting) dismiss();
      }}
    >
      {password ? (
        <div className="field-stack">
          <p className="selectable-secret">{password}</p>
          <Button variant="secondary" onClick={() => void copy()}>
            {copied ? "Copied" : "Copy password"}
          </Button>
          {copied && <InlineAlert tone="success">Password copied.</InlineAlert>}
          <Button onClick={dismiss}>Done</Button>
        </div>
      ) : (
        <form className="field-stack" onSubmit={form.handleSubmit(reset)}>
          <RHFField
            control={form.control}
            name="password"
            label="New password (optional)"
            hint="Leave blank to generate. A supplied password needs at least 8 characters."
            inputProps={{
              type: "password",
              autoComplete: "new-password",
              disabled: form.formState.isSubmitting,
            }}
          />
          <div className="dialog-footer">
            <Button
              variant="secondary"
              disabled={form.formState.isSubmitting}
              onClick={dismiss}
            >
              Cancel
            </Button>
            <Button type="submit" pending={form.formState.isSubmitting}>
              Reset password
            </Button>
          </div>
        </form>
      )}
      {error && <InlineAlert tone="error">{error}</InlineAlert>}
    </Dialog>
  );
}
