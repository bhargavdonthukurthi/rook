import { useState, type FormEvent } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, Mail } from "lucide-react";
import {
  Badge,
  Button,
  Checkbox,
  FormField,
  InlineAlert,
  Input,
  Select,
} from "../../design-system";
import { SettingsCard } from "../../layouts";
import { useWorkspace } from "../../app/workspace-context";
import { useAuth } from "../../auth/provider";
import { queryKey } from "../../auth/session";
import { canManage } from "../../auth/permissions";
import { communicationsApi, type EmailSettings } from "../../api/communications";
import { safeMessage } from "../../api/errors";

const DEFAULT_SETTINGS: EmailSettings = {
  mode: "platform",
  from_name: "",
  from_email: "",
  reply_to: "",
  smtp_host: "",
  smtp_port: 587,
  smtp_username: "",
  smtp_use_tls: true,
  has_smtp_password: false,
};

export function EmailSettingsCard({
  defaultExpanded = false,
}: { defaultExpanded?: boolean } = {}) {
  const { store } = useAuth();
  const { context, role } = useWorkspace();
  const manage = canManage(role);
  const [expanded, setExpanded] = useState(defaultExpanded);

  const settingsQuery = useQuery({
    queryKey: queryKey(context, "email-settings"),
    queryFn: ({ signal }) => communicationsApi.getEmailSettings(store.api, context, signal),
    enabled: manage && expanded,
  });

  if (!manage) return null;

  if (!expanded) {
    return (
      <SettingsCard
        settingId="email-settings"
        title="Outbound Email & Custom SMTP"
        description="Configure sender identity and optional organization SMTP relay for quotes, invoices, and statements."
      >
        <div className="flex flex-wrap items-center justify-between gap-3">
          <p className="text-sm text-muted-foreground">
            Uses platform email delivery by default, or connect your own SMTP server.
          </p>
          <Button type="button" variant="secondary" onClick={() => setExpanded(true)}>
            <Mail aria-hidden="true" />
            Configure email delivery
          </Button>
        </div>
      </SettingsCard>
    );
  }

  const loaded = settingsQuery.data ?? DEFAULT_SETTINGS;
  const resetKey = JSON.stringify([
    context.orgId,
    loaded.mode,
    loaded.from_name,
    loaded.from_email,
    loaded.reply_to,
    loaded.smtp_host,
    loaded.smtp_port,
    loaded.smtp_username,
    loaded.smtp_use_tls,
    loaded.has_smtp_password,
  ]);

  return (
    <EmailSettingsForm
      key={resetKey}
      initial={loaded}
      loadError={settingsQuery.isError ? safeMessage(settingsQuery.error) : null}
    />
  );
}

