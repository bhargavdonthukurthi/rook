# Flutter PDF reference look (what `lib/services/pdf_service.dart` really produces)

Purpose: a precise description of the Flutter client's PDFs, which the owner likes, so the React document templates
(`frontend/src/features/documents/templates`, `frontend/src/document-engine`) can be brought to the same look from the
template schema (`templates/types/template-schema.ts`).

Source read in full: `lib/services/pdf_service.dart` (2456 lines), `lib/services/table_layout/*.dart` (layout_resolver,
pdf_table_header, pdf_merged_row_group, resolved_table_layout, font_measurer), the models (`lib/models/models.dart`:
`CustomTable` 53-231, `Quote` 247, `Invoice` 314, `Organization` 1667, `StampPlacement` 1831, `DocumentStatus` 1920,
`Document` 2015+), and the callers (`invoice_detail_screen.dart:93`, `quote_detail_screen.dart:45`,
`invoice_form_screen.dart:68`, `quote_screen.dart:67`). Nothing was left unread. All line numbers below are
`lib/services/pdf_service.dart` unless a file is named. Colours named `PdfColors.x` are the Material values of
`package:pdf` (blue900 0D47A1, blue100 BBDEFB, grey900 212121, grey800 424242, grey700 616161, grey500 = `PdfColors.grey`
9E9E9E, grey300 E0E0E0, grey200 EEEEEE, grey100 F5F5F5, amber100 FFECB3, amber900 FF6F00, red100 FFCDD2, red900 B71C1C,
red600 E53935, red700 D32F2F).

---------------------------------------------------------------------------------------------------------------------

## 0. What exists in Flutter (and what does not)

`PdfService` builds exactly these documents:

| Entry point | Line | Document |
|---|---|---|
| `quote()` | 14 | QUOTATION (through `_businessDoc`) |
| `invoice()` | 76 | INVOICE (through `_businessDoc`) |
| `offerLetter()` / `letter()` | 131 / 158 | Letters (through `_letterDoc`): offer, experience, relieving, recommendation, warning, termination, appreciation, promotion, salary revision |
| `undertakingLetter()` | 993 | Undertaking letter with a worker table (hard-wired to one tenant, see 7) |
| `clientStatement()` | 174 | Statement of account for a client |
| `stampPdfDocument()` | 2301 | Doc stamper: rasterise a PDF/image, overlay stamp and signature |

There is NO Flutter PDF for: tax invoice (a separate document), payment application / IPC, receipts, purchase order,
delivery note, completion certificate, subcontract agreement. Those React designs have no Flutter reference; use the
invoice/quote look for them. There are also NO status badges, NO watermark, NO due date / valid-until line, NO client
e-mail, NO company tax number (TRN), NO signature block, NO amount in words anywhere in the Flutter business PDFs
(`dueDate` and `recipientEmail` are passed into `_businessDoc` at 38/94/97 but never drawn).

