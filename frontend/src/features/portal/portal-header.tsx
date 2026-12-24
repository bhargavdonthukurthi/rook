import { useEffect, useRef, useState } from "react";
import { Building2, Globe, Mail, MoreHorizontal, Phone, Printer } from "lucide-react";
import { Badge, Button } from "../../design-system";
import { safeBrandColor, strVal } from "./portal-helpers";

export function PortalHeader({
  organization,
  logoSrc,
  variant = "default",
}: {
  organization: Record<string, unknown>;
  logoSrc: string | null;
  variant?: "default" | "quote";
}) {
  const [logoFailed, setLogoFailed] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!menuOpen) return;
    const onPointerDown = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        setMenuOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setMenuOpen(false);
    };
    document.addEventListener("mousedown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("mousedown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [menuOpen]);

  const orgName = strVal(organization, "name", "Organization");
  const orgArabic = strVal(organization, "name_arabic");
  const orgTaxId = strVal(organization, "tax_id");
  const orgRegNo = strVal(organization, "registration_number");
  const orgAddress = strVal(organization, "address");
  const orgEmail = strVal(organization, "email");
  const orgPhone = strVal(organization, "phone");
  const orgWebsite = strVal(organization, "website");
  const accentColor = safeBrandColor(strVal(organization, "brand_color"));

  if (variant === "quote") {
    return (
      <header className="portal-fintech-card p-4 sm:p-5 flex items-center justify-between gap-3">
        <div className="flex items-center gap-3 min-w-0">
          <div className="portal-logo-box" aria-hidden="true">
            {logoSrc && !logoFailed ? (
              <img
                src={logoSrc}
                alt={`${orgName} logo`}
                className="h-full w-full object-contain"
                onError={() => setLogoFailed(true)}
              />
            ) : (
              <Building2 className="h-5 w-5 text-muted-foreground" />
            )}
          </div>
          <div className="min-w-0">
            <h1 className="text-base font-semibold text-foreground leading-snug truncate">
              {orgName}
            </h1>
            {orgTaxId && (
              <p className="text-xs text-muted-foreground portal-tabular truncate">
                Tax ID / TRN: {orgTaxId}
              </p>
            )}
          </div>
        </div>

        <div className="portal-no-print flex items-center gap-1.5 shrink-0">
          {orgEmail && (
            <Button
              type="button"
              variant="secondary"
              size="sm"
              onClick={() => {
                window.location.href = `mailto:${orgEmail}`;
              }}
            >
              <Mail className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Contact</span>
            </Button>
          )}
          <div className="relative" ref={menuRef}>
            <Button
              type="button"
              variant="secondary"
              size="sm"
              aria-label="More options"
              aria-expanded={menuOpen}
              aria-haspopup="menu"
              onClick={() => setMenuOpen((prev) => !prev)}
            >
              <MoreHorizontal className="h-4 w-4" aria-hidden="true" />
            </Button>
            {menuOpen && (
              <div role="menu" className="portal-menu-popover">
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  role="menuitem"
                  className="w-full justify-start"
                  onClick={() => {
                    setMenuOpen(false);
                    window.print();
                  }}
                >
                  <Printer className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Print</span>
                </Button>
              </div>
            )}
          </div>
        </div>
      </header>
    );
  }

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
