import 'dart:typed_data';
import 'package:flutter/services.dart' show rootBundle;
import 'package:http/http.dart' as http;
import 'package:intl/intl.dart';
import 'package:pdf/pdf.dart';
import 'package:pdf/widgets.dart' as pw;
import 'package:printing/printing.dart';
import '../models/models.dart';
import 'table_layout/layout_resolver.dart';
import 'table_layout/pdf_merged_row_group.dart';
import 'table_layout/pdf_table_header.dart';

class PdfService {
  static Future<Uint8List> quote(
    Organization org,
    Quote q, {
    String reference = '',
    String? currency,
    PdfPageFormat? pageFormat,
    List<(String, String)> extraFields = const [],
  }) {
    final ref = reference.isNotEmpty
        ? reference
        : (q.reference.isNotEmpty
            ? q.reference
            : (org.quoteNumberPrefix.isNotEmpty
                ? '${org.quoteNumberPrefix}${DateTime.now().year}-${DateTime.now().millisecondsSinceEpoch % 100000}'
                : 'Q-${DateTime.now().year}-${DateTime.now().millisecondsSinceEpoch % 100000}'));
    final docCurrency = (currency != null && currency.isNotEmpty)
        ? currency
        : (q.currency.isNotEmpty ? q.currency : org.currency);
    return _businessDoc(
      org: org,
      title: 'QUOTATION',
      reference: ref,
      currency: docCurrency,
      issueDate: q.issueDate ?? DateTime.now(),
      dueDate: q.validUntil,
      recipientTitle: 'To,',
      salutation: q.salutation,
      recipientName: q.clientName,
      recipientEmail: q.clientEmail,
      recipientAddress: q.clientAddress,
      subject: q.subject,
      items: q.items,
      subtotal: q.subtotal,
      tax: q.tax,
      taxPercent: q.taxPercent,
      total: q.total,
      notes: q.notes,
      project: q.project,
      paymentTerms: q.paymentTerms,
      bankDetails: q.bankDetails,
      pdfLayout: q.pdfLayout,
      isInvoice: false,
      isCustomTable: q.isCustomTable,
      customTable: q.customTable,
      additionalTables: q.additionalTables,
      discountValue: q.discountValue,
      discountIsPercent: q.discountIsPercent,
      discountAmount: q.discountAmount,
      shippingCharges: q.shippingCharges,
      adjustment: q.adjustment,
      roundOff: q.roundOff,
      retentionPercent: q.retentionPercent,
      retentionAmount: q.retentionAmount,
      retentionReleaseDate: q.retentionReleaseDate,
      standardTableLabel: q.tableLabel,
      showSubtotal: q.showSubtotal,
      hideTableHeaders: q.customTable?.hideHeaders == true,
      pageFormat: pageFormat,
      extraFields: extraFields,
    );
  }

  static Future<Uint8List> invoice(
    Organization org,
    Invoice inv, {
    String subject = '',
    List<(String, String)> extraFields = const [],
    bool? showSubtotal,
    String? currency,
    PdfPageFormat? pageFormat,
  }) {
    final docCurrency = (currency != null && currency.isNotEmpty)
        ? currency
        : (inv.currency.isNotEmpty ? inv.currency : org.currency);
    return _businessDoc(
      org: org,
      title: 'INVOICE',
      reference: inv.invoiceNumber,
      currency: docCurrency,
      issueDate: inv.issueDate,
      dueDate: inv.dueDate,
      recipientTitle: 'To',
      recipientName: inv.clientName,
      recipientEmail: inv.clientEmail,
      recipientAddress: inv.clientAddress,
      subject: subject,
      extraFields: extraFields,
      items: inv.items,
      subtotal: inv.subtotal,
      tax: inv.tax,
      taxPercent: inv.taxPercent,
      total: inv.total,
      notes: inv.notes,
      project: inv.project,
      paymentTerms: inv.paymentTerms,
      bankDetails: inv.bankDetails,
      pdfLayout: inv.pdfLayout,
      isInvoice: true,
      isCustomTable: inv.isCustomTable,
      customTable: inv.customTable,
      additionalTables: inv.additionalTables,
      discountValue: inv.discountValue,
      discountIsPercent: inv.discountIsPercent,
      discountAmount: inv.discountAmount,
      shippingCharges: inv.shippingCharges,
      adjustment: inv.adjustment,
      roundOff: inv.roundOff,
      retentionPercent: inv.retentionPercent,
      retentionAmount: inv.retentionAmount,
      retentionReleaseDate: inv.retentionReleaseDate,
      standardTableLabel: inv.tableLabel,
      showSubtotal: showSubtotal ?? true,
      hideTableHeaders: inv.customTable?.hideHeaders == true,
      pageFormat: pageFormat,
    );
  }

  static Future<Uint8List> offerLetter(Organization org, OfferLetter o, {String pdfLayout = 'letterhead'}) {
    final money = NumberFormat.currency(symbol: _safeCurrencySymbol(org.currency));
    final df = DateFormat.yMMMd();
    return _letterDoc(
      org: org,
      issueDate: DateTime.now(),
      recipientName: o.candidateName,
      recipientAddress: o.candidateAddress,
      subject: 'Offer of Employment',
      greeting: 'Dear ${o.candidateName.isEmpty ? "Candidate" : o.candidateName.split(' ').first},',
      paragraphs: [
        'We are pleased to offer you the position of ${o.position}'
            '${o.department.isNotEmpty ? " in our ${o.department} department" : ""}'
            ' at ${org.name.isEmpty ? o.companyName : org.name}, effective ${df.format(o.startDate)}.',
        if (o.reportingTo.isNotEmpty)
          'You will report directly to ${o.reportingTo}.',
        'Your annual salary will be ${money.format(o.salary)}, payable as per the company\'s standard payroll schedule. '
            'This offer is contingent on the successful completion of background checks and acceptance of the terms outlined in our employment agreement.',
        'We are excited about the value you will bring to our team and look forward to a long and successful association. '
            'Please sign and return a copy of this letter to confirm your acceptance.',
      ],
      signatoryName: o.hrName,
      signatoryTitle: 'Human Resources',
      pdfLayout: pdfLayout,
    );
  }

  static Future<Uint8List> letter(
      Organization org, LetterType type, Map<String, dynamic> data, {String pdfLayout = 'letterhead'}) {
    return _letterDoc(
      org: org,
      issueDate: _parseDate(data['issue_date']) ?? DateTime.now(),
      recipientName: (data['employee_name'] as String?) ?? '',
      recipientAddress: '',
      subject: subjectFor(type),
      greeting: 'Dear ${_firstName((data['employee_name'] as String?) ?? 'Sir/Madam')},',
      paragraphs: _letterBody(type, org, data),
      signatoryName: (data['hr_name'] as String?) ?? '',
      signatoryTitle: 'Human Resources',
      pdfLayout: pdfLayout,
    );
  }

  static Future<Uint8List> clientStatement({
    required Organization org,
    required Client client,
    required List<Project> projects,
    required List<Document> invoices,
  }) async {
    final pdfDoc = pw.Document();
    
    // Format helpers
    final df = DateFormat('MMM d, yyyy');
    final safeCurrency = _safeCurrencySymbol(org.currency);
    final money = NumberFormat.currency(symbol: safeCurrency.isEmpty ? '' : '$safeCurrency ', decimalDigits: 2);
    final font = pw.Font.helvetica();
    final fontBold = pw.Font.helveticaBold();

    // Calculate totals
    double totalContract = 0;
    double totalBilled = 0;
    double totalRetentionHeld = 0;
    double totalOutstanding = 0;

    final projectStats = <int, Map<String, double>>{};
    for (final p in projects) {
      if (p.id == null) continue;
      projectStats[p.id!] = {
        'contract': p.contractValue,
        'billed': 0,
        'held': 0,
        'released': 0,
        'outstanding': 0,
      };
      totalContract += p.contractValue;
    }

    for (final inv in invoices) {
      if (inv.kind != 'invoice') continue;
      final pId = inv.projectId;
      
      // Update client-wide aggregates
      totalBilled += inv.total;
      totalRetentionHeld += (inv.status == DocumentStatus.paidRetention && inv.retentionStatus == 'held') ? inv.retentionAmount : 0;
      totalOutstanding += inv.balanceDue;

      // Update project-specific counts
      if (pId != null && projectStats.containsKey(pId)) {
        final stats = projectStats[pId]!;
        stats['billed'] = stats['billed']! + inv.total;
        stats['held'] = stats['held']! + ((inv.status == DocumentStatus.paidRetention && inv.retentionStatus == 'held') ? inv.retentionAmount : 0);
        stats['released'] = stats['released']! + (inv.retentionStatus == 'released' ? inv.retentionAmount : 0);
        stats['outstanding'] = stats['outstanding']! + inv.balanceDue;
      }
    }

    pdfDoc.addPage(pw.MultiPage(
      pageFormat: PdfPageFormat.a4,
      margin: const pw.EdgeInsets.all(40),
      footer: (context) => pw.Container(
        alignment: pw.Alignment.centerRight,
        margin: const pw.EdgeInsets.only(top: 20),
        child: pw.Text(
          'Page ${context.pageNumber} of ${context.pagesCount}',
          style: pw.TextStyle(font: font, fontSize: 9, color: PdfColors.grey),
        ),
      ),
      build: (context) => [
        // ── Title & Header ──────────────────────────
        pw.Row(
          mainAxisAlignment: pw.MainAxisAlignment.spaceBetween,
          crossAxisAlignment: pw.CrossAxisAlignment.start,
          children: [
            pw.Column(
              crossAxisAlignment: pw.CrossAxisAlignment.start,
              children: [
                pw.Text(org.name.isNotEmpty ? org.name.toUpperCase() : 'SUBCONTRACTOR',
                    style: pw.TextStyle(font: fontBold, fontSize: 16, color: PdfColors.blue900)),
                pw.SizedBox(height: 4),
                pw.Text(org.email, style: pw.TextStyle(font: font, fontSize: 9)),
                pw.Text(org.phone, style: pw.TextStyle(font: font, fontSize: 9)),
              ],
            ),
            pw.Column(
              crossAxisAlignment: pw.CrossAxisAlignment.end,
              children: [
                pw.Text('STATEMENT OF ACCOUNT',
                    style: pw.TextStyle(font: fontBold, fontSize: 16, color: PdfColors.grey800)),
                pw.SizedBox(height: 4),
                pw.Text('Date: ${df.format(DateTime.now())}',
                    style: pw.TextStyle(font: font, fontSize: 9)),
              ],
            ),
          ],
        ),
        pw.SizedBox(height: 20),
        pw.Divider(thickness: 1, color: PdfColors.grey300),
        pw.SizedBox(height: 10),

        // ── Client details ──
        pw.Text('CLIENT / CONTRACTOR:',
            style: pw.TextStyle(font: fontBold, fontSize: 10, color: PdfColors.grey700)),
        pw.SizedBox(height: 4),
        pw.Text(client.name, style: pw.TextStyle(font: fontBold, fontSize: 13)),
        if (client.email.isNotEmpty) pw.Text(client.email, style: pw.TextStyle(font: font, fontSize: 9)),
        if (client.phone.isNotEmpty) pw.Text(client.phone, style: pw.TextStyle(font: font, fontSize: 9)),
        if (client.address.isNotEmpty)
          for (final line in _formatAddressLines(client.address))
            pw.Text(_safeText(line), style: pw.TextStyle(font: font, fontSize: 9)),
        pw.SizedBox(height: 24),

        // ── Summary Metrics Grid ──
        pw.Row(
          mainAxisAlignment: pw.MainAxisAlignment.spaceBetween,
          children: [
            _metricBox('Total Contracted', money.format(totalContract), font, fontBold, PdfColors.blue100, PdfColors.blue900),
            _metricBox('Total Gross Billed', money.format(totalBilled), font, fontBold, PdfColors.grey100, PdfColors.grey900),
            _metricBox('Retention Held', money.format(totalRetentionHeld), font, fontBold, PdfColors.amber100, PdfColors.amber900),
            _metricBox('Net Outstanding', money.format(totalOutstanding), font, fontBold, PdfColors.red100, PdfColors.red900),
          ],
        ),
        pw.SizedBox(height: 30),

        // ── Section: Projects Summary ──
        pw.Text('PROJECTS SUMMARY',
            style: pw.TextStyle(font: fontBold, fontSize: 11, color: PdfColors.blue900)),
        pw.SizedBox(height: 8),
        pw.TableHelper.fromTextArray(
          headers: ['PROJECT NAME', 'CONTRACT VALUE', 'GROSS BILLED', 'RETENTION HELD', 'OUTSTANDING'],
          data: [
            for (final p in projects)
              [
                p.name,
                money.format(p.contractValue),
                money.format(projectStats[p.id!]!['billed']!),
                money.format(projectStats[p.id!]!['held']!),
                money.format(projectStats[p.id!]!['outstanding']!),
              ],
            // Total Row
            [
              'TOTAL',
              money.format(totalContract),
              money.format(totalBilled),
              money.format(totalRetentionHeld),
              money.format(totalOutstanding),
            ]
          ],
          headerStyle: pw.TextStyle(font: fontBold, fontSize: 8.5, color: PdfColors.white),
          headerDecoration: const pw.BoxDecoration(color: PdfColors.blue900),
          cellStyle: pw.TextStyle(font: font, fontSize: 8.5),
          cellAlignment: pw.Alignment.centerLeft,
          cellAlignments: {
            1: pw.Alignment.centerRight,
            2: pw.Alignment.centerRight,
            3: pw.Alignment.centerRight,
            4: pw.Alignment.centerRight,
          },
          rowDecoration: const pw.BoxDecoration(
            border: pw.Border(bottom: pw.BorderSide(color: PdfColors.grey300, width: 0.5)),
          ),
        ),
        pw.SizedBox(height: 30),

        // ── Section: Document History & Retention ──
        pw.Text('DETAILED INVOICING & RETENTION HISTORY',
            style: pw.TextStyle(font: fontBold, fontSize: 11, color: PdfColors.blue900)),
        pw.SizedBox(height: 8),
        pw.TableHelper.fromTextArray(
          headers: ['REF #', 'DATE', 'PROJECT', 'GROSS AMOUNT', 'RETENTION HELD', 'PAID STATUS', 'RETENTION STATUS'],
          data: [
            for (final inv in invoices)
              if (inv.kind == 'invoice')
                [
                  inv.reference,
                  df.format(inv.issueDate),
                  inv.project.isNotEmpty ? inv.project : '—',
                  money.format(inv.total),
                  money.format(inv.retentionAmount),
                  inv.status.label,
                  inv.retentionAmount > 0 ? inv.retentionStatus.toUpperCase() : 'N/A',
                ],
          ],
          headerStyle: pw.TextStyle(font: fontBold, fontSize: 8.5, color: PdfColors.white),
          headerDecoration: const pw.BoxDecoration(color: PdfColors.grey800),
          cellStyle: pw.TextStyle(font: font, fontSize: 8.5),
          cellAlignment: pw.Alignment.centerLeft,
          cellAlignments: {
            3: pw.Alignment.centerRight,
            4: pw.Alignment.centerRight,
          },
          rowDecoration: const pw.BoxDecoration(
            border: pw.Border(bottom: pw.BorderSide(color: PdfColors.grey300, width: 0.5)),
          ),
        ),
      ],
    ));

    return pdfDoc.save();
  }

