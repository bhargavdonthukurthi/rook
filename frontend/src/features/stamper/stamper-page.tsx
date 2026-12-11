import { useEffect, useRef, useState, type PointerEvent } from "react";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import {
  Badge,
  Button,
  buttonVariants,
  Checkbox,
  DetailPanel,
  FormField,
  IconButton,
  Input,
  InlineAlert,
  RHFCheckbox,
  LoadingState,
  Select,
} from "../../design-system";
import { cn } from "../../design-system/utils";
import { FormPage } from "../../layouts";
import { useWorkspace } from "../../app/workspace-context";
import { useAuth } from "../../auth/provider";
import type { PdfImage } from "../../document-engine";
import {
  defaultPlacement,
  defaultMarkSettings,
  clampMark,
  clampOpacity,
  formatPageSelection,
  markTargetPages,
  parsePageSelection,
  resolveMarkPlacements,
  type Mark,
  type MarkKey,
  type MarkSettings,
  type MarkScope,
  type Placement,
} from "./model";
import { readLocalDocument, readMark, type LocalDocument } from "./files";
import { stampPdfDocument, stampRasterPages, stampedPages } from "./export";
import stampSvg from "./assets/nnt-stamp.svg?raw";
import signSvg from "./assets/sign.svg?raw";
import {
  Stamp,
  FileText,
  ChevronLeft,
  ChevronRight,
  Info,
  GripVertical,
  UploadCloud,
  FileUp,
  PenTool,
  Download,
} from "lucide-react";
import "./stamper.css";

const markSchema = z.object({
  x: z.number().min(0).max(1),
  y: z.number().min(0).max(1),
  width: z.number().min(0.02).max(0.8),
  height: z.number().min(0.02).max(0.8),
  opacity: z.number().min(0.1).max(1).optional(),
  show: z.boolean(),
});

const formSchema = z.object({
  pageIndex: z.number().int().nonnegative(),
  stamp: markSchema,
  signature: markSchema,
});

export default function StamperPage() {
  const { context } = useWorkspace();
  return (
    <Owner
      key={`${context.sessionKey}:${context.generation}:${context.orgId}`}
    />
  );
}

