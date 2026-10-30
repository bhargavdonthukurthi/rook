import { useState, type CSSProperties, type DragEvent } from "react";
import type { UseFormReturn } from "react-hook-form";
import type { Organization } from "../../api/contracts";
import type { DocumentForm } from "./schemas";
import {
  type DocumentTemplateConfig,
  type TableHeaderStyle,
  type TableGridStyle,
  type TableDensity,
  type TotalsStyle,
  type HeaderLayout,
  type TemplateBlockId,
  ACCENT_SWATCHES,
  DEFAULT_TEMPLATE_CONFIG,
  DEFAULT_BLOCK_ORDER,
  TEMPLATE_BLOCKS,
  TEMPLATE_PRESETS,
  getTemplateConfig,
} from "./template-customization";
import {
  Button,
  FormField,
  IconButton,
  Input,
} from "../../design-system/controls";
import { Select } from "../../design-system/select";
import { Dialog, DialogClose } from "../../design-system/dialogs";
import {
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
} from "../../design-system/tabs";
import { Badge } from "../../design-system/badge";
import { ButtonGroup } from "../../design-system/button-group";
import {
  documentBrandColor,
  documentBrandStyle,
} from "../../design-system/document-brand-style";
import {
  Building2,
  HardHat,
  Palette,
  FileCheck,
  FileText,
  Check,
  RotateCcw,
  LayoutTemplate,
  Heading,
  Table as TableIcon,
  Calculator,
  PenTool,
  ArrowLeft,
  GripVertical,
  ChevronUp,
  ChevronDown,
  Eye,
  EyeOff,
  User,
  Calendar,
  Briefcase,
  CreditCard,
  Stamp,
  Layers,
  ZoomIn,
  ZoomOut,
} from "lucide-react";
import "./template-builder.css";

type TabId = "layout" | "brand" | "titles" | "table" | "totals" | "signatures";
type PreviewKind = "quote" | "invoice";
type ToggleKey = {
  [
    K in keyof DocumentTemplateConfig
  ]-?: DocumentTemplateConfig[K] extends boolean ? K : never;
}[keyof DocumentTemplateConfig];

const TABS: { id: TabId; label: string; icon: typeof Layers }[] = [
  { id: "layout", label: "Sections", icon: Layers },
  { id: "brand", label: "Branding", icon: Palette },
  { id: "titles", label: "Titles", icon: Heading },
  { id: "table", label: "Table", icon: TableIcon },
  { id: "totals", label: "Totals", icon: Calculator },
  { id: "signatures", label: "Stamps", icon: PenTool },
];

const PRESET_ICONS: Record<string, typeof Building2> = {
  classic_corporate: Building2,
  construction_subcontractor: HardHat,
  modern_agency: Palette,
  clean_minimal: FileCheck,
  letterhead: FileText,
};

const BLOCK_ICONS: Record<TemplateBlockId, typeof Building2> = {
  header: Building2,
  meta: Calendar,
  recipient: User,
  scope: Briefcase,
  items: TableIcon,
  notes: FileText,
  terms: CreditCard,
  totals: Calculator,
  signatures: PenTool,
};

const HEADER_TOGGLES: { key: ToggleKey; label: string }[] = [
  { key: "showLogo", label: "Show Company Logo" },
  { key: "showArabicName", label: "Show Arabic / Secondary Legal Name" },
  { key: "showTaxId", label: "Show Tax Identification (TRN)" },
  { key: "showRegistration", label: "Show Commercial Registration (CR)" },
  { key: "showContactInfo", label: "Show Phone, Email & Address" },
  { key: "showTagline", label: "Show Company Tagline" },
];

const RECIPIENT_TOGGLES: { key: ToggleKey; label: string }[] = [
  { key: "showClientAddress", label: "Show Client Address & Location" },
  { key: "showClientEmail", label: "Show Client Email Address" },
  { key: "showProject", label: "Show Project Name / Site Reference" },
  { key: "showSubject", label: "Show Subject / Scope of Works" },
];

const TOTALS_TOGGLES: { key: ToggleKey; label: string }[] = [
  { key: "showSubtotal", label: "Show Subtotal before tax & discounts" },
  { key: "showTaxBreakdown", label: "Show Tax (TRN / VAT) breakdown" },
  {
    key: "showRetention",
    label: "Show Retention Withholding (Milestone & Subcontracting)",
  },
];

/** Sample line items shown in the preview sheet. */
const SAMPLE_ROWS = [
  {
    name: "GI CABLE TRAY WITH COVER",
    size: "150 X 50 MM",
    qty: "1,000",
    rate: "23.76",
    amount: "23,760.00",
  },
  {
    name: "GI CABLE TRAY WITH COVER",
    size: "225 X 50 MM",
    qty: "300",
    rate: "25.92",
    amount: "7,776.00",
  },
  {
    name: "GI CABLE LADDER HEAVY DUTY",
    size: "300 X 50 MM",
    qty: "500",
    rate: "29.16",
    amount: "14,580.00",
  },
];