  static pw.Widget _metricBox(String label, String value, pw.Font font, pw.Font fontBold, PdfColor bg, PdfColor text) {
    return pw.Container(
      width: 120,
      padding: const pw.EdgeInsets.symmetric(vertical: 8, horizontal: 10),
      decoration: pw.BoxDecoration(
        color: bg,
        borderRadius: const pw.BorderRadius.all(pw.Radius.circular(6)),
      ),
      child: pw.Column(
        crossAxisAlignment: pw.CrossAxisAlignment.start,
        children: [
          pw.Text(label.toUpperCase(), style: pw.TextStyle(font: font, fontSize: 7.5, color: text)),
          pw.SizedBox(height: 4),
          pw.Text(value, style: pw.TextStyle(font: fontBold, fontSize: 11.5, color: text)),
        ],
      ),
    );
  }

  static Future<Uint8List> _businessDoc({
    required Organization org,
    required String title,
    required String reference,
    required DateTime issueDate,
    DateTime? dueDate,
    required String recipientTitle,
    required String recipientName,
    required String recipientEmail,
    required String recipientAddress,
    String salutation = '',
    String subject = '',
    List<(String, String)> extraFields = const [],
    required List<LineItem> items,
    required double subtotal,
    required double tax,
    required double taxPercent,
    required double total,
    required String notes,
    required String project,
    required String paymentTerms,
    required String bankDetails,
    required String pdfLayout,
    required bool isInvoice,
    bool isCustomTable = false,
    CustomTable? customTable,
    List<CustomTable>? additionalTables,
    double discountValue = 0,
    bool discountIsPercent = true,
    double discountAmount = 0,
    double shippingCharges = 0,
    double adjustment = 0,
    double roundOff = 0,
    double retentionPercent = 0,
    double retentionAmount = 0,
    DateTime? retentionReleaseDate,
    String standardTableLabel = '',
    bool showSubtotal = true,
    bool hideTableHeaders = false,
    String currency = '',
    PdfPageFormat? pageFormat,
  }) async {
    final doc = pw.Document();
    
    // Format helpers
    final df = DateFormat('MMMM d, yyyy');
    final effectiveCurrency = currency.trim().isNotEmpty ? currency.trim() : org.currency;
    final safeCurrency = _safeCurrencySymbol(effectiveCurrency);
    final money = NumberFormat.currency(
      symbol: safeCurrency.isEmpty ? '' : (safeCurrency.length > 1 ? '$safeCurrency ' : safeCurrency),
      decimalDigits: 2,
    );

    // Font Styles -- Helvetica for both document kinds, per user preference
    // (invoices previously used Times/serif here, which read as dated).
    final font = pw.Font.helvetica();
    final fontBold = pw.Font.helveticaBold();
    
    // Per-org branding assets -- fetched from the org's uploaded URLs rather
    // than bundled with the app, so an unconfigured org degrades gracefully
    // instead of inheriting any other org's identity.
    final logoImage = await _fetchBrandingImage(org.logoUrl, fallbackAsset: 'assets/logo.png');
    final letterheadImage = await _fetchBrandingImage(org.letterheadUrl, fallbackAsset: 'assets/letterhead.jpeg');
    final brandColor = _parseBrandColor(org.brandColor);

    // Shared infrastructure font -- renders any org's Arabic name, not a
    // per-org branding asset, so it stays a bundled font.
    pw.Font? arabicFont;
    try {
      final arabicBytes = await rootBundle.load('assets/NotoNaskhArabic-Regular.ttf');
      arabicFont = pw.Font.ttf(arabicBytes);
    } catch (e) {
      // ignore: avoid_print
      print('[PDF] Error loading NotoNaskhArabic font: $e');
    }

    // 'letterhead' only gets the full-bleed image treatment once the org has
    // actually uploaded one or has a bundled asset -- otherwise it degrades to the same drawn
    // header/footer as 'modern', rather than a blank page.
    final effectivePdfLayout = pdfLayout.trim().isNotEmpty
        ? pdfLayout.trim()
        : (org.defaultPdfTemplate.trim().isNotEmpty ? org.defaultPdfTemplate.trim() : 'letterhead');
    final usingLetterheadImage = effectivePdfLayout == 'letterhead' && letterheadImage != null;
    final contactLine = _contactLine(org);

    final effectivePageFormat = pageFormat ??
        ((customTable?.orientation == 'landscape') ? PdfPageFormat.a4.landscape : PdfPageFormat.a4);

    doc.addPage(pw.MultiPage(
      footer: (c) => _pageFooter(c),
      pageTheme: pw.PageTheme(
        pageFormat: effectivePageFormat,
        margin: pw.EdgeInsets.fromLTRB(30, usingLetterheadImage ? 105 : 120, 30, 60),
        buildBackground: (c) {
          if (usingLetterheadImage) {
            return pw.FullPage(
              ignoreMargins: true,
              child: pw.Image(letterheadImage, fit: pw.BoxFit.fill),
            );
          }
          // Draw the org's own header/footer directly (the 'modern' look).
          return pw.Stack(
            children: [
              // Header
              pw.Positioned(
                top: 20,
                left: 20,
                right: 20,
                child: pw.Column(
                  children: [
                    pw.Row(
                      crossAxisAlignment: pw.CrossAxisAlignment.start,
                      children: [
                        if (logoImage != null)
                          pw.Image(logoImage, width: 95, height: 70, fit: pw.BoxFit.contain)
                        else
                          pw.Container(
                            width: 70,
                            height: 70,
                            decoration: pw.BoxDecoration(color: brandColor, borderRadius: pw.BorderRadius.circular(10)),
                            child: pw.Center(
                              child: pw.Text(
                                _initials(org.name),
                                style: pw.TextStyle(color: PdfColors.white, fontSize: 24, fontWeight: pw.FontWeight.bold),
                              ),
                            ),
                          ),
                        pw.SizedBox(width: 14),
                        pw.Expanded(
                          child: pw.Column(
                            crossAxisAlignment: pw.CrossAxisAlignment.start,
                            children: [
                              if (org.nameArabic.isNotEmpty) ...[
                                if (arabicFont != null)
                                  pw.Text(
                                    org.nameArabic,
                                    textDirection: pw.TextDirection.rtl,
                                    style: pw.TextStyle(font: arabicFont, fontSize: 22, color: brandColor),
                                  )
                                else
                                  pw.Text(org.nameArabic, style: const pw.TextStyle(fontSize: 16)),
                                pw.SizedBox(height: 6),
                              ],
                              pw.Text(
                                org.name,
                                style: pw.TextStyle(font: pw.Font.helveticaBold(), fontSize: 14, color: brandColor),
                              ),
                            ],
                          ),
                        ),
                      ],
                    ),
                    pw.SizedBox(height: 8),
                    pw.Container(height: 1.5, color: brandColor),
                  ],
                ),
              ),
              // Footer
              if (contactLine.isNotEmpty)
                pw.Positioned(
                  bottom: 25,
                  left: 20,
                  right: 20,
                  child: pw.Column(
                    children: [
                      pw.Container(height: 1.5, color: brandColor),
                      pw.SizedBox(height: 10),
                      pw.Text(
                        contactLine,
                        style: pw.TextStyle(font: pw.Font.times(), fontSize: 10, color: PdfColors.black),
                      ),
                    ],
                  ),
                ),
            ],
          );
        },
      ),
      build: (c) => [
        // --- Ref, Title, Date Header ---
        pw.Row(
          mainAxisAlignment: pw.MainAxisAlignment.spaceBetween,
          crossAxisAlignment: pw.CrossAxisAlignment.start,
          children: [
            pw.Text(
              'Ref: $reference',
              style: pw.TextStyle(font: font, fontSize: 11),
            ),
            pw.Column(
              children: [
                pw.Text(
                  title,
                  style: pw.TextStyle(font: fontBold, fontSize: 15),
                ),
                pw.Container(
                  height: 1,
                  width: 60,
                  color: PdfColors.black,
                ),
              ],
            ),
            pw.Text(
              'Date: ${df.format(issueDate)}',
              style: pw.TextStyle(font: font, fontSize: 11),
            ),
          ],
        ),
        pw.SizedBox(height: 15),

        // --- Client details block ---
        pw.Text(
          recipientTitle.endsWith(':') || recipientTitle.endsWith(',')
              ? recipientTitle
              : '$recipientTitle:',
          style: pw.TextStyle(font: font, fontSize: 11),
        ),
        if (salutation.isNotEmpty) ...[
          pw.SizedBox(height: 3),
          pw.Text(
            _safeText(salutation),
            style: pw.TextStyle(font: fontBold, fontSize: 11),
          ),
        ],
        pw.SizedBox(height: 3),
        pw.Text(
          _safeText(recipientName),
          style: pw.TextStyle(font: fontBold, fontSize: 11),
        ),
        if (recipientAddress.isNotEmpty) ...[
          pw.SizedBox(height: 2),
          for (final line in _formatAddressLines(recipientAddress))
            pw.Padding(
              padding: const pw.EdgeInsets.only(bottom: 1.5),
              child: pw.Text(
                _safeText(line),
                style: pw.TextStyle(font: font, fontSize: 10.5),
              ),
            ),
        ],
        pw.SizedBox(height: 15),

        // --- Project ---
        if (project.isNotEmpty) ...[
          pw.Text(
            'Project: ${_safeText(project)}',
            style: pw.TextStyle(font: fontBold, fontSize: 11),
          ),
          pw.SizedBox(height: 15),
        ],

        // --- Subject ---
        if (subject.isNotEmpty) ...[
          pw.Text(
            'Subject: ${_safeText(subject)}',
            style: pw.TextStyle(font: fontBold, fontSize: 11),
          ),
          pw.SizedBox(height: 15),
        ],

        // --- Extra labelled fields the user added (PO number, site, ...) ---
        for (final field in extraFields)
          if (field.$1.trim().isNotEmpty && field.$2.trim().isNotEmpty) ...[
            pw.Text(
              '${_safeText(field.$1)}: ${_safeText(field.$2)}',
              style: pw.TextStyle(font: fontBold, fontSize: 11),
            ),
            pw.SizedBox(height: 6),
          ],

        // --- Items Table ---
        ..._buildItemsTable(
          pageFormat: effectivePageFormat,
          isCustomTable: isCustomTable,
          items: items,
          customTable: customTable,
          money: money,
          font: font,
          fontBold: fontBold,
          isInvoice: isInvoice,
          taxPercent: taxPercent,
          tax: tax,
          total: total,
          retentionPercent: retentionPercent,
          retentionAmount: retentionAmount,
          retentionReleaseDate: retentionReleaseDate,
          additionalTables: additionalTables ?? const [],
          discountValue: discountValue,
          discountIsPercent: discountIsPercent,
          discountAmount: discountAmount,
          hideTableHeaders: hideTableHeaders,
          shippingCharges: shippingCharges,
          adjustment: adjustment,
          roundOff: roundOff,
          standardTableLabel: standardTableLabel,
          showSubtotal: showSubtotal,
        ),
        pw.SizedBox(height: 15),

        // --- Notes (Quotation) or Payment Terms / Bank Details (Invoice) ---
        if (isInvoice) ...[
            if (notes.isNotEmpty) ...[
            pw.Text(
              'Notes:',
              style: pw.TextStyle(font: fontBold, fontSize: 11),
            ),
            pw.SizedBox(height: 5),
            ..._buildBulletedLines(notes, font),
            pw.SizedBox(height: 25),
          ],
          if (paymentTerms.isNotEmpty) ...[
            pw.Text(
              'Payment Terms:',
              style: pw.TextStyle(font: fontBold, fontSize: 11),
            ),
            pw.SizedBox(height: 5),
            ..._buildBulletedLines(paymentTerms, font),
            pw.SizedBox(height: 15),
          ],
          if (bankDetails.isNotEmpty) ...[
            // A bordered Container wrapping a Table is still free to split
            // across a page break (the border only wraps whichever piece
            // rendered on a given page) -- so force this whole block onto a
            // fresh page first if it doesn't already have enough room,
            // rather than let it split mid-box. freeSpace is a generous
            // estimate of the block's own height (intro line + one row per
            // bank-details line + padding/border).
            pw.NewPage(freeSpace: 60.0 + bankDetails.split('\n').length * 22.0),
            pw.Container(
              padding: const pw.EdgeInsets.all(16.0),
              decoration: pw.BoxDecoration(
                border: pw.Border.all(color: PdfColors.black, width: 1.0),
                borderRadius: pw.BorderRadius.circular(2.0),
              ),
              child: pw.Column(
                crossAxisAlignment: pw.CrossAxisAlignment.start,
                children: [
                  pw.Text(
                    'Direct Transfer of funds can also be made to our account which is furnished below.',
                    style: pw.TextStyle(font: font, fontSize: 11),
                  ),
                  pw.SizedBox(height: 5),
                  _buildBankTable(bankDetails, font),
                ],
              ),
            ),
            pw.SizedBox(height: 25),
          ],
        ] else ...[
          // For Quote
          if (paymentTerms.isNotEmpty) ...[
            pw.Text(
              'Payment Terms:',
              style: pw.TextStyle(font: fontBold, fontSize: 11),
            ),
            pw.SizedBox(height: 5),
            ..._buildBulletedLines(paymentTerms, font),
            pw.SizedBox(height: 15),
          ],
          if (notes.isNotEmpty) ...[
            pw.Text(
              'Notes:',
              style: pw.TextStyle(font: fontBold, fontSize: 11),
            ),
            pw.SizedBox(height: 5),
            ..._buildBulletedLines(notes, font),
            pw.SizedBox(height: 25),
          ]
        ],
      ],
    ));

    return doc.save();
  }

