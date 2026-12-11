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
  clampMark,
  clampOpacity,
  formatPageSelection,
  parsePageSelection,
  type Mark,
  type PageMarks,
  type PerPagePlacements,
  type Placement,
} from "./model";
import { readLocalDocument, readMark, type LocalDocument } from "./files";
import {
  stampPdfDocument,
  stampRasterPages,
  stampedPages,
  type StampScope,
} from "./export";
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
    perPageRef = useRef<PerPagePlacements>({});

  const [doc, setDoc] = useState<{ name: string; pages: number }>(),
    [preview, setPreview] = useState(""),
    [loading, setLoading] = useState(false),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(""),
    [notice, setNotice] = useState(""),
    [scope, setScope] = useState<StampScope>("selected"),
    [customPages, setCustomPages] = useState<number[]>([0]),
    [pageRangeText, setPageRangeText] = useState("1"),
    [pageRangeError, setPageRangeError] = useState(""),
    [perPage, setPerPage] = useState<PerPagePlacements>({}),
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

  const scopeRef = useRef<StampScope>(scope);
  scopeRef.current = scope;
  const switchingPageRef = useRef(false);

  useEffect(() => {
    const subscription = form.watch((values) => {
      if (switchingPageRef.current || scopeRef.current !== "perPage") return;
      const idx = values.pageIndex;
      const s = values.stamp;
      const g = values.signature;
      if (
        typeof idx !== "number" ||
        !s ||
        !g ||
        ![s.x, s.y, s.width, s.height, g.x, g.y, g.width, g.height].every(
          (n) => typeof n === "number" && Number.isFinite(n),
        )
      )
        return;
      const entry: PageMarks = {
        stamp: clampMark(s as Mark),
        signature: clampMark(g as Mark),
      };
      perPageRef.current = { ...perPageRef.current, [idx]: entry };
      setPerPage(perPageRef.current);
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
    setScope("selected");
    setCustomPages([0]);
    setPageRangeText("1");
    setPageRangeError("");
    perPageRef.current = {};
    setPerPage({});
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

  const goToPage = (nextIndex: number) => {
    if (!doc || nextIndex < 0 || nextIndex >= doc.pages) return;
    if (scope === "perPage") {
      const currentValues = form.getValues();
      const saved: PageMarks = {
        stamp: clampMark(currentValues.stamp),
        signature: clampMark(currentValues.signature),
      };
      perPageRef.current = {
        ...perPageRef.current,
        [currentValues.pageIndex]: saved,
      };
      const existing = perPageRef.current[nextIndex];
      const target: PageMarks = existing ?? {
        stamp: { ...saved.stamp, show: false },
        signature: { ...saved.signature, show: false },
      };
      setPerPage(perPageRef.current);
      switchingPageRef.current = true;
      form.reset({
        pageIndex: nextIndex,
        stamp: structuredClone(target.stamp),
        signature: structuredClone(target.signature),
      });
      switchingPageRef.current = false;
      return;
    }
    form.setValue("pageIndex", nextIndex);
  };

  const handleScopeChange = (nextScope: StampScope) => {
    setError("");
    if (nextScope === "perPage") {
      const currentValues = form.getValues();
      const entry: PageMarks = {
        stamp: clampMark(currentValues.stamp),
        signature: clampMark(currentValues.signature),
      };
      perPageRef.current = {
        ...perPageRef.current,
        [currentValues.pageIndex]: entry,
      };
      setPerPage(perPageRef.current);
    } else if (nextScope === "custom" && doc) {
      const valid = customPages.filter((p) => p >= 0 && p < doc.pages);
      const nextPages = valid.length ? valid : [placement.pageIndex];
      setCustomPages(nextPages);
      setPageRangeText(formatPageSelection(nextPages));
      setPageRangeError("");
    }
    setScope(nextScope);
  };

  const updateCustomPages = (next: number[]) => {
    const sorted = [...new Set(next)].sort((a, b) => a - b);
    setCustomPages(sorted);
    setPageRangeText(formatPageSelection(sorted));
    setPageRangeError("");
  };

  const toggleCustomPage = (index: number) => {
    if (customPages.includes(index)) {
      updateCustomPages(customPages.filter((p) => p !== index));
    } else {
      updateCustomPages([...customPages, index]);
    }
  };

  const handleRangeInput = (text: string) => {
    setPageRangeText(text);
    if (!doc) return;
    const { pages, invalid } = parsePageSelection(text, doc.pages);
    setCustomPages(pages);
    setPageRangeError(
      invalid.length
        ? `Invalid page ${invalid.length === 1 ? "entry" : "entries"}: ${invalid.join(", ")} (use 1–${doc.pages}).`
        : "",
    );
  };

  const copyCurrentPageToAll = () => {
    if (!doc) return;
    const currentValues = form.getValues();
    const entry: PageMarks = {
      stamp: clampMark(currentValues.stamp),
      signature: clampMark(currentValues.signature),
    };
    const next: PerPagePlacements = {};
    for (let i = 0; i < doc.pages; i++) {
      next[i] = structuredClone(entry);
    }
    perPageRef.current = next;
    setPerPage(next);
    setNotice(`Copied page ${currentValues.pageIndex + 1} placement to all ${doc.pages} pages.`);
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
    setActiveDrag(key);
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
    const exportScope = scope;
    const resolvedPerPage: PerPagePlacements | undefined =
      exportScope === "perPage"
        ? {
            ...perPageRef.current,
            [values.pageIndex]: {
              stamp: clampMark(values.stamp),
              signature: clampMark(values.signature),
            },
          }
        : undefined;
    const exportOptions =
      exportScope === "custom"
        ? { customPages }
        : exportScope === "perPage"
          ? { perPage: resolvedPerPage }
          : undefined;
    try {
      const stamped = stampedPages(
        src.pages,
        values.pageIndex,
        exportScope,
        exportOptions,
      );
      if (exportScope === "custom" && !stamped.length) {
        setError("Select at least one valid page to export.");
        return;
      }
      const needsStamp =
        exportScope === "perPage"
          ? stamped.some((i) => resolvedPerPage?.[i]?.stamp.show)
          : stamped.length > 0 && values.stamp.show;
      const needsSignature =
        exportScope === "perPage"
          ? stamped.some((i) => resolvedPerPage?.[i]?.signature.show)
          : stamped.length > 0 && values.signature.show;
      if ((needsStamp && !marks.stamp) || (needsSignature && !marks.signature))
        throw Error("Load marks before export.");

      let blob: Blob | undefined;
      if (src.kind === "pdf" && src.sourcePdfBytes) {
        try {
          blob = await stampPdfDocument(
            src.sourcePdfBytes,
            values,
            marks,
            exportScope,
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
        blob = exportOptions
          ? await stampRasterPages(
              pages,
              values,
              marks,
              exportScope,
              exportOptions,
            )
          : await stampRasterPages(pages, values, marks, exportScope);
      }
      if (current()) {
        const { saveLocalPdf } = await import("../../api/render-branded");
        if (current()) {
          await saveLocalPdf(
            blob,
            `Stamped_${src.name.replace(/\.[^.]+$/, "")}.pdf`,
          );
          const summary =
            exportScope === "all"
              ? `all ${src.pages} pages`
              : exportScope === "last"
                ? `the last page (page ${src.pages})`
                : exportScope === "custom" || exportScope === "perPage"
                  ? stamped.length === 0
                    ? "no pages (no marks enabled)"
                    : stamped.length === 1
                      ? `page ${stamped[0]! + 1}`
                      : `pages ${formatPageSelection(stamped)}`
                  : `page ${(stamped[0] ?? values.pageIndex) + 1}`;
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
      description="Apply your official company seal and authorized signature to any PDF or image with 100% private client-side processing."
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
      {!doc ? (
        <div className="stamper-empty-container">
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
              <h2>
                {isDragging
                  ? "Drop document here to load"
                  : "Upload document to stamp"}
              </h2>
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

              {doc.pages > 1 && (
                <>
                  <div className="stamper-pager">
                    <span className="stamper-meta">
                      Page {placement.pageIndex + 1} of {doc.pages}
                    </span>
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
                          placement.pageIndex === doc.pages - 1 ||
                          busy ||
                          loading
                        }
                        onClick={() => goToPage(placement.pageIndex + 1)}
                      >
                        <ChevronRight aria-hidden="true" />
                      </IconButton>
                    </div>
                  </div>
                  <FormField
                    label="Apply to"
                    hint={
                      scope === "selected"
                        ? "Marks are added to the page shown in the preview."
                        : scope === "custom"
                          ? "Marks keep the same relative position and size on selected pages."
                          : scope === "perPage"
                            ? "Navigate pages to position or toggle marks independently per page."
                            : "Marks keep the same relative position and size on every stamped page."
                    }
                  >
                    <Select
                      value={scope}
                      disabled={busy}
                      onChange={(e) =>
                        handleScopeChange(e.target.value as StampScope)
                      }
                    >
                      <option value="selected">
                        This page (page {placement.pageIndex + 1})
                      </option>
                      <option value="custom">Custom pages</option>
                      <option value="perPage">Per-page placement</option>
                      <option value="all">All pages ({doc.pages})</option>
                      <option value="last">Last page (page {doc.pages})</option>
                    </Select>
                  </FormField>

                  {scope === "custom" && (
                    <div className="stamper-page-selection">
                      <Checkbox
                        checked={customPages.includes(placement.pageIndex)}
                        onCheckedChange={() =>
                          toggleCustomPage(placement.pageIndex)
                        }
                        label={`Include page ${placement.pageIndex + 1}`}
                        disabled={busy}
                      />
                      <FormField
                        label="Selected pages"
                        hint={`Enter pages or ranges (1–${doc.pages}), e.g. 1, 3, 5-7`}
                        error={pageRangeError}
                      >
                        <Input
                          type="text"
                          value={pageRangeText}
                          placeholder="e.g. 1, 3, 5-7"
                          disabled={busy}
                          onChange={(e) => handleRangeInput(e.target.value)}
                        />
                      </FormField>
                      {doc.pages <= 12 && (
                        <div
                          className="stamper-page-chips"
                          role="group"
                          aria-label="Toggle pages"
                        >
                          {Array.from({ length: doc.pages }, (_, i) => {
                            const selected = customPages.includes(i);
                            return (
                              <Button
                                key={i}
                                size="xs"
                                variant={selected ? "primary" : "secondary"}
                                aria-pressed={selected}
                                disabled={busy}
                                onClick={() => toggleCustomPage(i)}
                              >
                                {i + 1}
                              </Button>
                            );
                          })}
                        </div>
                      )}
                    </div>
                  )}

                  {scope === "perPage" && (
                    <div className="stamper-page-selection">
                      <p className="stamper-meta">
                        {(() => {
                          const stamped = stampedPages(
                            doc.pages,
                            placement.pageIndex,
                            "perPage",
                            { perPage },
                          );
                          return stamped.length
                            ? `Stamped pages: ${formatPageSelection(stamped)}`
                            : "No pages have active marks yet.";
                        })()}
                      </p>
                      <Button
                        size="sm"
                        variant="secondary"
                        disabled={busy}
                        onClick={copyCurrentPageToAll}
                      >
                        Copy page {placement.pageIndex + 1} to all pages
                      </Button>
                    </div>
                  )}
                </>
              )}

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
                      {scope === "all"
                        ? `Applied on all ${doc.pages} pages`
                        : scope === "last"
                          ? `Applied on the last page (page ${doc.pages})`
                          : scope === "custom"
                            ? customPages.length
                              ? `Applied on ${customPages.length} ${customPages.length === 1 ? "page" : "pages"} (${formatPageSelection(customPages)})`
                              : "No pages selected"
                            : scope === "perPage"
                              ? placement[key].show
                                ? `Shown on page ${placement.pageIndex + 1}`
                                : `Hidden on page ${placement.pageIndex + 1}`
                              : `Applied on page ${placement.pageIndex + 1}`}
                    </span>
                  </div>
                </div>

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
                          {Math.round(clampOpacity(placement[key].opacity) * 100)}%
                        </span>
                      </div>
                      <Input
                        type="range"
                        min="10"
                        max="100"
                        step="5"
                        value={Math.round(clampOpacity(placement[key].opacity) * 100)}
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
                them. Use arrow keys to nudge.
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
                          <span>{key.toUpperCase()}</span>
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
                        {/* design-standard §7 exemption: stamper canvas */}
                        {/* eslint-disable-next-line local/feature-policy */}
                        <button
                          type="button"
                          className="stamp-resize"
                          aria-label={`Resize ${key}`}
                          disabled={busy}
                          onPointerDown={(e) => start(e, key, true)}
                          onPointerMove={move}
                          onPointerUp={stopDrag}
                          onPointerCancel={stopDrag}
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
    </FormPage>
  );
}
