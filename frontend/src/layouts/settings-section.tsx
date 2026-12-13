import { useId, type ReactNode } from "react";
import { cn } from "../design-system/utils";

export function SettingsSection({
  settingId,
  title,
  description,
  actions,
  className,
  children,
}: {
  settingId?: string;
  title: string;
  description?: ReactNode;
  actions?: ReactNode;
  className?: string;
  children: ReactNode;
}) {
  const headingId = useId();
  return (
    <section
      data-setting-id={settingId}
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
  dirty = false,
  children,
}: {
  status?: ReactNode;
  dirty?: boolean;
  children: ReactNode;
}) {
  return (
    <div
      className="settings-form-actions"
      data-dirty={dirty ? "true" : undefined}
    >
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

export interface SettingsCardProps {
  id?: string;
  settingId?: string;
  title: string;
  description?: ReactNode;
  badge?: ReactNode;
  actions?: ReactNode;
  footer?: ReactNode;
  className?: string;
  children: ReactNode;
}

export function SettingsCard({
  id,
  settingId,
  title,
  description,
  badge,
  actions,
  footer,
  className,
  children,
}: SettingsCardProps) {
  const generatedId = useId();
  const headingId = id ?? generatedId;

  return (
    <section
      data-setting-id={settingId}
      className={cn(
        "settings-card w-full bg-card text-card-foreground",
        className,
      )}
      aria-labelledby={headingId}
    >
      <header className="settings-card-header">
        <div className="settings-card-header-content">
          <div className="settings-card-title-row">
            <h2 id={headingId} className="settings-card-title">
              {title}
            </h2>
            {badge && <span className="settings-card-badge">{badge}</span>}
          </div>
          {description && (
            <p className="settings-card-description">{description}</p>
          )}
        </div>
        {actions && <div className="settings-card-actions">{actions}</div>}
      </header>

      <div className="settings-card-body">{children}</div>

      {footer && <footer className="settings-card-footer">{footer}</footer>}
    </section>
  );
}