Business docs use ONE font family: `pw.Font.helvetica()` / `helveticaBold()` (445-446; comment at 443: "Helvetica for both
document kinds, per user preference"). The only other fonts: Times for the footer contact line (559) and Noto Naskh Arabic
(`assets/NotoNaskhArabic-Regular.ttf`, 459) for the Arabic company name.

---------------------------------------------------------------------------------------------------------------------

## 1. Quote and Invoice (`_businessDoc`, 390-762)

### 1.1 Page

| Item | Value | Ref |
|---|---|---|
| Size | A4 portrait 595.28 x 841.89 pt. Landscape when `customTable.orientation == 'landscape'`, or the `PdfPageFormat` handed in by `PdfPreview` | 475-476; invoice_detail_screen.dart:141 |
| Margins | L 30, R 30, top 120 (105 when a letterhead image is the background), bottom 60 | 482 |
| Printable width | 535 pt portrait (A4 - 60), 781.89 landscape | layout_resolver.dart:12-15, 1651 |
| Page layout | `MultiPage` with `PageTheme(buildBackground)`; footer = "Page X of Y" | 478-483 |
| `pdfLayout` | `'letterhead'` or `'modern'` (stored per document, default from org `defaultPdfTemplate`, fallback `'letterhead'`) | 469-472; branding_section.dart:204-206 |

Two background modes (`usingLetterheadImage = layout=='letterhead' && image != null`, 472):

* Letterhead: the org's letterhead image (`org.letterheadUrl`, falling back to the bundled `assets/letterhead.jpeg`) is
  drawn `FullPage(ignoreMargins:true)` with `BoxFit.fill` on every page (484-488). Nothing else is drawn in the header or
  footer. Content starts 105 pt from the top.
* Modern (drawn header and footer): see 1.2 and 1.3. Content starts 120 pt from the top.

### 1.2 Header (modern, drawn on EVERY page in the background layer; 493-546)

`Positioned(top 20, left 20, right 20)` (so the header is 10 pt wider each side than the body):

```
Row (crossAxis start)
  [logo]  pw.Image width 95 x height 70, BoxFit.contain                      (504)
          or, when no logo: 70x70 square, fill = brandColor, radius 10,
          initials (24 pt, white, bold)                                        (506-516)
  gap 14
  Expanded Column:
     [Arabic name]  org.nameArabic, TextDirection.rtl, NotoNaskhArabic 22 pt, colour brandColor, then 6 pt gap  (522-532)
     English name   Helvetica-Bold 14 pt, colour brandColor                                                    (533-536)
gap 8
rule: Container height 1.5, full width, colour brandColor                                                      (543)
```

* Only the company NAME (and Arabic name) are in the header. Address, phone, e-mail, tagline, TRN, registration number are
  not in the header. Contacts go to the footer (1.3).
* `brandColor` = `Organization.brandColor` hex without `#`, default `0F3284` (`_parseBrandColor` 837-844; models 1691).
* Header height is about 20 + 70 + 8 + 1.5 = about 100 pt, which is why the body starts at 120.

### 1.3 Footer

* Drawn contact line (modern only, only if the org has any of phone/email/address), `Positioned(bottom 25, left 20, right 20)`:
  `Container(height 1.5, brandColor)`, 10 pt gap, then the line in `pw.Font.times()` 10 pt black, horizontally centred,
  wrapping if long (548-563). The line is built by `_contactLine` (846-854): `Phone : <phone>` , `Email: <email>`,
  address with newlines replaced by `, `, joined with `   •   `. (Note the "Phone : " has a space before the colon.)
* Page counter `_pageFooter` (1313-1322), on every page including letterhead mode: `Page {n} of {N}`, right aligned,
  `margin top 12`, 9 pt, `PdfColors.grey500`, default (Helvetica) font.

### 1.4 Vertical order of the body (starts at y = 120 from top, modern)

All sizes in pt; `[ ]` = conditional.

1. **Ref / Title / Date strip** (570-596), one `Row(spaceBetween, start)`:
   * left: `Ref: <reference>` Helvetica 11 (574-577)
   * middle: Column: title (`QUOTATION` or `INVOICE`) Helvetica-Bold 15 black, under it a 1 pt black rule 60 pt wide (580-588)
   * right: `Date: <issue date>` Helvetica 11, date format `MMMM d, yyyy` (e.g. "November 24, 2026") (435, 591-594)
   * 15 pt gap.
2. **Recipient block** (600-629), left aligned, no box, no fill:
   * `To,` (quote, `recipientTitle`) or `To:` (invoice passes `To`, ":" appended) Helvetica 11 (601-605)
   * [3 gap, salutation, Helvetica-Bold 11] (quote only: `q.salutation`)
   * 3 gap, client name Helvetica-Bold 11 (614-617)
   * [2 gap, each address line Helvetica 10.5 with 1.5 pt bottom padding; address split on newlines] (618-628)
   * 15 gap.
   * Client e-mail is NOT printed.
3. [`Project: <name>` Helvetica-Bold 11, 15 gap] (632-638)
4. [`Subject: <text>` Helvetica-Bold 11, 15 gap] (641-647). Subject exists on quotes (`q.subject`) and is passed to invoices by the screens (`invoice_detail_screen.dart:99`).
5. [Extra labelled fields, one per line: `<label>: <value>` Helvetica-Bold 11, 6 gap each] (650-657). Source: `Document.customFieldPairs` from `metaJson['custom_fields']` (models 2117-2121).
6. **Items table(s)** (`_buildItemsTable`, 1571-2218), see 1.5.
7. **Totals box** right aligned, 10 pt below the table (2012-2021), see 1.6.
8. 15 gap, then the text sections. ORDER DIFFERS by kind (688-757):
   * Invoice: `Notes:` bold 11 then bulleted lines, 25 gap; `Payment Terms:` bold 11 then bullets, 15 gap; **Bank box** (1.8).
   * Quote: `Payment Terms:` bold 11 + bullets, 15 gap; `Notes:` bold 11 + bullets, 25 gap. No bank details on quotes.
   * Bullets (2220-2248): each non-blank line is a Row of a 12 pt wide box holding `·` (U+00B7) at font size 11+9 = 20 pt,
     then the line in Helvetica 11, 2 pt bottom padding. (Middle dot, not a bullet, because base-14 Helvetica lacks U+2022.)
9. Footer (1.3).

Text safety: `_safeText` (774-787) maps `₹`->`Rs.`, `•`->`·`, en/em dashes, curly quotes, ellipsis, NBSP to ASCII. Currency
symbol: `₹`->`Rs.` etc. (764-772). Symbols longer than 1 char get a trailing space (`Rs. 1,000.00`, `AED 1,000.00`), 1-char symbols
none (`$1,000.00`) (438-441). Money format = `NumberFormat.currency(decimalDigits 2)` (en_US grouping), negatives `-`.

### 1.5 Items table

Two paths, chosen by `isCustomTable && customTable != null` (1598).

**A. Standard line-item table** (2030-2199; the "5-column" table). Quote and invoice differ:

| | Invoice (2053-2125) | Quote (2126-2198) |
|---|---|---|
| Headers | `S.No`, `Scope of Job`, `Quantity`, `Rate per\nunit price`, `Total` (2067) | `#`, `Description`, `Qty`, `Rate`, `Amount` (2141) |
| Column widths (fixed) | 40 / 270 / 60 / 80 / 80 = 530 | 35 / 260 / 55 / 70 / 80 = 500 |
| Borders | `TableBorder.all` black 0.8 | `TableBorder.all` `PdfColors.grey` (9E9E9E) 0.8 |
| Header fill | none (white) | black (`PdfColors.black`) |
| Header text | Helvetica-Bold 10 black, centred | Helvetica-Bold 10 white, centred |
| Cell padding | `EdgeInsets.all(6)` | `EdgeInsets.all(6)` |
| Body | Helvetica 10 | Helvetica 10 |

Body cell alignment (both): `#` centre; description left; quantity centre; rate right; total right. Number formats:
quantity `toStringAsFixed(0)` when whole else 2 dp; rate and total via `moneyNoSymbol` (grouped, 2 dp, no currency symbol).
Line types (`LineItemType`, models 21): `standard` shows qty + rate + total; `flatFee` shows only the total (qty and rate blank);
`descriptionOnly` shows only the description (qty, rate, total blank). No zebra striping. No row fill anywhere. `hideTableHeaders`
removes the header row.

An optional heading above the table (`standardTableLabel`, from `metaJson['table_label']`): Helvetica-Bold 11, 6 gap (2202-2205).
The totals box is printed only when `showSubtotal` is true (2207); see the quirk in 1.6.

**B. Custom table** (1598-2028) - the owner's real-world tables (BOQ, valuations). One `CustomTable` plus `additionalTables`
(empty extra tables are dropped, 1602-1609); blocks separated by a 12 pt gap. Config model `CustomTable` (models 53-116):

| Field | Meaning |
|---|---|
| `headers`, `rows` | Cell text. `'<<'` = merged into the cell to the left (horizontal); `'^^'` = merged with the cell above (vertical). A row whose cells 1..n are all `'<<'` is a SECTION BANNER row (text in cell 0) |
| `amountColumnIndex` | Right-aligned money column; subtotal sums it |
| `quantityColumnIndex` + `rateColumnIndex` (distinct) | `hasAutoAmount`: the amount column is read-only, computed qty x rate per row, printed `toStringAsFixed(2)` (no grouping) (1789-1791) |
| `columnWidths` | relative weights (dragged by the user); `rowHeights` = per-row min height |
| `label` | heading above the table, Helvetica-Bold 11 + 6 gap (1998-2010) |
| `showSubtotal`, `showTotal`, `boxedTotal` | per-table subtotal; grand total only on the LAST table; boxedTotal is stored but the code ALWAYS renders the boxed summary on the last table (1669-1673) |
| `fontSize` (>=6.5), `cellPadding`, `orientation`, `centerMergedCells` (default true), `hideHeaders` | overrides |

Styling:

* Borders: 0.8 pt, black for invoice, `PdfColors.grey` for quote (1642, 1734). Each cell draws its own border sides
  (left only on column 0; right/top/bottom suppressed next to merges).
* Header row (`PdfTableHeader`, pdf_table_header.dart:5-47): invoice = no fill, black bold text; quote = BLACK fill + white
  bold text (1743-1751). Header cells centre their (possibly multi-line) text, bold, table font size, same padding, all
  borders. Headers support `\n`, `/n` or literal `\n` line breaks (layout_resolver.dart:209-216).
* Body text Helvetica at the table font size; no zebra; no body fill.
* Alignment per column (`getAlignment`, 1711-1732): amount column right; headers containing desc/scope/activity/details/job left;
  S.No/#/Sl.No variants centre; qty/quantity centre; `%` centre; unit price/rate/price centre; otherwise column 0 left, other
  columns centre. Text align inside the cell: right for the amount column, else left (1801-1806). Merged cells centre both ways
  when `centerMergedCells` (1796-1806).
* Auto typography (`LayoutResolver.resolve`, layout_resolver.dart:18-206): font size = `table.fontSize` else 9.5 pt (<=6 columns),
  8.5 (7-9), 7.5 (>=10); horizontal/vertical padding 5/5, 3.5/4, 2.5/3 by size, or `cellPadding`. Min column width = longest
  unbreakable word in the header or first 50 rows + 2 x padding + 2. If the minima exceed the page, the font shrinks
  proportionally down to a 6.5 pt floor. Remaining width: user `columnWidths` as weights (with minima pinned), else the surplus
  is shared by header text width (description-like headers x3; a serial `#`/`S.No` column in col 0 gets weight 0 and is clamped
  32-42 pt). Table is `FixedColumnWidth` per column, total = printable width.
* **Section banner rows** (`makeHeaderBanner`, 1827-1843; rows where cells 1.. are all `<<`): full-width box, padding 8 x 5,
  fill `PdfColors.grey100` (invoice) / `grey200` (quote), 0.8 border (black / grey), text Helvetica-Bold at the table font
  size, black, left. The banner splits the table into segments: header row is drawn once above the first segment only
  (1952-1996).
* **Merged tables** (any `^^`/`<<` present, 1849-1937): label, header row, then each vertically-connected row group is one
  indivisible `PdfMergedRowGroup` (pdf_merged_row_group.dart:20-92, so a group never splits over a page break); cells are
  positioned in a Stack at exact accumulated widths/heights, bordered all round 0.8, row height = max(text height, persisted
  `rowHeights`, 2 x vPad).
* `hasMerges == false`: ordinary `pw.Table` with `TableCellVerticalAlignment.full`, rows may split over pages. Header repeat on
  continuation pages is not implemented in this file.
* Multi-table roll-up (1665, 1669-1673, 1693-1706): each non-last table with `showSubtotal` gets an in-grid summary row
  (`_makeSummaryRow`, 1342-1398): white row, label `Subtotal` in the second-last column and the value in the last column, both
  right aligned bold at table font size, bordered like the grid, the other cells blank without inner borders. The last table
  (if `showTotal`) shows the cumulative subtotal in the boxed summary (1.6).
* `showSubtotal` false on the document or last table => no summary rows at all (see quirk).

### 1.6 Totals (the "summary box", 1404-1569)

Always a block right-aligned on the page, `Container(width: 240)`, 10 pt below the table (2011-2021, 1931-1934). Lines are
chosen once in `_summaryLines` (1404-1471), in this fixed order, each only when non-zero/applicable:

1. `Subtotal` (always first)
2. `Discount (10%)` (percent, `toStringAsFixed(0)`) or `Discount` (flat); value printed NEGATIVE (`-`)
3. `Tax (5%)` when `taxPercent > 0` (percent via `toStringAsFixed(0)`, so 7.5% prints "8%")
4. `Shipping Charges`
5. `Adjustment`
6. `Round Off`
7. If `retentionPercent > 0`: `Gross Total`, then `Retention (5%) (Release: MMM d, yyyy)` negative
8. Final line: `Balance Due Now` (invoice, with retention), `Payable Now` (quote, with retention) or `Total`.
   The final value is the document's exact server total (`total != 0`), minus retention when retention applies (1449-1466).

Rendering (1515-1568): every line but the last is a Row, `vertical padding 3`, label Helvetica 10 `grey800` (Expanded),
8 pt gap, amount Helvetica 10 `grey800` right. The LAST line is wrapped in a Container with `top margin 4`,
`vertical padding 4`, a 1 pt BLACK rule above and below (no fill, no box), label and amount Helvetica-Bold 11. So: plain
grey rows then a ruled, bold final row. There is no amount in words, no coloured fill, no brand colour in the totals.

Quirk (must not be copied blindly): `_summaryLines` returns an EMPTY list when `includeSubtotalRow` is false (1421-1423), so
turning "Show subtotal" off removes the whole summary box, including the Total. Default for invoices is on (`showSubtotal ??
true`, 125); `Quote` defaults `showSubtotal=false` (models 291) but `Document.toQuote` passes the document value, default true.

### 1.7 Bank details box (invoice only, 708-736; 2250-2299)

Because a bordered container would split across pages, the box first forces a page break if there is not
`60 + 22 x lines` pt free (716), then:

```
Container padding 16, border 1.0 black, radius 2
  "Direct Transfer of funds can also be made to our account which is furnished below."  Helvetica 11
  5 gap
  Table, no border, columns 100 / 15 / 380:   label | ":" | value     (Helvetica 10, 2 pt vertical padding per cell)
```
Each line of `bankDetails` is split at the FIRST `:` into label / value; a line without `:` spans the first column. 25 gap after.
Source: `Document.bankDetails` (free text, org default in `Organization.bankDetails`).

### 1.8 Stamps / signatures / RTL / status in business docs

None are drawn. Stamps and signatures are applied afterwards by the Doc Stamper (section 5). RTL: only the Arabic company
name in the header (`TextDirection.rtl`, Noto Naskh 22 pt, 524-528). Document status is never printed.

### 1.9 User-configurable options (where they come from)

| Option | Source |
|---|---|
| Company name, Arabic name, logo, letterhead image, brand colour, tagline, address/phone/email, bank details, currency, default payment terms, quote/invoice number prefix | `Organization` (models 1667-1698), edited in Settings > Branding (`branding_section.dart`) |
| PDF template: `letterhead` (image) or `modern` (drawn header/footer) | `Organization.defaultPdfTemplate`, per document `Document.pdfLayout` |
| Reference, dates, client name/address, project, subject, salutation (quote), notes, payment terms, bank details | `Document` / `Quote` / `Invoice` fields |
| Extra labelled fields | `Document.metaJson['custom_fields']` |
| Table heading | `metaJson['table_label']` |
| Currency symbol per document | `Document.currency` (`metaJson['currency']`, else symbol of `currencyCode`) |
| Tax %, discount (value, percent/flat), shipping, adjustment, round-off, retention % (+ release date) | Document money fields; arithmetic in integer minor units (`computeBreakdown`) |
| Show subtotal | `Document.showSubtotal` |
| Standard table or custom table (+ additional tables), column set (Standard 5, Detailed with Unit 6, Simple 3, Excel import), amount/qty/rate columns, widths, row heights, merges, section banners, font size, padding, orientation, centre merged cells, hide headers, per-table subtotal, grand total | `CustomTable` (edited in `custom_table_config_screen.dart`, `widgets/common.dart:1231-1620`) |

There are no colour/typeface pickers per document: the only colour inputs are the org brand colour and the quote/invoice
black-vs-white table convention.

---------------------------------------------------------------------------------------------------------------------

## 2. Letters (`_letterDoc`, 856-991; bodies 1218-1311)

Page: A4 portrait, margins L/R 50, top 120 (115 with letterhead image), bottom 50 (884). Backgrounds as 1.1: letterhead
image full bleed, or drawn header/footer:

* Header (894-934): Positioned top 20 / left 20 / right 20. Logo 80 x 60 contain, else 60 x 60 brand badge radius 8 with initials
  20 pt white; gap 15; name 16 pt bold brand colour, optional `tagline` 9 pt `grey700`; 10 gap; 1.5 pt brand rule.
* Footer (935-947): Positioned bottom 20, 1.5 pt brand rule, 6 gap, contact line 9 pt black, centred. Page counter hidden when a
  letterhead image is used (881), otherwise `_pageFooter`.

Body, top to bottom: date `yMMMd` 11 -> 20 gap -> recipient name bold (theme default 12) and address lines 11 (2 gap) -> 24 gap ->
`Subject: ...` bold 12 -> 20 gap -> greeting `Dear <first name>,` 12 -> 14 gap -> paragraphs 11.5 pt `lineSpacing 3`, 4 gap each ->
28 gap -> `Sincerely,` 11.5 -> 40 gap (signature space) -> signatory name bold -> `Human Resources` `grey700` 11 -> org name `grey700` 11.
No signature image, no stamp. Letter types and their body text: 1206-1311 (experience, relieving, recommendation, warning,
termination, appreciation, promotion, salary revision; undertaking has its own builder). Offer letter text: 142-151.
Note: these letters use fonts without an explicit `font:` (theme default Helvetica) and their bold uses `fontWeight`.

---------------------------------------------------------------------------------------------------------------------

## 3. Undertaking letter (993-1182) - tenant-specific, do NOT treat as a generic design

A4 portrait, margins L/R 40, top 30 (115 with letterhead image), bottom 40. Drawn header is hard-coded to one company:
`NNT` red600 16 pt bold on a `0F3284` box, Arabic line (12 pt, `0F3284`, set in Helvetica-Bold so it cannot render Arabic), English
line `NIKITH NOVA TECHNICAL SERVICES L.L.C` red700 14 bold, 4 gap, 2 pt `0F3284` rule; footer hard-coded phone/e-mail text. Body:
`UNDERTAKING LETTER` bold 14 centred and `DATE: dd/MM/yyyy` bold 10 right; `To,`; `M/S: <CLIENT UPPERCASE>`, `PROJECT:`, `PO.BOX.NO.`,
`ATT:` (all bold 11 uppercase, 4 gap); `SUBJECT: UNDERTAKING LETTER`; `Dear sir,`; one fixed paragraph 11 pt `lineSpacing 3`; workers
table (`TableBorder.all` black 0.8; equal-flex columns; header row `grey200`, labels `s.n`, `name`, `trade`, `EID/passport no`,
`nationality`, bold 10 centred, padding 5 x 6; rows 10 pt, padding 4 x 6, names lowercase, `S.N` and ID/nationality centred).

---------------------------------------------------------------------------------------------------------------------

## 4. Client statement of account (174-388)

A4 portrait, margin 40 all round, footer `Page X of Y` right, 9 pt `PdfColors.grey`. No letterhead, no logo.

```
Row(spaceBetween):  left  ORG NAME UPPERCASE  Helv-Bold 16 blue900 / email 9 / phone 9
                    right STATEMENT OF ACCOUNT Helv-Bold 16 grey800 / "Date: MMM d, yyyy" 9
20 gap, Divider 1 pt grey300, 10 gap
"CLIENT / CONTRACTOR:" Helv-Bold 10 grey700 / client name Helv-Bold 13 / email, phone, address lines 9
24 gap
4 metric boxes (width 120, padding 8x10, radius 6, label 7.5 uppercase, value Helv-Bold 11.5), spaceBetween:
   Total Contracted (bg blue100 / ink blue900)   Total Gross Billed (grey100 / grey900)
   Retention Held (amber100 / amber900)          Net Outstanding (red100 / red900)
30 gap
"PROJECTS SUMMARY" Helv-Bold 11 blue900, 8 gap
Table (TableHelper.fromTextArray): header fill blue900, white Helv-Bold 8.5; cells 8.5; row bottom border grey300 0.5;
   cols PROJECT NAME | CONTRACT VALUE | GROSS BILLED | RETENTION HELD | OUTSTANDING (cols 1-4 right aligned); last row TOTAL (plain, not bold)
30 gap
"DETAILED INVOICING & RETENTION HISTORY" Helv-Bold 11 blue900
Table: header fill grey800; cols REF # | DATE | PROJECT | GROSS AMOUNT | RETENTION HELD | PAID STATUS | RETENTION STATUS
```
Money: symbol + space (`Rs. `), 2 dp. Status text = `DocumentStatus.label` (uppercase, models 1945-1954). Retention status upper-cased or `N/A`.
The statement uses a hard-coded blue palette (not the org brand colour) - the only coloured-fill block in the app.

---------------------------------------------------------------------------------------------------------------------

## 5. Doc stamper (`stampPdfDocument`, 2301-2455; `StampPlacement`, models 1831-1863)

Not a template: it rasterises an uploaded PDF page by page at 150 dpi (`Printing.raster`, 2327) or takes an image, builds a page of
the same pixel size with zero margin, draws the raster full-bleed (`BoxFit.fill`), and places on the chosen `pageIndex` an optional
stamp and an optional signature. Both are `Positioned(left, top)` from relative [0..1] coordinates; sizes are `screenSize / canvas`
clamped 0.02-0.80, `BoxFit.contain`. Defaults: stamp x 0.55 / y 0.65 / size 95 px, signature x 0.15 / y 0.68 / size 95 px,
canvas 500 x 700. Images come from uploaded bytes or, if none, bundled SVGs (`assets/nnt-stamp.svg`, `assets/sign.svg`,
`pw.SvgImage`). Output pages are rasters (not searchable text).

---------------------------------------------------------------------------------------------------------------------

## 6. ASCII wireframes (portrait A4, not to scale; widths in pt)

### 6.1 Quote / Invoice, modern layout, custom BOQ-style table with banner rows

```
 +------------------------------------------------------------------------------------+  y=0
 |  (header Positioned top20 left20 right20)                                          |
 |  [LOGO 95x70]  14                                  Arabic name 22pt RTL (brand)    |
 |  [or 70x70   ] 14  English Name  Helv-Bold 14 brand                                |
 |  [brand box ]                                                                      |
 |  =================== 1.5pt brand-colour rule, full width =========================  |  y~100
 |                                                                                    |
 |  Ref: Q-2026-0042          QUOTATION (15 bold)               Date: November 24, 2026|  y=120
 |                            ------------ (60pt black 1pt)                           |
 |                                                                                    |
 |  To,                       (11)                                                    |
 |  Mr. Salutation            (bold 11, quote only)                                   |
 |  Client Name               (bold 11)                                               |
 |  Address line 1            (10.5)                                                  |
 |  Address line 2                                                                    |
 |                                                                                    |
 |  Project: Villa 12 (bold 11)                                                       |
 |  Subject: Fit-out works (bold 11)                                                  |
 |  PO number: 4521 (bold 11, extra fields)                                           |
 |                                                                                    |
 |  [Table heading bold 11]                                                           |
 |  +----+------------------------+-----+--------+------------+   header: quote=black  |
 |  | #  | Description            | Qty |  Rate  |   Amount   |   fill/white; invoice= |
 |  +----+------------------------+-----+--------+------------+   no fill/black        |
 |  |  A. FIRST FLOOR (banner: full width, grey100/200 fill, bold)                 |   |
 |  +----+------------------------+-----+--------+------------+                        |
 |  | 1  | item text              |  4  | 120.00 |     480.00 |   0.8pt borders        |
 |  | 2  | item text ...          | 10  |  50.00 |     500.00 |   (black inv / grey q) |
 |  +----+------------------------+-----+--------+------------+                        |
 |  |                              Subtotal (table 1 only)|  980.00 |  (in-grid, bold) |
 |  +----+------------------------+-----+--------+------------+                        |
 |                                     +--------------- 240pt ------------------+      |
 |                                     | Subtotal              Rs. 1,000.00     |  grey800 10 |
 |                                     | Discount (10%)         -Rs. 100.00     |      |
 |                                     | Tax (5%)                  Rs. 45.00    |      |
 |                                     |=========================================|  1pt black |
 |                                     | Total (bold 11)        Rs. 945.00      |      |
 |                                     |=========================================|      |
 |  Payment Terms:   (bold 11)                                                        |
 |   ·  Net 30 days   (20pt dot + 11pt text)                                          |
 |  Notes:                                                                            |
 |   ·  Quote valid ...                                                               |
 |                                                                                    |
 |  +-- invoice only: 16pt padded, 1pt black border, radius 2 ------------------+      |
 |  | Direct Transfer of funds can also be made to our account ... (11)         |      |
 |  | Account Name   : ......                                                    |      |
 |  | IBAN           : ......                                                    |      |
 |  +---------------------------------------------------------------------------+      |
 |  =================== 1.5pt brand rule (footer, y = bottom 25) ==================     |
 |  Phone : 050..   •   Email: info@..   •   address        (Times 10, centred)       |
 |                                                              Page 1 of 2 (9 grey)  |
 +------------------------------------------------------------------------------------+
```

### 6.2 Same document on the letterhead layout
The full page is the letterhead image (BoxFit.fill); there is no drawn header rule or footer contact line; body margin top 105.
Everything from "Ref / Title / Date" down is identical. `Page X of Y` is still printed bottom-right.

### 6.3 Standard (non-custom) invoice table, 530 pt wide
```
 +----+--------------------------------------+----------+-----------+-----------+
 |S.No|            Scope of Job              | Quantity | Rate per  |   Total   |  bold 10, centred, no fill
 |    |                                      |          |unit price |           |
 +----+--------------------------------------+----------+-----------+-----------+
 | 1  | description (left)                   |    2     |  1,500.00 |  3,000.00 |  10pt, padding 6, black 0.8 grid
 | 2  | description-only line                |          |           |           |
 +----+--------------------------------------+----------+-----------+-----------+
   40                 270                         60         80          80
```
Quote version: 35/260/55/70/80, black header with white `# Description Qty Rate Amount`, grey grid.

### 6.4 Letter (modern)
```
 [logo 80x60] Company Name 16 bold brand / tagline 9 grey          (top 20)
 ============== 1.5pt brand rule ==============                    (y~95)
 Nov 24, 2026
 Recipient name (bold)
 address ...
 Subject: Experience Letter (bold 12)
 Dear Name,
 paragraph 11.5, line spacing 3 ...
 Sincerely,
 (40pt space)
 HR name (bold) / Human Resources / Company (grey700)
 ============== 1.5pt brand rule (bottom 20) ==============
 contact line 9pt centred
```

### 6.5 Client statement
```
 ORG NAME (blue900 16)                         STATEMENT OF ACCOUNT (grey800 16)
 email / phone                                 Date: Nov 24, 2026
 ------------------------------------------------ (grey300)
 CLIENT / CONTRACTOR: / Client name 13 bold / contacts
 [Total Contracted] [Total Gross Billed] [Retention Held] [Net Outstanding]   (tinted rounded boxes 120pt)
 PROJECTS SUMMARY      blue900 header table, TOTAL row
 DETAILED INVOICING & RETENTION HISTORY      grey800 header table
                                                                   Page 1 of 1
```

---------------------------------------------------------------------------------------------------------------------

## 7. Comparison with the React side

React files read: `templates/types/template-schema.ts`, `templates/template-designs.ts` (all designs), `templates/schema-to-pdf.ts`,
`features/documents/pdf.ts` and `pdf-parts.ts`, `document-engine/renderer.ts` (all 1615 lines), `table-layout.ts`,
`types.ts`, `templates/header-model.ts`, `letterhead-rules.ts`, `pdf-layouts.ts`.

### 7.1 Architecture difference that explains most of the gap

`schemaToPdfBlocks` (schema-to-pdf.ts:231-764) does NOT map the 14 canvas blocks to PDF shapes. It flattens them to a short list
of engine primitives (`text`, `rich`, `money`, `table`, `image`, `rule`, `spacer`, `columns`, `page-break`) and the engine
(`renderer.ts`) draws one fixed header + one title line itself. Consequently most of the block settings the studio shows
are only honoured by the editor canvas, not by the PDF:

* `company_header` is not drawn from the block: the engine draws it above the blocks (renderer 642-747); only `align`,
  `nameSize`, `detailSize`, `color`, `logoPosition`, `logoSize`, `offsetTopMm`, and the `show*` flags reach it via `PdfBranding.header`.
  `brandConfig.headerLayout` (`bilingual_3col | split_2col | banner_full | minimal_left`) is read only by the canvas and the legacy
  config migration - the PDF ignores it, so all four layouts print the same header.
* `document_title.layoutStyle`, `underline`, `showReferenceBadge` (as a badge), `subtitle` placement, `showDate` row are not drawn
  as a strip: the PDF prints ONE left-aligned line `"<TITLE> <referenceLabel> <reference>"` (renderer 581, 748-758, 12 pt bold
  brand colour), with the subtitle and `Date: ...` as two extra plain text lines (schema-to-pdf 489-503).
* `party_card` and `key_value_grid` print as plain bold-name + plain lines (`partyBlocks` 259-300; grid 507-516). No box, no
  border, no tint (`brandConfig.secondaryTintColor` is used only by the canvas CSS, `canvas/page-sheet.tsx:114`).
* `dynamic_table.hasSectionHeaders` and `isProgressValuation` are never read by the PDF path (grep: only the canvas uses them).
* `waterfall_totals.layoutStyle` only toggles `boxed` on some rows.

### 7.2 Ranked by visual impact (largest first)

| # | Element | Flutter | React today | Gap / action |
|---|---|---|---|---|
| 1 | Header band | Logo 95x70 LEFT of company name (Arabic 22 pt RTL above English 14 pt bold, brand colour), then a full-width 1.5 pt brand-colour rule; repeated on every page | Engine header (renderer 642-747): logo above (max 80x40) or beside, name 14 pt bold brand colour, then 9 pt detail lines (address/e-mail/phone/tagline/TRN/CR) stacked under it; NO rule; first page only; later pages get a 10 pt title line + hairline (renderer 614-641) | Add a "classic" header style: logo+name row, brand rule 1.5 pt, details moved out of the header. Arabic name must be drawn big and RTL (it is currently just a 9 pt detail line). Repeat on every page, not only page 1. Wire `brandConfig.headerLayout` to real variants |
| 2 | Footer | Brand-colour 1.5 pt rule + one centred contact line (`Phone : x • Email: y • address`, Times 10) on every page, plus `Page X of Y` right in grey 9 | Only `Page X of Y` at the LEFT margin (renderer 1522-1527, 8 pt black) and an optional `footerText` note centred (8 pt). No rule, no contact line | Add footer rule + contact line (data already in `org`); move page counter to right, grey 9 pt |
| 3 | Title strip | `Ref: ...` left (11) / title centred 15 pt bold BLACK with 60 pt 1 pt underline / `Date: MMMM d, yyyy` right (11), one row | Single left line, 12 pt bold in brand colour, `"INVOICE Invoice no.: INV-1"` concatenated; date and subtitle are separate paragraphs | Implement the three layouts of `DocumentTitleBlock.layoutStyle` in the engine (`center_title_ref_left_date_right` is exactly the Flutter strip); black title, underline rule |
| 4 | Totals block | 240 pt right box: plain `grey800` 10 pt rows (8 pt gap, 3 pt row padding), final row bold 11 pt between two 1 pt black rules. Order Subtotal, Discount(neg), Tax, Shipping, Adjustment, Round Off, Gross Total + Retention, Total / Balance Due Now / Payable Now | Each line is a separate `money` block: bold 10 pt label + bold amount, 32 pt row pitch; unboxed = bare text spanning the full region, boxed = a separate 24 pt 1 pt brand-colour rectangle PER boxed row (renderer 1264-1300). No rules, no grey/bold hierarchy; looks like a stack of boxes | Add a "ruled summary" style for `waterfall_totals`: regular grey rows, tight pitch (about 20 pt), only the final row bold with top/bottom black rules, fixed ~240 pt right-aligned width. Make this the default for `boxed` too |
| 5 | Section banners in tables | Row of `<<` cells = full-width banner, `grey100` (invoice) / `grey200` (quote) fill, bold, border | Same data renders as an ordinary bordered merged cell: no fill, regular weight (renderer 1195-1244 has no fill for body cells) | Detect banner rows (cells 1.. all `<<`) and draw a filled bold band; honour `hasSectionHeaders` |
| 6 | Table header look | Quote: black fill, white bold. Invoice: no fill, black bold, black borders. No brand colour in tables | `headerStyle`: `solid` = BRAND colour fill, `charcoal` 18181B, `subtle` F1F5F9 (light grey tint), `clean` none; borders 0.5 pt grey (0.6 grey); row padding varies by `density` | To match: quote designs use `charcoal`/black (set pure black), invoice designs use `clean` with black 0.8 pt borders. `solid` (brand fill) is not a Flutter look. Border width 0.5 -> 0.8 and colour black for invoice-style |
| 7 | Per-table subtotal rows / roll-up | Non-last tables get an in-grid `Subtotal` row; last table gives a cumulative subtotal in the box | `showSubtotal` on a table never draws a row: the renderer has no subtotal code (no `showSubtotal` in renderer.ts); only the document-level `Subtotal` money line exists | Add in-grid subtotal rows for multi-table documents (and per banner section if desired) |
| 8 | Bank details | Boxed (1 pt black, radius 2, padding 16): intro sentence + 3-column `label : value` table | Bold title + raw lines `Account name: ...` as plain text, no box (schema-to-pdf 582-605) | Draw a bordered box with the sentence and an aligned label/colon/value table; split on first `:` |
| 9 | Notes / terms | Heading bold 11, then each line with a big middle-dot bullet (20 pt dot, 11 pt text), 2 pt line gap; invoice order Notes -> Terms -> Bank; quote order Terms -> Notes | Heading bold 10 then raw paragraph; order is whatever the design rows say | Bullet each line; document-kind ordering in the designs (invoice: notes, terms, bank; quote: terms, notes) |
| 10 | Recipient block | `To,` / bold name / 10.5 pt address lines, left, no box; client e-mail not printed; project/subject printed as bold `Project:` / `Subject:` lines | Party card = optional title line, bold name, joined detail lines; key-value grid = `Label: value` lines. Prints e-mail, phone, TRN (more than Flutter) | Visually the same flat style; to match Flutter set `title` to `To,`, hide e-mail/phone/TRN, and put Project/Subject as bold lines instead of a grid |
| 11 | Type scale | Labels 11, address 10.5, notes 11, table text 8.5-9.5 (auto by columns), title 15, totals 10/11 | Everything 10 pt (`baseFontSizePt` 9/10/11), headings via `text.level` (18/14/12), table 9.5/8.5/7.5 x scale, title 12, money 10 | Raise the default body to 11 for the Flutter look or ship a 'classic' preset with size factors |
| 12 | Typeface | Helvetica / Helvetica-Bold only | Inter variable (regular) + Inter bold WOFF subset | Choose per preset; Inter is the product font, Helvetica is what the owner is used to |
| 13 | Dates | `MMMM d, yyyy` long form | ISO `d.issueDate` string (e.g. 2026-11-24) printed as is (schema-to-pdf 500) | Format dates long-form in the title strip |
| 14 | Money format | `Rs. 1,000.00` / `AED 1,000.00` (symbol or code + space), negative as `-` prefix | `formatMoney(..., "en-US")` -> Intl currency string, non-breaking space swapped for a space | Mostly equivalent; check `AED` vs symbol and `-` position |
| 15 | Margins / page | Body 30 L/R, top 120, bottom 60 with the drawn header in a Stack; letterhead top 105 | Body margin 30 L/R, top 35, bottom 35 (header flows in the body); design margins default 15 mm = 42.5 pt (`isDefaultMargins` then ignored) | Reserve about 100 pt for the header band and 60 pt footer when using the classic header |
| 16 | Letters | Date, recipient, Subject bold 12, greeting, 11.5 pt body with line spacing, `Sincerely,`, 40 pt gap, signatory | Letter starters (`letter-starters.ts`) use the same title/party/rich-text pieces: rich paragraphs 10 pt, no `Sincerely` spacing convention, plus signature matrix (more capable) | Keep React's composed letters; borrow spacing (28/40 gaps) and 11.5 pt body for the classic preset |

Things React already does that Flutter does not (do not regress): amount in words (`showAmountInWords`), CGST/SGST split,
side-by-side `columns`, signature matrix with stamp boxes and date lines, watermark, page-level letterhead from a PDF page,
`headerOnLetterhead`, Arabic shaping via `PdfTextShaper`, rich text (bold/italic/underline/lists), custom fields block,
`{{variable}}` resolution, label language dictionary, status-aware retention release line.

### 7.3 Per React built-in design vs the Flutter reference

* `quotation` (template-designs.ts:272): split header, `left_title_badge_right`, boxed totals, brand `#1E3A8A`, `solid` header
  (brand-blue fill), `horizontal` grid. Flutter: black header, full grid, centred black title strip. Differences = header band,
  title strip, totals, table header colour and grid.
* `tax_invoice` (483): `bilingual_3col`, brand `#0F172A`, `solid` header (so near-black fill - close to Flutter quote, not
  invoice), `bordered`, boxed totals, supplier/recipient cards, bank, signature. Flutter invoice has NO supplier card, no TRN,
  no signature; header is no-fill black. The React design adds content Flutter never had; the "feel" gap is the same 1-9 above.
* `commercial_invoice` (546): `center_title_ref_left_date_right` (the Flutter strip) but the PDF cannot draw it (gap 3);
  `relaxed` density + `horizontal` grid + `subtle` header is airy, unlike Flutter's dense bordered grid; totals include Gross,
  Retention, Balance due now like Flutter (the right item set) but styled as bold stacked rows.
* `proposal` (324): no Flutter equivalent. `boq_quote` (373): closest in intent (compact, bordered, charcoal, section headers) but
  `hasSectionHeaders` is not printed. `ipc_payment_application` (604): landscape valuation table; Flutter has no payment-application
  PDF - use the custom-table path (banners, merged groups, per-table subtotals) as the reference. `delivery_note` (674): no Flutter equivalent.
* Quotes in Flutter print `Payment Terms` before `Notes`; the React quotation puts terms left of the totals and notes after - a different order.

### 7.4 Recommended order of work to make React "feel like" Flutter
1. Header band + brand rule + contact footer + page counter placement (renderer + header-model + PdfBranding).
2. Real title strip from `DocumentTitleBlock.layoutStyle` (3-column Ref/Title/Date).
3. Totals "ruled summary" style (fixed 240 pt, grey rows, ruled bold final row).
4. Table: banner rows (fill + bold), pure-black header option, 0.8 pt black grid, in-grid per-table subtotal, hide-headers.
5. Bank box and bulleted notes/terms; document-kind section ordering.
6. A "Classic (Flutter)" design/preset bundling: Helvetica-like sizes (11 body), black title, brand rule, no TRN/phone in cards.

Open issues in Flutter that should NOT be ported: the summary box vanishing when "Show subtotal" is off; `Tax (7.5%)` printing "8%";
`boxedTotal` being ignored; due date / valid-until / client e-mail / TRN never printed; undertaking letter hard-coded to one tenant
(Arabic name set in Helvetica); statement TOTAL row not emphasised.

Coverage note: nothing in `pdf_service.dart` or `table_layout/*` was skipped. I did not run the app or render sample PDFs, so
vertical positions in the wireframes are computed from the constants (for example header bottom about 100 pt), not measured.
