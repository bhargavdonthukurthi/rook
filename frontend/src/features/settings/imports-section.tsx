import { lazy, Suspense, useState } from "react";
import { Upload } from "lucide-react";
import { SettingsSection } from "../../layouts";
import {
  Button,
  EmptyState,
  FormField,
  LoadingState,
  Select,
} from "../../design-system";
import { useWorkspace } from "../../app/workspace-context";
import { canEditRecords } from "../../auth/permissions";
import { usePriceLists } from "../../api/price-lists";
import { normalizeCurrency } from "../../domain/money";
import {
  CLIENTS_IMPORT_CONFIG,
  EMPLOYEES_IMPORT_CONFIG,
  SUPPLIERS_IMPORT_CONFIG,
  TIMESHEETS_IMPORT_CONFIG,
  type SpreadsheetImportConfig,
} from "../imports/public";

const SpreadsheetImportDialog = lazy(() =>
  import("../imports/spreadsheet-import-dialog").then((m) => ({
    default: m.SpreadsheetImportDialog,
  })),
);
const CustomerImportDialog = lazy(() =>
  import("../customer-accounts/customer-import-dialog").then((m) => ({
    default: m.CustomerImportDialog,
  })),
);
const ItemImportDialog = lazy(() =>
  import("../price-book/item-import-dialog").then((m) => ({
    default: m.ItemImportDialog,
  })),
);
const PriceImportDialog = lazy(() =>
  import("../price-book/price-import-dialog").then((m) => ({
    default: m.PriceImportDialog,
  })),
);
const DraftImportDialog = lazy(() =>
  import("../documents/draft-import-dialog").then((m) => ({
    default: m.DraftImportDialog,
  })),
);

type ActiveImport =
  | { kind: "spreadsheet"; config: SpreadsheetImportConfig }
  | { kind: "customers" }
  | { kind: "items" }
  | { kind: "prices"; priceListId: number; priceListName: string }
  | { kind: "draft"; docKind: "quote" | "invoice" }
  | null;

