---
name: pdf-document-engineering
description: High-fidelity multi-page PDF generation in Dart, custom tables, multi-currency safe rendering, page break management, and DocStamper vector/raster compositing.
---

# PDF Document Engineering & DocStamper Architecture

Specialized engineering rules for constructing print-ready, multi-page business documents, quotes, tax invoices, and legal HR letters in Flutter (`pdf` / `printing` packages).

---

## 1. Character Encoding & Font Crash Prevention

### The WinAnsi Encoding Limitation
Standard Base-14 PDF fonts (`Helvetica`, `Times-Roman`, `Courier`) only support standard **WinAnsi (Windows-1252)** encoding:
* **The Crash**: Attempting to draw unsupported glyphs (e.g. `₹` Indian Rupee, `•` bullet point, `’` smart quotes, `…` ellipsis) in Base-14 fonts throws an unhandled exception or renders corrupt characters.
* **The Fix: Glyph Sanitization Pipeline**:
  ```dart
  static String safeCurrencySymbol(String currency) {
    return currency
        .replaceAll('₹', 'Rs.')
        .replaceAll('₽', 'RUB')
        .replaceAll('₺', 'TRY')
        .replaceAll('₴', 'UAH')
        .replaceAll('₸', 'KZT');
  }

  static String safeText(String text) {
    return text
        .replaceAll('•', '·')      // Replace bullet with WinAnsi middle dot
        .replaceAll('–', '-')      // En-dash to hyphen
        .replaceAll('—', '--')     // Em-dash
        .replaceAll('’', "'")      // Smart apostrophe
        .replaceAll('“', '"')      // Smart quotes
        .replaceAll('”', '"')
        .replaceAll('…', '...')    // Ellipsis
        .replaceAll('\u00A0', ' '); // Non-breaking space
  }
  ```
* **Arabic & RTL Support**:
  * For Arabic text (e.g., company names in UAE/Saudi Arabia), load a bundled TTF font (e.g. `NotoNaskhArabic-Regular.ttf`) dynamically into `pw.Font.ttf(...)`.

---

## 2. Multi-Page Pagination & Page-Break Protection

1. **The Orphaned Block Problem**:
   * Critical blocks like Bank Transfer Details or Grand Totals can awkwardly split across two pages if they start near the bottom of a page.
2. **Defensive Page Breaks (`pw.NewPage`)**:
   * Estimate the block's required vertical height and invoke `pw.NewPage(freeSpace: ...)` to push the entire block onto a fresh page if insufficient room remains:
     ```dart
     // Estimate bank table height (header + rows + padding)
     final requiredHeight = 60.0 + bankDetails.split('\n').length * 22.0;
     pw.NewPage(freeSpace: requiredHeight);
     pw.Container(
       padding: const pw.EdgeInsets.all(16),
       child: bankDetailsTable,
     );
     ```

---

## 3. Custom Table Layout & Alignment Matrix

* **Column Sizing**:
  * Serial Number (`#`, `S.No`): Fixed 35–40pt.
  * Description / Scope: Flex column (`FlexColumnWidth(5)` or `FixedColumnWidth(260)`).
  * Quantity: Fixed 55–60pt.
  * Unit Rate: Fixed 70–80pt.
  * Amount / Total: Fixed 80–90pt.
* **Cell Alignment**:
  * Financial Amounts & Numbers $\to$ `Alignment.centerRight`
  * Serial Numbers & Quantities $\to$ `Alignment.center`
  * Descriptions & Scope of Work $\to$ `Alignment.centerLeft`

---

## 4. DocStamper & Digital Signature Engine

### PDF Rasterization & Overlay Compositing
To allow interactive placement of digital company stamps and authorized signatures:
1. Rasterize input PDF pages at **150 DPI** using `Printing.raster(docBytes, dpi: 150)`.
2. Extract page dimensions in PDF points (`595.0 × 842.0` for A4).
3. Position vector SVG stamp or raster PNG signature using normalized relative coordinates `(stampX, stampY)`:
   ```dart
   final sW = placement.relativeStampWidth * pageWidth;
   final sH = placement.relativeStampHeight * pageHeight;
   final sX = placement.stampX * pageWidth;
   final sY = placement.stampY * pageHeight;

   pw.Stack(
     children: [
       pw.Image(bgImage, fit: pw.BoxFit.fill),
       pw.Positioned(
         left: sX,
         top: sY,
         child: pw.SvgImage(svg: stampSvg, width: sW, height: sH),
       ),
     ],
   );
   ```
4. Re-compile and export the signed, stamped document via `pdf.save()`.
