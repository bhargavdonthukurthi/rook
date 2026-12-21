import { useState, type FormEvent } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, Mail, RotateCcw, Send, Trash2 } from "lucide-react";
import {
  Badge,
  Button,
  DateText,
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
import {
  communicationsApi,
  type EmailProviderMode,
  type EmailSettings,
  type SmtpEncryption,
} from "../../api/communications";
import { safeMessage } from "../../api/errors";

const DEFAULT_SETTINGS: EmailSettings = {
  mode: "platform",
  from_name: "",
  from_email: "",
  reply_to: "",
  has_resend_api_key: false,
  smtp_host: "",
  smtp_port: 587,
  smtp_username: "",
  smtp_use_tls: true,
  smtp_encryption: "starttls",
  has_smtp_password: false,
  platform_from_email: "",
  platform_configured: false,
  provider_configured: false,
  provider_verified: false,
  config_version: 0,
  last_test_sent_at: null,
  last_test_error: null,
  purpose_senders: {},
};

function modeLabel(mode: EmailProviderMode): string {
  switch (mode) {
    case "resend":
      return "Custom Resend";
    case "smtp":
      return "Custom SMTP";
    default:
      return "Platform-managed email";
  }
}

export function EmailSettingsCard({
  defaultExpanded = false,
}: { defaultExpanded?: boolean } = {}) {
  const { store } = useAuth();
  const { context, role } = useWorkspace();
  const manage = canManage(role);
  const [expanded, setExpanded] = useState(defaultExpanded);
  const [savedNotice, setSavedNotice] = useState<string | null>(null);
  const [testNotice, setTestNotice] = useState<string | null>(null);
  const [testError, setTestError] = useState<string | null>(null);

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
        title="Outbound Email & Custom Providers"
        description="Configure sender identity, platform-managed delivery, or your own Resend or SMTP provider for quotes, invoices, and statements."
      >
        <div className="flex flex-wrap items-center justify-between gap-3">
          <p className="text-sm text-muted-foreground">
            Uses platform-managed email delivery by default, or connect your own Resend API key or SMTP server.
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
    loaded.has_resend_api_key,
    loaded.smtp_host,
    loaded.smtp_port,
    loaded.smtp_username,
    loaded.smtp_encryption,
    loaded.has_smtp_password,
    loaded.platform_from_email,
    loaded.platform_configured,
    loaded.provider_configured,
    loaded.provider_verified,
    loaded.config_version,
    loaded.last_test_sent_at,
    loaded.last_test_error,
    loaded.purpose_senders,
  ]);

  return (
    <EmailSettingsForm
      key={resetKey}
      initial={loaded}
      loadError={settingsQuery.isError ? safeMessage(settingsQuery.error) : null}
      savedNotice={savedNotice}
      setSavedNotice={setSavedNotice}
      testNotice={testNotice}
      setTestNotice={setTestNotice}
      testError={testError}
      setTestError={setTestError}
    />
  );
}

