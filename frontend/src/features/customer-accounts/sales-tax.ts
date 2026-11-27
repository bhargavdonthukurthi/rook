import { useMemo } from "react";
import type { Organization } from "../../api/contracts";
import { useWorkspace } from "../../app/workspace-context";
import {
  orgTaxJurisdiction,
  rateMilliOf,
  salesTaxSettings,
} from "../../domain/sales-tax";
import type { TaxContext } from "./model";
import type { PdfTax } from "./statement-pdf";

function effectiveTaxLabel(organization: Organization, rawLabel: string): string {
  const isUae = orgTaxJurisdiction(organization) === "uae";
  const trimmed = rawLabel.trim();
  if (isUae && trimmed.toUpperCase() === "GST") return "VAT";
  return trimmed;
}

/** The tax context of an organization record: null while it does not charge sales tax (every screen then stays as it was). */
export function taxContextOf(organization: Organization): TaxContext | null {
  const settings = salesTaxSettings(organization);
  if (!settings.enabled) return null;
  return {
    label: effectiveTaxLabel(organization, settings.label),
    inclusive: settings.inclusive,
    defaultRateMilli: rateMilliOf(settings.defaultRate),
  };
}

/** Sales tax of the active organization, or null while it does not charge it. Stable between renders. */
export function useSalesTax(): TaxContext | null {
  const { organization } = useWorkspace();
  return useMemo(() => taxContextOf(organization), [organization]);
}

/** The name of the tax and the shop's registration number (the organization profile's tax ID) for a PDF header. */
export function pdfTaxOf(organization: Organization): PdfTax {
  return {
    label: effectiveTaxLabel(organization, salesTaxSettings(organization).label),
    registrationNumber:
      typeof organization.tax_id === "string" ? organization.tax_id.trim() : "",
  };
}
