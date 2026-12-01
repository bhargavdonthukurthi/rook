# Document Engine: Scope Boundaries & Invariants

This document outlines the strict system boundaries for the Document Engine and Template Studio in the Rook / SoloHQ repository, distinguishing what is in-scope from adjacent systems that must not be touched or confused with it.

---

## 1. Core In-Scope Systems

The Document Engine specification ([`docs/document-engine-spec.md`](file:///home/bhargav/Documents/GitHub/rook/docs/document-engine-spec.md)) directly extends and modifies these components:

* **`frontend/src/document-engine/`**:
  - Low-level PDF rendering and geometry primitives (`renderer.ts`, `table-layout.ts`, `text-shaping.ts`, `browser-text-shaper.ts`, `types.ts`).
  - Core entry points: `renderPdf(spec)` and `mergePdfs(sources)` in `index.ts`.
  - Off-main-thread rendering (`render-client.ts`, `render-worker.ts`, `render-handler.ts`, `render-protocol.ts`, `worker-text-shaper.ts`, `canvas-text-shaper.ts`): a pure-compute Web Worker over bytes the caller already fetched; it never fetches, never touches tenant state and has the main-thread engine as its fallback (see the engine README, "Rendering off the main thread").
* **`frontend/src/features/documents/templates/`**:
  - The 2D Template Studio UI (`template-editor-page.tsx`, `template-gallery-page.tsx`, `studio/*`, `dnd/*`, `canvas/*`).
  - The AST and schema definitions (`types/template-schema.ts`).
  - The deterministic arithmetic formula parser (`formula-engine.ts`).
  - HTML allowlist sanitizer (`canvas/sanitize-html.ts`).
  - Built-in starter presets (`template-designs.ts`).
  - Converter from AST to low-level engine spec (`schema-to-pdf.ts`).
* **`backend/app/document_templates.py` & `routes_document_templates.py`**:
  - REST endpoints under `/api/v1/organizations/{org_id}/document-templates`.
  - Database table `document_templates` (CRUD, optimistic locking via `version`, default template management).
* **`backend/app/storage.py`**:
  - OCI Object Storage client for pre-authenticated request URLs (storing and fetching rendered PDF binaries).
* **`backend/app/migrations.py`**:
  - Additive migrations for template version history, document assets, and asynchronous render jobs.

---

## 2. Explicitly Out-of-Scope Systems (DO NOT TOUCH)

The following systems exist in this codebase and share terms like "document", "template", "engine", or "PDF", but are **completely independent** from the Document Engine:

| Module / Path | What It Actually Is | Invariant & Rule for Agents |
| :--- | :--- | :--- |
| **`employee_documents`**<br>`backend/app/domain.py`<br>`frontend/src/features/employees/` | An HR compliance feature that uploads scans of employee passports, visas, and Emirates IDs, and tracks renewal expiry dates. | **DO NOT TOUCH.** This is employee HR record storage, NOT a customer document template. Do not alter schemas, endpoints, or tables for this feature. |
| **`import-engine/`**<br>`frontend/src/import-engine/` | A client-side Web Worker spreadsheet parser using `exceljs` and `fflate` for bulk importing inventory items and customers. | **DO NOT TOUCH.** Even though it is co-located next to `document-engine/`, it is an independent import subsystem. |
| **`features/stamper/`**<br>`frontend/src/features/stamper/` | The "Doc Stamper" interactive utility for placing visual SVG/PNG company stamps or signatures on uploaded PDFs. | **DO NOT TOUCH.** It only calls `mergePdfs` from the engine as a consumer. Its workflow and UI are independent. |
| **`lib/services/pdf_service.dart`**<br>Legacy Flutter codebase (`lib/`) | The legacy 2,456-line Dart PDF generator for mobile/desktop Flutter clients. | **DO NOT TOUCH.** The Document Engine overhaul targets the React web frontend (`frontend/`) and FastAPI backend (`backend/`). Do not audit, modify, or port Dart code. |
| **Business Calculation Engines**<br>`backend/app/sales.py`<br>`frontend/src/features/payroll/` | Authoritative domain business rules for payroll deductions, sales tax withholding, retention accounting, and invoice balances. | **DO NOT TOUCH.** The Document Engine performs display-level calculations and formatting only; it must never recompute authoritative domain financial metrics. |

---

## 3. Core Architectural Invariants

1. **PDF Output Only**: The output format is strictly PDF. HTML is for internal intermediate rendering and live browser preview only. No DOCX, no external engines.
2. **Immutable Snapshot Guarantee**: Creating a document copies the template's canvas layout snapshot into `documents.meta_json`. Editing or deleting a template must **never** alter previously generated documents.
3. **Tenant Isolation**: Every query and storage key must be scoped by `org_id`.
4. **MIT-Licensed & Native Primitives**: Tiptap core and MIT-licensed extensions only. No paid `@tiptap-pro/*` packages.

## 4. Layout report

The engine also reports where it drew things: `renderPdfWithLayout` returns the PDF bytes and a `PdfLayoutReport` (`frontend/src/document-engine/layout-report.ts`: page sizes and `block` / `row` / `table_row` / `header` / `title` / `footer` rectangles in points from the page's top-left). It is a side output of the same layout loop, never a second layout pass, so the editor's clickable regions cannot disagree with the PDF and the PDF bytes are unchanged by it. Blocks take part through the optional `sourceId` / `rowId` on `PdfBlock` (design block and row ids, set by `schemaToPdfBlocks`; never drawn, never persisted). The report holds geometry and design ids only: no document text, money or personal data, so it is safe to keep next to the Blob in the editor's state and is dropped with it on an organization switch like the PDF itself.