function EmailSettingsForm({
  initial,
  loadError,
}: {
  initial: EmailSettings;
  loadError?: string | null;
}) {
  const { store } = useAuth();
  const { context } = useWorkspace();
  const queryClient = useQueryClient();

  const [mode, setMode] = useState<"platform" | "smtp">(initial.mode);
  const [fromName, setFromName] = useState(initial.from_name);
  const [fromEmail, setFromEmail] = useState(initial.from_email);
  const [replyTo, setReplyTo] = useState(initial.reply_to);
  const [smtpHost, setSmtpHost] = useState(initial.smtp_host);
  const [smtpPort, setSmtpPort] = useState(String(initial.smtp_port || 587));
  const [smtpUser, setSmtpUser] = useState(initial.smtp_username);
  const [smtpPassword, setSmtpPassword] = useState("");
  const [smtpTls, setSmtpTls] = useState(initial.smtp_use_tls);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [savedNotice, setSavedNotice] = useState(false);

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    setSavedNotice(false);
    try {
      await communicationsApi.saveEmailSettings(store.api, context, {
        mode,
        from_name: fromName.trim(),
        from_email: fromEmail.trim(),
        reply_to: replyTo.trim(),
        smtp_host: smtpHost.trim(),
        smtp_port: Number(smtpPort) || 587,
        smtp_username: smtpUser.trim(),
        ...(smtpPassword.trim() ? { smtp_password: smtpPassword } : {}),
        smtp_use_tls: smtpTls,
      });
      setSmtpPassword("");
      setSavedNotice(true);
      await queryClient.invalidateQueries({
        queryKey: queryKey(context, "email-settings"),
      });
    } catch (err) {
      setError(safeMessage(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <SettingsCard
      settingId="email-settings"
      title="Outbound Email & Custom SMTP"
      description="Configure sender identity and optional organization SMTP relay for quotes, invoices, and statements."
    >
      <form className="space-y-4" onSubmit={(e) => void onSubmit(e)}>
        {loadError && <InlineAlert tone="error">{loadError}</InlineAlert>}
        {error && <InlineAlert tone="error">{error}</InlineAlert>}
        {savedNotice && <InlineAlert tone="success">Email delivery settings saved.</InlineAlert>}

        <div className="settings-field-grid">
          <FormField label="Delivery provider">
            <Select
              value={mode}
              onChange={(e) => setMode(e.target.value as "platform" | "smtp")}
              disabled={busy}
            >
              <option value="platform">Platform Email API (Resend / Postmark)</option>
              <option value="smtp">Custom Organization SMTP</option>
            </Select>
          </FormField>
          <FormField label="Sender display name">
            <Input
              value={fromName}
              onChange={(e) => setFromName(e.target.value)}
              placeholder="Acme Billing"
              disabled={busy}
            />
          </FormField>
          <FormField label="From email address">
            <Input
              type="email"
              value={fromEmail}
              onChange={(e) => setFromEmail(e.target.value)}
              placeholder="billing@company.ae"
              disabled={busy}
            />
          </FormField>
          <FormField label="Reply-to address">
            <Input
              type="email"
              value={replyTo}
              onChange={(e) => setReplyTo(e.target.value)}
              placeholder="accounts@company.ae"
              disabled={busy}
            />
          </FormField>
        </div>

        {mode === "smtp" && (
          <div className="space-y-4 pt-3 border-t border-border">
            <div className="flex items-center gap-2 text-xs text-muted-foreground">
              <Mail className="h-4 w-4" aria-hidden="true" />
              <span>SMTP credentials are encrypted at rest before storage.</span>
              {initial.has_smtp_password && (
                <Badge tone="success">Password stored</Badge>
              )}
            </div>
            <div className="settings-field-grid">
              <FormField label="SMTP host" required>
                <Input
                  value={smtpHost}
                  onChange={(e) => setSmtpHost(e.target.value)}
                  placeholder="smtp.office365.com"
                  disabled={busy}
                />
              </FormField>
              <FormField label="SMTP port">
                <Input
                  inputMode="numeric"
                  value={smtpPort}
                  onChange={(e) => setSmtpPort(e.target.value)}
                  placeholder="587"
                  disabled={busy}
                />
              </FormField>
              <FormField label="SMTP username">
                <Input
                  value={smtpUser}
                  onChange={(e) => setSmtpUser(e.target.value)}
                  disabled={busy}
                />
              </FormField>
              <FormField
                label={
                  initial.has_smtp_password
                    ? "New SMTP password (leave blank to keep)"
                    : "SMTP password"
                }
              >
                <Input
                  type="password"
                  value={smtpPassword}
                  onChange={(e) => setSmtpPassword(e.target.value)}
                  disabled={busy}
                />
              </FormField>
            </div>
            <Checkbox
              checked={smtpTls}
              onCheckedChange={(v) => setSmtpTls(v === true)}
              label="Require STARTTLS encryption"
              disabled={busy}
            />
          </div>
        )}

        <div className="flex justify-end">
          <Button type="submit" pending={busy}>
            <Check aria-hidden="true" />
            Save email settings
          </Button>
        </div>
      </form>
    </SettingsCard>
  );
}