export function ImportsSection() {
  const { organization, role, modules } = useWorkspace();
  const [active, setActive] = useState<ActiveImport>(null);
  const [priceListPickerOpen, setPriceListPickerOpen] = useState(false);
  const [selectedListId, setSelectedListId] = useState("");

  const canImport = canEditRecords(role);
  const hasPriceLists = canImport && modules.includes("price_book");
  const priceLists = usePriceLists({}, hasPriceLists && priceListPickerOpen);
  const currency = normalizeCurrency(organization.currency) ?? "";

  const spreadsheetOptions: {
    id: string;
    label: string;
    description: string;
    moduleId: string;
    config: SpreadsheetImportConfig;
  }[] = [
    {
      id: "clients",
      label: "Import Clients",
      description: "Bulk create or update customer profiles from CSV or Excel.",
      moduleId: "clients",
      config: CLIENTS_IMPORT_CONFIG,
    },
    {
      id: "suppliers",
      label: "Import Suppliers",
      description: "Bulk create or update supplier records from CSV or Excel.",
      moduleId: "suppliers",
      config: SUPPLIERS_IMPORT_CONFIG,
    },
    {
      id: "employees",
      label: "Import Employees",
      description: "Bulk create or update worker records from CSV or Excel.",
      moduleId: "employees",
      config: EMPLOYEES_IMPORT_CONFIG,
    },
    {
      id: "timesheets",
      label: "Import Timesheets",
      description: "Bulk import worker hours and dates from CSV or Excel.",
      moduleId: "timesheets",
      config: TIMESHEETS_IMPORT_CONFIG,
    },
  ].filter((item) => canImport && modules.includes(item.moduleId));

  const retailOptions = [
    ...(canImport && modules.includes("customer_accounts")
      ? [
          {
            id: "customers",
            label: "Import Customer Accounts",
            description: "Bulk import customer account profiles and opening balances.",
            onOpen: () => setActive({ kind: "customers" }),
          },
        ]
      : []),
    ...(canImport && modules.includes("price_book")
      ? [
          {
            id: "items",
            label: "Import Price Book Items",
            description: "Bulk create or update catalog items, SKUs, and prices.",
            onOpen: () => setActive({ kind: "items" }),
          },
          {
            id: "prices",
            label: "Import Price List Overrides",
            description: "Upload custom prices for a selected price list.",
            onOpen: () => setPriceListPickerOpen((prev) => !prev),
          },
        ]
      : []),
  ];

  const documentOptions: {
    id: string;
    label: string;
    description: string;
    docKind: "quote" | "invoice";
  }[] = [
    ...(canImport && modules.includes("quotes")
      ? [
          {
            id: "quote-draft",
            label: "Import Quote Draft",
            description: "Extract a draft quotation from an uploaded PDF or file.",
            docKind: "quote" as const,
          },
        ]
      : []),
    ...(canImport && modules.includes("invoices")
      ? [
          {
            id: "invoice-draft",
            label: "Import Invoice Draft",
            description: "Extract a draft invoice from an uploaded PDF or file.",
            docKind: "invoice" as const,
          },
        ]
      : []),
  ];

  const hasAny =
    spreadsheetOptions.length > 0 ||
    retailOptions.length > 0 ||
    documentOptions.length > 0;

  if (!hasAny) {
    return (
      <EmptyState
        title="No imports available"
        description="You do not have permission or enabled modules for bulk data imports."
      />
    );
  }

  const chosenList = (priceLists.data?.data ?? []).find(
    (list) => String(list.id) === selectedListId,
  );

  return (
    <div className="settings-section-stack">
      {spreadsheetOptions.length > 0 && (
        <SettingsSection
          title="Spreadsheet imports"
          description="Upload CSV or Excel files with dry-run validation before saving changes."
        >
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {spreadsheetOptions.map((item) => (
              <div
                key={item.id}
                className="border border-border p-4 flex flex-col justify-between gap-3"
              >
                <div className="space-y-1">
                  <p className="text-sm font-medium text-foreground">{item.label}</p>
                  <p className="text-xs text-muted-foreground">{item.description}</p>
                </div>
                <div>
                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    onClick={() =>
                      setActive({ kind: "spreadsheet", config: item.config })
                    }
                  >
                    <Upload aria-hidden="true" />
                    {item.label}
                  </Button>
                </div>
              </div>
            ))}
          </div>
        </SettingsSection>
      )}

      {retailOptions.length > 0 && (
        <SettingsSection
          title="Retail & catalog imports"
          description="Import customer accounts, catalog items, and price-list overrides."
        >
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {retailOptions.map((item) => (
              <div
                key={item.id}
                className="border border-border p-4 flex flex-col justify-between gap-3"
              >
                <div className="space-y-1">
                  <p className="text-sm font-medium text-foreground">{item.label}</p>
                  <p className="text-xs text-muted-foreground">{item.description}</p>
                </div>
                <div>
                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    onClick={item.onOpen}
                  >
                    <Upload aria-hidden="true" />
                    {item.label}
                  </Button>
                </div>
              </div>
            ))}
          </div>

          {priceListPickerOpen && (
            <div className="border-t border-border pt-4 flex flex-wrap items-end gap-3">
              <div className="min-w-60">
                <FormField label="Target price list">
                  <Select
                    value={selectedListId}
                    onChange={(e) => setSelectedListId(e.target.value)}
                    disabled={priceLists.isPending}
                  >
                    <option value="">
                      {priceLists.isPending
                        ? "Loading price lists..."
                        : "Select a price list"}
                    </option>
                    {(priceLists.data?.data ?? []).map((list) => (
                      <option key={list.id} value={String(list.id)}>
                        {list.name}
                      </option>
                    ))}
                  </Select>
                </FormField>
              </div>
              <Button
                type="button"
                size="sm"
                disabled={!chosenList}
                onClick={() => {
                  if (!chosenList) return;
                  setActive({
                    kind: "prices",
                    priceListId: chosenList.id,
                    priceListName: chosenList.name,
                  });
                }}
              >
                <Upload aria-hidden="true" />
                Open price import
              </Button>
            </div>
          )}
        </SettingsSection>
      )}

      {documentOptions.length > 0 && (
        <SettingsSection
          title="Document draft imports"
          description="Create draft quotes or invoices from uploaded source documents."
        >
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {documentOptions.map((item) => (
              <div
                key={item.id}
                className="border border-border p-4 flex flex-col justify-between gap-3"
              >
                <div className="space-y-1">
                  <p className="text-sm font-medium text-foreground">{item.label}</p>
                  <p className="text-xs text-muted-foreground">{item.description}</p>
                </div>
                <div>
                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    onClick={() =>
                      setActive({ kind: "draft", docKind: item.docKind })
                    }
                  >
                    <Upload aria-hidden="true" />
                    {item.label}
                  </Button>
                </div>
              </div>
            ))}
          </div>
        </SettingsSection>
      )}

      {active && (
        <Suspense fallback={<LoadingState label="Loading importer" />}>
          {active.kind === "spreadsheet" && (
            <SpreadsheetImportDialog
              config={active.config}
              open
              onOpenChange={(open) => {
                if (!open) setActive(null);
              }}
            />
          )}
          {active.kind === "customers" && (
            <CustomerImportDialog close={() => setActive(null)} />
          )}
          {active.kind === "items" && (
            <ItemImportDialog close={() => setActive(null)} />
          )}
          {active.kind === "prices" && (
            <PriceImportDialog
              listId={active.priceListId}
              listName={active.priceListName}
              currency={currency}
              close={() => setActive(null)}
            />
          )}
          {active.kind === "draft" && (
            <DraftImportDialog
              kind={active.docKind}
              onClose={() => setActive(null)}
            />
          )}
        </Suspense>
      )}
    </div>
  );
}
