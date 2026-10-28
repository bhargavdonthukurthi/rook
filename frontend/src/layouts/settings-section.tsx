import { useId, type ReactNode } from "react";
import { cn } from "../design-system/utils";

export function SettingsSection({
  title,
  description,
  actions,
  className,
  children,
}: {
  title: string;
  description?: ReactNode;
  actions?: ReactNode;
  className?: string;
  children: ReactNode;
}) {
  const headingId = useId();
  return (
    <section
      className={cn("settings-section", className)}
      aria-labelledby={headingId}
    >
      <header className="settings-section-heading">
        <div>
          <h2 id={headingId}>{title}</h2>
          {description && (
            <div className="settings-section-description">{description}</div>
          )}
        </div>
        {actions && <div className="settings-inline-actions">{actions}</div>}
      </header>
      <div className="settings-section-body">{children}</div>
    </section>
  );
}

export function SettingsFormActions({
  status,
  children,
}: {
  status?: ReactNode;
  children: ReactNode;
}) {
  return (
    <div className="settings-form-actions">
      {status && (
        <div
          className="settings-save-status"
          role="status"
          aria-live="polite"
          aria-atomic="true"
        >
          {status}
        </div>
      )}
      {children && <div className="settings-inline-actions">{children}</div>}
    </div>
  );
}