function cssVars(vars: Record<string, string | number | undefined>) {
  return vars as unknown as CSSProperties;
}

function configsEqual(a: DocumentTemplateConfig, b: DocumentTemplateConfig) {
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
  for (const key of keys) {
    const k = key as keyof DocumentTemplateConfig;
    if (JSON.stringify(a[k]) !== JSON.stringify(b[k])) return false;
  }
  return true;
}

type OrgPreview = {
  name: string;
  arabic: string;
  address: string;
  email: string;
  phone: string;
  taxId: string;
  cr: string;
  tagline: string;
};

function previewOrg(organization: Organization): OrgPreview {
  return {
    name: organization.name || "SoloHQ Contracting LLC",
    arabic:
      typeof organization.name_arabic === "string"
        ? organization.name_arabic
        : "شركة سولو إتش كيو للمقاولات ذ.م.م",
    address:
      typeof organization.address === "string"
        ? organization.address
        : "Business Bay, Tower B, Dubai, UAE",
    email:
      typeof organization.email === "string"
        ? organization.email
        : "billing@contracting.ae",
    phone:
      typeof organization.phone === "string"
        ? organization.phone
        : "+971 4 398 2211",
    taxId:
      typeof organization.tax_id === "string" && organization.tax_id.trim()
        ? organization.tax_id.trim()
        : "100234567800003",
    cr:
      typeof organization.registration_number === "string" &&
      organization.registration_number.trim()
        ? organization.registration_number.trim()
        : "CR-98231/DXB",
    tagline:
      typeof organization.tagline === "string"
        ? organization.tagline
        : "Electromechanical & Civil Engineering Specialists",
  };
}

function ToggleField({
  label,
  checked,
  onChange,
}: {
  label: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
}) {
  return (
    <div className="tb-check">
      <FormField label={label}>
        <Input
          type="checkbox"
          checked={checked}
          onChange={(event) => onChange(event.target.checked)}
        />
      </FormField>
    </div>
  );
}

export function TemplateBuilderDialog({
  open,
  onOpenChange,
  form,
  organization,
  kind = "quote",
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  form: UseFormReturn<DocumentForm>;
  organization: Organization;
  kind?: PreviewKind;
}) {
  // The studio owns its draft state and is mounted only while open, so every
  // opening starts from the document's current customisation.
  if (!open) return null;
  return (
    <TemplateStudio
      onOpenChange={onOpenChange}
      form={form}
      organization={organization}
      kind={kind}
    />
  );
}

