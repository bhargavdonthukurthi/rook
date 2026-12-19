import { useState } from "react";
import { Building2, Globe, Mail, Phone, Printer } from "lucide-react";
import { Badge, Button } from "../../design-system";
import { safeBrandColor, strVal } from "./portal-helpers";

export function PortalHeader({
  organization,
  logoSrc,
}: {
  organization: Record<string, unknown>;
  logoSrc: string | null;
}) {
  const [logoFailed, setLogoFailed] = useState(false);

  const orgName = strVal(organization, "name", "Organization");
  const orgArabic = strVal(organization, "name_arabic");
  const orgTaxId = strVal(organization, "tax_id");
  const orgRegNo = strVal(organization, "registration_number");
  const orgAddress = strVal(organization, "address");
  const orgEmail = strVal(organization, "email");
  const orgPhone = strVal(organization, "phone");
  const orgWebsite = strVal(organization, "website");
  const accentColor = safeBrandColor(strVal(organization, "brand_color"));

  return (
    <header
      className="portal-header-card"
      style={accentColor ? { borderTopColor: accentColor } : undefined}
    >
      <div className="flex items-start gap-3 min-w-0">
        <div className="portal-logo-frame" aria-hidden="true">
          {logoSrc && !logoFailed ? (
            <img
              src={logoSrc}
              alt={`${orgName} logo`}
              onError={() => setLogoFailed(true)}
            />
          ) : (
            <Building2 className="h-5 w-5 text-brand" />
          )}
        </div>
        <div className="min-w-0 space-y-1 wrap-anywhere">
          <h1 className="text-xl font-semibold text-foreground leading-tight">
            {orgName}
          </h1>
          {orgArabic && (
            <p className="text-sm text-muted-foreground" dir="rtl" lang="ar">
              {orgArabic}
            </p>
          )}
          <div className="flex flex-wrap items-center gap-2 pt-0.5">
            {orgTaxId && (
              <Badge tone="neutral">Tax ID / TRN: {orgTaxId}</Badge>
            )}
            {orgRegNo && (
              <Badge tone="neutral">Reg No: {orgRegNo}</Badge>
            )}
          </div>
          {orgAddress && (
            <p className="text-xs text-muted-foreground pt-0.5 whitespace-pre-line">
              {orgAddress}
            </p>
          )}
        </div>
      </div>

      <div className="flex min-w-0 max-w-full flex-col md:items-end gap-2 wrap-anywhere">
        <div className="flex flex-wrap md:justify-end gap-3 text-xs text-muted-foreground">
          {orgEmail && (
            <a
              href={`mailto:${orgEmail}`}
              className="inline-flex max-w-full items-center gap-1 hover:text-foreground"
            >
              <Mail className="h-3.5 w-3.5" aria-hidden="true" />
              <span>{orgEmail}</span>
            </a>
          )}
          {orgPhone && (
            <span className="inline-flex items-center gap-1">
              <Phone className="h-3.5 w-3.5" aria-hidden="true" />
              <span>{orgPhone}</span>
            </span>
          )}
          {orgWebsite && (
            <span className="inline-flex items-center gap-1">
              <Globe className="h-3.5 w-3.5" aria-hidden="true" />
              <span>{orgWebsite}</span>
            </span>
          )}
        </div>
        <div className="portal-no-print flex flex-wrap items-center gap-2">
          {orgEmail && (
            <Button
              type="button"
              variant="secondary"
              size="sm"
              onClick={() => {
                window.location.href = `mailto:${orgEmail}`;
              }}
            >
              <Mail aria-hidden="true" />
              Contact
            </Button>
          )}
          <Button
            type="button"
            variant="secondary"
            size="sm"
            onClick={() => window.print()}
          >
            <Printer aria-hidden="true" />
            Print / Save PDF
          </Button>
        </div>
      </div>
    </header>
  );
}
