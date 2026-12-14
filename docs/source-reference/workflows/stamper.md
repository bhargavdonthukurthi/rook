# Local PDF stamping

## Scope and access

The stamper is a client-side workflow gated by the `doc_stamper` module in the
workspace route. The route and UI import no stamper-specific backend API
adapter, and the export path saves a local PDF. The inspected flow does not
upload the source or stamped PDF to the server.

## Inputs and placement

The browser accepts PDF, PNG, or JPEG source documents up to 20 MiB. PDFs are
limited to 100 pages and a total 60-million-pixel export budget; each rendered
page is also checked against a 16-million-pixel bound. Raster marks accept PNG,
JPEG, or SVG up to 5 MiB. Raster dimensions are checked before full decode;
mark dimensions are resampled to a maximum 1,200-pixel edge. SVG is restricted
to a sanitized inert subset.

Stamp and signature placement uses normalized page coordinates. Each mark can
target the selected page, a custom list/range, individual configured pages,
all pages, or the last page. Page ranges are entered as 1-based user values
and converted to zero-based indices for rendering. Marks are clamped to 2%-80%
of page dimensions and opacity to the supported range.

For source PDFs, export preserves original PDF page content and overlays the
marks. For raster input, export creates a new PDF from rasterized pages. The
UI keeps the operation local and reports a download result or a retryable
error; it does not persist the mark setup as a server record in the inspected
flow.

## Evidence

- [Stamper page](../../../frontend/src/features/stamper/stamper-page.tsx),
  [input validation and local document reader](../../../frontend/src/features/stamper/files.ts),
  [page selection and mark constraints](../../../frontend/src/features/stamper/model.ts),
  and [PDF stamping export](../../../frontend/src/features/stamper/export.ts).
- Existing [stamper tests](../../../frontend/src/features/stamper/stamper.test.tsx),
  [scope tests](../../../frontend/src/features/stamper/stamper-scope.test.tsx),
  and [export tests](../../../frontend/src/features/stamper/export.test.ts).