  static String _safeCurrencySymbol(String currency) {
    if (currency.isEmpty) return '';
    return currency
        .replaceAll('₹', 'Rs.')
        .replaceAll('₽', 'RUB')
        .replaceAll('₺', 'TRY')
        .replaceAll('₴', 'UAH')
        .replaceAll('₸', 'KZT');
  }

  static String _safeText(String text) {
    if (text.isEmpty) return text;
    return text
        .replaceAll('₹', 'Rs.')
        .replaceAll('•', '·')
        .replaceAll('–', '-')
        .replaceAll('—', '--')
        .replaceAll('‘', "'")
        .replaceAll('’', "'")
        .replaceAll('“', '"')
        .replaceAll('”', '"')
        .replaceAll('…', '...')
        .replaceAll('\u00A0', ' ');
  }

  static List<String> _formatAddressLines(String address) {
    if (address.isEmpty) return const [];
    final normalized = address.replaceAll(r'\n', '\n');
    return normalized
        .split(RegExp(r'\r?\n'))
        .map((line) => line.trim())
        .where((line) => line.isNotEmpty)
        .toList();
  }

  static Future<pw.MemoryImage?> _fetchBrandingImage(
    String url, {
    String? fallbackAsset,
  }) async {
    final trimmedUrl = url.trim();
    if (trimmedUrl.isNotEmpty) {
      if (trimmedUrl.startsWith('assets/')) {
        try {
          final data = await rootBundle.load(trimmedUrl);
          return pw.MemoryImage(data.buffer.asUint8List());
        } catch (e) {
          // ignore: avoid_print
          print('[PDF] Error loading branding asset $trimmedUrl: $e');
        }
      } else {
        try {
          final response = await http.get(Uri.parse(trimmedUrl));
          if (response.statusCode == 200) {
            return pw.MemoryImage(response.bodyBytes);
          }
        } catch (e) {
          // ignore: avoid_print
          print('[PDF] Error loading branding asset $trimmedUrl: $e');
        }
      }
    }
    if (fallbackAsset != null && fallbackAsset.isNotEmpty) {
      try {
        final data = await rootBundle.load(fallbackAsset);
        return pw.MemoryImage(data.buffer.asUint8List());
      } catch (e) {
        // ignore: avoid_print
        print('[PDF] Error loading fallback asset $fallbackAsset: $e');
      }
    }
    return null;
  }

  static PdfColor _parseBrandColor(String hex) {
    final cleaned = hex.trim().replaceAll('#', '');
    if (cleaned.length == 6) {
      final parsed = int.tryParse(cleaned, radix: 16);
      if (parsed != null) return PdfColor.fromInt(0xFF000000 | parsed);
    }
    return PdfColor.fromInt(0xFF0F3284);
  }

  static String _contactLine(Organization org) {
    final parts = [
      if (org.phone.isNotEmpty) 'Phone : ${org.phone}',
      if (org.email.isNotEmpty) 'Email: ${org.email}',
      if (org.address.isNotEmpty)
        org.address.replaceAll(r'\n', '\n').replaceAll(RegExp(r'\r?\n'), ', '),
    ];
    return parts.join('   •   ');
  }

  static Future<Uint8List> _letterDoc({
    required Organization org,
    required DateTime issueDate,
    required String recipientName,
    required String recipientAddress,
    required String subject,
    required String greeting,
    required List<String> paragraphs,
    required String signatoryName,
    required String signatoryTitle,
    String pdfLayout = 'letterhead',
  }) async {
    final doc = pw.Document();
    final df = DateFormat.yMMMd();

    final logoImage = await _fetchBrandingImage(org.logoUrl, fallbackAsset: 'assets/logo.png');
    final letterheadImage = await _fetchBrandingImage(org.letterheadUrl, fallbackAsset: 'assets/letterhead.jpeg');
    final brandColor = _parseBrandColor(org.brandColor);
    final effectivePdfLayout = pdfLayout.trim().isNotEmpty
        ? pdfLayout.trim()
        : (org.defaultPdfTemplate.trim().isNotEmpty ? org.defaultPdfTemplate.trim() : 'letterhead');
    final usingLetterheadImage = effectivePdfLayout == 'letterhead' && letterheadImage != null;
    final contactLine = _contactLine(org);

    doc.addPage(pw.MultiPage(
      footer: (c) => usingLetterheadImage ? pw.SizedBox() : _pageFooter(c),
      pageTheme: pw.PageTheme(
        pageFormat: PdfPageFormat.a4,
        margin: pw.EdgeInsets.fromLTRB(50, usingLetterheadImage ? 115 : 120, 50, 50),
        buildBackground: (c) {
          if (usingLetterheadImage) {
            return pw.FullPage(
              ignoreMargins: true,
              child: pw.Image(letterheadImage, fit: pw.BoxFit.fill),
            );
          }
          return pw.Stack(
            children: [
              pw.Positioned(
                top: 20,
                left: 20,
                right: 20,
                child: pw.Column(
                  children: [
                    pw.Row(
                      crossAxisAlignment: pw.CrossAxisAlignment.start,
                      children: [
                        if (logoImage != null)
                          pw.Image(logoImage, width: 80, height: 60, fit: pw.BoxFit.contain)
                        else
                          pw.Container(
                            width: 60,
                            height: 60,
                            decoration: pw.BoxDecoration(color: brandColor, borderRadius: pw.BorderRadius.circular(8)),
                            child: pw.Center(
                              child: pw.Text(
                                _initials(org.name),
                                style: pw.TextStyle(color: PdfColors.white, fontSize: 20, fontWeight: pw.FontWeight.bold),
                              ),
                            ),
                          ),
                        pw.SizedBox(width: 15),
                        pw.Expanded(
                          child: pw.Column(
                            crossAxisAlignment: pw.CrossAxisAlignment.start,
                            children: [
                              pw.Text(org.name, style: pw.TextStyle(fontSize: 16, fontWeight: pw.FontWeight.bold, color: brandColor)),
                              if (org.tagline.isNotEmpty)
                                pw.Text(org.tagline, style: const pw.TextStyle(fontSize: 9, color: PdfColors.grey700)),
                            ],
                          ),
                        ),
                      ],
                    ),
                    pw.SizedBox(height: 10),
                    pw.Container(height: 1.5, color: brandColor),
                  ],
                ),
              ),
              if (contactLine.isNotEmpty)
                pw.Positioned(
                  bottom: 20,
                  left: 20,
                  right: 20,
                  child: pw.Column(
                    children: [
                      pw.Container(height: 1.5, color: brandColor),
                      pw.SizedBox(height: 6),
                      pw.Text(contactLine, style: const pw.TextStyle(fontSize: 9, color: PdfColors.black), textAlign: pw.TextAlign.center),
                    ],
                  ),
                ),
            ],
          );
        },
      ),
      build: (c) => [
        pw.Text(df.format(issueDate), style: const pw.TextStyle(fontSize: 11)),
        pw.SizedBox(height: 20),
        if (recipientName.isNotEmpty)
          pw.Text(recipientName, style: pw.TextStyle(fontWeight: pw.FontWeight.bold)),
        if (recipientAddress.isNotEmpty) ...[
          pw.SizedBox(height: 2),
          for (final line in _formatAddressLines(recipientAddress))
            pw.Padding(
              padding: const pw.EdgeInsets.only(bottom: 1.5),
              child: pw.Text(_safeText(line), style: const pw.TextStyle(fontSize: 11)),
            ),
        ],
        pw.SizedBox(height: 24),
        pw.Text('Subject: $subject',
            style: pw.TextStyle(fontWeight: pw.FontWeight.bold, fontSize: 12)),
        pw.SizedBox(height: 20),
        pw.Text(greeting, style: const pw.TextStyle(fontSize: 12)),
        pw.SizedBox(height: 14),
        for (final p in paragraphs) ...[
          pw.Paragraph(
            text: p,
            style: const pw.TextStyle(fontSize: 11.5, lineSpacing: 3),
          ),
          pw.SizedBox(height: 4),
        ],
        pw.SizedBox(height: 28),
        pw.Text('Sincerely,', style: const pw.TextStyle(fontSize: 11.5)),
        pw.SizedBox(height: 40),
        if (signatoryName.isNotEmpty)
          pw.Text(signatoryName, style: pw.TextStyle(fontWeight: pw.FontWeight.bold)),
        if (signatoryTitle.isNotEmpty)
          pw.Text(signatoryTitle, style: const pw.TextStyle(color: PdfColors.grey700, fontSize: 11)),
        if (org.name.isNotEmpty)
          pw.Text(org.name, style: const pw.TextStyle(color: PdfColors.grey700, fontSize: 11)),
      ],
    ));

    return doc.save();
  }