function EmailSettingsForm({
  initial,
  loadError,
  savedNotice,
  setSavedNotice,
  testNotice,
  setTestNotice,
  testError,
  setTestError,
}: {
  initial: EmailSettings;
  loadError?: string | null;
  savedNotice: string | null;
  setSavedNotice: (v: string | null) => void;
  testNotice: string | null;
  setTestNotice: (v: string | null) => void;
  testError: string | null;
  setTestError: (v: string | null) => void;
}) {
  const { store, session } = useAuth();
  const { context } = useWorkspace();
  const queryClient = useQueryClient();

  const [mode, setMode] = useState<EmailProviderMode>(initial.mode);
  const [fromName, setFromName] = useState(initial.from_name);
  const [fromEmail, setFromEmail] = useState(initial.from_email);
  const [replyTo, setReplyTo] = useState(initial.reply_to);
  const [purposeSenders, setPurposeSenders] = useState<Record<
    string,
    { from_email?: string; reply_to?: string }
  >>(
    initial.purpose_senders ?? {},
  );

  const [resendApiKey, setResendApiKey] = useState("");
  const [clearResendKey, setClearResendKey] = useState(false);

  const [smtpHost, setSmtpHost] = useState(initial.smtp_host);
  const [smtpPort, setSmtpPort] = useState(String(initial.smtp_port || 587));
  const [smtpUser, setSmtpUser] = useState(initial.smtp_username);
  const [smtpPassword, setSmtpPassword] = useState("");
  const [clearSmtpPassword, setClearSmtpPassword] = useState(false);
  const [smtpEncryption, setSmtpEncryption] = useState<SmtpEncryption>(
    initial.smtp_encryption || (initial.smtp_use_tls ? "starttls" : "none"),
  );

  const [testRecipient, setTestRecipient] = useState(session.user?.email ?? "");
  const [testing, setTesting] = useState(false);

  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const refreshSettings = async () => {
    await queryClient.invalidateQueries({
      queryKey: queryKey(context, "email-settings"),
    });
  };

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    setSavedNotice(null);
    try {
      await communicationsApi.saveEmailSettings(store.api, context, {
        mode,
        from_name: fromName.trim(),
        from_email: mode === "platform" ? "" : fromEmail.trim(),
        reply_to: replyTo.trim(),
        ...(mode === "resend" && resendApiKey.trim()
          ? { resend_api_key: resendApiKey.trim() }
          : {}),
        ...(clearResendKey ? { clear_resend_api_key: true } : {}),
        smtp_host: smtpHost.trim(),
        smtp_port: Number(smtpPort) || 587,
        smtp_username: smtpUser.trim(),
        ...(mode === "smtp" && smtpPassword.trim()
          ? { smtp_password: smtpPassword }
          : {}),
        ...(clearSmtpPassword ? { clear_smtp_password: true } : {}),
        smtp_use_tls: smtpEncryption !== "none",
        smtp_encryption: smtpEncryption,
        purpose_senders: purposeSenders,
      });
      setResendApiKey("");
      setClearResendKey(false);
      setSmtpPassword("");
      setClearSmtpPassword(false);
      setPurposeSenders({});
      setSavedNotice("Email delivery settings saved.");
      await refreshSettings();
    } catch (err) {
      setError(safeMessage(err));
    } finally {
      setBusy(false);
    }
  }

  async function onResetToPlatform() {
    setBusy(true);
    setError(null);
    setSavedNotice(null);
    try {
      await communicationsApi.saveEmailSettings(store.api, context, {
        mode: "platform",
        from_name: fromName.trim(),
        from_email: "",
        reply_to: replyTo.trim(),
        smtp_host: "",
        smtp_port: 587,
        smtp_username: "",
        smtp_use_tls: true,
        reset_to_platform: true,
      });
      setResendApiKey("");
      setClearResendKey(false);
      setSmtpPassword("");
      setClearSmtpPassword(false);
      setSavedNotice("Reset to platform-managed email delivery.");
      await refreshSettings();
    } catch (err) {
      setError(safeMessage(err));
    } finally {
      setBusy(false);
    }
  }

  async function onSendTestEmail() {
    const recipient = testRecipient.trim();
    if (!recipient) {
      setTestError("Enter a recipient email address to send a test email.");
      return;
    }
    setTesting(true);
    setTestError(null);
    setTestNotice(null);
    try {
      const result = await communicationsApi.testEmailSettings(
        store.api,
        context,
        recipient,
      );
      setTestNotice(
        `Test email sent via ${result.provider} from ${result.from_email}.`,
      );
      await refreshSettings();
    } catch (err) {
      setTestError(safeMessage(err));
      await refreshSettings();
    } finally {
      setTesting(false);
    }
  }

  const effectiveResendStored = initial.has_resend_api_key && !clearResendKey;
  const effectiveSmtpStored = initial.has_smtp_password && !clearSmtpPassword;

  return (
    <SettingsCard
      settingId="email-settings"
      title="Outbound Email & Custom Providers"
      description="Configure sender identity, platform-managed delivery, or your own Resend or SMTP provider for quotes, invoices, and statements."
    >
      <form className="space-y-4" onSubmit={(e) => void onSubmit(e)}>
        {loadError && <InlineAlert tone="error">{loadError}</InlineAlert>}
        {error && <InlineAlert tone="error">{error}</InlineAlert>}
        {savedNotice && <InlineAlert tone="success">{savedNotice}</InlineAlert>}

        <div className="flex flex-wrap items-center justify-between gap-2 border border-border px-3 py-2 text-xs">
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-medium text-foreground">
              Active mode: {modeLabel(initial.mode)}
            </span>
            <Badge tone={initial.provider_configured ? "success" : "warning"}>
              {initial.provider_configured
                ? "Provider configured"
                : "Provider needs configuration"}
            </Badge>
            {initial.provider_configured && (
              <Badge tone={initial.provider_verified ? "success" : "neutral"}>
                {initial.provider_verified
                  ? "Test email accepted"
                  : "Provider not tested"}
              </Badge>
            )}
          </div>
          <div className="text-muted-foreground">
            {initial.last_test_sent_at ? (
              <>
                Last test accepted:{" "}
                <DateText value={initial.last_test_sent_at} kind="timestamp" />
              </>
            ) : (
              "No test email sent yet"
            )}
          </div>
        </div>

        {initial.last_test_error && (
          <InlineAlert tone="warning">
            Last test delivery error: {initial.last_test_error}
          </InlineAlert>
        )}

        <div className="settings-field-grid">
          <FormField label="Email provider">
            <Select
              value={mode}
              onChange={(e) => setMode(e.target.value as EmailProviderMode)}
              disabled={busy || testing}
            >
              <option value="platform">Platform-managed email</option>
              <option value="resend">Custom Resend</option>
              <option value="smtp">Custom SMTP</option>
            </Select>
          </FormField>

          <FormField label="Sender display name">
            <Input
              value={fromName}
              onChange={(e) => setFromName(e.target.value)}
              placeholder="Acme Billing"
              disabled={busy || testing}
            />
          </FormField>

          {mode === "platform" ? (
            <FormField
              label="From email address"
              hint="Platform-managed sender address (read-only)."
            >
              <Input
                type="email"
                value={initial.platform_from_email || "Not configured on platform"}
                readOnly
                disabled
              />
            </FormField>
          ) : (
            <FormField label="From email address" required>
              <Input
                type="email"
                value={fromEmail}
                onChange={(e) => setFromEmail(e.target.value)}
                placeholder="billing@company.ae"
                disabled={busy || testing}
              />
            </FormField>
          )}

          <FormField label="Reply-to address">
            <Input
              type="email"
              value={replyTo}
              onChange={(e) => setReplyTo(e.target.value)}
              placeholder="accounts@company.ae"
              disabled={busy || testing}
            />
          </FormField>
          {mode === "platform" && (
            <div className="md:col-span-2 space-y-4 border-t pt-4">
              <div>
                <p className="text-sm font-medium">Purpose-specific sender identities</p>
                <p className="text-xs text-muted-foreground">
                  Optional verified platform addresses. Leave blank to use EMAIL_FROM_ADDRESS.
                </p>
              </div>
              {(
                [
                  ["quotation", "Quotations"],
                  ["billing", "Billing"],
                  ["account_security", "Account security"],
                  ["payroll", "Payroll"],
                  ["general", "General communication"],
                ] as const
              ).map(([purpose, label]) => (
                <div key={purpose} className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  <FormField label={`${label} from address`}>
                    <Input
                      type="email"
                      value={purposeSenders[purpose]?.from_email ?? ""}
                      onChange={(event) =>
                        setPurposeSenders((current) => ({
                          ...current,
                          [purpose]: {
                            ...current[purpose],
                            from_email: event.target.value,
                          },
                        }))
                      }
                      placeholder="verified-address@configured-domain"
                      disabled={busy || testing}
                    />
                  </FormField>
                  <FormField label={`${label} Reply-To`}>
                    <Input
                      type="email"
                      value={purposeSenders[purpose]?.reply_to ?? ""}
                      onChange={(event) =>
                        setPurposeSenders((current) => ({
                          ...current,
                          [purpose]: {
                            ...current[purpose],
                            reply_to: event.target.value,
                          },
                        }))
                      }
                      placeholder="support@configured-domain"
                      disabled={busy || testing}
                    />
                  </FormField>
                </div>
              ))}
            </div>
          )}
        </div>

        {mode === "platform" && !initial.platform_configured && (
          <InlineAlert tone="warning">
            Platform-managed email is not configured on this server. Select Custom Resend or Custom SMTP to send outbound emails from your organization.
          </InlineAlert>
        )}

        {mode === "resend" && (
          <div className="space-y-4 pt-3 border-t border-border">
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
              <div className="flex items-center gap-2">
                <Mail className="h-4 w-4" aria-hidden="true" />
                <span>Resend API keys are encrypted at rest and never returned after saving.</span>
              </div>
              <div className="flex items-center gap-2">
                {effectiveResendStored && (
                  <>
                    <Badge tone="success">API key stored</Badge>
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      onClick={() => {
                        setClearResendKey(true);
                        setResendApiKey("");
                      }}
                      disabled={busy || testing}
                    >
                      <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                      Remove key
                    </Button>
                  </>
                )}
                {clearResendKey && (
                  <Badge tone="warning">Stored key will be removed on save</Badge>
                )}
              </div>
            </div>

            <div className="settings-field-grid">
              <FormField
                label={
                  effectiveResendStored
                    ? "New Resend API key (leave blank to keep)"
                    : "Resend API key"
                }
                required={!effectiveResendStored}
              >
                <Input
                  type="password"
                  value={resendApiKey}
                  onChange={(e) => {
                    setResendApiKey(e.target.value);
                    if (e.target.value) setClearResendKey(false);
                  }}
                  placeholder="re_..."
                  disabled={busy || testing}
                />
              </FormField>
            </div>
          </div>
        )}

        {mode === "smtp" && (
          <div className="space-y-4 pt-3 border-t border-border">
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
              <div className="flex items-center gap-2">
                <Mail className="h-4 w-4" aria-hidden="true" />
                <span>SMTP credentials are encrypted at rest before storage.</span>
              </div>
              <div className="flex items-center gap-2">
                {effectiveSmtpStored && (
                  <>
                    <Badge tone="success">Password stored</Badge>
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      onClick={() => {
                        setClearSmtpPassword(true);
                        setSmtpPassword("");
                      }}
                      disabled={busy || testing}
                    >
                      <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                      Remove password
                    </Button>
                  </>
                )}
                {clearSmtpPassword && (
                  <Badge tone="warning">Stored password will be removed on save</Badge>
                )}
              </div>
            </div>
            <div className="settings-field-grid">
              <FormField label="SMTP host" required>
                <Input
                  value={smtpHost}
                  onChange={(e) => setSmtpHost(e.target.value)}
                  placeholder="smtp.office365.com"
                  disabled={busy || testing}
                />
              </FormField>
              <FormField label="SMTP port">
                <Input
                  inputMode="numeric"
                  value={smtpPort}
                  onChange={(e) => setSmtpPort(e.target.value)}
                  placeholder="587"
                  disabled={busy || testing}
                />
              </FormField>
              <FormField label="Encryption mode">
                <Select
                  value={smtpEncryption}
                  onChange={(e) => setSmtpEncryption(e.target.value as SmtpEncryption)}
                  disabled={busy || testing}
                >
                  <option value="starttls">STARTTLS (recommended)</option>
                  <option value="smtps">SMTPS (implicit TLS)</option>
                  <option value="none">None (unencrypted)</option>
                </Select>
              </FormField>
              <FormField label="SMTP username">
                <Input
                  value={smtpUser}
                  onChange={(e) => setSmtpUser(e.target.value)}
                  disabled={busy || testing}
                />
              </FormField>
              <FormField
                label={
                  effectiveSmtpStored
                    ? "New SMTP password (leave blank to keep)"
                    : "SMTP password"
                }
              >
                <Input
                  type="password"
                  value={smtpPassword}
                  onChange={(e) => {
                    setSmtpPassword(e.target.value);
                    if (e.target.value) setClearSmtpPassword(false);
                  }}
                  disabled={busy || testing}
                />
              </FormField>
            </div>
          </div>
        )}

        <div className="space-y-3 pt-3 border-t border-border">
          <div className="text-xs font-medium text-foreground">Send test email</div>
          {testError && <InlineAlert tone="error">{testError}</InlineAlert>}
          {testNotice && <InlineAlert tone="success">{testNotice}</InlineAlert>}
          <div className="flex flex-wrap items-end gap-2">
            <div className="flex-1 min-w-60">
              <FormField label="Test recipient email">
                <Input
                  type="email"
                  value={testRecipient}
                  onChange={(e) => setTestRecipient(e.target.value)}
                  placeholder="owner@company.ae"
                  disabled={busy || testing}
                />
              </FormField>
            </div>
            <Button
              type="button"
              variant="secondary"
              pending={testing}
              disabled={busy}
              onClick={() => void onSendTestEmail()}
            >
              <Send aria-hidden="true" />
              Send test email
            </Button>
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            {initial.mode !== "platform" && (
              <Button
                type="button"
                variant="ghost"
                disabled={busy || testing}
                onClick={() => void onResetToPlatform()}
              >
                <RotateCcw aria-hidden="true" />
                Reset to platform-managed email
              </Button>
            )}
          </div>
          <Button type="submit" pending={busy} disabled={testing}>
            <Check aria-hidden="true" />
            Save email settings
          </Button>
        </div>
      </form>
    </SettingsCard>
  );
}
