# Modular 2D Drag-and-Drop & Template Engine (`TemplateLayoutSchema v2`) Specification

## 1. Executive Summary
This specification defines the 2D Modular Block, Multi-Column Grid, and Formula Engine (`TemplateLayoutSchema v2`) for Rook Documents / SoloHQ (`/org/:orgId/documents/templates/:templateId`). This replaces the legacy 1D vertical list builder with a flexible 2D row/column grid system supporting dynamic multi-column BOQs, 10-column Interim Payment Applications (IPCs), and table-free Offer Letters, backed by an interactive A4 DOM canvas and unified CSS print renderer.

## 2. Core Architecture & Data Model

### 2.1 Schema Definition (`types/template-schema.ts`)
The new schema version is `2`.
Supported `DocumentKind`:
- `quote`
- `ipc_payment_app`
- `tax_invoice`
- `purchase_order`
- `delivery_note`
- `offer_letter`
- `noc_letter`

#### Page Configuration (`pageConfig`)
- `size`: `'A4' | 'LETTER'`
- `orientation`: `'portrait' | 'landscape'`
- `isPreprintedLetterhead`: boolean
- `marginsMm`: `{ top: number; right: number; bottom: number; left: number }` (defaults: `{ top: 15, right: 15, bottom: 15, left: 15 }`)
- `backgroundStationeryUrl?: string`
- `fontFamilyEn`: `'Inter' | 'Plus Jakarta Sans' | 'Roboto' | 'Times New Roman'`
- `fontFamilyAr`: `'Cairo' | 'Tajawal' | 'Noto Naskh Arabic'`
- `baseFontSizePt`: `9 | 10 | 11`

#### Brand Configuration (`brandConfig`)
- `accentColor`: string (e.g., `"#0F172A"`)
- `secondaryTintColor`: string (e.g., `"#F8FAFC"`)
- `headerLayout`: `'bilingual_3col' | 'split_2col' | 'banner_full' | 'minimal_left'`
- `showLogo`: boolean
- `showArabicName`: boolean
- `showTagline`: boolean
- `showContactDetails`: boolean
- `showTrn`: boolean
- `trnLabel`: string (default: `"TRN:"`)
- `showCrn`: boolean
- `crnLabel`: string (default: `"License / CRN:"`)

### 2.2 2D Grid Structure (`LayoutGridRow`)
Each row represents a full-width band on the document containing 1 or more columns:
```typescript
export interface LayoutGridRow {
  id: string;
  visible: boolean;
  pageBreakBefore?: boolean;
  columns: {
    id: string;
    widthPct: number; // e.g., 100 or 55, 45
    block: TemplateBlock;
  }[];
}
```

### 2.3 The 8 Universal Atomic Blocks (`TemplateBlock`)
1. **`CompanyHeaderBlock` (`company_header`)**:
   Renders according to `brandConfig.headerLayout`. Specifically supports `bilingual_3col` (English left, logo center, Arabic RTL right), `split_2col`, `banner_full`, and `minimal_left`.
2. **`DocumentTitleBlock` (`document_title`)**:
   Title (e.g., "INTERIM PAYMENT APPLICATION", "TAX INVOICE", "OFFER LETTER"), optional subtitle, and reference badge.
3. **`PartyCardBlock` (`party_card`)**:
   Configurable party details (Client / Main Contractor / Employer) with name, address, email, phone, and 15-digit TRN badge.
4. **`KeyValueGridBlock` (`key_value_grid`)**:
   2-column label/value pairs (Date, Valid Until / Due Date, Project Name, Consultant, Plot No., Contract Ref, IPC Valuation Period).
5. **`RichTextSectionBlock` (`rich_text_section`)**:
   HTML content supporting Tiptap and dynamic merge variables (`{{client.name}}`, `{{project.name}}`, `{{doc.total}}`, etc.).
6. **`DynamicTableBlock` (`dynamic_table`)**:
   Configurable columns with data binding, headers, alignments, widths (`widthPct`), safe formula expressions (`qty * rate`, `prev_qty + curr_qty`), section group headers, and progress valuation columns (Contract Qty, Rate, Previous Qty, Current Qty, Cumulative Qty, Cumulative Amount, Work Done %).
7. **`WaterfallTotalsBlock` (`waterfall_totals`)**:
   Right-aligned financial summary card (`width: 45%`, `break-inside: avoid;`) supporting Subtotal, Advance Payment Recovery, Retention deduction, Previously Certified deduction, 5% VAT, Grand Total, and Amount in Words.
8. **`SignatureMatrixBlock` (`signature_matrix`)**:
   1 to 4 column sign-off grid with Name, Designation, Date, and Stamp box slot.

### 2.4 Legacy Migration Adapter
An adapter function `migrateLegacyTemplateToV2(legacyConfig, kind)` that cleanly maps legacy v1 `DocumentTemplateConfig` to `TemplateLayoutSchema v2`, preserving colors, header styles, block orders, visibility, and table/totals preferences.

## 3. Drag-and-Drop & Interactive Editing Engine

### 3.1 2D Row & Column Drag-and-Drop (`@dnd-kit`)
- All legacy restrictions ("Always first", "Always shown") are removed.
- Rows can be reordered vertically using `SortableContext`.
- Blocks can be dragged into existing rows (horizontal split) or as new rows.
- `+ Add Section / Block` drawer enables inserting any of the 8 atomic blocks or an explicit `Page Break` divider.

### 3.2 Table Column Manager & Resizing
- Table settings panel has sortable column list: toggle visibility (`👁`), reorder columns, rename headers, customize widths.
- Interactive column resize handles (`<->`) on `<th>` borders in the interactive canvas allow drag-resizing table column widths with immediate percentage updates.

## 4. Dual-Mode Preview & Print Architecture
- Toggle in top toolbar: `Interactive Canvas` vs `PDF Print Preview`.
- `Interactive Canvas`: A4 scaled DOM container (`210mm x 297mm`) with live hover states, container outline highlight, selection, and scroll-to-accordion synchronization.
- `PDF Print Preview`: Compiles the exact same AST into PDF via `renderDocumentPdf` / Playwright.
- Unified CSS rules: `@page { size: A4 ... }`, zero margins, inner padding via `pageConfig.marginsMm`, `break-inside: avoid;` for tables, waterfalls, and signatures.