  static Future<Uint8List> undertakingLetter(
      Organization org, UndertakingLetter letter, {String pdfLayout = 'letterhead'}) async {
    final doc = pw.Document();
    final df = DateFormat('dd/MM/yyyy');
    final issueDateStr = df.format(letter.issueDate);

    final fontNormal = pw.Font.helvetica();
    final fontBold = pw.Font.helveticaBold();

    final letterheadImage = await _fetchBrandingImage(org.letterheadUrl, fallbackAsset: 'assets/letterhead.jpeg');
    final effectivePdfLayout = pdfLayout.trim().isNotEmpty
        ? pdfLayout.trim()
        : (org.defaultPdfTemplate.trim().isNotEmpty ? org.defaultPdfTemplate.trim() : 'letterhead');
    final usingLetterheadImage = effectivePdfLayout == 'letterhead' && letterheadImage != null;

    doc.addPage(pw.MultiPage(
      footer: (c) => usingLetterheadImage
          ? pw.SizedBox()
          : pw.Column(
              children: [
                pw.Container(
                  height: 1.5,
                  color: PdfColor.fromInt(0xFF0F3284),
                ),
                pw.SizedBox(height: 6),
                pw.Text(
                  'Phone: 0542545456, 0507985449, Email: info@nikithtechservice.com, Dubai - U.A.E',
                  style: pw.TextStyle(font: fontBold, fontSize: 10, color: PdfColors.black),
                  textAlign: pw.TextAlign.center,
                ),
              ],
            ),
      pageTheme: pw.PageTheme(
        pageFormat: PdfPageFormat.a4,
        margin: pw.EdgeInsets.fromLTRB(40, usingLetterheadImage ? 115 : 30, 40, 40),
        buildBackground: (c) {
          if (usingLetterheadImage) {
            return pw.FullPage(
              ignoreMargins: true,
              child: pw.Image(letterheadImage, fit: pw.BoxFit.fill),
            );
          }
          return pw.SizedBox();
        },
      ),
      build: (c) => [
        // Top Header matching NNT header design (only if not using letterhead image)
        if (!usingLetterheadImage) ...[
          pw.Row(
            mainAxisAlignment: pw.MainAxisAlignment.spaceBetween,
            crossAxisAlignment: pw.CrossAxisAlignment.center,
            children: [
              pw.Row(
                children: [
                  pw.Container(
                    padding: const pw.EdgeInsets.symmetric(horizontal: 8, vertical: 4),
                    decoration: const pw.BoxDecoration(
                      color: PdfColor.fromInt(0xFF0F3284),
                    ),
                    child: pw.Text(
                      'NNT',
                      style: pw.TextStyle(
                        font: fontBold,
                        fontSize: 16,
                        color: PdfColors.red600,
                      ),
                    ),
                  ),
                  pw.SizedBox(width: 10),
                  pw.Column(
                    crossAxisAlignment: pw.CrossAxisAlignment.start,
                    children: [
                      pw.Text(
                        'نـيـكـث نـوفـا لـلـخـدمـات الـفـنـيـة ذ.م.م',
                        style: pw.TextStyle(font: fontBold, fontSize: 12, color: PdfColor.fromInt(0xFF0F3284)),
                      ),
                      pw.Text(
                        'NIKITH NOVA TECHNICAL SERVICES L.L.C',
                        style: pw.TextStyle(font: fontBold, fontSize: 14, color: PdfColors.red700),
                      ),
                    ],
                  ),
                ],
              ),
            ],
          ),
          pw.SizedBox(height: 4),
          pw.Container(height: 2, color: PdfColor.fromInt(0xFF0F3284)),
          pw.SizedBox(height: 15),
        ],

        // Title and Date
        pw.Row(
          mainAxisAlignment: pw.MainAxisAlignment.spaceBetween,
          children: [
            pw.SizedBox(width: 100),
            pw.Text(
              'UNDERTAKING LETTER',
              style: pw.TextStyle(font: fontBold, fontSize: 14),
            ),
            pw.Text(
              'DATE: $issueDateStr',
              style: pw.TextStyle(font: fontBold, fontSize: 10),
            ),
          ],
        ),
        pw.SizedBox(height: 15),

        // Recipient details
        pw.Text('To,', style: pw.TextStyle(font: fontNormal, fontSize: 11)),
        pw.SizedBox(height: 4),
        pw.Text(
          'M/S: ${letter.clientName.toUpperCase()}',
          style: pw.TextStyle(font: fontBold, fontSize: 11),
        ),
        if (letter.project.isNotEmpty) ...[
          pw.SizedBox(height: 4),
          pw.Text(
            'PROJECT: ${letter.project.toUpperCase()}',
            style: pw.TextStyle(font: fontBold, fontSize: 11),
          ),
        ],
        if (letter.poBox.isNotEmpty) ...[
          pw.SizedBox(height: 4),
          pw.Text(
            'PO.BOX.NO.${letter.poBox}',
            style: pw.TextStyle(font: fontBold, fontSize: 11),
          ),
        ],
        if (letter.attn.isNotEmpty) ...[
          pw.SizedBox(height: 4),
          pw.Text(
            'ATT: ${letter.attn.toUpperCase()}',
            style: pw.TextStyle(font: fontBold, fontSize: 11),
          ),
        ],
        pw.SizedBox(height: 8),
        pw.Text(
          'SUBJECT: UNDERTAKING LETTER',
          style: pw.TextStyle(font: fontBold, fontSize: 11),
        ),
        pw.SizedBox(height: 12),

        pw.Text('Dear sir,', style: pw.TextStyle(font: fontNormal, fontSize: 11)),
        pw.SizedBox(height: 8),

        pw.Text(
          'We hereby confirm that below mentioned workers are under NNT services supervision with valid emirates ID / passport. We would like to mobilize them to work with your company as per the signed sub-contractor agreement for the above project. In case of any injury, safety violation, and untoward incidents due to work at site, we will take full responsibility for the necessary action and we confirm that ${letter.clientName.isEmpty ? "CARAWAN" : letter.clientName.split(" ").first} will not be responsible for all the liabilities and claims.',
          style: pw.TextStyle(font: fontNormal, fontSize: 11, lineSpacing: 3),
        ),
        pw.SizedBox(height: 15),

        // Worker Table
        pw.Table(
          border: pw.TableBorder.all(color: PdfColors.black, width: 0.8),
          children: [
            // Table Header
            pw.TableRow(
              decoration: const pw.BoxDecoration(color: PdfColors.grey200),
              children: [
                _tableHeader('s.n', fontBold),
                _tableHeader('name', fontBold),
                _tableHeader('trade', fontBold),
                _tableHeader('EID/passport no', fontBold),
                _tableHeader('nationality', fontBold),
              ],
            ),
            // Table Rows
            for (int i = 0; i < letter.selectedEmployees.length; i++) ...[
              pw.TableRow(
                children: [
                  _tableCell('${i + 1}', fontNormal, align: pw.TextAlign.center),
                  _tableCell(letter.selectedEmployees[i].name.toLowerCase(), fontNormal),
                  _tableCell(letter.selectedEmployees[i].role.toLowerCase(), fontNormal),
                  _tableCell(
                    letter.selectedEmployees[i].documentId,
                    fontNormal,
                    align: pw.TextAlign.center,
                  ),
                  _tableCell(letter.selectedEmployees[i].nationality.toLowerCase(), fontNormal, align: pw.TextAlign.center),
                ],
              ),
            ],
          ],
        ),
      ],
    ));

    return doc.save();
  }

  static pw.Widget _tableHeader(String text, pw.Font font) {
    return pw.Padding(
      padding: const pw.EdgeInsets.symmetric(vertical: 5, horizontal: 6),
      child: pw.Text(
        text,
        style: pw.TextStyle(font: font, fontSize: 10),
        textAlign: pw.TextAlign.center,
      ),
    );
  }

  static pw.Widget _tableCell(String text, pw.Font font, {pw.TextAlign align = pw.TextAlign.left}) {
    return pw.Padding(
      padding: const pw.EdgeInsets.symmetric(vertical: 4, horizontal: 6),
      child: pw.Text(
        text,
        style: pw.TextStyle(font: font, fontSize: 10),
        textAlign: align,
      ),
    );
  }

  static String subjectFor(LetterType t) => switch (t) {
        LetterType.experience => 'Experience Letter',
        LetterType.relieving => 'Relieving Letter',
        LetterType.recommendation => 'Letter of Recommendation',
        LetterType.warning => 'Formal Warning',
        LetterType.termination => 'Termination of Employment',
        LetterType.appreciation => 'Letter of Appreciation',
        LetterType.promotion => 'Promotion & Role Change',
        LetterType.salaryRevision => 'Salary Revision',
        LetterType.undertaking => 'Undertaking Letter',
      };