function TemplateStudio({
  onOpenChange,
  form,
  organization,
  kind,
}: {
  onOpenChange: (open: boolean) => void;
  form: UseFormReturn<DocumentForm>;
  organization: Organization;
  kind: PreviewKind;
}) {
  const [activeTab, setActiveTab] = useState<TabId>("layout");
  const [previewKind, setPreviewKind] = useState<PreviewKind>(kind);
  const [zoomLevel, setZoomLevel] = useState<number>(100);
  const [draggedBlockIndex, setDraggedBlockIndex] = useState<number | null>(
    null,
  );
  const [dragOverBlockIndex, setDragOverBlockIndex] = useState<number | null>(
    null,
  );

  const currentCustomization = form.watch("templateCustomization");

  // Read the current draft config from the form (or fall back to organisation defaults).
  function loadConfig(forKind: PreviewKind): DocumentTemplateConfig {
    return getTemplateConfig(
      currentCustomization
        ? { template_customization: currentCustomization }
        : null,
      organization,
      forKind,
    );
  }

  const [baseline, setBaseline] = useState<DocumentTemplateConfig>(() =>
    loadConfig(kind),
  );
  const [config, setConfig] = useState<DocumentTemplateConfig>(baseline);
  const dirty = !configsEqual(config, baseline);

  function changePreviewKind(next: PreviewKind) {
    if (next === previewKind) return;
    // Switching the document type reloads the draft from the form, as before.
    const cfg = loadConfig(next);
    setPreviewKind(next);
    setBaseline(cfg);
    setConfig(cfg);
  }

  function update<K extends keyof DocumentTemplateConfig>(
    key: K,
    val: DocumentTemplateConfig[K],
  ) {
    setConfig((prev) => ({ ...prev, [key]: val }));
  }

  function applyPreset(presetId: string) {
    const preset = TEMPLATE_PRESETS.find((p) => p.id === presetId);
    if (!preset) return;
    setConfig((prev) => ({
      ...prev,
      ...preset.config,
    }));
  }

  function handleSave() {
    form.setValue(
      "templateCustomization",
      config as unknown as Record<string, unknown>,
      {
        shouldDirty: true,
      },
    );

    // Sync matching top-level form controls for total consistency
    if (config.hideTableHeaders !== undefined) {
      form.setValue("hideTableHeaders", config.hideTableHeaders, {
        shouldDirty: true,
      });
    }
    if (config.showSubtotal !== undefined) {
      form.setValue("showSubtotal", config.showSubtotal, {
        shouldDirty: true,
      });
    }
    onOpenChange(false);
  }

  function handleReset() {
    setConfig({
      ...DEFAULT_TEMPLATE_CONFIG,
      documentTitle: previewKind === "invoice" ? "TAX INVOICE" : "QUOTATION",
      accentColor:
        organization.brand_color || DEFAULT_TEMPLATE_CONFIG.accentColor,
      blockOrder: [...DEFAULT_BLOCK_ORDER],
      hiddenBlocks: [],
    });
  }

  // Block reordering: drag and drop plus keyboard-operable move up/down buttons.
  const currentBlockOrder =
    config.blockOrder && config.blockOrder.length > 0
      ? config.blockOrder
      : DEFAULT_BLOCK_ORDER;

  const hiddenBlocks = new Set(config.hiddenBlocks || []);

  function moveBlock(index: number, direction: "up" | "down") {
    const targetIndex = direction === "up" ? index - 1 : index + 1;
    if (targetIndex < 0 || targetIndex >= currentBlockOrder.length) return;
    const newOrder = [...currentBlockOrder];
    const [moved] = newOrder.splice(index, 1);
    if (moved) {
      newOrder.splice(targetIndex, 0, moved);
      update("blockOrder", newOrder);
    }
  }

  function toggleBlockVisibility(blockId: TemplateBlockId) {
    const currentHidden = config.hiddenBlocks || [];
    const isHidden = currentHidden.includes(blockId);
    const newHidden = isHidden
      ? currentHidden.filter((id) => id !== blockId)
      : [...currentHidden, blockId];
    update("hiddenBlocks", newHidden);
  }

  function handleDragStart(index: number, e: DragEvent) {
    setDraggedBlockIndex(index);
    e.dataTransfer.effectAllowed = "move";
    e.dataTransfer.setData("text/plain", String(index));
  }

  function handleDragOver(index: number, e: DragEvent) {
    e.preventDefault();
    e.dataTransfer.dropEffect = "move";
    if (dragOverBlockIndex !== index) {
      setDragOverBlockIndex(index);
    }
  }

  function handleDrop(targetIndex: number, e: DragEvent) {
    e.preventDefault();
    if (draggedBlockIndex === null || draggedBlockIndex === targetIndex) {
      setDraggedBlockIndex(null);
      setDragOverBlockIndex(null);
      return;
    }
    const newOrder = [...currentBlockOrder];
    const [moved] = newOrder.splice(draggedBlockIndex, 1);
    if (moved) {
      newOrder.splice(targetIndex, 0, moved);
      update("blockOrder", newOrder);
    }
    setDraggedBlockIndex(null);
    setDragOverBlockIndex(null);
  }

  const org = previewOrg(organization);
  const brand = documentBrandStyle(config.accentColor, "badge");

  return (
    <Dialog
      open
      onOpenChange={onOpenChange}
      title="Document Template Studio"
      description="Customise the layout, branding, titles, table and totals of the document template, then apply it to the document."
      size="full"
      className="template-builder"
      dirty={dirty}
    >
      <div className="tb-studio">
        {/* 1. TOP STUDIO APP BAR */}
        <header className="tb-appbar">
          {/* Left: Exit Studio & Document Badge */}
          <div className="tb-appbar-group">
            <DialogClose>
              <Button
                variant="ghost"
                size="sm"
                title="Exit Template Studio (Esc)"
                aria-label="Back to Editor"
              >
                <ArrowLeft aria-hidden="true" />
                <span className="tb-label-wide">Back to Editor</span>
              </Button>
            </DialogClose>

            <span className="tb-divider" aria-hidden="true" />

            <div className="tb-appbar-group">
              <span className="tb-title-icon" aria-hidden="true">
                <LayoutTemplate />
              </span>
              <div>
                <span className="tb-title">Template Studio</span>
                <span className="tb-subtitle">
                  {previewKind === "invoice"
                    ? "Tax Invoice / Bill"
                    : "Quotation & BOQ"}{" "}
                  · {org.name}
                </span>
              </div>
            </div>
          </div>

          {/* Center: Style Presets */}
          <div className="tb-presets">
            <span className="tb-presets-label">Preset:</span>
            <div className="tb-preset-list">
              {TEMPLATE_PRESETS.map((p) => {
                const IconComp = PRESET_ICONS[p.id] || LayoutTemplate;
                return (
                  <Button
                    key={p.id}
                    variant="ghost"
                    size="sm"
                    onClick={() => applyPreset(p.id)}
                    title={p.description}
                  >
                    <IconComp className="tb-preset-icon" aria-hidden="true" />
                    <span>{p.name}</span>
                  </Button>
                );
              })}
            </div>
          </div>

          {/* Right: Kind Toggle, Zoom, Reset, and Save */}
          <div className="tb-appbar-group">
            <ButtonGroup label="Preview document type" className="tb-kind">
              <Button
                variant="secondary"
                size="sm"
                aria-pressed={previewKind === "quote"}
                onClick={() => changePreviewKind("quote")}
              >
                Quote
              </Button>
              <Button
                variant="secondary"
                size="sm"
                aria-pressed={previewKind === "invoice"}
                onClick={() => changePreviewKind("invoice")}
              >
                Invoice
              </Button>
            </ButtonGroup>

            <div className="tb-zoom" role="group" aria-label="Preview zoom">
              <IconButton
                label="Zoom out"
                variant="ghost"
                size="icon-sm"
                onClick={() => setZoomLevel((z) => Math.max(60, z - 10))}
              >
                <ZoomOut aria-hidden="true" />
              </IconButton>
              <span className="tb-zoom-value" aria-live="polite">
                {zoomLevel}%
              </span>
              <IconButton
                label="Zoom in"
                variant="ghost"
                size="icon-sm"
                onClick={() => setZoomLevel((z) => Math.min(140, z + 10))}
              >
                <ZoomIn aria-hidden="true" />
              </IconButton>
            </div>

            <Button
              variant="ghost"
              size="sm"
              onClick={handleReset}
              title="Reset template to defaults"
              aria-label="Reset template to defaults"
            >
              <RotateCcw aria-hidden="true" />
              <span className="tb-label-wide">Reset</span>
            </Button>

            <Button variant="primary" size="sm" onClick={handleSave}>
              <Check aria-hidden="true" />
              <span>Apply to Document</span>
            </Button>
          </div>
        </header>

        {/* 2. MAIN WORKSPACE: LEFT INSPECTOR + CENTER CANVAS */}
        <div className="tb-workspace">
          {/* LEFT CONTROL PANEL */}
          <aside className="tb-aside">
            <Tabs
              className="tb-tabs"
              value={activeTab}
              onValueChange={(value) => setActiveTab(value as TabId)}
            >
              <TabsList label="Template settings">
                {TABS.map((tab) => {
                  const Icon = tab.icon;
                  return (
                    <TabsTrigger key={tab.id} value={tab.id}>
                      <Icon aria-hidden="true" />
                      {tab.label}
                    </TabsTrigger>
                  );
                })}
              </TabsList>

              {/* TAB 1: DRAG & DROP SECTIONS & LAYOUT */}
              <TabsContent value="layout" className="tb-tab-panel">
                <div className="tb-note">
                  <strong>Drag & Drop Block Reordering</strong>
                  Grab handles (<GripVertical aria-hidden="true" />) to reorder
                  document blocks, or use the arrow buttons. Toggle the eye icon
                  to show or hide optional sections. Changes reflect instantly
                  on the canvas and in generated PDFs.
                </div>

                <ol className="tb-block-list" aria-label="Document sections">
                  {currentBlockOrder.map((blockId, index) => {
                    const blockInfo = TEMPLATE_BLOCKS.find(
                      (b) => b.id === blockId,
                    );
                    if (!blockInfo) return null;
                    const IconComp = BLOCK_ICONS[blockId] || FileText;
                    const isHidden = hiddenBlocks.has(blockId);
                    const isDragged = draggedBlockIndex === index;
                    const isOver = dragOverBlockIndex === index;

                    return (
                      <li
                        key={blockId}
                        draggable={true}
                        onDragStart={(e) => handleDragStart(index, e)}
                        onDragOver={(e) => handleDragOver(index, e)}
                        onDrop={(e) => handleDrop(index, e)}
                        onDragEnd={() => {
                          setDraggedBlockIndex(null);
                          setDragOverBlockIndex(null);
                        }}
                        className={`tb-block-row${isHidden ? " is-hidden" : ""}${
                          isDragged ? " is-dragged" : ""
                        }${isOver ? " is-over" : ""}`}
                      >
                        {/* Drag Handle & Info */}
                        <div className="tb-block-main">
                          <span className="tb-grip" aria-hidden="true">
                            <GripVertical />
                          </span>
                          <Badge variant="count" tone="neutral">
                            {index + 1}
                          </Badge>
                          <span className="tb-icon-chip" aria-hidden="true">
                            <IconComp />
                          </span>
                          <div className="tb-block-text">
                            <div className="tb-block-name">
                              <span>{blockInfo.label}</span>
                              {isHidden && <Badge tone="neutral">Hidden</Badge>}
                            </div>
                            <div className="tb-block-desc">
                              {blockInfo.description}
                            </div>
                          </div>
                        </div>

                        {/* Controls: Up/Down & Hide */}
                        <div className="tb-block-actions">
                          <IconButton
                            label={`Move ${blockInfo.label} up`}
                            variant="ghost"
                            size="icon-sm"
                            disabled={index === 0}
                            onClick={() => moveBlock(index, "up")}
                          >
                            <ChevronUp aria-hidden="true" />
                          </IconButton>
                          <IconButton
                            label={`Move ${blockInfo.label} down`}
                            variant="ghost"
                            size="icon-sm"
                            disabled={index === currentBlockOrder.length - 1}
                            onClick={() => moveBlock(index, "down")}
                          >
                            <ChevronDown aria-hidden="true" />
                          </IconButton>
                          {blockInfo.canHide ? (
                            <IconButton
                              label={`${isHidden ? "Show" : "Hide"} ${blockInfo.label}`}
                              variant="ghost"
                              size="icon-sm"
                              onClick={() => toggleBlockVisibility(blockId)}
                            >
                              {isHidden ? (
                                <EyeOff aria-hidden="true" />
                              ) : (
                                <Eye aria-hidden="true" />
                              )}
                            </IconButton>
                          ) : (
                            <span className="tb-spacer" aria-hidden="true" />
                          )}
                        </div>
                      </li>
                    );
                  })}
                </ol>
              </TabsContent>

              {/* TAB 2: BRANDING & COLORS */}
              <TabsContent value="brand" className="tb-tab-panel">
                <fieldset className="tb-group">
                  <legend className="tb-group-title">Brand Accent Color</legend>
                  <div className="tb-swatches">
                    {ACCENT_SWATCHES.map((c) => {
                      const selected =
                        config.accentColor.toLowerCase() ===
                        c.hex.toLowerCase();
                      const swatch = documentBrandStyle(c.hex, "badge");
                      return (
                        <Button
                          key={c.hex}
                          variant="ghost"
                          className="tb-swatch"
                          onClick={() => update("accentColor", c.hex)}
                          title={c.label}
                          aria-label={c.label}
                          aria-pressed={selected}
                          style={cssVars({
                            "--swatch": swatch.backgroundColor,
                            "--swatch-ink": swatch.color,
                          })}
                        >
                          {selected && <Check aria-hidden="true" />}
                        </Button>
                      );
                    })}
                  </div>
                  <div className="tb-accent-controls">
                    <Input
                      type="color"
                      aria-label="Pick a custom accent color"
                      value={documentBrandColor(config.accentColor)}
                      onChange={(e) => update("accentColor", e.target.value)}
                    />
                    <Input
                      type="text"
                      aria-label="Accent color hex value"
                      value={config.accentColor}
                      onChange={(e) => update("accentColor", e.target.value)}
                      placeholder={DEFAULT_TEMPLATE_CONFIG.accentColor}
                    />
                  </div>
                </fieldset>

                <FormField label="Header Layout">
                  <Select
                    value={config.headerLayout}
                    onChange={(e) =>
                      update("headerLayout", e.target.value as HeaderLayout)
                    }
                  >
                    <option value="standard">
                      Standard Split (Logo left, details right)
                    </option>
                    <option value="modern">
                      Modern Left Aligned (Streamlined)
                    </option>
                    <option value="minimal">Minimal Compact</option>
                    <option value="letterhead">
                      Official Letterhead (Reserved top margin)
                    </option>
                  </Select>
                </FormField>

                <fieldset className="tb-group">
                  <legend className="tb-group-title">
                    Organization Header Details
                  </legend>
                  {HEADER_TOGGLES.map((item) => (
                    <ToggleField
                      key={item.key}
                      label={item.label}
                      checked={config[item.key]}
                      onChange={(checked) => update(item.key, checked)}
                    />
                  ))}
                </fieldset>
              </TabsContent>

              {/* TAB 3: TITLES & META */}
              <TabsContent value="titles" className="tb-tab-panel">
                <FormField
                  label="Document Title Heading"
                  hint={`Custom heading (e.g. "TAX INVOICE", "PROFORMA", "QUOTATION / BOQ", "PROGRESS CLAIM").`}
                >
                  <Input
                    type="text"
                    value={config.documentTitle}
                    onChange={(e) => update("documentTitle", e.target.value)}
                    placeholder={
                      previewKind === "invoice"
                        ? "TAX INVOICE / BILL"
                        : "QUOTATION / BOQ"
                    }
                  />
                </FormField>

                <div className="tb-grid-2">
                  <FormField label="Reference Prefix">
                    <Input
                      type="text"
                      value={config.referencePrefix}
                      onChange={(e) =>
                        update("referencePrefix", e.target.value)
                      }
                      placeholder="Ref: / QTN- / INV-"
                    />
                  </FormField>
                  <FormField label="Recipient Prefix">
                    <Input
                      type="text"
                      value={config.recipientPrefix}
                      onChange={(e) =>
                        update("recipientPrefix", e.target.value)
                      }
                      placeholder="To, / Attn:"
                    />
                  </FormField>
                </div>

                <fieldset className="tb-group">
                  <legend className="tb-group-title">
                    Recipient / Client Details
                  </legend>
                  {RECIPIENT_TOGGLES.map((item) => (
                    <ToggleField
                      key={item.key}
                      label={item.label}
                      checked={config[item.key]}
                      onChange={(checked) => update(item.key, checked)}
                    />
                  ))}
                </fieldset>
              </TabsContent>

              {/* TAB 4: TABLE & GRID */}
              <TabsContent value="table" className="tb-tab-panel">
                <FormField label="Table Header Style">
                  <Select
                    value={config.tableHeaderStyle}
                    onChange={(e) =>
                      update(
                        "tableHeaderStyle",
                        e.target.value as TableHeaderStyle,
                      )
                    }
                  >
                    <option value="solid">
                      Solid Accent (Filled with Brand Accent Color)
                    </option>
                    <option value="charcoal">
                      Charcoal Dark (Corporate High-Contrast)
                    </option>
                    <option value="subtle">Subtle Light Gray</option>
                    <option value="clean">
                      Clean White (Minimalist Dividers)
                    </option>
                  </Select>
                </FormField>

                <FormField label="Grid Borders">
                  <Select
                    value={config.tableGridStyle}
                    onChange={(e) =>
                      update("tableGridStyle", e.target.value as TableGridStyle)
                    }
                  >
                    <option value="bordered">
                      Fully Bordered (Complete Grid Lines for BOQs)
                    </option>
                    <option value="horizontal">Horizontal Dividers Only</option>
                    <option value="minimal">Minimal (Borderless Cells)</option>
                  </Select>
                </FormField>

                <FormField label="Row Density">
                  <Select
                    value={config.tableDensity}
                    onChange={(e) =>
                      update("tableDensity", e.target.value as TableDensity)
                    }
                  >
                    <option value="compact">
                      Compact (Dense multi-item BOQs)
                    </option>
                    <option value="standard">Standard Balanced</option>
                    <option value="relaxed">Relaxed Spacious</option>
                  </Select>
                </FormField>

                <div className="tb-group">
                  <ToggleField
                    label="Hide Table Headers (For pre-printed letterhead)"
                    checked={config.hideTableHeaders}
                    onChange={(checked) => update("hideTableHeaders", checked)}
                  />
                </div>
              </TabsContent>

              {/* TAB 5: TOTALS & TAX */}
              <TabsContent value="totals" className="tb-tab-panel">
                <FormField label="Totals Presentation">
                  <Select
                    value={config.totalsStyle}
                    onChange={(e) =>
                      update("totalsStyle", e.target.value as TotalsStyle)
                    }
                  >
                    <option value="boxed">
                      Formal Boxed (Outlined card with distinct total)
                    </option>
                    <option value="inline">
                      Clean Inline (Minimal right-aligned list)
                    </option>
                  </Select>
                </FormField>

                <fieldset className="tb-group">
                  <legend className="tb-group-title">
                    Financial Lines Breakdown
                  </legend>
                  {TOTALS_TOGGLES.map((item) => (
                    <ToggleField
                      key={item.key}
                      label={item.label}
                      checked={config[item.key]}
                      onChange={(checked) => update(item.key, checked)}
                    />
                  ))}
                </fieldset>
              </TabsContent>

              {/* TAB 6: SIGNATURES & STAMPS */}
              <TabsContent value="signatures" className="tb-tab-panel">
                <div className="tb-grid-2">
                  <FormField label="Notes Heading">
                    <Input
                      type="text"
                      value={config.notesTitle}
                      onChange={(e) => update("notesTitle", e.target.value)}
                      placeholder="Notes & Remarks"
                    />
                  </FormField>
                  <FormField label="Terms Heading">
                    <Input
                      type="text"
                      value={config.termsTitle}
                      onChange={(e) => update("termsTitle", e.target.value)}
                      placeholder="Commercial & Payment Terms"
                    />
                  </FormField>
                </div>

                <div className="tb-group">
                  <ToggleField
                    label="Show Authorized Signatory Line"
                    checked={config.showSignatoryBlock}
                    onChange={(checked) =>
                      update("showSignatoryBlock", checked)
                    }
                  />
                  {config.showSignatoryBlock && (
                    <div className="tb-grid-2">
                      <FormField label="Signatory Name">
                        <Input
                          type="text"
                          value={config.signatoryName}
                          onChange={(e) =>
                            update("signatoryName", e.target.value)
                          }
                          placeholder="Authorized Signatory"
                        />
                      </FormField>
                      <FormField label="Signatory Title">
                        <Input
                          type="text"
                          value={config.signatoryTitle}
                          onChange={(e) =>
                            update("signatoryTitle", e.target.value)
                          }
                          placeholder="Managing Director / Project Director"
                        />
                      </FormField>
                    </div>
                  )}
                </div>

                <div className="tb-group">
                  <ToggleField
                    label="Show Official Contractor Stamp / Seal Box"
                    checked={config.showStampBox}
                    onChange={(checked) => update("showStampBox", checked)}
                  />
                  {config.showStampBox && (
                    <FormField label="Stamp Box Label">
                      <Input
                        type="text"
                        value={config.stampBoxLabel}
                        onChange={(e) =>
                          update("stampBoxLabel", e.target.value)
                        }
                        placeholder="Official Company Stamp"
                      />
                    </FormField>
                  )}
                </div>

                <div className="tb-group">
                  <ToggleField
                    label="Show Bank Wire Transfer Details (Invoices)"
                    checked={config.showBankDetails}
                    onChange={(checked) => update("showBankDetails", checked)}
                  />
                </div>
              </TabsContent>
            </Tabs>
          </aside>

          {/* CENTER STAGE: DOCUMENT PREVIEW CANVAS (design-standard section 7 exemption) */}
          <section className="tb-canvas" aria-label="Template preview">
            <div className="tb-canvas-head">
              <span className="tb-live">
                <span className="tb-live-dot" aria-hidden="true" />
                Live Document Paper Sheet (A4 Portrait)
              </span>
              <span>Drag sections directly on canvas or in left panel</span>
            </div>

            {/* Scalable Container */}
            <div
              className="tb-zoom-stage"
              style={cssVars({ "--tb-zoom": zoomLevel / 100 })}
            >
              {/* A4 Paper Sheet */}
              <div
                className="tb-paper"
                role="group"
                aria-label="Document preview with sample data"
                style={cssVars({
                  "--tb-accent": brand.backgroundColor,
                  "--tb-on-accent": brand.color,
                })}
              >
                {/* Dynamic Blocks Rendering in blockOrder sequence */}
                {currentBlockOrder.map((blockId, index) => {
                  if (hiddenBlocks.has(blockId)) return null;
                  const blockLabel =
                    TEMPLATE_BLOCKS.find((b) => b.id === blockId)?.label ??
                    blockId;

                  return (
                    <div
                      key={blockId}
                      draggable={true}
                      onDragStart={(e) => handleDragStart(index, e)}
                      onDragOver={(e) => handleDragOver(index, e)}
                      onDrop={(e) => handleDrop(index, e)}
                      className="tb-block"
                    >
                      {/* Hover / focus pill bar for canvas block */}
                      <div className="tb-pill">
                        <span className="tb-pill-handle">
                          <GripVertical aria-hidden="true" />
                          <span>{blockId.toUpperCase()}</span>
                        </span>
                        <IconButton
                          label={`Move ${blockLabel} up (canvas)`}
                          variant="ghost"
                          size="icon-sm"
                          disabled={index === 0}
                          onClick={() => moveBlock(index, "up")}
                        >
                          <ChevronUp aria-hidden="true" />
                        </IconButton>
                        <IconButton
                          label={`Move ${blockLabel} down (canvas)`}
                          variant="ghost"
                          size="icon-sm"
                          disabled={index === currentBlockOrder.length - 1}
                          onClick={() => moveBlock(index, "down")}
                        >
                          <ChevronDown aria-hidden="true" />
                        </IconButton>
                      </div>

                      <PreviewBlock
                        blockId={blockId}
                        config={config}
                        previewKind={previewKind}
                        org={org}
                      />
                    </div>
                  );
                })}
              </div>
            </div>
          </section>
        </div>
      </div>
    </Dialog>
  );
}