function Owner() {
  const { context } = useWorkspace(),
    { store } = useAuth(),
    source = useRef<LocalDocument | undefined>(undefined),
    controller = useRef(new AbortController()),
    previewController = useRef<AbortController | undefined>(undefined),
    generation = useRef(0),
    active = useRef(false),
    busyRef = useRef(false),
    markGeneration = useRef({ stamp: 0, signature: 0 }),
    pendingMarksRef = useRef({ stamp: true, signature: true }),
    settingsRef = useRef<MarkSettings>(defaultMarkSettings());

  const [doc, setDoc] = useState<{ name: string; pages: number }>(),
    [preview, setPreview] = useState(""),
    [loading, setLoading] = useState(false),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(""),
    [notice, setNotice] = useState(""),
    [settings, setSettings] = useState<MarkSettings>(defaultMarkSettings),
    [activeDrag, setActiveDrag] = useState<"stamp" | "signature" | null>(null),
    [isDragging, setIsDragging] = useState(false),
    [pendingMarks, setPendingMarks] = useState({
      stamp: true,
      signature: true,
    }),
    [marks, setMarks] = useState<{ stamp?: PdfImage; signature?: PdfImage }>(
      {},
    ),
    [markNames, setMarkNames] = useState({
      stamp: "Supplied NNT stamp preset",
      signature: "Supplied NNT signature preset",
    }),
    [urls, setUrls] = useState<{ stamp?: string; signature?: string }>({});

  const form = useForm<Placement>({
      resolver: zodResolver(formSchema),
      defaultValues: structuredClone(defaultPlacement),
    }),
    placement = form.watch();

  const switchingPageRef = useRef(false);

  useEffect(() => {
    const subscription = form.watch((values) => {
      if (switchingPageRef.current) return;
      const idx = values.pageIndex;
      if (typeof idx !== "number") return;
      let next = settingsRef.current;
      for (const key of ["stamp", "signature"] as const) {
        const mark = values[key];
        if (
          next[key].scope !== "perPage" ||
          !mark ||
          typeof mark.x !== "number" ||
          typeof mark.y !== "number" ||
          typeof mark.width !== "number" ||
          typeof mark.height !== "number" ||
          ![mark.x, mark.y, mark.width, mark.height].every(Number.isFinite) ||
          typeof mark.show !== "boolean"
        )
          continue;
        const saved = clampMark({
          x: mark.x,
          y: mark.y,
          width: mark.width,
          height: mark.height,
          opacity: mark.opacity,
          show: mark.show,
        });
        next = {
          ...next,
          [key]: {
            ...next[key],
            perPage: { ...next[key].perPage, [idx]: saved },
          },
        };
      }
      if (next !== settingsRef.current) {
        settingsRef.current = next;
        setSettings(next);
      }
    });
    return () => subscription.unsubscribe();
  }, [form]);

  useEffect(() => {
    active.current = true;
    const request = new AbortController();
    controller.current = request;
    for (const key of ["stamp", "signature"] as const) {
      const version = markGeneration.current[key];
      if (version !== 0) continue;
      void (async () => {
        try {
          const image = await readMark(
            new Blob([key === "stamp" ? stampSvg : signSvg], {
              type: "image/svg+xml",
            }),
            request.signal,
          );
          if (
            !request.signal.aborted &&
            store.isCurrent(context) &&
            markGeneration.current[key] === version
          )
            setMarks((old) => ({ ...old, [key]: image }));
        } catch {
          if (
            !request.signal.aborted &&
            store.isCurrent(context) &&
            markGeneration.current[key] === version
          )
            setError("Default marks could not be loaded. Upload custom marks.");
        } finally {
          if (
            !request.signal.aborted &&
            store.isCurrent(context) &&
            markGeneration.current[key] === version
          ) {
            pendingMarksRef.current[key] = false;
            setPendingMarks({ ...pendingMarksRef.current });
          }
        }
      })();
    }
    return () => {
      active.current = false;
      request.abort();
      previewController.current?.abort();
      source.current?.dispose();
      source.current = undefined;
    };
  }, [store, context]);

  useEffect(() => {
    const next: { stamp?: string; signature?: string } = {};
    for (const k of ["stamp", "signature"] as const) {
      const i = marks[k];
      if (i)
        next[k] = URL.createObjectURL(
          new Blob([new Uint8Array(i.bytes)], {
            type: `image/${i.format === "png" ? "png" : "jpeg"}`,
          }),
        );
    }
    setUrls(next);
    return () => {
      Object.values(next).forEach((u) => URL.revokeObjectURL(u));
    };
  }, [marks]);

  useEffect(() => {
    if (!doc || !source.current) return;
    const currentSource = source.current,
      request = new AbortController();
    previewController.current?.abort();
    previewController.current = request;
    setLoading(true);
    let url = "";
    void currentSource
      .page(placement.pageIndex, 120, request.signal)
      .then((page) => {
        if (
          request.signal.aborted ||
          !active.current ||
          !store.isCurrent(context)
        )
          return;
        url = URL.createObjectURL(
          new Blob([new Uint8Array(page.image.bytes)], { type: "image/png" }),
        );
        setPreview(url);
        setLoading(false);
      })
      .catch(() => {
        if (!request.signal.aborted && active.current) {
          setLoading(false);
          setError("The PDF page could not be rendered.");
        }
      });
    return () => {
      request.abort();
      if (url) URL.revokeObjectURL(url);
    };
  }, [doc, placement.pageIndex, store, context]);

  const current = () =>
    active.current &&
    !controller.current.signal.aborted &&
    store.isCurrent(context);

  const load = async (file: File) => {
    if (busyRef.current) return;
    const version = ++generation.current;
    setLoading(true);
    setError("");
    setNotice("");
    settingsRef.current = defaultMarkSettings();
    setSettings(settingsRef.current);
    setPreview("");
    previewController.current?.abort();
    source.current?.dispose();
    source.current = undefined;
    setDoc(undefined);
    try {
      const next = await readLocalDocument(file, controller.current.signal);
      if (!current() || generation.current !== version) {
        next.dispose();
        return;
      }
      source.current = next;
      switchingPageRef.current = true;
      form.reset(structuredClone(defaultPlacement));
      switchingPageRef.current = false;
      setDoc({ name: next.name, pages: next.pages });
    } catch {
      if (current() && generation.current === version) {
        setLoading(false);
        setError(
          "Unable to read document. Choose a valid PDF, PNG or JPEG within 20 MB, 100 pages and the pixel budget.",
        );
      }
    }
  };

  const goToPage = (nextIndex: number) => {
    if (!doc || nextIndex < 0 || nextIndex >= doc.pages) return;
    const values = form.getValues();
    const nextMark = (key: MarkKey) =>
      settingsRef.current[key].scope === "perPage"
        ? structuredClone(
            settingsRef.current[key].perPage[nextIndex] ?? {
              ...values[key],
              show: false,
            },
          )
        : values[key];
    switchingPageRef.current = true;
    form.reset({
      pageIndex: nextIndex,
      stamp: nextMark("stamp"),
      signature: nextMark("signature"),
    });
    switchingPageRef.current = false;
  };

  const updateSettings = (key: MarkKey, value: MarkSettings[MarkKey]) => {
    settingsRef.current = { ...settingsRef.current, [key]: value };
    setSettings(settingsRef.current);
  };

  const handleScopeChange = (key: MarkKey, nextScope: MarkScope) => {
    setError("");
    if (!doc) return;
    const old = settingsRef.current[key];
    const values = form.getValues();
    if (
      nextScope === "perPage" &&
      !old.seeded &&
      old.scope === "custom" &&
      (old.pageRangeError || !old.customPages.length)
    ) {
      setError(
        `Correct the ${key} page selection before switching to per-page placement.`,
      );
      return;
    }
    let next = { ...old, scope: nextScope };
    if (nextScope === "perPage" && !old.seeded) {
      const perPage = { ...old.perPage };
      for (const page of markTargetPages(old, doc.pages, values.pageIndex)) {
        perPage[page] = structuredClone(clampMark(values[key]));
      }
      next = { ...next, perPage, seeded: true };
    }
    if (nextScope === "custom" && !old.customInitialized) {
      next = {
        ...next,
        customPages: [values.pageIndex],
        pageRangeText: String(values.pageIndex + 1),
        pageRangeError: "",
        customInitialized: true,
      };
    }
    updateSettings(key, next);
    if (nextScope === "perPage") {
      switchingPageRef.current = true;
      form.setValue(
        key,
        structuredClone(
          next.perPage[values.pageIndex] ?? { ...values[key], show: false },
        ),
      );
      switchingPageRef.current = false;
    }
  };

  const updateCustomPages = (key: MarkKey, next: number[]) => {
    const sorted = [...new Set(next)].sort((a, b) => a - b);
    updateSettings(key, {
      ...settingsRef.current[key],
      customPages: sorted,
      pageRangeText: formatPageSelection(sorted),
      pageRangeError: sorted.length ? "" : "Select at least one page.",
    });
  };

  const toggleCustomPage = (key: MarkKey, index: number) => {
    const { customPages } = settingsRef.current[key];
    if (customPages.includes(index)) {
      updateCustomPages(
        key,
        customPages.filter((p) => p !== index),
      );
    } else {
      updateCustomPages(key, [...customPages, index]);
    }
  };

  const handleRangeInput = (key: MarkKey, text: string) => {
    if (!doc) return;
    const { pages, invalid } = parsePageSelection(text, doc.pages);
    updateSettings(key, {
      ...settingsRef.current[key],
      pageRangeText: text,
      customPages: pages,
      pageRangeError: invalid.length
        ? `Invalid page ${invalid.length === 1 ? "entry" : "entries"}: ${invalid.join(", ")} (use 1–${doc.pages}).`
        : pages.length
          ? ""
          : "Select at least one page.",
    });
  };

  const copyCurrentPageToAll = (key: MarkKey) => {
    if (!doc) return;
    const currentValues = form.getValues();
    const next: Record<number, Mark> = {};
    for (let i = 0; i < doc.pages; i++) {
      next[i] = structuredClone(clampMark(currentValues[key]));
    }
    updateSettings(key, { ...settingsRef.current[key], perPage: next });
    setNotice(
      `Copied ${key} placement from page ${currentValues.pageIndex + 1} to all ${doc.pages} pages.`,
    );
  };

  const pickMark = async (key: "stamp" | "signature", file: File) => {
    if (busyRef.current) return;
    const version = ++markGeneration.current[key];
    pendingMarksRef.current[key] = true;
    setPendingMarks({ ...pendingMarksRef.current });
    const latest = () => current() && markGeneration.current[key] === version;
    try {
      const image = await readMark(file, controller.current.signal);
      if (latest()) {
        setMarks((old) => ({ ...old, [key]: image }));
        setMarkNames((old) => ({
          ...old,
          [key]: `Custom ${key}: ${file.name}`,
        }));
        form.setValue(`${key}.show`, true);
        setError("");
      }
    } catch {
      if (latest())
        setError(
          "Unable to read mark. Use a valid bounded PNG, JPEG or inert SVG within 5 MB.",
        );
    } finally {
      if (latest()) {
        pendingMarksRef.current[key] = false;
        setPendingMarks({ ...pendingMarksRef.current });
      }
    }
  };

  const setMark = (key: "stamp" | "signature", next: Mark) =>
    form.setValue(key, clampMark(next), { shouldDirty: true });

  const drag = useRef<
    | {
        key: "stamp" | "signature";
        x: number;
        y: number;
        mark: Mark;
        width: number;
        height: number;
      }
    | undefined
  >(undefined);

  const start = (
    event: PointerEvent<HTMLButtonElement>,
    key: "stamp" | "signature",
  ) => {
    if (busyRef.current) return;
    const canvas = event.currentTarget
      .closest(".stamp-canvas")!
      .getBoundingClientRect();
    drag.current = {
      key,
      x: event.clientX,
      y: event.clientY,
      mark: form.getValues(key),
      width: canvas.width,
      height: canvas.height,
    };
    setActiveDrag(key);
    event.currentTarget.setPointerCapture(event.pointerId);
  };

  const move = (event: PointerEvent<HTMLButtonElement>) => {
    const d = drag.current;
    if (!d || !event.currentTarget.hasPointerCapture(event.pointerId)) return;
    const dx = (event.clientX - d.x) / d.width,
      dy = (event.clientY - d.y) / d.height;
    setMark(d.key, { ...d.mark, x: d.mark.x + dx, y: d.mark.y + dy });
  };

  const stopDrag = () => {
    drag.current = undefined;
    setActiveDrag(null);
  };

  const exportPdf = async (values: Placement) => {
    if (
      busyRef.current ||
      !source.current ||
      pendingMarksRef.current.stamp ||
      pendingMarksRef.current.signature
    )
      return;
    busyRef.current = true;
    setBusy(true);
    setError("");
    setNotice("");
    const src = source.current;
    const invalid = (["stamp", "signature"] as const).find(
      (key) =>
        values[key].show &&
        settingsRef.current[key].scope === "custom" &&
        (settingsRef.current[key].pageRangeError ||
          !settingsRef.current[key].customPages.length),
    );
    try {
      if (invalid) {
        setError(`Correct the ${invalid} page selection before exporting.`);
        return;
      }
      const resolvedPerPage = resolveMarkPlacements(
        settingsRef.current,
        values,
        src.pages,
      );
      const exportOptions = { perPage: resolvedPerPage };
      const stamped = stampedPages(
        src.pages,
        values.pageIndex,
        "perPage",
        exportOptions,
      );
      const needsStamp = stamped.some((i) => resolvedPerPage[i]?.stamp.show);
      const needsSignature = stamped.some(
        (i) => resolvedPerPage[i]?.signature.show,
      );
      if ((needsStamp && !marks.stamp) || (needsSignature && !marks.signature))
        throw Error("Load marks before export.");

      let blob: Blob | undefined;
      if (src.kind === "pdf" && src.sourcePdfBytes) {
        try {
          blob = await stampPdfDocument(
            src.sourcePdfBytes,
            values,
            marks,
            "perPage",
            exportOptions,
          );
        } catch {
          blob = undefined;
        }
      }
      if (!blob) {
        const pages = [];
        for (let i = 0; i < src.pages; i++) {
          if (!current()) return;
          pages.push(
            await src.page(
              i,
              150,
              controller.current.signal,
              src.kind === "pdf" ? "jpeg" : undefined,
            ),
          );
        }
        blob = await stampRasterPages(
          pages,
          values,
          marks,
          "perPage",
          exportOptions,
        );
      }
      if (current()) {
        const { saveLocalPdf } = await import("../../api/render-branded");
        if (current()) {
          await saveLocalPdf(
            blob,
            `Stamped_${src.name.replace(/\.[^.]+$/, "")}.pdf`,
          );
          const summary =
            stamped.length === 0
              ? "no pages (no marks enabled)"
              : stamped.length === 1
                ? `page ${stamped[0]! + 1}`
                : stamped.length === src.pages
                  ? `all ${src.pages} pages`
                  : `pages ${formatPageSelection(stamped)}`;
          setNotice(
            `Stamped PDF download requested. Marks were applied to ${summary}.`,
          );
        }
      }
    } catch {
      if (current())
        setError(
          "Unable to export stamped PDF. The document and marks remain available for local retry.",
        );
    } finally {
      busyRef.current = false;
      if (current()) setBusy(false);
    }
  };

  const handleDragOver = (e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    if (!busy) setIsDragging(true);
  };

  const handleDragLeave = (e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setIsDragging(false);
  };

  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setIsDragging(false);
    if (busy) return;
    const file = e.dataTransfer.files?.[0];
    if (file) void load(file);
  };

  return (
    <FormPage
      title="Doc Stamper & Signer"
      description="Position your stamp and signature, choose their pages, and export a PDF. Files stay on this device."
      wide
      onSubmit={form.handleSubmit(exportPdf)}
      saveActions={
        doc ? (
          <>
            {/* Export feedback sits next to the Export button, not at the end of the page. */}
            {notice && <InlineAlert tone="success">{notice}</InlineAlert>}
            <Button
              type="submit"
              variant="primary"
              pending={busy}
              disabled={
                !doc || loading || pendingMarks.stamp || pendingMarks.signature
              }
            >
              <Download aria-hidden="true" />
              Export stamped PDF
            </Button>
          </>
        ) : null
      }
    >
      {error && <InlineAlert tone="error">{error}</InlineAlert>}
      {!doc && loading ? (
        <LoadingState label="Loading document" />
      ) : !doc ? (
        <div className="stamper-empty-container">
          <div className="stamper-workflow-intro">
            <div>
              <span className="stamper-section-header">Start a document</span>
              <h2>Prepare your document for signing</h2>
              <p className="stamper-meta">
                Upload a document, position your marks, then choose which pages
                receive each one.
              </p>
            </div>
            <span className="stamper-privacy-note">
              Private · processed locally
            </span>
          </div>
          <div
            onDragOver={handleDragOver}
            onDragLeave={handleDragLeave}
            onDrop={handleDrop}
            className={cn("stamper-dropzone", isDragging && "is-dragging")}
          >
            <Input
              type="file"
              accept="application/pdf,image/png,image/jpeg"
              disabled={busy}
              aria-label="Upload document"
              className="stamper-dropzone-input"
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f) void load(f);
                e.target.value = "";
              }}
            />
            <div className="stamper-dropzone-body">
              <span className="stamper-dropzone-icon">
                <UploadCloud aria-hidden="true" />
              </span>
              <h3>
                {isDragging
                  ? "Drop document here to load"
                  : "Upload document to stamp"}
              </h3>
              <p>
                Drag and drop any PDF or image document from your computer, or
                click to browse.
              </p>
              <span className={buttonVariants({ variant: "primary" })}>
                <FileUp aria-hidden="true" />
                Select document file
              </span>
              <div className="stamper-formats">
                <Badge>PDF</Badge>
                <Badge>PNG</Badge>
                <Badge>JPEG</Badge>
                <span>Max 20 MB · Up to 100 pages</span>
              </div>
            </div>
          </div>

          <section aria-labelledby="stamper-configured-marks">
            <div className="stamper-marks-header">
              <h2
                id="stamper-configured-marks"
                className="stamper-section-header"
              >
                Configured marks
              </h2>
              <span className="stamper-meta">Applied to uploaded document</span>
            </div>
            <div className="stamper-mark-cards">
              {(
                [
                  ["stamp", "Company stamp", Stamp],
                  ["signature", "Authorized signature", PenTool],
                ] as const
              ).map(([key, title, Icon]) => (
                <div className="stamper-mark-card" key={key}>
                  <div className="stamper-mark-identity">
                    <span className="stamper-mark-icon">
                      <Icon aria-hidden="true" />
                    </span>
                    <div className="stamper-mark-text">
                      <span className="stamper-mark-title">{title}</span>
                      <span className="stamper-meta">{markNames[key]}</span>
                    </div>
                  </div>
                  {pendingMarks[key] ? (
                    <span className="stamper-meta" role="status">
                      Loading {key} selection…
                    </span>
                  ) : (
                    <label
                      className="stamper-replace"
                      htmlFor={`stamper-replace-${key}`}
                    >
                      Replace
                      <Input
                        id={`stamper-replace-${key}`}
                        type="file"
                        accept="image/png,image/jpeg,image/svg+xml"
                        disabled={busy}
                        aria-label={`Upload custom ${key}`}
                        className="sr-only"
                        onChange={(e) => {
                          const f = e.target.files?.[0];
                          if (f) void pickMark(key, f);
                          e.target.value = "";
                        }}
                      />
                    </label>
                  )}
                </div>
              ))}
            </div>
          </section>
        </div>
      ) : (
        <div className="stamper-split-layout">
          <div className="stamper-sidebar">
            <DetailPanel
              title="Document"
              actions={
                <span className="stamper-meta">
                  {doc.pages} {doc.pages === 1 ? "page" : "pages"}
                </span>
              }
            >
              <div className="stamper-doc-badge">
                <FileText aria-hidden="true" />
                <div className="stamper-mark-text">
                  <p className="stamper-doc-name">{doc.name}</p>
                  <p className="stamper-meta">
                    Page {placement.pageIndex + 1} of {doc.pages}
                  </p>
                </div>
              </div>

              <FormField
                label="Upload document"
                hint="Select another document file"
              >
                <Input
                  type="file"
                  accept="application/pdf,image/png,image/jpeg"
                  disabled={busy}
                  onChange={(e) => {
                    const f = e.target.files?.[0];
                    if (f) void load(f);
                    e.target.value = "";
                  }}
                />
              </FormField>
            </DetailPanel>

            {(
              [
                [
                  "stamp",
                  "Company stamp",
                  "Show stamp",
                  Stamp,
                  "Stamp size",
                  "Stamp opacity",
                ],
                [
                  "signature",
                  "Signature",
                  "Show signature",
                  PenTool,
                  "Signature size",
                  "Signature opacity",
                ],
              ] as const
            ).map(([key, title, showLabel, Icon, sizeLabel, opacityLabel]) => (
              <DetailPanel
                key={key}
                title={title}
                actions={
                  <RHFCheckbox
                    control={form.control}
                    name={`${key}.show`}
                    label={showLabel}
                    disabled={busy}
                  />
                }
              >
                <div className="stamper-mark-summary">
                  <span className={`stamper-mark-icon is-${key}`}>
                    <Icon aria-hidden="true" />
                  </span>
                  <div className="stamper-mark-text">
                    <p className="stamper-mark-title">{markNames[key]}</p>
                    <span className="stamper-meta">
                      {!placement[key].show
                        ? "Hidden on this page"
                        : markTargetPages(
                              settings[key],
                              doc.pages,
                              placement.pageIndex,
                            ).includes(placement.pageIndex)
                          ? "Included on this page"
                          : "Not applied on this page"}
                    </span>
                  </div>
                </div>

                {doc.pages > 1 && (
                  <>
                    <FormField
                      label={`${title} pages`}
                      hint={
                        settings[key].scope === "perPage"
                          ? "Edit this mark independently on each page."
                          : "The same position and size are used on all selected pages."
                      }
                    >
                      <Select
                        value={settings[key].scope}
                        disabled={busy}
                        onChange={(e) =>
                          handleScopeChange(key, e.target.value as MarkScope)
                        }
                      >
                        <option value="selected">
                          Current page ({placement.pageIndex + 1})
                        </option>
                        <option value="all">All pages ({doc.pages})</option>
                        <option value="custom">Selected pages</option>
                        <option value="last">Last page ({doc.pages})</option>
                        <option value="perPage">
                          Independent per-page placement
                        </option>
                      </Select>
                    </FormField>
                    {settings[key].scope === "custom" && (
                      <div className="stamper-page-selection">
                        <Checkbox
                          checked={settings[key].customPages.includes(
                            placement.pageIndex,
                          )}
                          onCheckedChange={() =>
                            toggleCustomPage(key, placement.pageIndex)
                          }
                          label={`Include page ${placement.pageIndex + 1} for ${key}`}
                          disabled={busy}
                        />
                        <FormField
                          label={`${title} selected pages`}
                          hint={`Pages or ranges (1–${doc.pages}), e.g. 1, 3, 5-7`}
                          error={settings[key].pageRangeError}
                        >
                          <Input
                            type="text"
                            value={settings[key].pageRangeText}
                            placeholder="e.g. 1, 3, 5-7"
                            disabled={busy}
                            onChange={(e) =>
                              handleRangeInput(key, e.target.value)
                            }
                          />
                        </FormField>
                        {doc.pages <= 12 && (
                          <div
                            className="stamper-page-chips"
                            role="group"
                            aria-label={`Choose ${title.toLowerCase()} pages`}
                          >
                            {Array.from({ length: doc.pages }, (_, i) => (
                              <Button
                                key={i}
                                size="xs"
                                variant={
                                  settings[key].customPages.includes(i)
                                    ? "primary"
                                    : "secondary"
                                }
                                aria-pressed={settings[
                                  key
                                ].customPages.includes(i)}
                                disabled={busy}
                                onClick={() => toggleCustomPage(key, i)}
                              >
                                {i + 1}
                              </Button>
                            ))}
                          </div>
                        )}
                      </div>
                    )}
                    {settings[key].scope === "perPage" && (
                      <div className="stamper-page-selection">
                        <p className="stamper-meta">
                          {markTargetPages(
                            settings[key],
                            doc.pages,
                            placement.pageIndex,
                          ).length
                            ? `Pages: ${formatPageSelection(markTargetPages(settings[key], doc.pages, placement.pageIndex))}`
                            : "No pages have this mark enabled."}
                        </p>
                        <Button
                          size="sm"
                          variant="secondary"
                          disabled={busy}
                          onClick={() => copyCurrentPageToAll(key)}
                        >
                          Copy {key} on page {placement.pageIndex + 1} to all
                          pages
                        </Button>
                      </div>
                    )}
                  </>
                )}

                {pendingMarks[key] && (
                  <p role="status" className="stamper-meta">
                    Loading {key} selection…
                  </p>
                )}

                <FormField
                  label={`Upload custom ${key}`}
                  hint="Vector SVG, PNG, or JPEG"
                >
                  <Input
                    type="file"
                    accept="image/png,image/jpeg,image/svg+xml"
                    disabled={busy}
                    onChange={(e) => {
                      const f = e.target.files?.[0];
                      if (f) void pickMark(key, f);
                      e.target.value = "";
                    }}
                  />
                </FormField>

                {placement[key].show && (
                  <>
                    <div className="stamper-slider">
                      <div className="stamper-slider-heading">
                        <span>{sizeLabel}</span>
                        <span className="stamper-slider-value">
                          {Math.round(placement[key].width * 100)}%
                        </span>
                      </div>
                      <Input
                        type="range"
                        min="4"
                        max="50"
                        step="1"
                        value={Math.round(placement[key].width * 100)}
                        aria-label={sizeLabel}
                        disabled={busy}
                        onChange={(e) => {
                          const val = Number(e.target.value) / 100;
                          setMark(key, {
                            ...placement[key],
                            width: val,
                            height: val,
                          });
                        }}
                        className={`stamper-range stamper-range-${key}`}
                      />
                    </div>
                    <div className="stamper-slider">
                      <div className="stamper-slider-heading">
                        <span>{opacityLabel}</span>
                        <span className="stamper-slider-value">
                          {Math.round(
                            clampOpacity(placement[key].opacity) * 100,
                          )}
                          %
                        </span>
                      </div>
                      <Input
                        type="range"
                        min="10"
                        max="100"
                        step="5"
                        value={Math.round(
                          clampOpacity(placement[key].opacity) * 100,
                        )}
                        aria-label={opacityLabel}
                        disabled={busy}
                        onChange={(e) => {
                          const val = Number(e.target.value) / 100;
                          setMark(key, {
                            ...placement[key],
                            opacity: val,
                          });
                        }}
                        className={`stamper-range stamper-range-${key}`}
                      />
                    </div>
                  </>
                )}
              </DetailPanel>
            ))}

            <div className="stamper-tip-box">
              <Info aria-hidden="true" />
              <span>
                Drag the Stamp or Signature markers on the page to position
                them. Use the size controls to resize and arrow keys to nudge.
              </span>
            </div>

            {/* Percent coordinates are the keyboard and screen-reader alternative to dragging. */}
            <details className="stamper-advanced-coordinates">
              <summary>Fine-tune coordinates & sizing (%)</summary>
              <div className="stamper-advanced-body">
                <p id="stamp-keyboard-help" className="stamper-meta">
                  Focus a mark and use arrow keys to move. Hold Shift for larger
                  steps. Use + / − to resize, or the width and height controls
                  below.
                </p>
                {(["stamp", "signature"] as const).map((key) => (
                  <fieldset key={key} disabled={busy} className="field-stack">
                    <legend className="stamper-fieldset-title">
                      {key === "stamp" ? "Stamp" : "Signature"} placement
                    </legend>
                    <div className="form-grid">
                      {(["x", "y", "width", "height"] as const).map((field) => (
                        <FormField key={field} label={`${key} ${field} (%)`}>
                          <Input
                            type="number"
                            min={
                              field === "width" || field === "height" ? 2 : 0
                            }
                            max={
                              field === "width" || field === "height" ? 80 : 100
                            }
                            step="any"
                            value={
                              Math.round(placement[key][field] * 10000) / 100
                            }
                            onChange={(e) =>
                              setMark(key, {
                                ...placement[key],
                                [field]: Number(e.target.value) / 100,
                              })
                            }
                          />
                        </FormField>
                      ))}
                      <FormField label={`${key} opacity (%)`}>
                        <Input
                          type="number"
                          min={10}
                          max={100}
                          step="1"
                          value={Math.round(
                            clampOpacity(placement[key].opacity) * 100,
                          )}
                          onChange={(e) =>
                            setMark(key, {
                              ...placement[key],
                              opacity: Number(e.target.value) / 100,
                            })
                          }
                        />
                      </FormField>
                    </div>
                  </fieldset>
                ))}
              </div>
            </details>
          </div>

          {/* Canvas area. */}
          <section className="stamper-preview" aria-label="Document preview">
            <div className="stamper-preview-heading">
              <div>
                <h2>Document preview</h2>
                <p className="stamper-meta">
                  Page {placement.pageIndex + 1} of {doc.pages} · Drag marks to
                  position
                </p>
              </div>
              {doc.pages > 1 && (
                <div className="stamper-pager-buttons">
                  <IconButton
                    label="Previous page"
                    variant="secondary"
                    disabled={placement.pageIndex === 0 || busy || loading}
                    onClick={() => goToPage(placement.pageIndex - 1)}
                  >
                    <ChevronLeft aria-hidden="true" />
                  </IconButton>
                  <IconButton
                    label="Next page"
                    variant="secondary"
                    disabled={
                      placement.pageIndex === doc.pages - 1 || busy || loading
                    }
                    onClick={() => goToPage(placement.pageIndex + 1)}
                  >
                    <ChevronRight aria-hidden="true" />
                  </IconButton>
                </div>
              )}
            </div>
            <div className="stamp-canvas-wrapper">
              {loading && <LoadingState label="Rendering document preview" />}
              {preview && !loading && (
                <div
                  className="stamp-canvas"
                  role="group"
                  aria-label={`Stamp placement on page ${placement.pageIndex + 1}`}
                >
                  <img
                    className="stamp-background"
                    src={preview}
                    alt={`Document page ${placement.pageIndex + 1}`}
                  />
                  {(["stamp", "signature"] as const)
                    .filter((key) => placement[key].show && urls[key])
                    .map((key) => {
                      const mark = placement[key];
                      const markOpacity = clampOpacity(mark.opacity);
                      const previewOpacity =
                        activeDrag === key
                          ? Math.min(markOpacity, 0.7)
                          : markOpacity;
                      return (
                        <div
                          key={key}
                          className={cn(
                            `stamp-mark stamp-mark-${key}`,
                            mark.y < 0.05 && "is-near-top",
                            !markTargetPages(
                              settings[key],
                              doc.pages,
                              placement.pageIndex,
                            ).includes(placement.pageIndex) &&
                              "is-preview-only",
                          )}
                          style={{
                            left: `${mark.x * 100}%`,
                            top: `${mark.y * 100}%`,
                            width: `${mark.width * 100}%`,
                            height: `${mark.height * 100}%`,
                          }}
                        >
                          <div className={`stamp-handle-badge ${key}`}>
                            <GripVertical aria-hidden="true" />
                            <span>
                              {key.toUpperCase()}
                              {!markTargetPages(
                                settings[key],
                                doc.pages,
                                placement.pageIndex,
                              ).includes(placement.pageIndex)
                                ? " · PREVIEW ONLY"
                                : ""}
                            </span>
                          </div>
                          {/* design-standard §7 exemption: stamper canvas */}
                          {/* eslint-disable-next-line local/feature-policy */}
                          <button
                            type="button"
                            className="stamp-drag"
                            aria-label={`Move ${key}`}
                            aria-describedby="stamp-keyboard-help"
                            disabled={busy}
                            onPointerDown={(e) => start(e, key)}
                            onPointerMove={move}
                            onPointerUp={stopDrag}
                            onPointerCancel={stopDrag}
                            onLostPointerCapture={stopDrag}
                            onKeyDown={(e) => {
                              if (
                                ![
                                  "ArrowLeft",
                                  "ArrowRight",
                                  "ArrowUp",
                                  "ArrowDown",
                                  "+",
                                  "-",
                                ].includes(e.key)
                              )
                                return;
                              e.preventDefault();
                              const step = e.shiftKey ? 0.05 : 0.01;
                              setMark(
                                key,
                                e.key === "+" || e.key === "-"
                                  ? {
                                      ...mark,
                                      width:
                                        mark.width +
                                        (e.key === "+" ? step : -step),
                                      height:
                                        mark.height +
                                        (e.key === "+" ? step : -step),
                                    }
                                  : {
                                      ...mark,
                                      x:
                                        mark.x +
                                        (e.key === "ArrowLeft"
                                          ? -step
                                          : e.key === "ArrowRight"
                                            ? step
                                            : 0),
                                      y:
                                        mark.y +
                                        (e.key === "ArrowUp"
                                          ? -step
                                          : e.key === "ArrowDown"
                                            ? step
                                            : 0),
                                    },
                              );
                            }}
                          >
                            <img
                              src={urls[key]}
                              alt={key}
                              style={{ opacity: previewOpacity }}
                            />
                          </button>
                        </div>
                      );
                    })}
                </div>
              )}
            </div>
          </section>
        </div>
      )}
    </FormPage>
  );
}