  static List<String> _letterBody(
      LetterType t, Organization org, Map<String, dynamic> d) {
    final df = DateFormat.yMMMd();
    final money = NumberFormat.currency(symbol: _safeCurrencySymbol(org.currency));
    final name = (d['employee_name'] as String?) ?? 'the employee';
    final position = (d['position'] as String?) ?? '';
    final company = org.name.isEmpty ? (d['company_name'] as String? ?? 'the Company') : org.name;
    final joining = _parseDate(d['joining_date']);
    final last = _parseDate(d['last_working_day']);
    final details = (d['details'] as String?)?.trim() ?? '';

    switch (t) {
      case LetterType.undertaking:
        return [
          'Undertaking letter for site worker mobilization.',
        ];
      case LetterType.experience:
        return [
          'This is to certify that $name was employed with $company as $position'
              '${joining != null ? " from ${df.format(joining)}" : ""}'
              '${last != null ? " to ${df.format(last)}" : ""}.',
          'During their tenure, we found $name to be sincere, hardworking, and professional in their approach. '
              'They contributed meaningfully to the team and consistently met the expectations of their role.',
          if (details.isNotEmpty) details,
          'We wish $name success in all future endeavors.',
        ];
      case LetterType.relieving:
        return [
          'This letter confirms that $name, who was serving as $position at $company, '
              'has been relieved from their duties'
              '${last != null ? " effective ${df.format(last)}" : ""}.',
          'All formalities associated with the separation, including handover of assets and knowledge transfer, have been completed.',
          if (details.isNotEmpty) details,
          'We thank $name for their contributions and wish them the very best for the future.',
        ];
      case LetterType.recommendation:
        return [
          'I am pleased to recommend $name, who has worked with us at $company as $position.',
          details.isNotEmpty
              ? details
              : 'During their time with us, $name demonstrated strong professional skills, a collaborative attitude, '
                  'and consistent delivery on responsibilities. They would be a valuable addition to any team.',
          'I recommend $name without reservation. Please feel free to contact me should you require any further information.',
        ];
      case LetterType.warning:
        return [
          'This letter serves as a formal warning regarding your recent conduct / performance at $company.',
          details.isNotEmpty
              ? 'Specifically: $details'
              : 'The matter has been discussed with you and documented for record.',
          'You are expected to correct the concerns noted above with immediate effect. Failure to do so may result in further disciplinary action, '
              'up to and including termination of employment.',
          'We trust that you will treat this matter with the seriousness it deserves.',
        ];
      case LetterType.termination:
        return [
          'This letter is to inform you that your employment with $company as $position is being terminated'
              '${last != null ? ", effective ${df.format(last)}" : ""}.',
          details.isNotEmpty
              ? 'Reason: $details'
              : 'The decision has been made after careful consideration and discussion.',
          'You are requested to complete all handover formalities and return company property by the effective date. '
              'Final settlement will be processed per company policy.',
          'We thank you for your service and wish you the best in your future endeavors.',
        ];
      case LetterType.appreciation:
        return [
          'On behalf of $company, I would like to extend our sincere appreciation for your outstanding contribution as $position.',
          details.isNotEmpty
              ? details
              : 'Your dedication, initiative, and consistent quality of work have not gone unnoticed — you set a high bar for the team.',
          'Thank you for your hard work and commitment. We look forward to your continued success at $company.',
        ];
      case LetterType.promotion:
        final newRole = (d['new_role'] as String?) ?? position;
        return [
          'We are delighted to inform you of your promotion from $position to $newRole at $company'
              '${last != null ? ", effective ${df.format(last)}" : ""}.',
          'This promotion is a recognition of your performance, leadership, and the impact you have had on the organization. '
              'We are confident you will continue to excel in your new role.',
          if (details.isNotEmpty) details,
          'All other terms of your employment remain unchanged unless communicated separately. Congratulations once again!',
        ];
      case LetterType.salaryRevision:
        final newSalary = (d['new_salary'] as num?)?.toDouble() ?? 0;
        return [
          'We are pleased to inform you that your annual compensation has been revised in recognition of your performance and contribution to $company.',
          'Your new annual salary is ${money.format(newSalary)}'
              '${last != null ? ", effective ${df.format(last)}" : ""}.',
          if (details.isNotEmpty) details,
          'All other terms of your employment remain unchanged. Thank you for your continued dedication.',
        ];
    }
  }

  static pw.Widget _pageFooter(pw.Context c) {
    return pw.Container(
      alignment: pw.Alignment.centerRight,
      margin: const pw.EdgeInsets.only(top: 12),
      child: pw.Text(
        'Page ${c.pageNumber} of ${c.pagesCount}',
        style: const pw.TextStyle(color: PdfColors.grey500, fontSize: 9),
      ),
    );
  }

  static String _initials(String name) {
    final parts = name.trim().split(RegExp(r'\s+'));
    if (parts.isEmpty || parts.first.isEmpty) return '?';
    if (parts.length == 1) return parts.first.substring(0, 1).toUpperCase();
    return (parts.first.substring(0, 1) + parts.last.substring(0, 1)).toUpperCase();
  }

  static String _firstName(String full) {
    final parts = full.trim().split(RegExp(r'\s+'));
    return parts.isEmpty ? full : parts.first;
  }

  static DateTime? _parseDate(Object? v) {
    if (v == null) return null;
    if (v is DateTime) return v;
    return DateTime.tryParse(v.toString());
  }

  static pw.TableRow _makeSummaryRow({
    required String label,
    required double val,
    required NumberFormat money,
    required pw.Font fontBold,
    required int colCount,
    bool isNegative = false,
    String extraText = '',
    pw.Border? Function(int colIdx)? cellBorderBuilder,
    double fontSize = 10,
    double hPad = 6,
    double vPad = 6,
  }) {
    final cells = <pw.Widget>[];
    for (int i = 0; i < colCount; i++) {
      final border = cellBorderBuilder?.call(i);
      if (i == colCount - 2) {
        cells.add(
          pw.Container(
            padding: pw.EdgeInsets.symmetric(horizontal: hPad, vertical: vPad),
            alignment: pw.Alignment.centerRight,
            decoration: border != null ? pw.BoxDecoration(border: border) : null,
            child: pw.Text(label + extraText, style: pw.TextStyle(font: fontBold, fontSize: fontSize)),
          ),
        );
      } else if (i == colCount - 1) {
        final prefix = isNegative ? '-' : '';
        cells.add(
          pw.Container(
            padding: pw.EdgeInsets.symmetric(horizontal: hPad, vertical: vPad),
            alignment: pw.Alignment.centerRight,
            decoration: border != null ? pw.BoxDecoration(border: border) : null,
            child: pw.Text('$prefix${money.format(val)}', style: pw.TextStyle(font: fontBold, fontSize: fontSize)),
          ),
        );
      } else {
        final pw.Border? emptyBorder = border != null
            ? pw.Border(
                top: border.top,
                bottom: border.bottom,
                left: i == 0 ? border.left : pw.BorderSide.none,
                right: pw.BorderSide.none,
              )
            : null;
        cells.add(
          pw.Container(
            decoration: emptyBorder != null ? pw.BoxDecoration(border: emptyBorder) : null,
            child: pw.SizedBox(),
          ),
        );
      }
    }
    return pw.TableRow(
      decoration: const pw.BoxDecoration(color: PdfColors.white),
      children: cells,
    );
  }

  // Single source of truth for which summary lines appear and in what order --
  // both the inline (in-table) rendering and the boxed (right-aligned)
  // rendering read from this, so Subtotal/Discount/Tax/Shipping/Adjustment/
  // RoundOff/Retention/Total selection logic lives in exactly one place.
  static List<({String label, double val, bool isNegative, String extraText})> _summaryLines({
    required double subtotal,
    required double taxPercent,
    required double tax,
    required double retentionPercent,
    required double retentionAmount,
    required DateTime? retentionReleaseDate,
    required bool isInvoice,
    bool includeSubtotalRow = true,
    double discountValue = 0,
    bool discountIsPercent = true,
    double discountAmount = 0,
    double shippingCharges = 0,
    double adjustment = 0,
    double roundOff = 0,
    double? exactTotal,
  }) {
    if (!includeSubtotalRow) {
      return const [];
    }
    final lines = <({String label, double val, bool isNegative, String extraText})>[];

    if (includeSubtotalRow) {
      lines.add((label: 'Subtotal', val: subtotal, isNegative: false, extraText: ''));
    }

    if (discountValue != 0) {
      final label = discountIsPercent ? 'Discount (${discountValue.toStringAsFixed(0)}%)' : 'Discount';
      lines.add((label: label, val: discountAmount, isNegative: true, extraText: ''));
    }

    if (taxPercent > 0) {
      lines.add((label: 'Tax (${taxPercent.toStringAsFixed(0)}%)', val: tax, isNegative: false, extraText: ''));
    }

    if (shippingCharges != 0) {
      lines.add((label: 'Shipping Charges', val: shippingCharges, isNegative: false, extraText: ''));
    }
    if (adjustment != 0) {
      lines.add((label: 'Adjustment', val: adjustment, isNegative: false, extraText: ''));
    }
    if (roundOff != 0) {
      lines.add((label: 'Round Off', val: roundOff, isNegative: false, extraText: ''));
    }

    // The document's own total (computed once, in whole minor units, by the shared money code) wins; adding the rounded parts
    // back together here could differ from it by a minor unit.
    final double grossTotal = exactTotal ?? (subtotal - discountAmount + tax + shippingCharges + adjustment + roundOff);

    if (retentionPercent > 0) {
      lines.add((label: 'Gross Total', val: grossTotal, isNegative: false, extraText: ''));
      final releaseStr = retentionReleaseDate != null
          ? ' (Release: ${DateFormat('MMM d, yyyy').format(retentionReleaseDate)})'
          : '';
      lines.add((
        label: 'Retention (${retentionPercent.toStringAsFixed(0)}%)',
        val: retentionAmount,
        isNegative: true,
        extraText: releaseStr,
      ));
    }

    final double dueNow = retentionPercent > 0 ? (grossTotal - retentionAmount) : grossTotal;
    final String finalLabel = retentionPercent > 0 ? (isInvoice ? 'Balance Due Now' : 'Payable Now') : 'Total';
    lines.add((label: finalLabel, val: dueNow, isNegative: false, extraText: ''));

    return lines;
  }

  // Right-aligned, ~240pt boxed rendering of the summary lines.
  // Provides ample horizontal room for labels like "Shipping Charges",
  // "Adjustment", and "Retention" without cramped column wrapping.
  static pw.Widget _buildSummaryBox({
    required double subtotal,
    required double taxPercent,
    required double tax,
    required double retentionPercent,
    required double retentionAmount,
    required DateTime? retentionReleaseDate,
    required NumberFormat money,
    required pw.Font font,
    required pw.Font fontBold,
    required bool isInvoice,
    bool includeSubtotalRow = true,
    double discountValue = 0,
    bool discountIsPercent = true,
    double discountAmount = 0,
    double shippingCharges = 0,
    double adjustment = 0,
    double roundOff = 0,
    double? exactTotal,
  }) {
    final lines = _summaryLines(
      subtotal: subtotal,
      taxPercent: taxPercent,
      tax: tax,
      retentionPercent: retentionPercent,
      retentionAmount: retentionAmount,
      retentionReleaseDate: retentionReleaseDate,
      isInvoice: isInvoice,
      includeSubtotalRow: includeSubtotalRow,
      discountValue: discountValue,
      discountIsPercent: discountIsPercent,
      discountAmount: discountAmount,
      shippingCharges: shippingCharges,
      adjustment: adjustment,
      roundOff: roundOff,
      exactTotal: exactTotal,
    );
    if (lines.isEmpty) return pw.SizedBox();
    final lastIdx = lines.length - 1;
    return pw.Container(
      width: 240,
      child: pw.Column(
        crossAxisAlignment: pw.CrossAxisAlignment.stretch,
        children: [
          for (int i = 0; i < lastIdx; i++)
            pw.Padding(
              padding: const pw.EdgeInsets.symmetric(vertical: 3),
              child: pw.Row(
                mainAxisAlignment: pw.MainAxisAlignment.spaceBetween,
                children: [
                  pw.Expanded(
                    child: pw.Text(
                      lines[i].label + lines[i].extraText,
                      style: pw.TextStyle(font: font, fontSize: 10, color: PdfColors.grey800),
                    ),
                  ),
                  pw.SizedBox(width: 8),
                  pw.Text(
                    '${lines[i].isNegative ? '-' : ''}${money.format(lines[i].val)}',
                    style: pw.TextStyle(font: font, fontSize: 10, color: PdfColors.grey800),
                  ),
                ],
              ),
            ),
          pw.Container(
            margin: const pw.EdgeInsets.only(top: 4),
            padding: const pw.EdgeInsets.symmetric(vertical: 4),
            decoration: const pw.BoxDecoration(
              border: pw.Border(
                top: pw.BorderSide(color: PdfColors.black, width: 1.0),
                bottom: pw.BorderSide(color: PdfColors.black, width: 1.0),
              ),
            ),
            child: pw.Row(
              mainAxisAlignment: pw.MainAxisAlignment.spaceBetween,
              children: [
                pw.Expanded(
                  child: pw.Text(
                    lines[lastIdx].label + lines[lastIdx].extraText,
                    style: pw.TextStyle(font: fontBold, fontSize: 11),
                  ),
                ),
                pw.SizedBox(width: 8),
                pw.Text(
                  '${lines[lastIdx].isNegative ? '-' : ''}${money.format(lines[lastIdx].val)}',
                  style: pw.TextStyle(font: fontBold, fontSize: 11),
                ),
              ],
            ),
          ),
        ],
      ),
    );
  }

