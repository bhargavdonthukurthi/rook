import { useState } from "react";
import { Button, FormField, Input } from "./controls";

/** Optional copy fields shared by document and statement email forms. */
export function EmailCopyFields({
  to,
  onToChange,
  cc,
  bcc,
  onCcChange,
  onBccChange,
  compactRow = false,
  toError,
  ccError,
  bccError,
}: {
  to: string;
  onToChange: (value: string) => void;
  cc: string;
  bcc: string;
  onCcChange: (value: string) => void;
  onBccChange: (value: string) => void;
  /** Renders compact horizontal label/input rows inside the document composer surface. */
  compactRow?: boolean;
  toError?: string;
  ccError?: string;
  bccError?: string;
}) {
  const [showCc, setShowCc] = useState(false);
  const [showBcc, setShowBcc] = useState(false);
  const hasCc = Boolean(cc.trim());
  const hasBcc = Boolean(bcc.trim());
  // Populated copy fields always stay visible so every recipient remains reviewable.
  const ccVisible = showCc || hasCc;
  const bccVisible = showBcc || hasBcc;

  if (compactRow) {
    return (
      <div className="email-recipients-compact">
        <div className="email-compose-row">
          <label className="email-compose-label" htmlFor="email-to-input">
            To <span aria-hidden="true">*</span>
          </label>
          <div className="email-compose-control">
            <div className="email-compose-to-line">
              <Input
                id="email-to-input"
                type="email"
                autoComplete="email"
                placeholder="name@example.com"
                required
                aria-invalid={Boolean(toError)}
                value={to}
                onChange={(event) => onToChange(event.target.value)}
              />
              {(!ccVisible || !bccVisible) && (
                <div className="email-compose-copy-toggles" aria-label="Additional recipients">
                  {!ccVisible && (
                    <Button type="button" variant="ghost" size="sm" onClick={() => setShowCc(true)}>
                      Cc
                    </Button>
                  )}
                  {!bccVisible && (
                    <Button type="button" variant="ghost" size="sm" onClick={() => setShowBcc(true)}>
                      Bcc
                    </Button>
                  )}
                </div>
              )}
            </div>
            {toError && <p className="field-error" role="alert">{toError}</p>}
          </div>
        </div>
        {ccVisible && (
          <div className="email-compose-row">
            <label className="email-compose-label" htmlFor="email-cc-input">
              Cc
            </label>
            <div className="email-compose-control">
              <div className="email-compose-to-line">
                <Input
                  id="email-cc-input"
                  type="text"
                  inputMode="email"
                  autoComplete="off"
                  placeholder="name@example.com, …"
                  aria-invalid={Boolean(ccError)}
                  value={cc}
                  onChange={(event) => onCcChange(event.target.value)}
                />
                {!hasCc ? (
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    aria-label="Hide empty Cc field"
                    onClick={() => setShowCc(false)}
                  >
                    Hide
                  </Button>
                ) : (
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    aria-label="Clear Cc recipients"
                    onClick={() => {
                      onCcChange("");
                      setShowCc(false);
                    }}
                  >
                    Clear
                  </Button>
                )}
              </div>
              {ccError && <p className="field-error" role="alert">{ccError}</p>}
            </div>
          </div>
        )}
        {bccVisible && (
          <div className="email-compose-row">
            <label className="email-compose-label" htmlFor="email-bcc-input">
              Bcc
            </label>
            <div className="email-compose-control">
              <div className="email-compose-to-line">
                <Input
                  id="email-bcc-input"
                  type="text"
                  inputMode="email"
                  autoComplete="off"
                  placeholder="name@example.com, …"
                  aria-invalid={Boolean(bccError)}
                  value={bcc}
                  onChange={(event) => onBccChange(event.target.value)}
                />
                {!hasBcc ? (
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    aria-label="Hide empty Bcc field"
                    onClick={() => setShowBcc(false)}
                  >
                    Hide
                  </Button>
                ) : (
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    aria-label="Clear Bcc recipients"
                    onClick={() => {
                      onBccChange("");
                      setShowBcc(false);
                    }}
                  >
                    Clear
                  </Button>
                )}
              </div>
              {bccError && <p className="field-error" role="alert">{bccError}</p>}
              <p className="text-xs text-secondary">Bcc recipients are hidden from other recipients.</p>
            </div>
          </div>
        )}
      </div>
    );
  }

  return (
    <div className="email-recipients">
      <FormField
        label="To"
        required
        error={toError}
        labelAction={
          !ccVisible || !bccVisible ? (
            <div className="flex gap-2" aria-label="Additional recipients">
              {!ccVisible && (
                <Button type="button" variant="ghost" size="sm" onClick={() => setShowCc(true)}>
                  Cc
                </Button>
              )}
              {!bccVisible && (
                <Button type="button" variant="ghost" size="sm" onClick={() => setShowBcc(true)}>
                  Bcc
                </Button>
              )}
            </div>
          ) : undefined
        }
      >
        <Input
          type="email"
          autoComplete="email"
          value={to}
          onChange={(event) => onToChange(event.target.value)}
        />
      </FormField>
      {(ccVisible || bccVisible) && (
        <div
          className={
            ccVisible && bccVisible
              ? "grid grid-cols-1 md:grid-cols-2 gap-4"
              : "grid grid-cols-1 gap-4"
          }
        >
          {ccVisible && (
            <FormField
              label="Cc"
              error={ccError}
              labelAction={
                !hasCc ? (
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    aria-label="Hide empty Cc field"
                    onClick={() => setShowCc(false)}
                  >
                    Hide
                  </Button>
                ) : (
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    aria-label="Clear Cc recipients"
                    onClick={() => {
                      onCcChange("");
                      setShowCc(false);
                    }}
                  >
                    Clear
                  </Button>
                )
              }
            >
              <Input
                type="text"
                inputMode="email"
                autoComplete="off"
                placeholder="name@example.com, …"
                value={cc}
                onChange={(event) => onCcChange(event.target.value)}
              />
            </FormField>
          )}
          {bccVisible && (
            <FormField
              label="Bcc"
              error={bccError}
              labelAction={
                !hasBcc ? (
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    aria-label="Hide empty Bcc field"
                    onClick={() => setShowBcc(false)}
                  >
                    Hide
                  </Button>
                ) : (
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    aria-label="Clear Bcc recipients"
                    onClick={() => {
                      onBccChange("");
                      setShowBcc(false);
                    }}
                  >
                    Clear
                  </Button>
                )
              }
            >
              <Input
                type="text"
                inputMode="email"
                autoComplete="off"
                placeholder="name@example.com, …"
                value={bcc}
                onChange={(event) => onBccChange(event.target.value)}
              />
            </FormField>
          )}
        </div>
      )}
      {(ccVisible || bccVisible) && (
        <p className="text-xs text-secondary">
          Separate addresses with commas.{bccVisible ? " Bcc recipients are hidden." : ""}
        </p>
      )}
    </div>
  );
}
