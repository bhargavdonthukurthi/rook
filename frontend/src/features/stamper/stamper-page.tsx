import { useEffect, useRef, useState, type PointerEvent } from "react";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import {
  Button,
  FormField,
  Input,
  InlineAlert,
  RHFCheckbox,
  LoadingState,
} from "../../design-system";
import { FormPage } from "../../layouts";
import { useWorkspace } from "../../app/workspace-context";
import { useAuth } from "../../auth/provider";
import type { PdfImage } from "../../document-engine";
import {
  defaultPlacement,
  clampMark,
  type Mark,
  type Placement,
} from "./model";
import { readLocalDocument, readMark, type LocalDocument } from "./files";
import { stampRasterPages } from "./export";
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
    pendingMarksRef = useRef({ stamp: true, signature: true });

  const [doc, setDoc] = useState<{ name: string; pages: number }>(),
    [preview, setPreview] = useState(""),
    [loading, setLoading] = useState(false),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(""),
    [notice, setNotice] = useState(""),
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
      form.reset(structuredClone(defaultPlacement));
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
        resize: boolean;
        width: number;
        height: number;
      }
    | undefined
  >(undefined);

  const start = (
    event: PointerEvent<HTMLButtonElement>,
    key: "stamp" | "signature",
    resize = false,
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
      resize,
      width: canvas.width,
      height: canvas.height,
    };
    event.currentTarget.setPointerCapture(event.pointerId);
  };

  const move = (event: PointerEvent<HTMLButtonElement>) => {
    const d = drag.current;
    if (!d || !event.currentTarget.hasPointerCapture(event.pointerId)) return;
    const dx = (event.clientX - d.x) / d.width,
      dy = (event.clientY - d.y) / d.height;
    setMark(
      d.key,
      d.resize
        ? { ...d.mark, width: d.mark.width + dx, height: d.mark.height + dy }
        : { ...d.mark, x: d.mark.x + dx, y: d.mark.y + dy },
    );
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
    const src = source.current;
    try {
      if (
        (values.stamp.show && !marks.stamp) ||
        (values.signature.show && !marks.signature)
      )
        throw Error("Load marks before export.");
      const pages = [];
      for (let i = 0; i < src.pages; i++) {
        if (!current()) return;
        pages.push(await src.page(i, 150, controller.current.signal));
      }
      const blob = await stampRasterPages(pages, values, marks);
      if (current()) {
        const { saveLocalPdf } = await import("../../api/render-branded");
        if (current()) {
          await saveLocalPdf(
            blob,
            `Stamped_${src.name.replace(/\.[^.]+$/, "")}.pdf`,
          );
          setNotice(
            "Stamped PDF download requested. Only the selected page contains marks.",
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
      description="Apply your official company seal and authorized signature to any PDF or image with 100% private client-side processing."
      onSubmit={form.handleSubmit(exportPdf)}
      saveActions={
        doc ? (
          <Button
            type="submit"
            variant="primary"
            pending={busy}
            disabled={
              !doc || loading || pendingMarks.stamp || pendingMarks.signature
            }
            className="gap-2 font-semibold shadow-xs"
          >
            <Download className="h-4 w-4" />
            <span>Export stamped PDF</span>
          </Button>
        ) : null
      }
    >
      {!doc ? (
        /* CLEAN PROFESSIONAL EMPTY STATE WORKSPACE */
        <div className="stamper-empty-container">
          {/* Interactive Drag & Drop Area */}
          <div
            onDragOver={handleDragOver}
            onDragLeave={handleDragLeave}
            onDrop={handleDrop}
            className={`stamper-dropzone group ${isDragging ? "is-dragging" : ""}`}
          >
            {/* Native input linked to "Upload document" */}
            <input
              id="stamper-main-upload"
              type="file"
              accept="application/pdf,image/png,image/jpeg"
              disabled={busy}
              aria-label="Upload document"
              className="absolute inset-0 w-full h-full opacity-0 cursor-pointer z-20"
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f) void load(f);
                e.target.value = "";
              }}
            />

            {/* Hidden label for accessibility & tests */}
            <label htmlFor="stamper-main-upload" className="sr-only">
              Upload document
            </label>

            {/* Visual Dropzone Content */}
            <div className="flex flex-col items-center justify-center pointer-events-none">
              <div className="stamper-dropzone-icon">
                <UploadCloud className="h-8 w-8" />
              </div>

              <h2 className="text-lg sm:text-xl font-bold text-foreground tracking-tight mb-1.5">
                {isDragging ? "Drop document here to load" : "Upload Document to Stamp"}
              </h2>

              <p className="text-xs sm:text-sm text-muted-foreground max-w-md mb-5 leading-relaxed">
                Drag and drop any PDF or image document from your computer, or click to browse.
              </p>

              <div className="inline-flex items-center gap-2 px-4 py-2 rounded-lg text-xs font-semibold bg-brand text-white shadow-xs group-hover:bg-brand-hover transition-colors">
                <FileUp className="h-4 w-4" />
                <span>Select Document File</span>
              </div>

              <div className="flex items-center gap-2 mt-5 text-[11px] text-muted-foreground flex-wrap justify-center">
                <span className="px-2 py-0.5 rounded-md bg-surface-subtle border border-border/60 font-mono font-medium">
                  PDF
                </span>
                <span className="px-2 py-0.5 rounded-md bg-surface-subtle border border-border/60 font-mono font-medium">
                  PNG
                </span>
                <span className="px-2 py-0.5 rounded-md bg-surface-subtle border border-border/60 font-mono font-medium">
                  JPEG
                </span>
                <span className="text-muted-foreground/60">·</span>
                <span>Max 20 MB · Up to 100 pages</span>
              </div>
            </div>
          </div>

          {/* Configured Endorsement Marks */}
          <div className="space-y-3 pt-1">
            <div className="flex items-center justify-between pb-1 border-b border-border/60">
              <span className="text-xs font-bold uppercase tracking-wider text-muted-foreground">
                Configured Marks
              </span>
              <span className="text-[11px] text-muted-foreground">
                Applied to uploaded document
              </span>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              {/* Company Stamp Card */}
              <div className="flex items-center justify-between gap-3 p-3 rounded-xl border border-border bg-surface text-xs">
                <div className="flex items-center gap-2.5 min-w-0">
                  <div className="w-8 h-8 rounded-lg bg-surface-subtle border border-border text-foreground flex items-center justify-center shrink-0">
                    <Stamp className="h-4 w-4 text-muted-foreground" />
                  </div>
                  <div className="min-w-0">
                    <span className="font-semibold text-foreground block truncate">
                      Company Stamp
                    </span>
                    <span className="text-muted-foreground text-[11px] truncate block">
                      {markNames.stamp}
                    </span>
                  </div>
                </div>

                {pendingMarks.stamp ? (
                  <span className="text-[11px] text-muted-foreground" role="status">
                    Loading stamp selection…
                  </span>
                ) : (
                  <label className="text-[11px] font-medium text-brand hover:text-brand-hover cursor-pointer shrink-0">
                    Replace
                    <input
                      type="file"
                      accept="image/png,image/jpeg,image/svg+xml"
                      disabled={busy}
                      aria-label="Upload custom stamp"
                      className="sr-only"
                      onChange={(e) => {
                        const f = e.target.files?.[0];
                        if (f) void pickMark("stamp", f);
                        e.target.value = "";
                      }}
                    />
                  </label>
                )}
              </div>

              {/* Authorized Signature Card */}
              <div className="flex items-center justify-between gap-3 p-3 rounded-xl border border-border bg-surface text-xs">
                <div className="flex items-center gap-2.5 min-w-0">
                  <div className="w-8 h-8 rounded-lg bg-surface-subtle border border-border text-foreground flex items-center justify-center shrink-0">
                    <PenTool className="h-4 w-4 text-muted-foreground" />
                  </div>
                  <div className="min-w-0">
                    <span className="font-semibold text-foreground block truncate">
                      Authorized Signature
                    </span>
                    <span className="text-muted-foreground text-[11px] truncate block">
                      {markNames.signature}
                    </span>
                  </div>
                </div>

                {pendingMarks.signature ? (
                  <span className="text-[11px] text-muted-foreground" role="status">
                    Loading signature selection…
                  </span>
                ) : (
                  <label className="text-[11px] font-medium text-brand hover:text-brand-hover cursor-pointer shrink-0">
                    Replace
                    <input
                      type="file"
                      accept="image/png,image/jpeg,image/svg+xml"
                      disabled={busy}
                      aria-label="Upload custom signature"
                      className="sr-only"
                      onChange={(e) => {
                        const f = e.target.files?.[0];
                        if (f) void pickMark("signature", f);
                        e.target.value = "";
                      }}
                    />
                  </label>
                )}
              </div>
            </div>
          </div>
        </div>
      ) : (
        /* ACTIVE DOCUMENT WORKSPACE */
        <div className="stamper-split-layout">
          {/* Left Sidebar Control Panel */}
          <div className="stamper-sidebar">
            {/* 1. Document Info & Page Navigator */}
            <div className="space-y-3">
              <div className="flex items-center justify-between">
                <span className="stamper-section-header">Document</span>
                <span className="text-[11px] font-semibold text-muted-foreground">
                  {doc.pages} {doc.pages === 1 ? "page" : "pages"}
                </span>
              </div>

              <div className="stamper-doc-badge">
                <FileText className="h-5 w-5 text-brand shrink-0" />
                <div className="min-w-0 flex-1">
                  <p className="text-xs font-bold text-foreground truncate">
                    {doc.name}
                  </p>
                  <p className="text-[11px] text-muted-foreground">
                    Page {placement.pageIndex + 1} of {doc.pages}
                  </p>
                </div>
              </div>

              {doc.pages > 1 && (
                <div className="flex items-center justify-between pt-1">
                  <span className="text-xs font-medium text-muted-foreground">
                    Page {placement.pageIndex + 1} of {doc.pages}
                  </span>
                  <div className="flex items-center gap-1.5">
                    <Button
                      variant="secondary"
                      size="sm"
                      disabled={placement.pageIndex === 0 || busy || loading}
                      onClick={() =>
                        form.setValue("pageIndex", placement.pageIndex - 1)
                      }
                      title="Previous page"
                    >
                      <ChevronLeft className="h-3.5 w-3.5" />
                    </Button>
                    <Button
                      variant="secondary"
                      size="sm"
                      disabled={
                        placement.pageIndex === doc.pages - 1 || busy || loading
                      }
                      onClick={() =>
                        form.setValue("pageIndex", placement.pageIndex + 1)
                      }
                      title="Next page"
                    >
                      <ChevronRight className="h-3.5 w-3.5" />
                    </Button>
                  </div>
                </div>
              )}

              <div className="pt-1">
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
                    className="file:mr-2 file:py-1 file:px-2.5 file:rounded-md file:border-0 file:text-xs file:font-semibold file:bg-surface-subtle file:text-foreground hover:file:bg-surface-subtle/80 cursor-pointer text-xs text-muted-foreground border border-border rounded-lg p-1 bg-surface w-full block"
                  />
                </FormField>
              </div>
            </div>

            <div className="border-t border-border" />

            {/* 2. Company Stamp Section */}
            <div className="space-y-3">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-1.5">
                  <div className="w-2 h-2 rounded-full bg-red-500" />
                  <span className="stamper-section-header">Company Stamp</span>
                </div>
                <RHFCheckbox
                  control={form.control}
                  name="stamp.show"
                  label="Show stamp"
                  disabled={busy}
                />
              </div>

              <div className="flex items-center gap-2 p-2 rounded-lg bg-surface-subtle border border-border/60">
                <div className="w-8 h-8 rounded bg-red-500/10 border border-red-500/20 text-red-600 flex items-center justify-center shrink-0">
                  <Stamp className="h-4 w-4" />
                </div>
                <div className="min-w-0 flex-1">
                  <p className="text-xs font-semibold text-foreground truncate">
                    {markNames.stamp}
                  </p>
                  <span className="text-[10px] text-muted-foreground">
                    Applied on page {placement.pageIndex + 1}
                  </span>
                </div>
              </div>

              {pendingMarks.stamp && (
                <p role="status" className="text-xs text-brand font-medium">
                  Loading stamp selection…
                </p>
              )}

              <FormField label="Upload custom stamp" hint="Vector SVG, PNG, or JPEG">
                <Input
                  type="file"
                  accept="image/png,image/jpeg,image/svg+xml"
                  disabled={busy}
                  onChange={(e) => {
                    const f = e.target.files?.[0];
                    if (f) void pickMark("stamp", f);
                    e.target.value = "";
                  }}
                  className="file:mr-2 file:py-1 file:px-2.5 file:rounded-md file:border-0 file:text-xs file:font-semibold file:bg-red-500/10 file:text-red-600 hover:file:bg-red-500/20 cursor-pointer text-xs text-muted-foreground border border-border rounded-lg p-1 bg-surface w-full block"
                />
              </FormField>

              {placement.stamp.show && (
                <div className="space-y-1.5 pt-1">
                  <div className="flex items-center justify-between text-xs font-semibold">
                    <span className="text-foreground">Stamp Size</span>
                    <span className="font-mono text-muted-foreground">
                      {Math.round(placement.stamp.width * 100)}%
                    </span>
                  </div>
                  <input
                    type="range"
                    min="4"
                    max="50"
                    step="1"
                    value={Math.round(placement.stamp.width * 100)}
                    aria-label="Stamp size"
                    disabled={busy}
                    onChange={(e) => {
                      const val = Number(e.target.value) / 100;
                      setMark("stamp", {
                        ...placement.stamp,
                        width: val,
                        height: val,
                      });
                    }}
                    className="w-full accent-red-500 h-1.5 bg-surface-subtle rounded-lg cursor-pointer"
                  />
                </div>
              )}
            </div>

            <div className="border-t border-border" />

            {/* 3. Signature Section */}
            <div className="space-y-3">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-1.5">
                  <div className="w-2 h-2 rounded-full bg-emerald-500" />
                  <span className="stamper-section-header">Signature</span>
                </div>
                <RHFCheckbox
                  control={form.control}
                  name="signature.show"
                  label="Show signature"
                  disabled={busy}
                />
              </div>

              <div className="flex items-center gap-2 p-2 rounded-lg bg-surface-subtle border border-border/60">
                <div className="w-8 h-8 rounded bg-emerald-500/10 border border-emerald-500/20 text-emerald-600 flex items-center justify-center shrink-0">
                  <PenTool className="h-4 w-4" />
                </div>
                <div className="min-w-0 flex-1">
                  <p className="text-xs font-semibold text-foreground truncate">
                    {markNames.signature}
                  </p>
                  <span className="text-[10px] text-muted-foreground">
                    Applied on page {placement.pageIndex + 1}
                  </span>
                </div>
              </div>

              {pendingMarks.signature && (
                <p role="status" className="text-xs text-brand font-medium">
                  Loading signature selection…
                </p>
              )}

              <FormField label="Upload custom signature" hint="Vector SVG, PNG, or JPEG">
                <Input
                  type="file"
                  accept="image/png,image/jpeg,image/svg+xml"
                  disabled={busy}
                  onChange={(e) => {
                    const f = e.target.files?.[0];
                    if (f) void pickMark("signature", f);
                    e.target.value = "";
                  }}
                  className="file:mr-2 file:py-1 file:px-2.5 file:rounded-md file:border-0 file:text-xs file:font-semibold file:bg-emerald-500/10 file:text-emerald-600 hover:file:bg-emerald-500/20 cursor-pointer text-xs text-muted-foreground border border-border rounded-lg p-1 bg-surface w-full block"
                />
              </FormField>

              {placement.signature.show && (
                <div className="space-y-1.5 pt-1">
                  <div className="flex items-center justify-between text-xs font-semibold">
                    <span className="text-foreground">Signature Size</span>
                    <span className="font-mono text-muted-foreground">
                      {Math.round(placement.signature.width * 100)}%
                    </span>
                  </div>
                  <input
                    type="range"
                    min="4"
                    max="50"
                    step="1"
                    value={Math.round(placement.signature.width * 100)}
                    aria-label="Signature size"
                    disabled={busy}
                    onChange={(e) => {
                      const val = Number(e.target.value) / 100;
                      setMark("signature", {
                        ...placement.signature,
                        width: val,
                        height: val,
                      });
                    }}
                    className="w-full accent-emerald-500 h-1.5 bg-surface-subtle rounded-lg cursor-pointer"
                  />
                </div>
              )}
            </div>

            {/* Helper Tip Box */}
            <div className="stamper-tip-box">
              <Info className="h-4 w-4 shrink-0 text-brand mt-0.5" />
              <span>
                Drag the red Stamp or green Signature anywhere on the document to position them! Use arrow keys to nudge.
              </span>
            </div>

            {/* Advanced Percent Coordinates for Keyboard & Screen Reader Accessibility */}
            <details className="stamper-advanced-coordinates border border-border/80 rounded-lg p-2.5 bg-surface-subtle/40">
              <summary className="text-xs font-semibold text-muted-foreground hover:text-foreground cursor-pointer">
                Fine-tune coordinates & sizing (%)
              </summary>
              <div className="mt-3 space-y-4">
                <p id="stamp-keyboard-help" className="text-xs text-muted-foreground">
                  Focus a mark and use arrow keys to move. Hold Shift for larger steps.
                  Use + / − to resize, or the width and height controls below.
                </p>
                {(["stamp", "signature"] as const).map((key) => (
                  <fieldset key={key} disabled={busy} className="space-y-2">
                    <span className="text-xs font-bold capitalize text-foreground">
                      {key} placement:
                    </span>
                    <div className="form-grid">
                      {(["x", "y", "width", "height"] as const).map((field) => (
                        <FormField key={field} label={`${key} ${field} (%)`}>
                          <Input
                            type="number"
                            min={field === "width" || field === "height" ? 2 : 0}
                            max={field === "width" || field === "height" ? 80 : 100}
                            step="any"
                            value={Math.round(placement[key][field] * 10000) / 100}
                            onChange={(e) =>
                              setMark(key, {
                                ...placement[key],
                                [field]: Number(e.target.value) / 100,
                              })
                            }
                          />
                        </FormField>
                      ))}
                    </div>
                  </fieldset>
                ))}
              </div>
            </details>
          </div>

          {/* Right Canvas Area */}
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
                    return (
                      <div
                        key={key}
                        className={`stamp-mark stamp-mark-${key}`}
                        style={{
                          left: `${mark.x * 100}%`,
                          top: `${mark.y * 100}%`,
                          width: `${mark.width * 100}%`,
                          height: `${mark.height * 100}%`,
                        }}
                      >
                        <div className={`stamp-handle-badge ${key}`}>
                          <GripVertical className="h-2.5 w-2.5" />
                          <span>{key.toUpperCase()}</span>
                        </div>
                        <button
                          type="button"
                          className="stamp-drag"
                          aria-label={`Move ${key}`}
                          aria-describedby="stamp-keyboard-help"
                          disabled={busy}
                          onPointerDown={(e) => start(e, key)}
                          onPointerMove={move}
                          onPointerUp={() => {
                            drag.current = undefined;
                          }}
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
                                      mark.width + (e.key === "+" ? step : -step),
                                    height:
                                      mark.height + (e.key === "+" ? step : -step),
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
                          <img src={urls[key]} alt={key} />
                        </button>
                        <button
                          type="button"
                          className="stamp-resize"
                          aria-label={`Resize ${key}`}
                          disabled={busy}
                          onPointerDown={(e) => start(e, key, true)}
                          onPointerMove={move}
                          onPointerUp={() => {
                            drag.current = undefined;
                          }}
                          onKeyDown={(e) => {
                            if (
                              ![
                                "ArrowLeft",
                                "ArrowRight",
                                "ArrowUp",
                                "ArrowDown",
                              ].includes(e.key)
                            )
                              return;
                            e.preventDefault();
                            setMark(key, {
                              ...mark,
                              width:
                                mark.width +
                                (e.key === "ArrowRight"
                                  ? 0.01
                                  : e.key === "ArrowLeft"
                                    ? -0.01
                                    : 0),
                              height:
                                mark.height +
                                (e.key === "ArrowDown"
                                  ? 0.01
                                  : e.key === "ArrowUp"
                                    ? -0.01
                                    : 0),
                            });
                          }}
                        >
                          ↔
                        </button>
                      </div>
                    );
                  })}
              </div>
            )}
          </div>
        </div>
      )}
      {notice && <InlineAlert>{notice}</InlineAlert>}
      {error && <InlineAlert tone="error">{error}</InlineAlert>}
    </FormPage>
  );
}