  static List<pw.Widget> _buildItemsTable({
    PdfPageFormat? pageFormat,
    required bool isCustomTable,
    required List<LineItem> items,
    required CustomTable? customTable,
    required NumberFormat money,
    required pw.Font font,
    required pw.Font fontBold,
    required bool isInvoice,
    double taxPercent = 0,
    double tax = 0,
    double total = 0,
    double retentionPercent = 0,
    double retentionAmount = 0,
    DateTime? retentionReleaseDate,
    List<CustomTable> additionalTables = const [],
    double discountValue = 0,
    bool discountIsPercent = true,
    double discountAmount = 0,
    double shippingCharges = 0,
    double adjustment = 0,
    double roundOff = 0,
    String standardTableLabel = '',
    bool showSubtotal = true,
    bool hideTableHeaders = false,
  }) {
    final moneyNoSymbol = NumberFormat.currency(symbol: '', decimalDigits: money.decimalDigits);
    if (isCustomTable && customTable != null) {
      final allCandidateTables = [customTable, ...additionalTables];
      // Filter out tables that are completely empty so ghost tables don't render
      final allTables = <CustomTable>[];
      for (int i = 0; i < allCandidateTables.length; i++) {
        final t = allCandidateTables[i];
        final hasContent = t.rows.any((r) => r.any((c) => c.trim().isNotEmpty));
        if (i == 0 || hasContent) {
          allTables.add(t);
        }
      }
      if (allTables.isEmpty) allTables.add(customTable);

      final blockWidgets = <pw.Widget>[];
      double cumulativeSubtotal = 0;
      for (int blockIdx = 0; blockIdx < allTables.length; blockIdx++) {
        final currentTable = allTables[blockIdx];
        final bool isLastBlock = blockIdx == allTables.length - 1;
        final double subtotal = currentTable.subtotal;
        final int colCount = currentTable.headers.length;

        // Filter out completely empty rows (unless all rows are empty in the primary table)
        final validRows = currentTable.rows.where((row) => row.any((c) => c.trim().isNotEmpty)).toList();
        final effectiveRows = validRows.isNotEmpty ? validRows : [List.filled(colCount, '')];

        bool isCellMergedBelow(int rIdx, int cIdx) {
          if (rIdx < 0 || rIdx + 1 >= effectiveRows.length) return false;
          final nextRow = effectiveRows[rIdx + 1];
          return cIdx < nextRow.length && nextRow[cIdx] == '^^';
        }

        bool isCellMergedAbove(int rIdx, int cIdx) {
          if (rIdx < 0 || rIdx >= effectiveRows.length) return false;
          final currentRow = effectiveRows[rIdx];
          return cIdx < currentRow.length && currentRow[cIdx] == '^^';
        }

        bool isCellMergedRight(int rIdx, int cIdx) {
          if (rIdx < 0 || rIdx >= effectiveRows.length) return false;
          final currentRow = effectiveRows[rIdx];
          return cIdx + 1 < currentRow.length && currentRow[cIdx + 1] == '<<';
        }

        pw.Border buildCellBorder(int rIdx, int cIdx) {
          final pw.BorderSide borderSide = pw.BorderSide(color: isInvoice ? PdfColors.black : PdfColors.grey, width: 0.8);
          return pw.Border(
            left: cIdx == 0 ? borderSide : pw.BorderSide.none,
            right: isCellMergedRight(rIdx, cIdx) ? pw.BorderSide.none : borderSide,
            top: isCellMergedAbove(rIdx, cIdx) ? pw.BorderSide.none : borderSide,
            bottom: isCellMergedBelow(rIdx, cIdx) ? pw.BorderSide.none : borderSide,
          );
        }

        final double availableWidth = (pageFormat ?? PdfPageFormat.a4).width - 60.0;

        // Deterministic font-aware layout resolution:
        final layout = LayoutResolver.resolve(
          table: currentTable,
          preferredAvailableWidth: availableWidth,
          targetPageFormat: pageFormat,
        );

        final columnWidths = layout.pwColumnWidths;
        final double tableFontSize = layout.fontSize;
        final double hPad = layout.horizontalPadding;
        final double vPad = layout.verticalPadding;

        cumulativeSubtotal += subtotal;

        List<pw.TableRow> summaryRows;
        pw.Widget? summaryBox;
        if (isLastBlock && currentTable.showTotal) {
          // The grand total summary always renders as a right-aligned box after the table
          // to ensure ample room for labels (Tax, Shipping, Adjustment, Total) without column wrapping.
          summaryRows = [];
          summaryBox = _buildSummaryBox(
            subtotal: cumulativeSubtotal,
            taxPercent: taxPercent,
            tax: tax,
            retentionPercent: retentionPercent,
            retentionAmount: retentionAmount,
            retentionReleaseDate: retentionReleaseDate,
            money: money,
            font: font,
            fontBold: fontBold,
            isInvoice: isInvoice,
            includeSubtotalRow: showSubtotal && currentTable.showSubtotal,
            discountValue: discountValue,
            discountIsPercent: discountIsPercent,
            discountAmount: discountAmount,
            shippingCharges: shippingCharges,
            adjustment: adjustment,
            roundOff: roundOff,
            exactTotal: total != 0 ? total : null,
          );
        } else if (showSubtotal && currentTable.showSubtotal) {
          summaryRows = [
            _makeSummaryRow(
              label: 'Subtotal',
              val: subtotal,
              money: money,
              fontBold: fontBold,
              colCount: colCount,
              cellBorderBuilder: (cIdx) => buildCellBorder(effectiveRows.length, cIdx),
              fontSize: tableFontSize,
              hPad: hPad,
              vPad: vPad,
            ),
          ];
        } else {
          summaryRows = [];
        }

        pw.Alignment getAlignment(int colIdx) {
          if (colIdx == currentTable.amountColumnIndex) {
            return pw.Alignment.centerRight;
          }
          final header = currentTable.headers[colIdx].trim().toLowerCase();
          if (header.contains('desc') || header.contains('scope') || header.contains('activity') || header.contains('details') || header.contains('job')) {
            return pw.Alignment.centerLeft;
          }
          if (header == 's.n' || header == 's.n.' || header == 's. no' || header == 's.no' || header == 'sn' || header == 'no' || header == 'no.' || header == '#' || header == 'sl' || header == 'sl no' || header == 'sl.no' || header == 'sl.no.' || header == 'sl. no' || header == 'sl. no.' || header == 'sr' || header == 'sr no' || header == 'sr.no' || header == 'sr.no.' || header == 'sr. no' || header == 'sr. no.') {
            return pw.Alignment.center;
          }
          if (header == 'qty' || header == 'quantity' || header == 'no of vills' || header == 'no of villas' || header == 'no. of vills' || header == 'no. of villas') {
            return pw.Alignment.center;
          }
          if (header.contains('%') || header == 'percent' || header == 'percentage') {
            return pw.Alignment.center;
          }
          if (header == 'unit price' || header == 'unit rate' || header == 'rate' || header == 'price') {
            return pw.Alignment.center;
          }
          return colIdx == 0 ? pw.Alignment.centerLeft : pw.Alignment.center;
        }

        final borderSide = pw.BorderSide(color: isInvoice ? PdfColors.black : PdfColors.grey, width: 0.8);
        final persistedRowHeights = currentTable.rowHeights;
        final useRowHeights = persistedRowHeights != null && persistedRowHeights.length == effectiveRows.length;

        pw.TableRow makeHeaderRow() => PdfTableHeader(
          lines: [
            for (var i = 0; i < colCount; i++)
              layout.headerLines(i).map(_safeText).toList(),
          ],
          style: pw.TextStyle(
            font: fontBold,
            fontSize: tableFontSize,
            color: isInvoice ? PdfColors.black : PdfColors.white,
          ),
          borderSide: borderSide,
          horizontalPadding: hPad,
          verticalPadding: vPad,
          background: isInvoice ? null : PdfColors.black,
        );

        pw.TableRow makeDataRow(int rowIdx) {
          final cells = <pw.Widget>[];
          for (int colIdx = 0; colIdx < colCount; colIdx++) {
            // Determine vertical span within effectiveRows
            int startRow = rowIdx;
            while (startRow > 0 && colIdx < effectiveRows[startRow].length && effectiveRows[startRow][colIdx] == '^^') {
              startRow--;
            }
            int endRow = rowIdx;
            while (endRow + 1 < effectiveRows.length && colIdx < effectiveRows[endRow + 1].length && effectiveRows[endRow + 1][colIdx] == '^^') {
              endRow++;
            }
            final int vSpanLen = endRow - startRow + 1;
            final bool isVMerged = vSpanLen > 1;

            // Determine horizontal span within effectiveRows
            int startCol = colIdx;
            while (startCol > 0 && startCol < effectiveRows[rowIdx].length && effectiveRows[rowIdx][startCol] == '<<') {
              startCol--;
            }
            int endCol = colIdx;
            while (endCol + 1 < effectiveRows[rowIdx].length && effectiveRows[rowIdx][endCol + 1] == '<<') {
              endCol++;
            }
            final bool isHMerged = endCol > startCol;
            final bool isMerged = isVMerged || isHMerged;

            final int targetRow = (isVMerged && currentTable.centerMergedCells)
                ? (startRow + (vSpanLen - 1) ~/ 2)
                : startRow;

            final bool showContent = (rowIdx == targetRow);

            String cellText = '';
            if (showContent) {
              if (currentTable.hasAutoAmount && colIdx == currentTable.amountColumnIndex) {
                cellText = effectiveRows[rowIdx].any((c) => c.trim().isNotEmpty)
                    ? currentTable.computedAmountForRow(rowIdx).toStringAsFixed(2)
                    : '';
              } else if (startCol < effectiveRows[startRow].length) {
                final raw = effectiveRows[startRow][startCol];
                cellText = (raw == '<<' || raw == '^^') ? '' : raw;
              }
            }

            pw.Alignment cellAlignment = getAlignment(colIdx);
            pw.TextAlign cellTextAlign = pw.TextAlign.left;
            if (isMerged && currentTable.centerMergedCells) {
              cellAlignment = pw.Alignment.center;
              cellTextAlign = pw.TextAlign.center;
            } else if (colIdx == currentTable.amountColumnIndex) {
              cellTextAlign = pw.TextAlign.right;
            }

            cells.add(
              pw.Container(
                padding: pw.EdgeInsets.symmetric(horizontal: hPad, vertical: vPad),
                alignment: cellAlignment,
                constraints: useRowHeights ? pw.BoxConstraints(minHeight: persistedRowHeights[rowIdx]) : null,
                decoration: pw.BoxDecoration(
                  border: buildCellBorder(rowIdx, colIdx),
                ),
                child: pw.Text(
                  cellText,
                  textAlign: cellTextAlign,
                  style: pw.TextStyle(font: font, fontSize: tableFontSize),
                ),
              ),
            );
          }
          return pw.TableRow(children: cells);
        }

        pw.Widget makeHeaderBanner(String text) => pw.Container(
          width: availableWidth,
          padding: const pw.EdgeInsets.symmetric(horizontal: 8, vertical: 5),
          decoration: pw.BoxDecoration(
            color: isInvoice ? PdfColors.grey100 : PdfColors.grey200,
            border: pw.Border(
              left: borderSide,
              right: borderSide,
              top: borderSide,
              bottom: borderSide,
            ),
          ),
          child: pw.Text(
            text,
            style: pw.TextStyle(font: fontBold, fontSize: tableFontSize, color: PdfColors.black),
          ),
        );

        final hasAnyHeaderRow = effectiveRows.any((r) => r.length > 1 && r.sublist(1).every((c) => c == '<<'));

        final hasMerges = effectiveRows.any((row) =>
            row.any((cell) => cell == '^^' || cell == '<<'));
        if (hasMerges) {
          final label = currentTable.label;
          if (label != null && label.isNotEmpty) {
            blockWidgets.add(pw.Text(_safeText(label),
                style: pw.TextStyle(font: fontBold, fontSize: 11)));
            blockWidgets.add(pw.SizedBox(height: 6));
          }
          if (!currentTable.hideHeaders && !hideTableHeaders) {
            blockWidgets.add(pw.Table(columnWidths: columnWidths,
                children: [makeHeaderRow()]));
          }
          String rawAt(int r, int c) => c < effectiveRows[r].length
              ? effectiveRows[r][c] : '';
          bool bannerAt(int r) => effectiveRows[r].length > 1 &&
              effectiveRows[r].sublist(1).every((c) => c == '<<');
          for (var first = 0; first < effectiveRows.length;) {
            if (bannerAt(first)) {
              blockWidgets.add(makeHeaderBanner(_safeText(rawAt(first, 0))));
              first++;
              continue;
            }
            var last = first;
            while (last + 1 < effectiveRows.length && !bannerAt(last + 1) &&
                effectiveRows[last + 1].contains('^^')) {
              last++;
            }
            final cells = <PdfMergedCell>[];
            final covered = <(int, int)>{};
            for (var r = first; r <= last; r++) {
              for (var c = 0; c < colCount; c++) {
                if (covered.contains((r, c))) continue;
                var endCol = c;
                while (endCol + 1 < colCount && rawAt(r, endCol + 1) == '<<') {
                  endCol++;
                }
                var endRow = r;
                while (endRow < last && rawAt(endRow + 1, c) == '^^') {
                  endRow++;
                }
                for (var rr = r; rr <= endRow; rr++) {
                  for (var cc = c; cc <= endCol; cc++) {
                    covered.add((rr, cc));
                  }
                }
                final merged = endRow > r || endCol > c;
                final center = merged && currentTable.centerMergedCells;
                final columnAlignment = getAlignment(c);
                final alignment = center ? pw.Alignment.center
                    : (endRow > r ? pw.Alignment(columnAlignment.x, 1) : columnAlignment);
                final raw = rawAt(r, c);
                // Use the original row index even when blank rows were filtered.
                final sourceRow = currentTable.rows.indexOf(effectiveRows[r]);
                final text = currentTable.hasAutoAmount && c == currentTable.amountColumnIndex
                    ? currentTable.computedAmountForRow(sourceRow).toStringAsFixed(2)
                    : (raw == '^^' || raw == '<<' ? '' : raw);
                cells.add(PdfMergedCell(r - first, c, endRow - r + 1, endCol - c + 1,
                  pw.Container(
                    alignment: alignment,
                    padding: pw.EdgeInsets.symmetric(horizontal: hPad, vertical: vPad),
                    decoration: pw.BoxDecoration(border: pw.Border.all(
                        color: isInvoice ? PdfColors.black : PdfColors.grey, width: 0.8)),
                    child: pw.Text(_safeText(text),
                      textAlign: center ? pw.TextAlign.center
                          : (c == currentTable.amountColumnIndex ? pw.TextAlign.right : pw.TextAlign.left),
                      style: pw.TextStyle(font: font, fontSize: tableFontSize)),
                  ),
                ));
              }
            }
            blockWidgets.add(PdfMergedRowGroup(
              widths: layout.columns.map((c) => c.width).toList(),
              minimumHeights: [for (var r = first; r <= last; r++)
                if (persistedRowHeights != null && persistedRowHeights.length == currentTable.rows.length)
                  persistedRowHeights[currentTable.rows.indexOf(effectiveRows[r])]
                else vPad * 2],
              cells: cells,
            ));
            first = last + 1;
          }
          if (summaryRows.isNotEmpty) {
            blockWidgets.add(pw.Table(columnWidths: columnWidths, children: summaryRows));
          }
          if (summaryBox != null) {
            blockWidgets.add(pw.SizedBox(height: 10));
            blockWidgets.add(pw.Row(children: [pw.Expanded(child: pw.SizedBox()), summaryBox]));
          }
          if (!isLastBlock) blockWidgets.add(pw.SizedBox(height: 12));
          continue;
        }

        pw.Widget tableWidget;
        if (!hasAnyHeaderRow) {
          tableWidget = pw.Table(
            columnWidths: columnWidths,
            defaultVerticalAlignment: pw.TableCellVerticalAlignment.full,
            children: [
              if (!currentTable.hideHeaders && !hideTableHeaders) makeHeaderRow(),
              for (int rowIdx = 0; rowIdx < effectiveRows.length; rowIdx++)
                makeDataRow(rowIdx),
              ...summaryRows,
            ],
          );
        } else {
          final segments = <pw.Widget>[];
          final bool showHeaders = !currentTable.hideHeaders && !hideTableHeaders;
          var currentTableRows = <pw.TableRow>[if (showHeaders) makeHeaderRow()];
          bool tableHeaderAdded = showHeaders;

          for (int rowIdx = 0; rowIdx < effectiveRows.length; rowIdx++) {
            final isHeaderRow = effectiveRows[rowIdx].length > 1 && effectiveRows[rowIdx].sublist(1).every((c) => c == '<<');
            if (isHeaderRow) {
              if (currentTableRows.isNotEmpty && (!tableHeaderAdded || currentTableRows.length > 1)) {
                segments.add(
                  pw.Table(
                    columnWidths: columnWidths,
                    defaultVerticalAlignment: pw.TableCellVerticalAlignment.full,
                    children: currentTableRows,
                  ),
                );
                currentTableRows = <pw.TableRow>[];
              } else {
                currentTableRows.clear();
              }
              segments.add(makeHeaderBanner(effectiveRows[rowIdx].isNotEmpty ? effectiveRows[rowIdx][0] : ''));
              tableHeaderAdded = false;
            } else {
              currentTableRows.add(makeDataRow(rowIdx));
            }
          }

          if (currentTableRows.isNotEmpty || summaryRows.isNotEmpty) {
            segments.add(
              pw.Table(
                columnWidths: columnWidths,
                defaultVerticalAlignment: pw.TableCellVerticalAlignment.full,
                children: [
                  ...currentTableRows,
                  ...summaryRows,
                ],
              ),
            );
          }

          tableWidget = pw.Column(
            crossAxisAlignment: pw.CrossAxisAlignment.stretch,
            children: segments,
          );
        }

        final label = currentTable.label;
        blockWidgets.add(
          (label != null && label.isNotEmpty)
              ? pw.Column(
                  crossAxisAlignment: pw.CrossAxisAlignment.start,
                  children: [
                    pw.Text(label, style: pw.TextStyle(font: fontBold, fontSize: 11)),
                    pw.SizedBox(height: 6),
                    tableWidget,
                  ],
                )
              : tableWidget,
        );
        if (summaryBox != null) {
          blockWidgets.add(pw.SizedBox(height: 10));
          blockWidgets.add(
            pw.Row(
              crossAxisAlignment: pw.CrossAxisAlignment.start,
              children: [
                pw.Expanded(child: pw.SizedBox()),
                summaryBox,
              ],
            ),
          );
        }
        if (!isLastBlock) {
          blockWidgets.add(pw.SizedBox(height: 12));
        }
      }
      return blockWidgets;
    }

    final double subtotal = items.fold(0, (s, i) => s + i.total);
    final summaryBox = _buildSummaryBox(
      subtotal: subtotal,
      taxPercent: taxPercent,
      tax: tax,
      retentionPercent: retentionPercent,
      retentionAmount: retentionAmount,
      retentionReleaseDate: retentionReleaseDate,
      money: money,
      font: font,
      fontBold: fontBold,
      isInvoice: isInvoice,
      includeSubtotalRow: showSubtotal,
      discountValue: discountValue,
      discountIsPercent: discountIsPercent,
      discountAmount: discountAmount,
      shippingCharges: shippingCharges,
      adjustment: adjustment,
      roundOff: roundOff,
      exactTotal: total != 0 ? total : null,
    );

    pw.Widget tableWidget;
    if (isInvoice) {
      tableWidget = pw.Table(
        columnWidths: const {
          0: pw.FixedColumnWidth(40),
          1: pw.FixedColumnWidth(270),
          2: pw.FixedColumnWidth(60),
          3: pw.FixedColumnWidth(80),
          4: pw.FixedColumnWidth(80),
        },
        border: pw.TableBorder.all(color: PdfColors.black, width: 0.8),
        children: [
          if (!hideTableHeaders)
            pw.TableRow(
              children: [
                for (final headerText in ['S.No', 'Scope of Job', 'Quantity', 'Rate per\nunit price', 'Total'])
                pw.Container(
                  padding: const pw.EdgeInsets.all(6),
                  alignment: pw.Alignment.center,
                  child: pw.Text(
                    headerText,
                    textAlign: pw.TextAlign.center,
                    style: pw.TextStyle(font: fontBold, fontSize: 10),
                  ),
                ),
            ],
          ),
          for (int idx = 0; idx < items.length; idx++)
            pw.TableRow(
              children: [
                pw.Container(
                  padding: const pw.EdgeInsets.all(6),
                  alignment: pw.Alignment.center,
                  child: pw.Text('${idx + 1}', style: pw.TextStyle(font: font, fontSize: 10)),
                ),
                pw.Container(
                  padding: const pw.EdgeInsets.all(6),
                  alignment: pw.Alignment.centerLeft,
                  child: pw.Text(_safeText(items[idx].description), style: pw.TextStyle(font: font, fontSize: 10)),
                ),
                pw.Container(
                  padding: const pw.EdgeInsets.all(6),
                  alignment: pw.Alignment.center,
                  child: pw.Text(
                    items[idx].type == LineItemType.standard
                        ? items[idx].quantity.toStringAsFixed(items[idx].quantity % 1 == 0 ? 0 : 2)
                        : '',
                    style: pw.TextStyle(font: font, fontSize: 10),
                  ),
                ),
                pw.Container(
                  padding: const pw.EdgeInsets.all(6),
                  alignment: pw.Alignment.centerRight,
                  child: pw.Text(
                    items[idx].type == LineItemType.standard
                        ? moneyNoSymbol.format(items[idx].unitPrice)
                        : '',
                    style: pw.TextStyle(font: font, fontSize: 10),
                  ),
                ),
                pw.Container(
                  padding: const pw.EdgeInsets.all(6),
                  alignment: pw.Alignment.centerRight,
                  child: pw.Text(
                    items[idx].type == LineItemType.descriptionOnly
                        ? ''
                        : moneyNoSymbol.format(items[idx].total),
                    style: pw.TextStyle(font: font, fontSize: 10),
                  ),
                ),
              ],
            ),
        ],
      );
    } else {
      tableWidget = pw.Table(
        columnWidths: const {
          0: pw.FixedColumnWidth(35),
          1: pw.FixedColumnWidth(260),
          2: pw.FixedColumnWidth(55),
          3: pw.FixedColumnWidth(70),
          4: pw.FixedColumnWidth(80),
        },
        border: pw.TableBorder.all(color: PdfColors.grey, width: 0.8),
        children: [
          if (!hideTableHeaders)
            pw.TableRow(
              decoration: const pw.BoxDecoration(color: PdfColors.black),
              children: [
                for (final headerText in ['#', 'Description', 'Qty', 'Rate', 'Amount'])
                pw.Container(
                  padding: const pw.EdgeInsets.all(6),
                  alignment: pw.Alignment.center,
                  child: pw.Text(
                    headerText,
                    style: pw.TextStyle(font: fontBold, fontSize: 10, color: PdfColors.white),
                  ),
                ),
            ],
          ),
          for (int idx = 0; idx < items.length; idx++)
            pw.TableRow(
              children: [
                pw.Container(
                  padding: const pw.EdgeInsets.all(6),
                  alignment: pw.Alignment.center,
                  child: pw.Text('${idx + 1}', style: pw.TextStyle(font: font, fontSize: 10)),
                ),
                pw.Container(
                  padding: const pw.EdgeInsets.all(6),
                  alignment: pw.Alignment.centerLeft,
                  child: pw.Text(_safeText(items[idx].description), style: pw.TextStyle(font: font, fontSize: 10)),
                ),
                pw.Container(
                  padding: const pw.EdgeInsets.all(6),
                  alignment: pw.Alignment.center,
                  child: pw.Text(
                    items[idx].type == LineItemType.standard
                        ? items[idx].quantity.toStringAsFixed(items[idx].quantity % 1 == 0 ? 0 : 2)
                        : '',
                    style: pw.TextStyle(font: font, fontSize: 10),
                  ),
                ),
                pw.Container(
                  padding: const pw.EdgeInsets.all(6),
                  alignment: pw.Alignment.centerRight,
                  child: pw.Text(
                    items[idx].type == LineItemType.standard
                        ? moneyNoSymbol.format(items[idx].unitPrice)
                        : '',
                    style: pw.TextStyle(font: font, fontSize: 10),
                  ),
                ),
                pw.Container(
                  padding: const pw.EdgeInsets.all(6),
                  alignment: pw.Alignment.centerRight,
                  child: pw.Text(
                    items[idx].type == LineItemType.descriptionOnly
                        ? ''
                        : moneyNoSymbol.format(items[idx].total),
                    style: pw.TextStyle(font: font, fontSize: 10),
                  ),
                ),
              ],
            ),
        ],
      );
    }

    return [
      if (standardTableLabel.trim().isNotEmpty) ...[
        pw.Text(standardTableLabel.trim(), style: pw.TextStyle(font: fontBold, fontSize: 11)),
        pw.SizedBox(height: 6),
      ],
      tableWidget,
      if (showSubtotal) ...[
        pw.SizedBox(height: 10),
        pw.Row(
          crossAxisAlignment: pw.CrossAxisAlignment.start,
          children: [
            pw.Expanded(child: pw.SizedBox()),
            summaryBox,
          ],
        ),
      ],
    ];
  }

