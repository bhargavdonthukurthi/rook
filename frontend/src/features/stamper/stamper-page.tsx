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
import { FormPage, FormSection } from "../../layouts";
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
  return (
    <FormPage
      title="Document stamper & signer"
      description="Local files only. Preview at 120 DPI; raster PDF export at 150 DPI. Marks apply only to the selected page."
      onSubmit={form.handleSubmit(exportPdf)}
      saveActions={
        <Button
          type="submit"
          pending={busy}
          disabled={
            !doc || loading || pendingMarks.stamp || pendingMarks.signature
          }
        >
          Export stamped PDF
        </Button>
      }
    >
      <FormSection title="Document">
        <FormField
          label="Upload document"
          hint="PDF, PNG or JPEG · 20 MB · 100 pages · 60 million total export pixels"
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
        {doc && (
          <p>
            {doc.name} · Page {placement.pageIndex + 1} of {doc.pages}
          </p>
        )}
        {doc && doc.pages > 1 && (
          <div className="page-actions">
            <Button
              variant="secondary"
              disabled={placement.pageIndex === 0 || busy || loading}
              onClick={() =>
                form.setValue("pageIndex", placement.pageIndex - 1)
              }
            >
              Previous page
            </Button>
            <Button
              variant="secondary"
              disabled={
                placement.pageIndex === doc.pages - 1 || busy || loading
              }
              onClick={() =>
                form.setValue("pageIndex", placement.pageIndex + 1)
              }
            >
              Next page
            </Button>
          </div>
        )}
      </FormSection>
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
                  className="stamp-mark"
                  style={{
                    left: `${mark.x * 100}%`,
                    top: `${mark.y * 100}%`,
                    width: `${mark.width * 100}%`,
                    height: `${mark.height * 100}%`,
                  }}
                >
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
      <p id="stamp-keyboard-help">
        Focus a mark and use arrow keys to move. Hold Shift for larger steps.
        Use + / − to resize, or the width and height controls below.
      </p>
      {(["stamp", "signature"] as const).map((key) => (
        <FormSection
          key={key}
          title={key === "stamp" ? "Company stamp" : "Signature"}
        >
          <p>{markNames[key]}</p>
          {pendingMarks[key] && <p role="status">Loading {key} selection…</p>}
          <RHFCheckbox
            control={form.control}
            name={`${key}.show`}
            label={`Show ${key}`}
            disabled={busy}
          />
          <FormField label={`Upload custom ${key}`}>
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
          <fieldset disabled={busy}>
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
        </FormSection>
      ))}
      {notice && <InlineAlert>{notice}</InlineAlert>}
      {error && <InlineAlert tone="error">{error}</InlineAlert>}
    </FormPage>
  );
}
