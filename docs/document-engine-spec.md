# Document Engine: Technical Specification (reconciled with repo reality)

## A. Decisions already made
1. Output is PDF only. No DOCX, no Carbone. HTML is an internal intermediate and in-browser preview only.
2. Tiptap core and MIT-licensed packages only. No @tiptap-pro/*, no Tiptap Pages. "Word-like" means Word-style toolbar and formatting on a page-width canvas with a custom page-break node and optional margin guides. Real pagination happens in the renderer; the existing PDF Preview shows it. Verify each Tiptap package's license before use.
3. Repo conventions beat this spec. Where they conflict (DB engine, id types, org_id vs tenant_id, object storage, job mechanism, route naming), follow the repo and report the conflict. PostgreSQL/JSONB, Celery/Redis, S3, UUIDs are defaults to verify, not facts.
4. Extend, do not duplicate: reuse the existing document_templates and documents tables, Template Studio, TemplateLayoutSchema v2, renderer, formula engine, sanitizer and routes (/api/v1/organizations/{org_id}/document-templates).
5. Keep the guarantee: using a template or design copies it into the document; template edits never change existing documents. Existing document types (quotes, invoices, payment applications, 9 HR letters, payslips, receipts A5/80mm, client statements, stamper) keep working until parity tests pass.
6. Keep business calculations (payroll, tax, accounting) in their source modules. The engine may do display-level calculations only and must never silently recompute authoritative values.

### A1. Block typography (`textStyle`; additive, absent means unchanged)
Every text-bearing design block can carry a `textStyle` (`TextStyle`, `templates/types/template-schema.ts`; the engine's `PdfTextStyle` in `document-engine/types.ts` has the same keys minus `uppercase`). Every key is optional and a design without any prints byte for byte what it printed before (the `font-memo.test.ts` digests guard this).

| Key | Range / values | Meaning |
| --- | --- | --- |
| `fontFamily` | `inter`, `helvetica`, `times`, `courier` | Font family of the block. Absent: the document family. |
| `fontSize` | 6 to 48 pt | Absolute size; replaces the heading or body size (it is not scaled by the base font size). |
| `bold` | true / false | Replaces the block's own weight (a heading is bold unless this is `false`). |
| `italic` | true / false | Standard fonts print their real italic face; Inter (no italic face) is skewed 12 degrees. |
| `underline` | true / false | A rule under the text in the text colour. |
| `color` | `#RRGGBB` | Fill colour; replaces the named ink. Anything else is ignored. |
| `align` | `left`, `center`, `right`, `justify` | Wins over the block's own alignment. `justify` stretches every line but the last of a paragraph. |
| `lineHeight` | 1 to 2.5 | Distance between baselines as a multiple of the font size (the default is 1.3 for text, rich text and bullets, 1.2 in tables). |
| `spaceBeforePt` | 0 to 60 pt | Room added above the block (dropped at the top of a page; not applied inside side-by-side columns). |
| `spaceAfterPt` | 0 to 60 pt | Replaces the usual gap below the block (8 pt; 4 pt under a heading; 0 between list paragraphs). |
| `letterSpacingPt` | -1 to 5 pt | Added after every character (PDF `Tc`), included in every measurement so wrapping and alignment stay right. Not applied to shaped (Arabic) text. |
| `uppercase` | true / false | `schemaToPdfBlocks` upper-cases the text before it is drawn; text that needs the Arabic shaper is left as it is. |

An out-of-range number is clamped by the engine and an unknown value ignored, never an error (the schema rejects them on save).

**Which blocks honour what.** `text`, `party_card`, `key_value_grid`, `signature_matrix`, `payment_terms` (plain or bulleted; a bullet list ignores `align`) and the subtitle and date lines of `document_title`: every key above, on `textStyle`. `rich_text_section`: `headingStyle` (the section title) and `bodyStyle` (the paragraphs; `fontSize` replaces the heading or body size, `bold`, `italic`, `underline` apply to every run and a run's own flag still adds to them). `dynamic_table`: `headerTextStyle` and `bodyTextStyle` (`fontFamily`, `fontSize`, `bold`, `italic`, `underline`, `color`, `lineHeight`, `letterSpacingPt`, `uppercase`; `align` is the default alignment of every column and a column's own alignment still wins; the table still shrinks its text to fit the page, down to 6.5 pt; paragraph spacing does not apply to a grid). `bank_details` plain: every key; the framed box: `fontFamily`, `fontSize` (rows; the sentence is 10% larger), `bold` (values), `italic`, `color`, `letterSpacingPt`, `spaceAfterPt`. `waterfall_totals`: `fontFamily`, `fontSize` (the box and row grow with it), `bold`, `italic`, `color`, `letterSpacingPt` on the total lines (a summary row is a fixed box, so alignment, line height and spacing do not apply); the amount-in-words line takes every key. Not covered: `company_header` (it keeps its own size, colour and alignment choices), the title strip, "Page X of Y", the footer note and the classic page chrome, and the picture, divider, spacer and page-break blocks (no text).

**Fonts.** `inter` is the document font that is supplied with the render. `helvetica`, `times` and `courier` are the PDF standard fonts, regular, bold, italic and bold italic, and need no font file; they encode WinAnsi only. A string the chosen standard font cannot encode (the rupee sign, Arabic) is printed in the document font for that string and nothing throws; Arabic still goes through the shaper whichever family is chosen. `brandConfig.fontFamily` (`PdfDocumentSpec.fontFamily`) is the document default for every text that names none, including the header, tables and the page label; absent or `inter` is the supplied font as before. A family nobody uses adds nothing to the file. Plus Jakarta Sans and Roboto are not offered: each would need its regular and bold font files bundled and fetched like `Inter.ttf` (`api/document-fonts.ts`), which this change does not add.

Controls: the block inspector's "Text style" group (`templates/text-style-section.tsx`): Font (Document default or one of the four), Size, Bold / Italic / Underline buttons (`aria-pressed`), a named colour plus a validated hex field, four alignment buttons, Line height, Space before and after, Letter spacing, Uppercase and "Reset to default" (removes the whole style). Every control writes only its own key. The text block keeps its older Alignment, Colour, Bold and Italic options; a `textStyle` key wins over them. A control for the document-wide font (`brandConfig.fontFamily`) is not in the editor yet.

### A2. Page controls (`pageConfig`; additive, absent means unchanged)
Page-level settings live on `pageConfig` (`templates/types/template-schema.ts`), are edited in the Document tab's "Page" group and reach the engine through `schemaToPdfBlocks` and `schemaPdfSpec` (`features/documents/pdf.ts`). A design without any of them prints byte for byte what it printed before (the `font-memo.test.ts` digests guard this); the backend validator keeps unknown `pageConfig` keys.

| Key | Values | Meaning |
| --- | --- | --- |
| `paperSize` | `a4`, `a5`, `a3`, `letter`, `legal` | The paper; wins over the older `size` (`A4` / `LETTER`, still written for those two papers, because the backend only accepts those). Sides in points: A4 595.28 x 841.89, A5 419.53 x 595.28, A3 841.89 x 1190.55, Letter 612 x 792, Legal 612 x 1008. `orientation: "landscape"` swaps them. A4 gives the engine no explicit size. |
| `marginsMm` | `{top, right, bottom, left}`, 0 to 50 mm each (the backend caps it at 50) | Each side is honoured: the left margin is the engine's `page.margin`, the right one is `page.marginRight` when it differs (it used to be the wider of the two on both sides). The classic chrome keeps its 30 / 120 / 60 pt page while the margins are the default 15 mm; a letterhead page widens a margin to at least 30 pt, never narrows it. |
| `pageNumbers` | `footer_left`, `footer_center`, `footer_right`, `none` | Where the page label prints (engine `page.pageNumbers.position`). Absent keeps the page style's own place (standard: left, 8 pt; classic: right, grey 9 pt). `none` removes only the label; the footer text and the classic contact line stay. A centred label on the standard page moves the footer text one line up. |
| `pageNumberFormat` | `page_of` (default, "Page 1 of 3"), `page_only` ("Page 1") | How the label reads, on both chromes. |
| `pageBackground` | `#RRGGBB` | Every page is filled with this colour before anything else is drawn (the letterhead, the watermark and the content sit on top). |
| `pageBorder` | `{widthPt 0.25 to 6, color #RRGGBB, insetMm 0 to 30}` | A frame, `insetMm` in from every page edge, on every page. |

Rows and blocks: the `page_break` block (`{type: "page_break", id, minRemainingMm?: 0 to 250}`, palette entry "Break to a new page", drawn on the canvas as a dashed "Page break" line) maps to the engine's `page-break` block; with `minRemainingMm` it breaks only when less than that much room is left on the page. A row with `keepTogether: true` (row inspector: "Keep this row on one page") moves to the next page rather than be split between two, when it fits on one. The engine decides this by measuring: `PdfSource.keepGroup` (the row id) marks the blocks, a pass reports which groups were split although they fit on a page, and the next pass starts the first of them on a fresh page; at most 12 extra passes per document, so a document with more than 12 split groups keeps the rest unguarded. A group taller than a page is not moved. The existing row switch `pageBreakBefore` is unchanged. A page break block takes part in no layout-report region (it draws nothing).

Controls (Document tab, "Page" group): "Page size" (A4, A5, A3, Letter, Legal; A4 and Letter write `size`, the others `paperSize`), "Orientation", "Same margin on all sides" (a way of editing, not stored; off by default) with the four margin boxes, "Page numbers" and "Page number format", "Fill the page with a colour" with "Page background colour", "Print a border on every page" with width, colour and distance. The editor sheet follows: paper size, per-side margins, the fill, the frame on each page and the classic foot's label.

### A3. Box style (`boxStyle`; additive, absent means unchanged)
Blocks can carry a `boxStyle` (`BoxStyle`, `templates/types/template-schema.ts`; the engine's `PdfBoxStyle` in `document-engine/types.ts` has the same keys). Every key is optional and a design without any prints byte for byte what it printed before (the `font-memo.test.ts` digests and the engine's own byte-equality tests guard this). The ranges are `BOX_STYLE_LIMITS` (`document-engine/box-style-limits.ts`), shared by the zod schema and the renderer.

| Key | Range / values | Meaning |
| --- | --- | --- |
| `paddingMm` | 0 to 30 mm: one number, or `{top, right, bottom, left}` (all four required in the design) | Room between the border and the content, on each side. |
| `borderWidthPt` | 0 to 6 pt | Border thickness; 0 or absent: no border (a colour, style or side list without a width draws nothing). |
| `borderColor` | `#RRGGBB` | Border colour; absent is black. |
| `borderStyle` | `solid`, `dashed` | Dashed uses a dash of 3 x the width and a gap of 2 x the width (2 pt at least each). |
| `borderSides` | any of `top`, `right`, `bottom`, `left` | Sides that carry the border; absent or empty is all four. |
| `backgroundColor` | `#RRGGBB` | Fill behind the content and its padding. |
| `marginBeforeMm` | 0 to 30 mm | Room above the box (dropped at the top of a page). |
| `marginAfterMm` | 0 to 30 mm | Room below the box. |

An out-of-range number is clamped by the engine and an unknown value ignored, never an error (the schema rejects them on save). A box that would change nothing (no padding, no visible border, no fill, no margin) is treated as no box. There is no corner radius: pdf-lib draws square rectangles only.

**Which blocks honour it.** `document_title`, `party_card`, `key_value_grid`, `rich_text_section`, `dynamic_table`, `custom_table`, `waterfall_totals`, `signature_matrix`, `bank_details`, `payment_terms`, `text` and `image`: everything the block prints sits in one box. The schema also accepts the key on `company_header`, `divider` and `spacer` (so an imported design never fails), but the PDF ignores it there: the header is page chrome, a divider is a rule and a spacer is a gap. `page_break` has no `boxStyle` (the key is dropped on validation).

**How the engine draws it.** `schemaToPdfBlocks` wraps the engine blocks of a design block in ONE `frame` block (`{type: "frame", style, blocks, sourceId, rowId}`, additive in `PdfBlock`) only when the block has a non-empty `boxStyle`; a design block without one yields exactly the blocks it always did. The renderer lays the children out inside the frame: `margin`, `rightEdge`, `available` and the page floor are narrowed by the padding plus the border on each side (text wraps in the narrower width; tables, bullets, money rows, images and columns follow because they read the same bounds). The border is drawn inside the frame's outer edge, which is the text column (a stroke is centred on its path, so the path sits half a width in), and the content sits in by the padding plus the border of that side. The fill is drawn FIRST: a content stream is reserved in the page's drawing order when the frame starts, and the rectangle is written into it once the frame's height is known, so it lies under the text; the border is drawn last. The bottom edge is the lowest point the content drew plus the bottom padding (the block's own trailing gap is not part of the frame), and what follows starts at least 4 pt under it. All four solid sides are one stroked rectangle; any other combination (dashed, or fewer sides) is one line per side.

*Page splits.* A frame that fits one page stays whole: when it was split although it fits, the next layout pass starts it on a fresh page (the same measure-and-retry that keeps `keepTogether` rows on one page, sharing its 12-pass limit). A taller frame flows: on every page it covers it gets its own frame part (fill and border, with the top padding again at the start of a continued page and the bottom padding reserved at the foot), so no child is drawn outside the frame. A frame is never opened in the last few lines of a page (it needs its padding plus 24 pt). In a narrow column the horizontal padding is scaled down so that at least 24 pt of text width remain.

*Side-by-side cells.* In a `columns` cell the frame fills the column: padding narrows the cell's width for its children, the fill and border cover the column, and the cell grows with the padding. Frames in the cells of one row are as tall as their own content (they do not stretch to the tallest neighbour). When the row cannot stay side by side (a word wider than a narrowed column, or a cell taller than a page) the cells print one under the other and each frame is drawn in the full width as in the flow.

*Layout report.* One `block` region per page for the whole frame (the block's `sourceId`/`rowId`), padding and border included, merged with the children's own regions; the row region grows with it. The Page view needs nothing more.

Limits: a frame cannot be shown on the classic canvas (the Page view, which draws the real PDF, is the editor for it; the canvas renders such a block exactly as before). The look was verified through the content-stream operators in tests (rectangle and line positions, widths, colours, dash arrays, drawing order); no rasteriser was available, so it has not been looked at as a picture.

Controls: the block inspector's "Box" group (`templates/box-style-section.tsx`, next to "Text style"; not shown for a divider, a spacer, the company header or a page break): "Padding, all sides (mm)" with "Different padding per side" (four fields; switching it off gives every side the top value), "Border" (None, Thin 0.5 pt, Medium 1 pt, Thick 2 pt; None writes 0) with "Border custom width (pt)", "Border colour" (named palette) and "Border hex colour", "Border style" (Solid, Dashed), "Border sides" (four checkboxes, all on by default; the last one cannot be switched off, choose None instead; all four on removes the key), "Background" (named tints) with "Background hex colour", "Space above box (mm)", "Space below box (mm)" and "Reset box" (removes the whole style). Every control writes only its own key; an empty or out-of-range number is held back (and snapped into range on leaving the box).

### A4. Table cell styles (`cellStyles`, `rowStyles`, `columnStyles`; additive, absent means unchanged)
The body cells of a `custom_table` (and the columns of a `dynamic_table`) can be formatted. Every key is optional; a table without any prints byte for byte what it printed before (the `font-memo.test.ts` digests and `renderer-cell-style.test.ts` guard this). The shared type is `CellStyle` (`templates/types/template-schema.ts`, zod `cellStyleSchema`); the engine's `PdfCellStyle` (`document-engine/types.ts`) has the same keys but `colSpan`.

| Key | Range / values | Meaning |
| --- | --- | --- |
| `fill` | `#RRGGBB` | Fills the cell's rectangle, under the text (it wins over the banner grey). Anything else is ignored. |
| `bold` | true / false | Replaces the table body's weight for that cell (`false` un-bolds a bold body style; a section banner and the Subtotal row stay bold). |
| `italic` | true / false | Standard fonts print their real italic face; Inter is skewed, as in A1. The cell is measured in its italic face. |
| `color` | `#RRGGBB` | Text colour of the cell; replaces the body style's colour. |
| `align` | `left`, `center`, `right` | Wins over the column's alignment, the body style's alignment and the centring of a merged cell. |
| `valign` | `top`, `middle`, `bottom` | Where the text sits when the row is taller than it (another cell wraps). Absent: middle for a one-row cell, top for a cell spanning rows, as before. |
| `colSpan` | whole number 1 to 6 | Merges the cell with the ones to its right; clipped at the last column. `schemaToPdfBlocks` writes the engine's own merge markers (`<<`) into the covered cells, so the text of covered cells is not printed, the merged cell is as wide as the columns it covers and the layout report is unchanged. Read from `cellStyles` only, and a cell inside a merge cannot start another. |

**Where a style sits (`custom_table`).** `cellStyles[rowId][columnId]` (one cell), `rowStyles[rowId]`, `columnStyles[columnId]` and `tableCellStyle` (every body cell). The most specific key wins, key by key: cell > row > column > table. The maps are keyed by the row and column ids, so a style follows its row or column when the table is reordered; `schemaToPdfBlocks` turns them into the engine's positional `PdfTable.cellStyles` (`"row:column"`), `rowStyles` and `columnStyles` (the index as a string), folding `tableCellStyle` into every column as its lowest layer. The engine resolves column, then row, then cell, so row and column indexes count the printed body rows and columns. Styles of rows or columns that no longer exist are ignored, and the inspector removes them when a column or row is removed. **`dynamic_table`** has `columnStyles[columnId]` only (its rows are data): `fill`, `bold`, `italic`, `color` and `align` apply, `valign` and `colSpan` do not, and a hidden column prints nothing. **Limits.** The heading row is never formatted by these (it has `headerTextStyle`); the in-grid Subtotal row keeps its own look; a cell style does not change row heights except through wrapping (bold text is wider).

Controls: the block inspector's "Cell formatting" group for a custom table (`templates/cell-style-section.tsx`): Format (Whole table, One column, One row, One cell) with a column and/or row select, Fill colour (named tints plus a validated hex field), Bold and Italic buttons (`aria-pressed`), Cell text colour (named plus hex), four alignment buttons (Auto, left, centre, right), Vertical alignment, "Merge across columns" (one cell only, up to the columns on its right) and "Reset to default" for the selection. "Column formatting" for an item table has the column select and the same controls but vertical alignment and merge. Every control writes only its own key of the chosen scope's style; clearing it removes the key, and an emptied style, row map or map is removed.

**Resizing columns on the page.** With a `custom_table` or `dynamic_table` selected in Page view, each column boundary gets a drag handle (`templates/page-view/column-resize-handles.tsx`; geometry in `column-resize-geometry.ts`): a focusable `role="separator"` whose value is the left column's width as a percent of the table (arrow keys move it 1%, Shift 5%; Escape cancels a drag). It changes the two columns beside it (their stored `widthPct` sum is kept, neither goes under 5% of the table nor outside the schema's 5 to 100) and edits the design live; a whole pointer drag is one undo step (`useEditHistory` merges edits whose source starts with `drag:` however long they pause). The handles stand where the stored percentages put the boundaries (the shares the engine prints); a column the engine widens to fit its longest word can end up a little off its line. They are not drawn in a read-only template or on a touch screen, where the inspector's width fields remain.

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