  static List<pw.Widget> _buildBulletedLines(String text, pw.Font font, {double fontSize = 11}) {
    // Middle dot (U+00B7), not a real bullet (U+2022) -- the base14
    // Helvetica/Times fonts this PDF uses have no glyph for U+2022 (see the
    // dart_pdf Fonts-Management wiki), but U+00B7 is part of the standard
    // WinAnsi encoding those fonts do support, so it renders correctly.
    return [
      for (final line in text.split('\n').map((l) => l.trim()).where((l) => l.isNotEmpty))
        pw.Padding(
          padding: const pw.EdgeInsets.only(bottom: 2),
          // The dot is its own widget at a distinctly larger size, not a
          // TextSpan sharing the line's own text run -- mixing font sizes in
          // one RichText/TextSpan risked the taller glyph getting clipped
          // down to the smaller run's line height instead of actually
          // rendering bigger.
          child: pw.Row(
            crossAxisAlignment: pw.CrossAxisAlignment.center,
            children: [
              pw.SizedBox(
                width: 12,
                child: pw.Text('·', style: pw.TextStyle(font: font, fontSize: fontSize + 9)),
              ),
              pw.Expanded(
                child: pw.Text(_safeText(line), style: pw.TextStyle(font: font, fontSize: fontSize)),
              ),
            ],
          ),
        ),
    ];
  }

