import { useState } from "react";
import { CreditCard, Banknote, QrCode, Building, Wallet, Check } from "lucide-react";
import {
  Button,
  InlineAlert,
  Select,
  Input,
  cn,
} from "../../design-system";
import { SettingsSection, SettingsFormActions } from "../../layouts";
import { useAuth } from "../../auth/provider";
import { useWorkspace } from "../../app/workspace-context";
import { useResourceAction } from "../../api/resource-hooks";
import { settingsApi } from "../../api/settings";
import { organizationPayload, orgTaxJurisdiction } from "./schemas";
import { canManage } from "../../auth/permissions";
import {
  parsePaymentConfig,
  writePaymentConfig,
  type PaymentModeConfig,
  type PaymentModeId,
} from "../../domain/payment-modes";

export function PaymentModesSection() {
  const { store } = useAuth();
  const { context, organization, role } = useWorkspace();
  const action = useResourceAction();
  const manage = canManage(role);
  const jurisdiction = orgTaxJurisdiction(organization);
  const isUae = jurisdiction === "uae";
  const isIndia = jurisdiction === "india";

  const initial = parsePaymentConfig(organization.meta_json);
  const [config, setConfig] = useState<PaymentModeConfig>(initial);
  const [dirty, setDirty] = useState(false);

  function updateField<K extends keyof PaymentModeConfig>(
    key: K,
    val: PaymentModeConfig[K],
  ) {
    setConfig((prev) => {
      const next = { ...prev, [key]: val };
      return next;
    });
    setDirty(true);
  }

  async function handleSave(e: React.FormEvent) {
    e.preventDefault();
    if (!manage) return;
    const nextMeta = writePaymentConfig(organization.meta_json, config);
    const ok = await action.run(
      () =>
        settingsApi.saveOrganization(
          store.api,
          context,
          organizationPayload(organization, { meta_json: nextMeta }),
        ),
      ["organization"],
      "Payment modes saved.",
    );
    if (ok) setDirty(false);
  }

  return (
    <form noValidate aria-label="Counter Payment Modes" onSubmit={handleSave}>
      <SettingsSection
        settingId="payment-modes"
        title="Counter Payment Modes"
        description="Configure which payment channels your billing counters and salespersons can accept, and customize default behavior."
      >
        {!manage && (
          <InlineAlert tone="info">
            Only organization owners and administrators can modify payment methods.
          </InlineAlert>
        )}
        {action.error && <InlineAlert tone="error">{action.error}</InlineAlert>}

        <fieldset
          className="settings-section-stack"
          disabled={!manage || action.pending}
        >
          <legend className="sr-only">Accepted Payment Methods</legend>

          <div className="settings-field-group">
            <h3 className="settings-group-title">Accepted Payment Channels</h3>

            <div className="settings-module-list">
              <Button
                type="button"
                variant="ghost"
                role="switch"
                aria-checked={config.cash}
                aria-label="Cash payment"
                disabled={!manage}
                onClick={() => updateField("cash", !config.cash)}
                className={cn("settings-module-row", config.cash && "is-enabled")}
              >
                <span className="settings-module-main">
                  <span className="settings-module-icon">
                    <Banknote className="h-4 w-4 text-brand" aria-hidden="true" />
                  </span>
                  <span className="settings-module-text">
                    <span className="settings-module-name">Cash</span>
                    <span className="settings-module-description">
                      Accept cash bills at the counter. Enabled by default.
                    </span>
                  </span>
                </span>
                <span className="settings-module-state">
                  <span aria-hidden="true" className="settings-switch">
                    <span className="settings-switch-thumb" />
                  </span>
                </span>
              </Button>

              {(isIndia ||
                (!isUae &&
                  (organization.currency === "INR" ||
                    organization.currency === "₹"))) && (
                <>
                  <Button
                    type="button"
                    variant="ghost"
                    role="switch"
                    aria-checked={config.upi}
                    aria-label="UPI QR Code payment"
                    disabled={!manage}
                    onClick={() => updateField("upi", !config.upi)}
                    className={cn("settings-module-row", config.upi && "is-enabled")}
                  >
                    <span className="settings-module-main">
                      <span className="settings-module-icon">
                        <QrCode className="h-4 w-4 text-brand" aria-hidden="true" />
                      </span>
                      <span className="settings-module-text">
                        <span className="settings-module-name">
                          UPI / QR Code (PhonePe, Google Pay, Paytm, BHIM)
                        </span>
                        <span className="settings-module-description">
                          Instant scan-and-pay via customer UPI applications.
                        </span>
                      </span>
                    </span>
                    <span className="settings-module-state">
                      <span aria-hidden="true" className="settings-switch">
                        <span className="settings-switch-thumb" />
                      </span>
                    </span>
                  </Button>

                  {config.upi && (
                    <div className="p-3 bg-surface-muted/40 flex flex-col gap-1.5 ml-6">
                      <label htmlFor="pm-upi-id" className="text-sm font-medium">
                        Store UPI ID / VPA (Optional)
                      </label>
                      <Input
                        id="pm-upi-id"
                        placeholder="e.g. store@okhdfcbank or business@upi"
                        value={config.upi_id}
                        onChange={(e) => updateField("upi_id", e.target.value)}
                      />
                      <span className="text-xs text-muted">
                        When entered, prints your UPI VPA on sales receipts for customer scanning.
                      </span>
                    </div>
                  )}
                </>
              )}

              <Button
                type="button"
                variant="ghost"
                role="switch"
                aria-checked={config.card}
                aria-label="Card payment"
                disabled={!manage}
                onClick={() => updateField("card", !config.card)}
                className={cn("settings-module-row", config.card && "is-enabled")}
              >
                <span className="settings-module-main">
                  <span className="settings-module-icon">
                    <CreditCard className="h-4 w-4 text-brand" aria-hidden="true" />
                  </span>
                  <span className="settings-module-text">
                    <span className="settings-module-name">Card & POS Machine</span>
                    <span className="settings-module-description">
                      Debit and credit card payments swiped on your store terminal.
                    </span>
                  </span>
                </span>
                <span className="settings-module-state">
                  <span aria-hidden="true" className="settings-switch">
                    <span className="settings-switch-thumb" />
                  </span>
                </span>
              </Button>

              <Button
                type="button"
                variant="ghost"
                role="switch"
                aria-checked={config.bank}
                aria-label="Bank transfer payment"
                disabled={!manage}
                onClick={() => updateField("bank", !config.bank)}
                className={cn("settings-module-row", config.bank && "is-enabled")}
              >
                <span className="settings-module-main">
                  <span className="settings-module-icon">
                    <Building className="h-4 w-4 text-brand" aria-hidden="true" />
                  </span>
                  <span className="settings-module-text">
                    <span className="settings-module-name">
                      {isUae
                        ? "Bank Transfer (IBAN / SWIFT)"
                        : "Bank Transfer (NEFT / RTGS / IMPS)"}
                    </span>
                    <span className="settings-module-description">
                      Direct wire transfer to your business bank account.
                    </span>
                  </span>
                </span>
                <span className="settings-module-state">
                  <span aria-hidden="true" className="settings-switch">
                    <span className="settings-switch-thumb" />
                  </span>
                </span>
              </Button>

              <Button
                type="button"
                variant="ghost"
                role="switch"
                aria-checked={config.credit}
                aria-label="Customer credit payment"
                disabled={!manage}
                onClick={() => updateField("credit", !config.credit)}
                className={cn("settings-module-row", config.credit && "is-enabled")}
              >
                <span className="settings-module-main">
                  <span className="settings-module-icon">
                    <Wallet className="h-4 w-4 text-brand" aria-hidden="true" />
                  </span>
                  <span className="settings-module-text">
                    <span className="settings-module-name">
                      {isUae
                        ? "Customer Credit (On-Account)"
                        : "Customer Credit / Khata (On-Account)"}
                    </span>
                    <span className="settings-module-description">
                      Record sale balance against customer credit account to settle later.
                    </span>
                  </span>
                </span>
                <span className="settings-module-state">
                  <span aria-hidden="true" className="settings-switch">
                    <span className="settings-switch-thumb" />
                  </span>
                </span>
              </Button>
            </div>
          </div>

          <div className="settings-field-group">
            <h3 className="settings-group-title">Counter Defaulting</h3>
            <div className="flex flex-col gap-1 w-full">
              <label htmlFor="pm-default" className="text-sm font-medium">
                Default Payment Channel at Sale
              </label>
              <Select
                id="pm-default"
                value={
                  isUae && config.default_method === "upi"
                    ? "cash"
                    : config.default_method
                }
                onChange={(e) =>
                  updateField("default_method", e.target.value as PaymentModeId)
                }
              >
                {config.cash && <option value="cash">Cash</option>}
                {!isUae && config.upi && <option value="upi">UPI / QR</option>}
                {config.card && <option value="card">Card / POS</option>}
                {config.bank && (
                  <option value="bank">
                    {isUae ? "Bank transfer (IBAN)" : "Bank transfer"}
                  </option>
                )}
                {config.credit && <option value="credit">Customer Credit (Unpaid)</option>}
              </Select>
              <span className="text-xs text-muted">
                Pre-selected in the sale dialog to speed up transactions.
              </span>
            </div>
          </div>
        </fieldset>

        {manage && (
          <SettingsFormActions>
            <Button
              type="submit"
              pending={action.pending}
              disabled={!dirty || action.pending}
            >
              <Check aria-hidden="true" />
              Save payment modes
            </Button>
          </SettingsFormActions>
        )}
      </SettingsSection>
    </form>
  );
}
