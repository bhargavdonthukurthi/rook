import { useState, useEffect } from "react";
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
  DEFAULT_TEMPLATE_CONFIG,
  DEFAULT_BLOCK_ORDER,
  TEMPLATE_BLOCKS,
  TEMPLATE_PRESETS,
  getTemplateConfig,
} from "./template-customization";
import { Button } from "../../design-system/controls";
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

const ACCENT_COLORS = [
  { label: "Teal", hex: "#0f766e" },
  { label: "Navy Blue", hex: "#1e3a8a" },
  { label: "Amber Contractor", hex: "#b45309" },
  { label: "Crimson Red", hex: "#be123c" },
  { label: "Royal Purple", hex: "#6b21a8" },
  { label: "Emerald Green", hex: "#047857" },
  { label: "Slate Gray", hex: "#334155" },
  { label: "Charcoal Dark", hex: "#18181b" },
];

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
  kind?: "quote" | "invoice";
}) {
  const [activeTab, setActiveTab] = useState<
    "layout" | "brand" | "titles" | "table" | "totals" | "signatures"
  >("layout");

  const [previewKind, setPreviewKind] = useState<"quote" | "invoice">(kind);
  const [zoomLevel, setZoomLevel] = useState<number>(100);
  const [draggedBlockIndex, setDraggedBlockIndex] = useState<number | null>(null);
  const [dragOverBlockIndex, setDragOverBlockIndex] = useState<number | null>(null);

  const currentCustomization = form.watch("templateCustomization");

  // Read current draft config from form or fallback
  const initialConfig = getTemplateConfig(
    currentCustomization
      ? { template_customization: currentCustomization }
      : null,
    organization,
    previewKind,
  );

  const [config, setConfig] = useState<DocumentTemplateConfig>(initialConfig);

  // Sync initialConfig when modal opens
  useEffect(() => {
    if (open) {
      const cfg = getTemplateConfig(
        currentCustomization
          ? { template_customization: currentCustomization }
          : null,
        organization,
        previewKind,
      );
      setConfig(cfg);
    }
  }, [open, previewKind]);

  // Handle ESC key to exit studio
  useEffect(() => {
    if (!open) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        onOpenChange(false);
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [open, onOpenChange]);

  if (!open) return null;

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

  // Drag and drop block reordering logic
  const currentBlockOrder = config.blockOrder && config.blockOrder.length > 0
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

  function handleDragStart(index: number, e: React.DragEvent) {
    setDraggedBlockIndex(index);
    e.dataTransfer.effectAllowed = "move";
    e.dataTransfer.setData("text/plain", String(index));
  }

  function handleDragOver(index: number, e: React.DragEvent) {
    e.preventDefault();
    e.dataTransfer.dropEffect = "move";
    if (dragOverBlockIndex !== index) {
      setDragOverBlockIndex(index);
    }
  }

  function handleDrop(targetIndex: number, e: React.DragEvent) {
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

  const presetIcons: Record<string, typeof Building2> = {
    classic_corporate: Building2,
    construction_subcontractor: HardHat,
    modern_agency: Palette,
    clean_minimal: FileCheck,
    letterhead: FileText,
  };

  const blockIconMap: Record<TemplateBlockId, typeof Building2> = {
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

  const orgName = organization.name || "SoloHQ Contracting LLC";
  const orgArabic =
    typeof organization.name_arabic === "string"
      ? organization.name_arabic
      : "شركة سولو إتش كيو للمقاولات ذ.م.م";
  const orgAddress =
    typeof organization.address === "string"
      ? organization.address
      : "Business Bay, Tower B, Dubai, UAE";
  const orgEmail =
    typeof organization.email === "string"
      ? organization.email
      : "billing@contracting.ae";
  const orgPhone =
    typeof organization.phone === "string"
      ? organization.phone
      : "+971 4 398 2211";
  const orgTaxId =
    typeof organization.tax_id === "string" && organization.tax_id.trim()
      ? organization.tax_id.trim()
      : "100234567800003";
  const orgCr =
    typeof organization.registration_number === "string" &&
    organization.registration_number.trim()
      ? organization.registration_number.trim()
      : "CR-98231/DXB";
  const orgTagline =
    typeof organization.tagline === "string"
      ? organization.tagline
      : "Electromechanical & Civil Engineering Specialists";

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Document Template Studio"
      className="fixed inset-0 z-50 bg-[#090d16] text-slate-100 flex flex-col overflow-hidden animate-in fade-in duration-150 select-none font-sans"
    >
      {/* 1. TOP STUDIO APP BAR */}
      <header className="h-14 border-b border-slate-800 bg-[#0d131f] px-4 flex items-center justify-between gap-3 shrink-0 z-20">
        {/* Left: Exit Studio & Document Badge */}
        <div className="flex items-center gap-3">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={() => onOpenChange(false)}
            className="text-slate-300 hover:text-white hover:bg-slate-800 gap-1.5 h-8 px-2.5 text-xs font-semibold cursor-pointer"
            title="Exit Template Studio (Esc)"
          >
            <ArrowLeft className="h-4 w-4" />
            <span className="hidden sm:inline">Back to Editor</span>
          </Button>

          <div className="h-4 w-px bg-slate-800 hidden sm:block" />

          <div className="flex items-center gap-2">
            <div className="w-6 h-6 rounded-md bg-teal-500/10 border border-teal-500/30 text-teal-400 flex items-center justify-center shrink-0">
              <LayoutTemplate className="h-3.5 w-3.5" />
            </div>
            <div className="leading-tight">
              <span className="text-xs font-bold text-white tracking-wide block">
                Template Studio
              </span>
              <span className="text-[10px] text-slate-400 block truncate max-w-[180px] sm:max-w-[240px]">
                {previewKind === "invoice" ? "Tax Invoice / Bill" : "Quotation & BOQ"} · {orgName}
              </span>
            </div>
          </div>
        </div>

        {/* Center: Style Presets Dropdown */}
        <div className="hidden md:flex items-center gap-2">
          <span className="text-[11px] font-medium text-slate-400">Preset:</span>
          <div className="flex items-center gap-1 bg-slate-900/90 border border-slate-800 p-0.5 rounded-lg">
            {TEMPLATE_PRESETS.map((p) => {
              const IconComp = presetIcons[p.id] || LayoutTemplate;
              return (
                <button
                  key={p.id}
                  type="button"
                  onClick={() => applyPreset(p.id)}
                  title={p.description}
                  className="inline-flex items-center gap-1.5 px-2.5 py-1 text-xs rounded-md text-slate-300 hover:text-white hover:bg-slate-800 transition-colors cursor-pointer"
                >
                  <IconComp className="h-3 w-3 text-teal-400" />
                  <span className="font-medium">{p.name}</span>
                </button>
              );
            })}
          </div>
        </div>

        {/* Right: Kind Toggle, Zoom, Reset, and Save */}
        <div className="flex items-center gap-2 sm:gap-3">
          {/* Document Preview Kind Switcher */}
          <div className="hidden lg:flex items-center bg-slate-900 border border-slate-800 rounded-lg p-0.5 text-xs">
            <button
              type="button"
              onClick={() => setPreviewKind("quote")}
              className={`px-2.5 py-1 rounded-md transition-colors font-medium cursor-pointer ${
                previewKind === "quote"
                  ? "bg-slate-800 text-white shadow-xs"
                  : "text-slate-400 hover:text-slate-200"
              }`}
            >
              Quote
            </button>
            <button
              type="button"
              onClick={() => setPreviewKind("invoice")}
              className={`px-2.5 py-1 rounded-md transition-colors font-medium cursor-pointer ${
                previewKind === "invoice"
                  ? "bg-slate-800 text-white shadow-xs"
                  : "text-slate-400 hover:text-slate-200"
              }`}
            >
              Invoice
            </button>
          </div>

          {/* Zoom Selector */}
          <div className="hidden xl:flex items-center gap-1 bg-slate-900 border border-slate-800 rounded-lg px-1.5 py-0.5 text-xs text-slate-400">
            <button
              type="button"
              onClick={() => setZoomLevel((z) => Math.max(60, z - 10))}
              className="p-1 hover:text-white cursor-pointer"
              title="Zoom Out"
            >
              <ZoomOut className="h-3.5 w-3.5" />
            </button>
            <span className="font-mono text-[11px] w-9 text-center text-slate-300">
              {zoomLevel}%
            </span>
            <button
              type="button"
              onClick={() => setZoomLevel((z) => Math.min(140, z + 10))}
              className="p-1 hover:text-white cursor-pointer"
              title="Zoom In"
            >
              <ZoomIn className="h-3.5 w-3.5" />
            </button>
          </div>

          {/* Reset Button */}
          <button
            type="button"
            onClick={handleReset}
            className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs text-slate-400 hover:text-slate-200 hover:bg-slate-800/80 rounded-lg transition-colors cursor-pointer"
            title="Reset template to defaults"
          >
            <RotateCcw className="h-3.5 w-3.5" />
            <span className="hidden sm:inline">Reset</span>
          </button>

          {/* Primary Save Button */}
          <Button
            type="button"
            variant="primary"
            size="sm"
            onClick={handleSave}
            className="gap-1.5 h-8 px-3 text-xs font-bold shadow-md cursor-pointer"
          >
            <Check className="h-4 w-4" />
            <span>Apply to Document</span>
          </Button>
        </div>
      </header>

      {/* 2. MAIN WORKSPACE: LEFT INSPECTOR + CENTER CANVAS */}
      <div className="flex-1 flex min-h-0 overflow-hidden">
        {/* LEFT CONTROL PANEL (390px) */}
        <aside className="w-full sm:w-[390px] bg-[#0d131f] border-r border-slate-800 flex flex-col min-h-0 shrink-0 z-10">
          {/* Tabs Navigation */}
          <div className="flex items-center px-2 pt-2 border-b border-slate-800 bg-[#0a0e17] overflow-x-auto shrink-0 scrollbar-none">
            {[
              { id: "layout", label: "Sections", icon: Layers },
              { id: "brand", label: "Branding", icon: Palette },
              { id: "titles", label: "Titles", icon: Heading },
              { id: "table", label: "Table", icon: TableIcon },
              { id: "totals", label: "Totals", icon: Calculator },
              { id: "signatures", label: "Stamps", icon: PenTool },
            ].map((tab) => {
              const Icon = tab.icon;
              const active = activeTab === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setActiveTab(tab.id as typeof activeTab)}
                  className={`inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold border-b-2 transition-all whitespace-nowrap cursor-pointer ${
                    active
                      ? "border-teal-400 text-teal-400 bg-slate-800/40"
                      : "border-transparent text-slate-400 hover:text-slate-200 hover:bg-slate-900/40"
                  }`}
                >
                  <Icon className="h-3.5 w-3.5" />
                  <span>{tab.label}</span>
                </button>
              );
            })}
          </div>

          {/* Tab Body */}
          <div className="flex-1 overflow-y-auto p-4 space-y-4 text-xs text-slate-200">
            {/* TAB 1: DRAG & DROP SECTIONS & LAYOUT */}
            {activeTab === "layout" && (
              <div className="space-y-3.5">
                <div className="p-3 rounded-lg bg-teal-500/10 border border-teal-500/20 text-teal-200 text-[11px] leading-relaxed">
                  <span className="font-semibold text-teal-300 block mb-0.5">
                    Drag & Drop Block Reordering
                  </span>
                  Grab handles (<GripVertical className="inline h-3 w-3" />) to reorder document blocks. Toggle the eye icon to show or hide optional sections. Changes reflect instantly on the canvas and in generated PDFs.
                </div>

                <div className="space-y-1.5">
                  {currentBlockOrder.map((blockId, index) => {
                    const blockInfo = TEMPLATE_BLOCKS.find((b) => b.id === blockId);
                    if (!blockInfo) return null;
                    const IconComp = blockIconMap[blockId] || FileText;
                    const isHidden = hiddenBlocks.has(blockId);
                    const isDragged = draggedBlockIndex === index;
                    const isOver = dragOverBlockIndex === index;

                    return (
                      <div
                        key={blockId}
                        draggable={true}
                        onDragStart={(e) => handleDragStart(index, e)}
                        onDragOver={(e) => handleDragOver(index, e)}
                        onDrop={(e) => handleDrop(index, e)}
                        onDragEnd={() => {
                          setDraggedBlockIndex(null);
                          setDragOverBlockIndex(null);
                        }}
                        className={`group flex items-center justify-between gap-2.5 p-2.5 rounded-xl border transition-all ${
                          isDragged
                            ? "opacity-40 border-teal-500 bg-teal-950/30"
                            : isOver
                              ? "border-teal-400 bg-teal-900/30 scale-[1.01]"
                              : isHidden
                                ? "border-slate-800/60 bg-slate-950/40 opacity-60 text-slate-500"
                                : "border-slate-800 bg-[#111827] hover:border-slate-700 text-slate-200"
                        }`}
                      >
                        {/* Drag Handle & Info */}
                        <div className="flex items-center gap-2.5 min-w-0">
                          <button
                            type="button"
                            className="text-slate-500 hover:text-slate-300 cursor-grab active:cursor-grabbing p-0.5"
                            title="Drag to reorder"
                          >
                            <GripVertical className="h-4 w-4" />
                          </button>

                          <div className="w-5 h-5 rounded-md bg-slate-800 text-slate-400 text-[10px] font-bold flex items-center justify-center shrink-0">
                            {index + 1}
                          </div>

                          <div className="w-6 h-6 rounded-md bg-slate-800/80 border border-slate-700/60 text-teal-400 flex items-center justify-center shrink-0">
                            <IconComp className="h-3.5 w-3.5" />
                          </div>

                          <div className="min-w-0">
                            <div className="font-semibold text-xs truncate flex items-center gap-1.5">
                              <span className={isHidden ? "line-through text-slate-500" : "text-white"}>
                                {blockInfo.label}
                              </span>
                              {isHidden && (
                                <span className="text-[9px] px-1.5 py-0.2 rounded bg-slate-800 text-slate-400">
                                  Hidden
                                </span>
                              )}
                            </div>
                            <div className="text-[10px] text-slate-400 truncate max-w-[170px]">
                              {blockInfo.description}
                            </div>
                          </div>
                        </div>

                        {/* Controls: Up/Down & Hide */}
                        <div className="flex items-center gap-1 shrink-0">
                          {/* Move Up */}
                          <button
                            type="button"
                            disabled={index === 0}
                            onClick={() => moveBlock(index, "up")}
                            title="Move section up"
                            className="p-1 rounded text-slate-400 hover:text-white hover:bg-slate-800 disabled:opacity-20 disabled:hover:bg-transparent cursor-pointer disabled:cursor-not-allowed"
                          >
                            <ChevronUp className="h-3.5 w-3.5" />
                          </button>

                          {/* Move Down */}
                          <button
                            type="button"
                            disabled={index === currentBlockOrder.length - 1}
                            onClick={() => moveBlock(index, "down")}
                            title="Move section down"
                            className="p-1 rounded text-slate-400 hover:text-white hover:bg-slate-800 disabled:opacity-20 disabled:hover:bg-transparent cursor-pointer disabled:cursor-not-allowed"
                          >
                            <ChevronDown className="h-3.5 w-3.5" />
                          </button>

                          {/* Visibility Eye */}
                          {blockInfo.canHide ? (
                            <button
                              type="button"
                              onClick={() => toggleBlockVisibility(blockId)}
                              title={isHidden ? "Show section" : "Hide section"}
                              className={`p-1 rounded cursor-pointer transition-colors ${
                                isHidden
                                  ? "text-slate-600 hover:text-slate-300 hover:bg-slate-800"
                                  : "text-teal-400 hover:text-teal-300 hover:bg-slate-800"
                              }`}
                            >
                              {isHidden ? (
                                <EyeOff className="h-3.5 w-3.5" />
                              ) : (
                                <Eye className="h-3.5 w-3.5" />
                              )}
                            </button>
                          ) : (
                            <div className="w-5" />
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}

            {/* TAB 2: BRANDING & COLORS */}
            {activeTab === "brand" && (
              <div className="space-y-4">
                {/* Accent Color */}
                <div>
                  <label className="font-semibold text-white block mb-1.5">
                    Brand Accent Color
                  </label>
                  <div className="grid grid-cols-4 gap-2 mb-2.5">
                    {ACCENT_COLORS.map((c) => (
                      <button
                        key={c.hex}
                        type="button"
                        onClick={() => update("accentColor", c.hex)}
                        title={c.label}
                        className="h-8 rounded-lg border flex items-center justify-center transition-transform hover:scale-105 cursor-pointer shadow-xs"
                        style={{
                          backgroundColor: c.hex,
                          borderColor:
                            config.accentColor.toLowerCase() === c.hex.toLowerCase()
                              ? "#ffffff"
                              : "transparent",
                          outline:
                            config.accentColor.toLowerCase() === c.hex.toLowerCase()
                              ? `2px solid ${c.hex}`
                              : "none",
                          outlineOffset: "2px",
                        }}
                      >
                        {config.accentColor.toLowerCase() === c.hex.toLowerCase() && (
                          <Check className="h-4 w-4 text-white drop-shadow-xs" />
                        )}
                      </button>
                    ))}
                  </div>
                  <div className="flex items-center gap-2">
                    <input
                      type="color"
                      value={config.accentColor}
                      onChange={(e) => update("accentColor", e.target.value)}
                      className="w-8 h-8 rounded border border-slate-700 cursor-pointer p-0.5 bg-slate-800"
                    />
                    <input
                      type="text"
                      value={config.accentColor}
                      onChange={(e) => update("accentColor", e.target.value)}
                      placeholder="#0f766e"
                      className="w-28 text-xs font-mono h-8 px-2 rounded-lg border border-slate-700 bg-slate-900 text-white"
                    />
                  </div>
                </div>

                {/* Header Layout */}
                <div>
                  <label className="font-semibold text-white block mb-1">
                    Header Layout
                  </label>
                  <select
                    value={config.headerLayout}
                    onChange={(e) =>
                      update("headerLayout", e.target.value as HeaderLayout)
                    }
                    className="w-full text-xs h-9 px-2.5 rounded-lg border border-slate-700 bg-slate-900 text-white"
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
                  </select>
                </div>

                {/* Header Field Toggles */}
                <div className="border border-slate-800 rounded-xl p-3 space-y-2 bg-slate-900/40">
                  <span className="font-semibold text-white block mb-1">
                    Organization Header Details
                  </span>
                  {[
                    { key: "showLogo", label: "Show Company Logo" },
                    {
                      key: "showArabicName",
                      label: "Show Arabic / Secondary Legal Name",
                    },
                    {
                      key: "showTaxId",
                      label: "Show Tax Identification (TRN)",
                    },
                    {
                      key: "showRegistration",
                      label: "Show Commercial Registration (CR)",
                    },
                    {
                      key: "showContactInfo",
                      label: "Show Phone, Email & Address",
                    },
                    { key: "showTagline", label: "Show Company Tagline" },
                  ].map((item) => (
                    <label
                      key={item.key}
                      className="flex items-center gap-2 cursor-pointer text-slate-300 hover:text-white"
                    >
                      <input
                        type="checkbox"
                        checked={
                          Boolean(
                            config[item.key as keyof DocumentTemplateConfig],
                          )
                        }
                        onChange={(e) =>
                          update(
                            item.key as keyof DocumentTemplateConfig,
                            e.target.checked as never,
                          )
                        }
                        className="rounded border-slate-700 bg-slate-800 text-teal-500 focus:ring-teal-500"
                      />
                      <span>{item.label}</span>
                    </label>
                  ))}
                </div>
              </div>
            )}

            {/* TAB 3: TITLES & META */}
            {activeTab === "titles" && (
              <div className="space-y-3.5">
                <div>
                  <label className="font-semibold text-white block mb-1">
                    Document Title Heading
                  </label>
                  <input
                    type="text"
                    value={config.documentTitle}
                    onChange={(e) => update("documentTitle", e.target.value)}
                    placeholder={
                      previewKind === "invoice"
                        ? "TAX INVOICE / BILL"
                        : "QUOTATION / BOQ"
                    }
                    className="w-full text-xs h-9 px-2.5 rounded-lg border border-slate-700 bg-slate-900 text-white"
                  />
                  <p className="text-[10.5px] text-slate-400 mt-1">
                    Custom heading (e.g. "TAX INVOICE", "PROFORMA", "QUOTATION / BOQ", "PROGRESS CLAIM").
                  </p>
                </div>

                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="font-semibold text-white block mb-1">
                      Reference Prefix
                    </label>
                    <input
                      type="text"
                      value={config.referencePrefix}
                      onChange={(e) =>
                        update("referencePrefix", e.target.value)
                      }
                      placeholder="Ref: / QTN- / INV-"
                      className="w-full text-xs h-9 px-2.5 rounded-lg border border-slate-700 bg-slate-900 text-white"
                    />
                  </div>
                  <div>
                    <label className="font-semibold text-white block mb-1">
                      Recipient Prefix
                    </label>
                    <input
                      type="text"
                      value={config.recipientPrefix}
                      onChange={(e) =>
                        update("recipientPrefix", e.target.value)
                      }
                      placeholder="To, / Attn:"
                      className="w-full text-xs h-9 px-2.5 rounded-lg border border-slate-700 bg-slate-900 text-white"
                    />
                  </div>
                </div>

                {/* Recipient Toggles */}
                <div className="border border-slate-800 rounded-xl p-3 space-y-2 bg-slate-900/40">
                  <span className="font-semibold text-white block mb-1">
                    Recipient / Client Details
                  </span>
                  {[
                    {
                      key: "showClientAddress",
                      label: "Show Client Address & Location",
                    },
                    {
                      key: "showClientEmail",
                      label: "Show Client Email Address",
                    },
                    {
                      key: "showProject",
                      label: "Show Project Name / Site Reference",
                    },
                    {
                      key: "showSubject",
                      label: "Show Subject / Scope of Works",
                    },
                  ].map((item) => (
                    <label
                      key={item.key}
                      className="flex items-center gap-2 cursor-pointer text-slate-300 hover:text-white"
                    >
                      <input
                        type="checkbox"
                        checked={
                          Boolean(
                            config[item.key as keyof DocumentTemplateConfig],
                          )
                        }
                        onChange={(e) =>
                          update(
                            item.key as keyof DocumentTemplateConfig,
                            e.target.checked as never,
                          )
                        }
                        className="rounded border-slate-700 bg-slate-800 text-teal-500 focus:ring-teal-500"
                      />
                      <span>{item.label}</span>
                    </label>
                  ))}
                </div>
              </div>
            )}

            {/* TAB 4: TABLE & GRID */}
            {activeTab === "table" && (
              <div className="space-y-3.5">
                <div>
                  <label className="font-semibold text-white block mb-1">
                    Table Header Style
                  </label>
                  <select
                    value={config.tableHeaderStyle}
                    onChange={(e) =>
                      update(
                        "tableHeaderStyle",
                        e.target.value as TableHeaderStyle,
                      )
                    }
                    className="w-full text-xs h-9 px-2.5 rounded-lg border border-slate-700 bg-slate-900 text-white"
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
                  </select>
                </div>

                <div>
                  <label className="font-semibold text-white block mb-1">
                    Grid Borders
                  </label>
                  <select
                    value={config.tableGridStyle}
                    onChange={(e) =>
                      update("tableGridStyle", e.target.value as TableGridStyle)
                    }
                    className="w-full text-xs h-9 px-2.5 rounded-lg border border-slate-700 bg-slate-900 text-white"
                  >
                    <option value="bordered">
                      Fully Bordered (Complete Grid Lines for BOQs)
                    </option>
                    <option value="horizontal">
                      Horizontal Dividers Only
                    </option>
                    <option value="minimal">Minimal (Borderless Cells)</option>
                  </select>
                </div>

                <div>
                  <label className="font-semibold text-white block mb-1">
                    Row Density
                  </label>
                  <select
                    value={config.tableDensity}
                    onChange={(e) =>
                      update("tableDensity", e.target.value as TableDensity)
                    }
                    className="w-full text-xs h-9 px-2.5 rounded-lg border border-slate-700 bg-slate-900 text-white"
                  >
                    <option value="compact">
                      Compact (Dense multi-item BOQs)
                    </option>
                    <option value="standard">Standard Balanced</option>
                    <option value="relaxed">Relaxed Spacious</option>
                  </select>
                </div>

                <div className="border border-slate-800 rounded-xl p-3 space-y-2 bg-slate-900/40">
                  <label className="flex items-center gap-2 cursor-pointer text-slate-300 hover:text-white">
                    <input
                      type="checkbox"
                      checked={config.hideTableHeaders}
                      onChange={(e) =>
                        update("hideTableHeaders", e.target.checked)
                      }
                      className="rounded border-slate-700 bg-slate-800 text-teal-500 focus:ring-teal-500"
                    />
                    <span>
                      Hide Table Headers (For pre-printed letterhead)
                    </span>
                  </label>
                </div>
              </div>
            )}

            {/* TAB 5: TOTALS & TAX */}
            {activeTab === "totals" && (
              <div className="space-y-3.5">
                <div>
                  <label className="font-semibold text-white block mb-1">
                    Totals Presentation
                  </label>
                  <select
                    value={config.totalsStyle}
                    onChange={(e) =>
                      update("totalsStyle", e.target.value as TotalsStyle)
                    }
                    className="w-full text-xs h-9 px-2.5 rounded-lg border border-slate-700 bg-slate-900 text-white"
                  >
                    <option value="boxed">
                      Formal Boxed (Outlined card with distinct total)
                    </option>
                    <option value="inline">
                      Clean Inline (Minimal right-aligned list)
                    </option>
                  </select>
                </div>

                <div className="border border-slate-800 rounded-xl p-3 space-y-2 bg-slate-900/40">
                  <span className="font-semibold text-white block mb-1">
                    Financial Lines Breakdown
                  </span>
                  {[
                    {
                      key: "showSubtotal",
                      label: "Show Subtotal before tax & discounts",
                    },
                    {
                      key: "showTaxBreakdown",
                      label: "Show Tax (TRN / VAT) breakdown",
                    },
                    {
                      key: "showRetention",
                      label:
                        "Show Retention Withholding (Milestone & Subcontracting)",
                    },
                  ].map((item) => (
                    <label
                      key={item.key}
                      className="flex items-center gap-2 cursor-pointer text-slate-300 hover:text-white"
                    >
                      <input
                        type="checkbox"
                        checked={
                          Boolean(
                            config[item.key as keyof DocumentTemplateConfig],
                          )
                        }
                        onChange={(e) =>
                          update(
                            item.key as keyof DocumentTemplateConfig,
                            e.target.checked as never,
                          )
                        }
                        className="rounded border-slate-700 bg-slate-800 text-teal-500 focus:ring-teal-500"
                      />
                      <span>{item.label}</span>
                    </label>
                  ))}
                </div>
              </div>
            )}

            {/* TAB 6: SIGNATURES & STAMPS */}
            {activeTab === "signatures" && (
              <div className="space-y-3.5">
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="font-semibold text-white block mb-1">
                      Notes Heading
                    </label>
                    <input
                      type="text"
                      value={config.notesTitle}
                      onChange={(e) => update("notesTitle", e.target.value)}
                      placeholder="Notes & Remarks"
                      className="w-full text-xs h-9 px-2.5 rounded-lg border border-slate-700 bg-slate-900 text-white"
                    />
                  </div>
                  <div>
                    <label className="font-semibold text-white block mb-1">
                      Terms Heading
                    </label>
                    <input
                      type="text"
                      value={config.termsTitle}
                      onChange={(e) => update("termsTitle", e.target.value)}
                      placeholder="Commercial & Payment Terms"
                      className="w-full text-xs h-9 px-2.5 rounded-lg border border-slate-700 bg-slate-900 text-white"
                    />
                  </div>
                </div>

                <div className="border border-slate-800 rounded-xl p-3 space-y-3 bg-slate-900/40">
                  <label className="flex items-center gap-2 cursor-pointer font-semibold text-white">
                    <input
                      type="checkbox"
                      checked={config.showSignatoryBlock}
                      onChange={(e) =>
                        update("showSignatoryBlock", e.target.checked)
                      }
                      className="rounded border-slate-700 bg-slate-800 text-teal-500 focus:ring-teal-500"
                    />
                    <span>Show Authorized Signatory Line</span>
                  </label>

                  {config.showSignatoryBlock && (
                    <div className="grid grid-cols-2 gap-3 pt-1">
                      <div>
                        <label className="text-slate-400 block mb-1">
                          Signatory Name
                        </label>
                        <input
                          type="text"
                          value={config.signatoryName}
                          onChange={(e) =>
                            update("signatoryName", e.target.value)
                          }
                          placeholder="Authorized Signatory"
                          className="w-full text-xs h-8 px-2.5 rounded-lg border border-slate-700 bg-slate-900 text-white"
                        />
                      </div>
                      <div>
                        <label className="text-slate-400 block mb-1">
                          Signatory Title
                        </label>
                        <input
                          type="text"
                          value={config.signatoryTitle}
                          onChange={(e) =>
                            update("signatoryTitle", e.target.value)
                          }
                          placeholder="Managing Director / Project Director"
                          className="w-full text-xs h-8 px-2.5 rounded-lg border border-slate-700 bg-slate-900 text-white"
                        />
                      </div>
                    </div>
                  )}
                </div>

                <div className="border border-slate-800 rounded-xl p-3 space-y-2 bg-slate-900/40">
                  <label className="flex items-center gap-2 cursor-pointer font-semibold text-white">
                    <input
                      type="checkbox"
                      checked={config.showStampBox}
                      onChange={(e) =>
                        update("showStampBox", e.target.checked)
                      }
                      className="rounded border-slate-700 bg-slate-800 text-teal-500 focus:ring-teal-500"
                    />
                    <span>Show Official Contractor Stamp / Seal Box</span>
                  </label>

                  {config.showStampBox && (
                    <div>
                      <label className="text-slate-400 block mb-1">
                        Stamp Box Label
                      </label>
                      <input
                        type="text"
                        value={config.stampBoxLabel}
                        onChange={(e) =>
                          update("stampBoxLabel", e.target.value)
                        }
                        placeholder="Official Company Stamp"
                        className="w-full text-xs h-8 px-2.5 rounded-lg border border-slate-700 bg-slate-900 text-white"
                      />
                    </div>
                  )}
                </div>

                <div className="border border-slate-800 rounded-xl p-3 bg-slate-900/40">
                  <label className="flex items-center gap-2 cursor-pointer text-slate-300 hover:text-white">
                    <input
                      type="checkbox"
                      checked={config.showBankDetails}
                      onChange={(e) =>
                        update("showBankDetails", e.target.checked)
                      }
                      className="rounded border-slate-700 bg-slate-800 text-teal-500 focus:ring-teal-500"
                    />
                    <span>Show Bank Wire Transfer Details (Invoices)</span>
                  </label>
                </div>
              </div>
            )}
          </div>
        </aside>

        {/* CENTER STAGE: REALISTIC A4 DOCUMENT CANVAS */}
        <main className="flex-1 bg-[#060910] overflow-y-auto p-4 sm:p-8 flex flex-col items-center min-h-0 relative">
          <div className="w-full max-w-[760px] flex items-center justify-between text-slate-500 text-[11px] mb-3 px-1">
            <div className="flex items-center gap-2">
              <span className="w-2 h-2 rounded-full bg-teal-400 animate-pulse" />
              <span className="font-medium text-slate-400">
                Live Document Paper Sheet (A4 Portrait)
              </span>
            </div>
            <div className="text-[10px] text-slate-500">
              Drag sections directly on canvas or in left panel
            </div>
          </div>

          {/* Scalable Container */}
          <div
            style={{
              transform: `scale(${zoomLevel / 100})`,
              transformOrigin: "top center",
              transition: "transform 150ms ease-out",
            }}
            className="w-full max-w-[760px]"
          >
            {/* White A4 Paper Sheet */}
            <div
              className="bg-white text-slate-900 rounded-xl shadow-2xl border border-slate-200/90 p-8 sm:p-12 space-y-6 min-h-[980px] text-[11px] leading-normal font-sans"
              style={{
                fontFamily: "Inter, -apple-system, BlinkMacSystemFont, sans-serif",
              }}
            >
              {/* Dynamic Blocks Rendering in blockOrder sequence */}
              {currentBlockOrder.map((blockId, index) => {
                if (hiddenBlocks.has(blockId)) return null;

                return (
                  <div
                    key={blockId}
                    draggable={true}
                    onDragStart={(e) => handleDragStart(index, e)}
                    onDragOver={(e) => handleDragOver(index, e)}
                    onDrop={(e) => handleDrop(index, e)}
                    className="relative group rounded-lg transition-all hover:ring-2 hover:ring-teal-500/40 p-1.5 -m-1.5 cursor-default"
                  >
                    {/* Hover Pill Bar for Canvas Block */}
                    <div className="absolute -top-3 right-2 opacity-0 group-hover:opacity-100 transition-opacity bg-slate-900 text-white rounded-md shadow-md text-[10px] font-semibold flex items-center gap-1 px-1.5 py-0.5 z-10 pointer-events-auto">
                      <span className="flex items-center gap-1 cursor-grab active:cursor-grabbing text-slate-300">
                        <GripVertical className="h-3 w-3" />
                        <span>{blockId.toUpperCase()}</span>
                      </span>
                      <div className="w-px h-3 bg-slate-700 mx-0.5" />
                      <button
                        type="button"
                        disabled={index === 0}
                        onClick={() => moveBlock(index, "up")}
                        title="Move Up"
                        className="hover:text-teal-400 disabled:opacity-20 cursor-pointer"
                      >
                        ▲
                      </button>
                      <button
                        type="button"
                        disabled={index === currentBlockOrder.length - 1}
                        onClick={() => moveBlock(index, "down")}
                        title="Move Down"
                        className="hover:text-teal-400 disabled:opacity-20 cursor-pointer"
                      >
                        ▼
                      </button>
                    </div>

                    {/* BLOCK 1: HEADER & BRANDING */}
                    {blockId === "header" && (
                      <div className="flex items-start justify-between border-b border-slate-200 pb-4 gap-4">
                        <div className="space-y-1 min-w-0">
                          {config.showLogo && (
                            <div
                              className="w-10 h-10 rounded-lg flex items-center justify-center font-bold text-sm text-white mb-2 shadow-sm"
                              style={{ backgroundColor: config.accentColor }}
                            >
                              {orgName[0]?.toUpperCase() || "S"}
                            </div>
                          )}
                          <div className="font-extrabold text-slate-900 text-base tracking-tight truncate">
                            {orgName}
                          </div>
                          {config.showArabicName && orgArabic && (
                            <div className="text-slate-600 font-medium text-xs dir-rtl">
                              {orgArabic}
                            </div>
                          )}
                          {config.showTagline && orgTagline && (
                            <div className="text-slate-500 text-[10.5px] italic truncate">
                              {orgTagline}
                            </div>
                          )}
                        </div>

                        {config.showContactInfo && (
                          <div className="text-right text-slate-600 space-y-0.5 text-[10px]">
                            <div>{orgAddress}</div>
                            <div>{orgEmail}</div>
                            <div>{orgPhone}</div>
                            {config.showTaxId && orgTaxId && (
                              <div className="font-bold text-slate-800">
                                TRN: {orgTaxId}
                              </div>
                            )}
                            {config.showRegistration && orgCr && (
                              <div className="text-slate-600">CR: {orgCr}</div>
                            )}
                          </div>
                        )}
                      </div>
                    )}

                    {/* BLOCK 2: DOCUMENT DETAILS & META */}
                    {blockId === "meta" && (
                      <div className="flex items-end justify-between pt-1">
                        <div>
                          <div
                            className="font-extrabold text-lg uppercase tracking-wide"
                            style={{ color: config.accentColor }}
                          >
                            {config.documentTitle?.trim() ||
                              (previewKind === "invoice"
                                ? "TAX INVOICE"
                                : "QUOTATION / BOQ")}
                          </div>
                          <div className="text-slate-600 text-xs font-semibold mt-0.5">
                            {config.referencePrefix || "Ref:"}{" "}
                            {previewKind === "invoice" ? "INV-2026-001" : "Q-0001"}
                          </div>
                        </div>
                        <div className="text-right text-[10px] text-slate-600 space-y-0.5">
                          <div>
                            <span className="font-medium text-slate-500">Date:</span> 26 Oct 2026
                          </div>
                          <div>
                            <span className="font-medium text-slate-500">
                              {previewKind === "invoice" ? "Due Date:" : "Valid until:"}
                            </span>{" "}
                            02 Nov 2026
                          </div>
                        </div>
                      </div>
                    )}

                    {/* BLOCK 3: RECIPIENT & CLIENT */}
                    {blockId === "recipient" && (
                      <div className="bg-slate-50/80 rounded-lg p-3 text-[10.5px] space-y-0.5 border border-slate-200/80">
                        <div className="font-bold text-slate-900 text-xs">
                          {config.recipientPrefix ? `${config.recipientPrefix} ` : "To, "}
                          Azizi Developments LLC
                        </div>
                        {config.showClientAddress && (
                          <div className="text-slate-700">
                            Dubai South, Meydan One, Dubai, UAE
                          </div>
                        )}
                        {config.showClientEmail && (
                          <div className="text-slate-500">
                            procurement@azizi.ae · +971 4 456 7890
                          </div>
                        )}
                      </div>
                    )}

                    {/* BLOCK 4: PROJECT & SCOPE */}
                    {blockId === "scope" && (
                      <div className="p-2.5 rounded-lg bg-teal-50/60 border border-teal-200/60 space-y-1 text-[10.5px]">
                        {config.showProject && (
                          <div className="font-bold text-slate-900">
                            Project: Dubai South - Azizi Venice Phase 1
                          </div>
                        )}
                        {config.showSubject && (
                          <div className="text-slate-700 font-medium">
                            Subject: Electrical Sub Contract Works - Cable Tray Installation
                          </div>
                        )}
                        <div className="text-slate-500 text-[10px]">
                          Tender / RFQ Ref: AZ-2026-ELEC-091
                        </div>
                      </div>
                    )}

                    {/* BLOCK 5: LINE ITEMS & BOQ TABLE */}
                    {blockId === "items" && (
                      <div className="border border-slate-300 rounded-lg overflow-hidden">
                        <table className="w-full border-collapse text-[10px]">
                          {!config.hideTableHeaders && (
                            <thead
                              style={{
                                backgroundColor:
                                  config.tableHeaderStyle === "solid"
                                    ? config.accentColor
                                    : config.tableHeaderStyle === "charcoal"
                                      ? "#18181b"
                                      : config.tableHeaderStyle === "subtle"
                                        ? "#f1f5f9"
                                        : "#ffffff",
                                color:
                                  config.tableHeaderStyle === "solid" ||
                                  config.tableHeaderStyle === "charcoal"
                                    ? "#ffffff"
                                    : "#0f172a",
                              }}
                            >
                              <tr
                                className={
                                  config.tableGridStyle !== "minimal"
                                    ? "border-b border-slate-300"
                                    : ""
                                }
                              >
                                <th className="py-2 px-2 text-center font-bold w-9">
                                  S.No.
                                </th>
                                <th className="py-2 px-2 text-left font-bold">
                                  Description
                                </th>
                                <th className="py-2 px-2 text-center font-bold w-16">
                                  Size mm
                                </th>
                                <th className="py-2 px-2 text-center font-bold w-14">
                                  QTY
                                </th>
                                <th className="py-2 px-2 text-center font-bold w-12">
                                  UOM
                                </th>
                                <th className="py-2 px-2 text-right font-bold w-18">
                                  Rate (AED)
                                </th>
                                <th className="py-2 px-2 text-right font-bold w-20">
                                  Amount (AED)
                                </th>
                              </tr>
                            </thead>
                          )}
                          <tbody
                            className={
                              config.tableDensity === "compact"
                                ? "[&_td]:py-1"
                                : config.tableDensity === "relaxed"
                                  ? "[&_td]:py-2.5"
                                  : "[&_td]:py-1.5"
                            }
                          >
                            <tr
                              className={`bg-slate-50/40 ${
                                config.tableGridStyle === "bordered"
                                  ? "border-b border-slate-200 divide-x divide-slate-200"
                                  : config.tableGridStyle === "horizontal"
                                    ? "border-b border-slate-200"
                                    : ""
                              }`}
                            >
                              <td className="px-2 text-center text-slate-500">1</td>
                              <td className="px-2 font-medium text-slate-900">
                                GI CABLE TRAY WITH COVER
                              </td>
                              <td className="px-2 text-center text-slate-600">
                                150 X 50 MM
                              </td>
                              <td className="px-2 text-center text-slate-700">
                                1,000
                              </td>
                              <td className="px-2 text-center text-slate-600">
                                Mtrs
                              </td>
                              <td className="px-2 text-right text-slate-700">
                                23.76
                              </td>
                              <td className="px-2 text-right font-semibold text-slate-900">
                                23,760.00
                              </td>
                            </tr>
                            <tr
                              className={`bg-white ${
                                config.tableGridStyle === "bordered"
                                  ? "border-b border-slate-200 divide-x divide-slate-200"
                                  : config.tableGridStyle === "horizontal"
                                    ? "border-b border-slate-200"
                                    : ""
                              }`}
                            >
                              <td className="px-2 text-center text-slate-500">2</td>
                              <td className="px-2 font-medium text-slate-900">
                                GI CABLE TRAY WITH COVER
                              </td>
                              <td className="px-2 text-center text-slate-600">
                                225 X 50 MM
                              </td>
                              <td className="px-2 text-center text-slate-700">
                                300
                              </td>
                              <td className="px-2 text-center text-slate-600">
                                Mtrs
                              </td>
                              <td className="px-2 text-right text-slate-700">
                                25.92
                              </td>
                              <td className="px-2 text-right font-semibold text-slate-900">
                                7,776.00
                              </td>
                            </tr>
                            <tr
                              className={`bg-slate-50/40 ${
                                config.tableGridStyle === "bordered"
                                  ? "border-b border-slate-200 divide-x divide-slate-200"
                                  : config.tableGridStyle === "horizontal"
                                    ? "border-b border-slate-200"
                                    : ""
                              }`}
                            >
                              <td className="px-2 text-center text-slate-500">3</td>
                              <td className="px-2 font-medium text-slate-900">
                                GI CABLE LADDER HEAVY DUTY
                              </td>
                              <td className="px-2 text-center text-slate-600">
                                300 X 50 MM
                              </td>
                              <td className="px-2 text-center text-slate-700">
                                500
                              </td>
                              <td className="px-2 text-center text-slate-600">
                                Mtrs
                              </td>
                              <td className="px-2 text-right text-slate-700">
                                29.16
                              </td>
                              <td className="px-2 text-right font-semibold text-slate-900">
                                14,580.00
                              </td>
                            </tr>
                          </tbody>
                        </table>
                      </div>
                    )}

                    {/* BLOCK 6: NOTES & REMARKS */}
                    {blockId === "notes" && (
                      <div className="bg-slate-50/70 rounded-lg p-3 border border-slate-200/70 text-[10px] space-y-1">
                        <div className="font-bold text-slate-800">
                          {config.notesTitle || "Notes & Remarks"}
                        </div>
                        <div className="text-slate-600 leading-relaxed">
                          1. All cable tray & ladder materials comply with BS EN 61537 standards.
                          <br />
                          2. Unit rates include supply, delivery to site, scaffolding, and installation as per consultant approval.
                        </div>
                      </div>
                    )}

                    {/* BLOCK 7: PAYMENT TERMS & BANK DETAILS */}
                    {blockId === "terms" && (
                      <div className="bg-slate-50/70 rounded-lg p-3 border border-slate-200/70 text-[10px] space-y-1">
                        <div className="font-bold text-slate-800">
                          {config.termsTitle || "Commercial & Payment Terms"}
                        </div>
                        <div className="text-slate-600 leading-relaxed">
                          1. 30 days from submission of approved monthly progress certificate.
                          <br />
                          2. Validity: 30 days from date of issuance.
                        </div>
                        {config.showBankDetails && (
                          <div className="pt-1.5 border-t border-slate-200 text-slate-700 flex items-center gap-3 text-[9.5px]">
                            <span className="font-semibold">Bank: First Abu Dhabi Bank (FAB)</span>
                            <span>IBAN: AE210330000000000000123</span>
                          </div>
                        )}
                      </div>
                    )}

                    {/* BLOCK 8: FINANCIAL TOTALS */}
                    {blockId === "totals" && (
                      <div className="flex justify-end pt-1">
                        <div
                          className={`w-56 text-[10px] space-y-1.5 ${
                            config.totalsStyle === "boxed"
                              ? "p-3 rounded-lg border border-slate-300 bg-slate-50/80 shadow-xs"
                              : "pl-3 border-l-2 border-slate-200"
                          }`}
                        >
                          {config.showSubtotal && (
                            <div className="flex justify-between text-slate-600">
                              <span>Subtotal:</span>
                              <span className="font-semibold">AED 46,116.00</span>
                            </div>
                          )}
                          {config.showTaxBreakdown && (
                            <div className="flex justify-between text-slate-600">
                              <span>VAT (5%):</span>
                              <span className="font-semibold">+AED 2,305.80</span>
                            </div>
                          )}
                          <div
                            className="flex justify-between font-extrabold text-xs pt-1.5 border-t border-slate-300"
                            style={{ color: config.accentColor }}
                          >
                            <span>Total Quote:</span>
                            <span>AED 48,421.80</span>
                          </div>
                          {config.showRetention && (
                            <div className="flex justify-between text-amber-700 text-[9.5px] font-semibold pt-0.5">
                              <span>Retention Withheld (10%):</span>
                              <span>-AED 4,842.18</span>
                            </div>
                          )}
                        </div>
                      </div>
                    )}

                    {/* BLOCK 9: SIGNATURES & STAMPS */}
                    {blockId === "signatures" && (
                      <div className="pt-3 border-t border-slate-200 flex items-end justify-between">
                        {config.showStampBox ? (
                          <div className="w-24 h-16 border-2 border-slate-300 border-dashed rounded-lg flex flex-col items-center justify-center text-center text-slate-400 text-[8px] p-1 font-semibold">
                            <Stamp className="h-4 w-4 mb-0.5 text-slate-400" />
                            <span>{config.stampBoxLabel || "Official Stamp"}</span>
                          </div>
                        ) : (
                          <div />
                        )}

                        {config.showSignatoryBlock && (
                          <div className="text-right space-y-1">
                            <div className="h-8 flex items-end justify-end">
                              <div className="w-32 border-b border-slate-400 border-dashed" />
                            </div>
                            <div className="font-bold text-slate-900 text-[10px]">
                              {config.signatoryName || "Authorized Signatory"}
                            </div>
                            <div className="text-slate-500 text-[9px]">
                              {config.signatoryTitle || "Managing Director"}
                            </div>
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        </main>
      </div>
    </div>
  );
}
