# Document Engine: Technical Specification (reconciled with repo reality)

## A. Decisions already made
1. Output is PDF only. No DOCX, no Carbone. HTML is an internal intermediate and in-browser preview only.
2. Tiptap core and MIT-licensed packages only. No @tiptap-pro/*, no Tiptap Pages. "Word-like" means Word-style toolbar and formatting on a page-width canvas with a custom page-break node and optional margin guides. Real pagination happens in the renderer; the existing PDF Preview shows it. Verify each Tiptap package's license before use.
3. Repo conventions beat this spec. Where they conflict (DB engine, id types, org_id vs tenant_id, object storage, job mechanism, route naming), follow the repo and report the conflict. PostgreSQL/JSONB, Celery/Redis, S3, UUIDs are defaults to verify, not facts.
4. Extend, do not duplicate: reuse the existing document_templates and documents tables, Template Studio, TemplateLayoutSchema v2, renderer, formula engine, sanitizer and routes (/api/v1/organizations/{org_id}/document-templates).
5. Keep the guarantee: using a template or design copies it into the document; template edits never change existing documents. Existing document types (quotes, invoices, payment applications, 9 HR letters, payslips, receipts A5/80mm, client statements, stamper) keep working until parity tests pass.
6. Keep business calculations (payroll, tax, accounting) in their source modules. The engine may do display-level calculations only and must never silently recompute authoritative values.

## B. Repo facts from a prior audit (re-verify before relying)
React frontend; Template Studio stores TemplateLayoutSchema v2 (rows, columns, 14 blocks, pageConfig with marginsMm, brandConfig) validated by Zod. Variables are {{key}} regex over 27 hardcoded keys. Conditionals are only a boolean `visible`. Rendering is pdf-lib on the browser main thread; table pagination, header repeat and cell merges work; Arabic is rasterized to PNG. FastAPI backend stores uploaded PDF bytes only (no server rendering). OCI Object Storage keys prefixed {org_id}/. document_templates (schema_json TEXT, version = optimistic lock only, no history); documents hold a frozen snapshot in meta_json (16 KB cap; templates capped at 64 KB). Sanitizer is a browser DOMParser allowlist stripping all attributes. Tests: pdftotext assertions only. UI: gallery with built-in read-only "Designs", "6 of 100 templates" cap, editor with Add/Outline/Document tabs, PDF Preview, Signers & Fields. Known gaps: no per-element typography/spacing control; "No content specified." placeholder in the blank template.

## C. Architecture

### C1. Universal document schema (independent of Tiptap)
Versioned, validated, with migration functions. Pydantic models on FastAPI, matching TypeScript types (Zod) on React; contracts kept in sync by a test. Units: millimetres (matches existing marginsMm).
  DocumentTemplate { id, orgId, name, categoryId?, schemaVersion, page, letterhead?, content, rendering }
  PageConfiguration { size: A4|A3|A5|LETTER|CUSTOM, orientation, width?, height?, marginsMm{top,bottom,left,right} }
  LetterheadConfiguration { assetId, locked, firstPageAssetId?, subsequentPageAssetId?, backgroundMode: all_pages|first_page_only|custom, scaleMode: contain|cover|stretch, contentOffsetsMm{top,bottom,left,right} }
  RenderingConfiguration { repeatTableHeaders, defaultFont?, pageNumbering? }
  DocumentContent = { type:"blocks", layout: TemplateLayoutSchema v2 migrated losslessly }
                  | { type:"word", tiptapJson }
                  | { type:"visual", components: LayoutComponent[] }
  LayoutComponent { id, type, position{x,y}, size{w,h}, styles, properties, locked?, z }
The renderer consumes a normalized document model, never editor state or raw Tiptap JSON. Server validates all Tiptap JSON against an allowlisted node/mark schema; never trust client JSON. Existing v2 templates must load and render unchanged.

### C2. Tiptap (word mode)
Start from: StarterKit, Underline, TextStyle, Color, Highlight, TextAlign, Link, Image, Table/TableRow/TableCell/TableHeader (MIT), Placeholder, CharacterCount. Verify font-family/size support without paid packages.
Custom extensions:
  VariableNode (inline atom): { path, label, dataType, format?, fallback? }, shown as a token.
  DynamicTableNode: { dataSource, columns[{key,label,width?,format?,alignment?}], repeatHeader, preventRowSplit }
  ConditionalBlockNode: { condition{field, operator, value?} }
  CalculatedFieldNode: predefined operations plus formatting.
  PageBreakNode, SignatureNode (name, designation, signature image or placeholder, date, stamp area).
Header/footer, page layout and letterhead live in the document-level schema, not as Tiptap nodes. RTL and per-paragraph direction must be verified, not assumed.

### C3. Component registry
Central registry: { type, label, category, defaultProperties, validate, editorComponent, visualComponent, htmlRenderer, supportedBindings }. New components register without editing the core engine. Renderers depend on normalized data and registry definitions, not on editor state. Keep a capability matrix showing which components each mode supports; no component is "supported" until tested.

### C4. Data binding
  VariableDefinition { path, label, category, dataType, required, formatOptions? }
  DocumentDataProvider { module, getDocumentData(recordId, orgId) }
Each SaaS module (quotes, invoices, payment applications, letters, payslips, receipts, statements) registers a provider, its variables and its collections; no business variables hardcoded in the editor. Support nested paths, null handling, fallbacks, date/currency/number formatting, booleans, collections (rows expand from data; no fixed row counts), restricted expression evaluator for conditions and calculations. No eval, no Function. Keep {{key}} legacy syntax working.

### C5. Rendering pipeline
Schema validator -> data resolver -> normalized document model -> HTML renderer -> PDF engine -> letterhead composer -> final PDF. The PDF engine is decided by the Stage 1 spike: (A) extended pdf-lib engine, (B) server-side Playwright/Chromium, or hybrid. Print CSS with exact page size, background printing, font loading (Latin and Arabic), margins, page numbers.

### C6. Letterhead and PDF background
On upload: validate type and size, inspect page sizes and count, generate preview images, store the ORIGINAL PDF unmodified, store metadata, make it available to templates. Composition: render content on a transparent layer with the correct page size, then overlay onto the original letterhead page, preserving the letterhead as vector. Handle page size mismatches, rotation, CropBox/MediaBox, first-page vs later-page rules, multi-page letterheads, content offsets. Never mutate the stored asset. Candidates: pypdf on the server, or pdf-lib page embedding on the client. Verify both.
Known risk: pypdf merge_page modifies a page in place. If one background page object is reused across output pages, content from earlier pages can accumulate. Create a fresh background page per output page and test a 1-page letterhead with 3-page content.

### C7. Pagination
Page breaks, keep-with-next headings, keep-together blocks, avoid row splits, repeating table headers, page numbers, headers/footers, multi-page backgrounds. Do not rely only on CSS break-inside; evaluate a paged-media library if CSS is insufficient (verify license). Pagination logic stays separate from Tiptap's editing model. Test long documents and large tables.

### C8. Backend structure (adapt to repo conventions)
Module layout: api/, models/, schemas/, services/ (template, version, asset, binding, validation), providers/ (one per SaaS module), renderers/ (html, pdf, pdf composer), repositories/, workers/. Dependency injection for DB, org context, storage and providers. Controllers separate from business logic. Use the existing job mechanism for async rendering; justify Celery/Redis only if nothing suitable exists. Never render PDFs synchronously in an ordinary request.

### C9. Data model (additive migrations; map tenant_id -> org_id; match existing id style)
  document_templates: extend (editing_mode, schema_version, current_version_id, status, category, description)
  document_template_versions: org_id, template_id, version_number, schema_version, template_schema, created_by, created_at; unique(org_id, template_id, version_number)
  document_assets: org_id, name, asset_type, mime_type, storage_key, page_count, metadata, created_at
  generated documents: extend `documents` or add a table, per Stage 1 decision (template_version_id, source_module, source_record_id, data snapshot, output_format, storage_key, status)
  document_generation_jobs: org_id, document_id, status, retry_count, error_details, started_at, completed_at
Foreign keys, indexes on (org_id, ...), audit history, org scoping on every query. No PDF binaries in the database.

### C10. API (extend existing routes; do not rename them)
Templates: create, list, get, update, duplicate, archive. Versions: list, get, restore. Assets: upload, list, get, delete (org-scoped authorization on every file). Generation: POST generate (returns job/document id), GET status, preview, download. Document all in OpenAPI.

### C11. Generation lifecycle
Select template -> module supplies the source record -> provider loads data -> load the exact template version -> validate -> resolve variables -> evaluate conditions -> expand collections -> normalized model -> render -> compose letterhead -> store file -> persist metadata. Store the template version ID and a source-data snapshot with every generated document. Regeneration creates a new file; never overwrite a stored PDF.

### C12. Testing
Use the repo's existing runners (verify: Vitest, React Testing Library, Pytest, Playwright). Fixtures: (1) one-page invoice, (2) multi-page quotation, (3) payment application on a PDF letterhead, (4) payment certificate with a large repeating table, (5) employment contract, (6) payslip, (7) project report with images. Tests: A4 and landscape dimensions, PDF background preservation, Arabic and English (pdftotext must return Arabic), Unicode fonts, table pagination, repeating headers, signature blocks, header/footer placement, page numbers, overflow, empty variables, missing images, tenant isolation, schema migration v2 -> v3, version restore. Golden PDFs: rasterize and compare with a tolerance. The NNT payment application PDF is the first visual regression reference (user provides).

### C13. Rules
Inspect before implementing. Strict TypeScript, Pydantic validation, synchronized contracts. Editor state is separate from persisted state. Rendering is independent of the editor. Never execute user-supplied JavaScript. Every query scoped by org_id. Justify every new dependency (what, why, license, maintenance). Do not claim a feature or renderer works until its tests pass.

### C14. Final acceptance (PDF only)
A tenant can: open the template manager; create several templates; start from scratch; upload a PDF letterhead; build a document in Tiptap; insert variables and a repeating table; save and reopen; duplicate; generate a document from real business data; get a correctly paginated PDF with the original letterhead preserved; retrieve it later with its template version and generation history. Visual designer (Stage 3C): create and generate a custom positioned document.

---

## D. Scope Boundaries: In-Scope vs. Out-of-Scope Systems (Guardrails for Claude)

To ensure focus remains strictly on the Document Engine without touching or migrating unrelated systems in this codebase, adhere strictly to these boundaries:

### In-Scope Core Systems
1. **`frontend/src/document-engine/`**: The core PDF layout and rendering primitives (`renderer.ts`, `table-layout.ts`, `text-shaping.ts`, `browser-text-shaper.ts`, `types.ts`).
2. **`frontend/src/features/documents/templates/`**: The visual Template Studio, AST schemas (`types/template-schema.ts`), formula engine (`formula-engine.ts`), HTML sanitizer (`sanitize-html.ts`), and built-in starter presets (`template-designs.ts`).
3. **`backend/app/document_templates.py` & `routes_document_templates.py`**: Template persistence, validation, and REST API.
4. **`backend/app/storage.py`**: OCI Object Storage client for PDF binaries.
5. **`backend/app/migrations.py`**: Additive migrations for template versions, assets, and generation jobs.

### Out-of-Scope Systems (DO NOT TOUCH OR CONFUSE WITH DOCUMENT ENGINE)
1. **`employee_documents` / HR Records** (`backend/app/domain.py`, `frontend/src/features/employees/`):
   - **What it is**: An HR compliance subsystem storing scanned employee passports, visas, Emirates IDs, and tracking renewal expiration dates.
   - **Rule**: Out of scope. Do not confuse with customer document templates, and do not modify or migrate this table.
2. **`import-engine/`** (`frontend/src/import-engine/`):
   - **What it is**: A spreadsheet processing engine using Web Workers and `exceljs`/`fflate` for importing inventory and customers.
   - **Rule**: Out of scope. Although co-located beside `document-engine/`, it is an independent import subsystem. Do not modify.
3. **`features/stamper/` ("Doc Stamper")** (`frontend/src/features/stamper/`):
   - **What it is**: A utility screen for placing interactive SVG/PNG stamps or signatures onto already-uploaded customer PDFs.
   - **Rule**: It only consumes `mergePdfs` from the engine. Do not alter its standalone workflow.
4. **`lib/services/pdf_service.dart` & Legacy Flutter Code (`lib/`)**:
   - **What it is**: The mobile/desktop Flutter client's legacy PDF generator.
   - **Rule**: Out of scope. All work is strictly for the React (`frontend/`) and FastAPI (`backend/`) stack. Do not audit, modify, or port Dart code.
5. **Business Calculation Engines**:
   - Authoritative financial, payroll, and tax formulas reside in their domain modules (`sales.py`, `reports.py`, `features/payroll/`). The document engine must only consume resolved values; do not recompute domain business logic.

---

## E. Execution Stages & Prompts for Claude

### Stage 1: Audit and Proposal
```text
Read docs/document-engine-spec.md fully. Inspect the repository (architecture, database and migrations, frontend, backend, storage, tests, deployment). Do not modify tracked files. A measurement spike is allowed only in spike/ or a throwaway branch.
Rules: cite path:line; mark claims VERIFIED or INFERRED; never invent facts or measurements; install no paid or private-registry packages.

Deliver:
1. Spec-vs-repo conflict list: every place the spec assumes something the repo does not have, with the repo-conforming recommendation.
2. Architecture proposal, DB schema as additive migrations (extending existing tables), component architecture, and API changes.
3. Spike results proving the highest-risk path FIRST: the letterhead pipeline. Render a multi-page transparent content layer, compose it onto a PDF letterhead (include the 1-page-letterhead/3-page-content case for the pypdf aliasing risk), and verify vector preservation, rotation, CropBox/MediaBox, and Arabic searchable via pdftotext. Compare pypdf (server) with pdf-lib page embedding (client).
4. Rendering strategy A vs B vs hybrid, with measurements: Arabic vector and searchable, 60+ row invoice pagination with header repeat, 80mm receipt, render time, peak memory, Chromium deployability on our hosting, sandbox feasibility. Also test whether Tiptap (MIT packages) handles Arabic/RTL input and per-paragraph direction.
5. Risk assessment (ordered by severity) and a phased plan with sizes.
6. Acceptance tests: each named, with fixtures, pass criteria, and the command to run it. These are the tests the later stages must pass.
7. Numbered decisions needing my approval, each with options and your recommendation. Include: renderer; Tiptap placement (new "word" template type, and/or embedded in existing rich-text blocks, sharing one Tiptap component); job mechanism; DB evolution; where the block-editor styling gap (no alignment/size/spacing control) gets fixed; the 100-template cap; retention policy for generated PDFs; letterhead composition location.
STOP.
```

### Stage 2: Thin Vertical Slice (only after Stage 1 approval)
```text
Read docs/document-engine-spec.md and the approved Stage 1 proposal. Build the smallest complete end-to-end slice, following repo conventions:
- Schema v3 with the content union and a lossless v2 -> "blocks" migration; Pydantic and TypeScript types; validation; migration tests on a copy of real-shaped data.
- Template persistence with version history (additive migration; every save writes a version row; list and restore endpoints; history panel).
- Org-scoped letterhead asset upload (PDF/PNG/JPEG): validation, page inspection, preview image, original stored unmodified, tests for tenant isolation.
- Tiptap word-mode editor: Word-style toolbar, tables, VariableNode token with a minimal picker, PageBreakNode, RTL as verified in Stage 1, save and reload.
- Basic single-page PDF of a saved template with sample data through the approved pipeline, to prove the pieces connect. No pagination guarantees yet.
Do NOT build data providers, repeating tables, conditionals, advanced pagination, or the visual designer. Existing document types must keep working.
Run all tests; demo with a script (create, upload letterhead, edit, save, reload, version restore); report VERIFIED vs INFERRED. STOP.
```

### Stage 3A, 3B, 3C (each only after the previous is approved)

#### Stage 3A: Data binding and document versioning
```text
Implement provider registry and variable catalog per C4, formatting, nested paths and fallbacks, restricted expression evaluator, ConditionalBlockNode, DynamicTableNode bound to collections, CalculatedFieldNode (display-level only), the data-linking UI (searchable variable picker, table column mapping, "show if" builder, sample-data vs real-record preview, pre-save validation), and generated-document records that store the template version ID and a data snapshot. Migrate one existing document kind end to end as the proof. Tests per C12. STOP.
```

#### Stage 3B: Pagination, letterhead preservation, PDF rendering
```text
Implement C5, C6 and C7 per the approved strategy: A4 pagination, repeating headers, keep-together rules, page numbers, headers/footers, first-page vs later-page letterheads with original PDF preservation, isolated render execution with timeout, memory limit and bounded concurrency, golden PDF tests. Test with all seven fixtures from C12 and the NNT payment application. Report pass/fail per acceptance test from Stage 1. Do not claim completion unless all pass; list failures honestly. STOP.
```

#### Stage 3C: Visual layout designer
```text
Only after 3B passes. Extend the existing designer; check for an existing drag-and-drop library before adding dnd-kit (justify the choice). LayoutComponent model in mm, dragging, resizing, snapping and alignment guides, layer order, locking, duplicate/delete, property editor, A4 portrait/landscape, per-element typography and spacing controls. Components come from the registry (C3). Serialize into the common schema. Demonstrate one custom positioned document end to end, with tests. STOP.
```

**Required Fixtures from User:**
- The NNT payment application PDF
- One real PDF letterhead (ideally bilingual)
- Sample data JSON for each document kind