function PreviewBlock({
  blockId,
  config,
  previewKind,
  org,
}: {
  blockId: TemplateBlockId;
  config: DocumentTemplateConfig;
  previewKind: PreviewKind;
  org: OrgPreview;
}) {
  switch (blockId) {
    case "header":
      return (
        <div className="tb-head">
          <div className="tb-head-org">
            {config.showLogo && (
              <div className="tb-logo">{org.name[0]?.toUpperCase() || "S"}</div>
            )}
            <div className="tb-org-name">{org.name}</div>
            {config.showArabicName && org.arabic && (
              <div className="tb-org-arabic">{org.arabic}</div>
            )}
            {config.showTagline && org.tagline && (
              <div className="tb-org-tagline">{org.tagline}</div>
            )}
          </div>

          {config.showContactInfo && (
            <div className="tb-head-contact">
              <div>{org.address}</div>
              <div>{org.email}</div>
              <div>{org.phone}</div>
              {config.showTaxId && org.taxId && (
                <div className="tb-strong">TRN: {org.taxId}</div>
              )}
              {config.showRegistration && org.cr && <div>CR: {org.cr}</div>}
            </div>
          )}
        </div>
      );

    case "meta":
      return (
        <div className="tb-meta">
          <div>
            <div className="tb-doc-title">
              {config.documentTitle?.trim() ||
                (previewKind === "invoice" ? "TAX INVOICE" : "QUOTATION / BOQ")}
            </div>
            <div className="tb-doc-ref">
              {config.referencePrefix || "Ref:"}{" "}
              {previewKind === "invoice" ? "INV-2026-001" : "Q-0001"}
            </div>
          </div>
          <div className="tb-meta-dates">
            <div>
              <span className="tb-meta-key">Date:</span> 26 Oct 2026
            </div>
            <div>
              <span className="tb-meta-key">
                {previewKind === "invoice" ? "Due Date:" : "Valid until:"}
              </span>{" "}
              02 Nov 2026
            </div>
          </div>
        </div>
      );

    case "recipient":
      return (
        <div className="tb-recipient">
          <div className="tb-recipient-name">
            {config.recipientPrefix ? `${config.recipientPrefix} ` : "To, "}
            Azizi Developments LLC
          </div>
          {config.showClientAddress && (
            <div>Dubai South, Meydan One, Dubai, UAE</div>
          )}
          {config.showClientEmail && (
            <div className="tb-fine">
              procurement@azizi.ae · +971 4 456 7890
            </div>
          )}
        </div>
      );

    case "scope":
      return (
        <div className="tb-scope">
          {config.showProject && (
            <div className="tb-strong">
              Project: Dubai South - Azizi Venice Phase 1
            </div>
          )}
          {config.showSubject && (
            <div className="tb-scope-line">
              Subject: Electrical Sub Contract Works - Cable Tray Installation
            </div>
          )}
          <div className="tb-fine">Tender / RFQ Ref: AZ-2026-ELEC-091</div>
        </div>
      );

    case "items":
      return (
        <div className="tb-table-frame">
          <div
            className="tb-table"
            role="table"
            aria-label="Sample line items"
            data-grid={config.tableGridStyle}
            data-density={config.tableDensity}
          >
            {!config.hideTableHeaders && (
              <div
                className="tb-thead"
                role="rowgroup"
                data-style={config.tableHeaderStyle}
              >
                <div className="tb-row" role="row">
                  <div className="tb-th tb-c tb-w-sno" role="columnheader">
                    S.No.
                  </div>
                  <div className="tb-th tb-l" role="columnheader">
                    Description
                  </div>
                  <div className="tb-th tb-c tb-w-size" role="columnheader">
                    Size mm
                  </div>
                  <div className="tb-th tb-c tb-w-qty" role="columnheader">
                    QTY
                  </div>
                  <div className="tb-th tb-c tb-w-uom" role="columnheader">
                    UOM
                  </div>
                  <div className="tb-th tb-r tb-w-rate" role="columnheader">
                    Rate (AED)
                  </div>
                  <div className="tb-th tb-r tb-w-amount" role="columnheader">
                    Amount (AED)
                  </div>
                </div>
              </div>
            )}
            <div className="tb-tbody" role="rowgroup">
              {SAMPLE_ROWS.map((row, i) => (
                <div className="tb-row" role="row" key={row.size}>
                  <div className="tb-td tb-c tb-td-muted" role="cell">
                    {i + 1}
                  </div>
                  <div className="tb-td tb-td-name" role="cell">
                    {row.name}
                  </div>
                  <div className="tb-td tb-c tb-td-body" role="cell">
                    {row.size}
                  </div>
                  <div className="tb-td tb-c tb-td-body" role="cell">
                    {row.qty}
                  </div>
                  <div className="tb-td tb-c tb-td-body" role="cell">
                    Mtrs
                  </div>
                  <div className="tb-td tb-r tb-td-body" role="cell">
                    {row.rate}
                  </div>
                  <div className="tb-td tb-r tb-td-total" role="cell">
                    {row.amount}
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>
      );

    case "notes":
      return (
        <div className="tb-note-box">
          <div className="tb-note-title">
            {config.notesTitle || "Notes & Remarks"}
          </div>
          <div className="tb-note-text">
            1. All cable tray & ladder materials comply with BS EN 61537
            standards.
            <br />
            2. Unit rates include supply, delivery to site, scaffolding, and
            installation as per consultant approval.
          </div>
        </div>
      );

    case "terms":
      return (
        <div className="tb-note-box">
          <div className="tb-note-title">
            {config.termsTitle || "Commercial & Payment Terms"}
          </div>
          <div className="tb-note-text">
            1. 30 days from submission of approved monthly progress certificate.
            <br />
            2. Validity: 30 days from date of issuance.
          </div>
          {config.showBankDetails && (
            <div className="tb-bank">
              <span className="tb-strong">
                Bank: First Abu Dhabi Bank (FAB)
              </span>
              <span>IBAN: AE210330000000000000123</span>
            </div>
          )}
        </div>
      );

    case "totals":
      return (
        <div className="tb-totals-wrap">
          <div className="tb-totals" data-style={config.totalsStyle}>
            {config.showSubtotal && (
              <div className="tb-totals-line">
                <span>Subtotal:</span>
                <span>AED 46,116.00</span>
              </div>
            )}
            {config.showTaxBreakdown && (
              <div className="tb-totals-line">
                <span>VAT (5%):</span>
                <span>+AED 2,305.80</span>
              </div>
            )}
            <div className="tb-totals-grand">
              <span>Total Quote:</span>
              <span>AED 48,421.80</span>
            </div>
            {config.showRetention && (
              <div className="tb-totals-retention">
                <span>Retention Withheld (10%):</span>
                <span>-AED 4,842.18</span>
              </div>
            )}
          </div>
        </div>
      );

    case "signatures":
      return (
        <div className="tb-sign">
          {config.showStampBox ? (
            <div className="tb-stamp">
              <Stamp aria-hidden="true" />
              <span>{config.stampBoxLabel || "Official Stamp"}</span>
            </div>
          ) : (
            <div />
          )}

          {config.showSignatoryBlock && (
            <div className="tb-signatory">
              <div className="tb-sign-line">
                <span />
              </div>
              <div className="tb-signatory-name">
                {config.signatoryName || "Authorized Signatory"}
              </div>
              <div className="tb-signatory-title">
                {config.signatoryTitle || "Managing Director"}
              </div>
            </div>
          )}
        </div>
      );
  }
}