  static pw.Widget _buildBankTable(String bankDetailsString, pw.Font font) {
    final lines = bankDetailsString.split('\n');
    final rows = <pw.TableRow>[];
    for (final line in lines) {
      final parts = line.split(':');
      if (parts.length >= 2) {
        final label = _safeText(parts[0].trim());
        final val = _safeText(parts.sublist(1).join(':').trim());
        rows.add(
          pw.TableRow(
            children: [
              pw.Padding(
                padding: const pw.EdgeInsets.symmetric(vertical: 2),
                child: pw.Text(label, style: pw.TextStyle(font: font, fontSize: 10)),
              ),
              pw.Padding(
                padding: const pw.EdgeInsets.symmetric(vertical: 2),
                child: pw.Text(':', style: pw.TextStyle(font: font, fontSize: 10)),
              ),
              pw.Padding(
                padding: const pw.EdgeInsets.symmetric(vertical: 2),
                child: pw.Text(val, style: pw.TextStyle(font: font, fontSize: 10)),
              ),
            ],
          ),
        );
      } else if (line.trim().isNotEmpty) {
        rows.add(
          pw.TableRow(
            children: [
              pw.Padding(
                padding: const pw.EdgeInsets.symmetric(vertical: 2),
                child: pw.Text(_safeText(line), style: pw.TextStyle(font: font, fontSize: 10)),
              ),
              pw.SizedBox(),
              pw.SizedBox(),
            ],
          ),
        );
      }
    }
    return pw.Table(
      columnWidths: const {
        0: pw.FixedColumnWidth(100),
        1: pw.FixedColumnWidth(15),
        2: pw.FixedColumnWidth(380),
      },
      children: rows,
    );
  }

  static Future<Uint8List> stampPdfDocument({
    required Uint8List docBytes,
    required bool isPdf,
    required StampPlacement placement,
    Uint8List? stampBytes,
    String? stampSvg,
    Uint8List? signBytes,
    String? signSvg,
  }) async {
    final pdf = pw.Document();

    String? defaultStampSvg;
    String? defaultSignSvg;
    try {
      if (stampBytes == null && stampSvg == null) {
        defaultStampSvg = await rootBundle.loadString('assets/nnt-stamp.svg');
      }
      if (signBytes == null && signSvg == null) {
        defaultSignSvg = await rootBundle.loadString('assets/sign.svg');
      }
    } catch (_) {}

    final activeStampSvg = stampSvg ?? defaultStampSvg;
    final activeSignSvg = signSvg ?? defaultSignSvg;

    if (isPdf) {
      final pages = await Printing.raster(docBytes, dpi: 150).toList();
      for (int i = 0; i < pages.length; i++) {
        final page = pages[i];
        final pngBytes = await page.toPng();
        final bgImage = pw.MemoryImage(pngBytes);
        final isTargetPage = (i == placement.pageIndex);
        final pageWidth = page.width.toDouble();
        final pageHeight = page.height.toDouble();

        final sW = placement.relativeStampWidth * pageWidth;
        final sH = placement.relativeStampHeight * pageHeight;
        final sX = placement.stampX * pageWidth;
        final sY = placement.stampY * pageHeight;

        final sgW = placement.relativeSignWidth * pageWidth;
        final sgH = placement.relativeSignHeight * pageHeight;
        final sgX = placement.signX * pageWidth;
        final sgY = placement.signY * pageHeight;

        pdf.addPage(
          pw.Page(
            pageFormat: PdfPageFormat(pageWidth, pageHeight),
            margin: pw.EdgeInsets.zero,
            build: (pw.Context context) {
              return pw.Stack(
                children: [
                  pw.Image(bgImage, fit: pw.BoxFit.fill),
                  if (isTargetPage && placement.showStamp)
                    pw.Positioned(
                      left: sX,
                      top: sY,
                      child: stampBytes != null
                          ? pw.Image(pw.MemoryImage(stampBytes),
                              width: sW, height: sH, fit: pw.BoxFit.contain)
                          : (activeStampSvg != null
                              ? pw.SvgImage(
                                  svg: activeStampSvg,
                                  width: sW,
                                  height: sH,
                                  fit: pw.BoxFit.contain,
                                )
                              : pw.SizedBox()),
                    ),
                  if (isTargetPage && placement.showSign)
                    pw.Positioned(
                      left: sgX,
                      top: sgY,
                      child: signBytes != null
                          ? pw.Image(pw.MemoryImage(signBytes),
                              width: sgW, height: sgH, fit: pw.BoxFit.contain)
                          : (activeSignSvg != null
                              ? pw.SvgImage(
                                  svg: activeSignSvg,
                                  width: sgW,
                                  height: sgH,
                                  fit: pw.BoxFit.contain,
                                )
                              : pw.SizedBox()),
                    ),
                ],
              );
            },
          ),
        );
      }
    } else {
      final bgImage = pw.MemoryImage(docBytes);
      final width = bgImage.width?.toDouble() ?? 595.0;
      final height = bgImage.height?.toDouble() ?? 842.0;

      final sW = placement.relativeStampWidth * width;
      final sH = placement.relativeStampHeight * height;
      final sX = placement.stampX * width;
      final sY = placement.stampY * height;

      final sgW = placement.relativeSignWidth * width;
      final sgH = placement.relativeSignHeight * height;
      final sgX = placement.signX * width;
      final sgY = placement.signY * height;

      pdf.addPage(
        pw.Page(
          pageFormat: PdfPageFormat(width, height),
          margin: pw.EdgeInsets.zero,
          build: (pw.Context context) {
            return pw.Stack(
              children: [
                pw.Image(bgImage, fit: pw.BoxFit.fill),
                if (placement.showStamp)
                  pw.Positioned(
                    left: sX,
                    top: sY,
                    child: stampBytes != null
                        ? pw.Image(pw.MemoryImage(stampBytes),
                            width: sW, height: sH, fit: pw.BoxFit.contain)
                        : (activeStampSvg != null
                            ? pw.SvgImage(
                                svg: activeStampSvg,
                                width: sW,
                                height: sH,
                                fit: pw.BoxFit.contain,
                              )
                            : pw.SizedBox()),
                  ),
                if (placement.showSign)
                  pw.Positioned(
                    left: sgX,
                    top: sgY,
                    child: signBytes != null
                        ? pw.Image(pw.MemoryImage(signBytes),
                            width: sgW, height: sgH, fit: pw.BoxFit.contain)
                        : (activeSignSvg != null
                            ? pw.SvgImage(
                                svg: activeSignSvg,
                                width: sgW,
                                height: sgH,
                                fit: pw.BoxFit.contain,
                              )
                            : pw.SizedBox()),
                  ),
              ],
            );
          },
        ),
      );
    }

    return pdf.save();
  }
}
