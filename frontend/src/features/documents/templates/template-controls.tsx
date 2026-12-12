import { useContext, useId, type ReactNode } from "react";
import { Link, useInRouterContext } from "react-router-dom";
import { WorkspaceContext } from "../../../app/workspace-context";
import { canManage } from "../../../auth/permissions";
import { Input } from "../../../design-system";
import "./templates.css";

/** A labelled checkbox row with an optional hint under it. */
export function Toggle({
  label,
  checked,
  onChange,
  hint,
  disabled,
}: {
  label: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
  hint?: ReactNode;
  disabled?: boolean;
}) {
  const id = useId();
  const hintId = `${id}-hint`;
  return (
    <div className="tpl-check">
      <label htmlFor={id} className="tpl-check-label">
        <Input
          id={id}
          type="checkbox"
          className="tpl-checkbox"
          checked={checked}
          disabled={disabled}
          aria-describedby={hint ? hintId : undefined}
          onChange={(event) => onChange(event.target.checked)}
        />
        <span>{label}</span>
      </label>
      {hint && (
        <p id={hintId} className="field-hint tpl-check-hint">
          {hint}
        </p>
      )}
    </div>
  );
}

/** Fields that exist only while their switch is on. */
export function Revealed({ children }: { children: ReactNode }) {
  return <div className="tpl-revealed">{children}</div>;
}

/** The settings pages the editor points people to when company details or the letterhead are missing. */
export type SettingsSection = "profile" | "branding" | "preferences";

/**
 * A link to one of the organization's settings pages (Organization Profile, Preferences, Branding & Assets). Plain text where there
 * is no router, so a panel can be shown on its own.
 */
export function SettingsLink({
  orgId,
  section,
  external = false,
  children,
}: {
  orgId: number;
  section: SettingsSection;
  external?: boolean;
  children: ReactNode;
}) {
  const inRouter = useInRouterContext();
  const workspace = useContext(WorkspaceContext);
  if (workspace && section !== "profile" && !canManage(workspace.role)) {
    return null;
  }
  const targetProps = external
    ? { target: "_blank", rel: "noopener noreferrer" }
    : {};
  return inRouter ? (
    <Link to={`/org/${orgId}/settings/${section}`} {...targetProps}>
      {children}
    </Link>
  ) : (
    <>{children}</>
  );
}
