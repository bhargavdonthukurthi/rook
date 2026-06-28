import 'dart:typed_data';
import 'package:intl/intl.dart';
import 'package:pdf/pdf.dart';
import 'package:pdf/widgets.dart' as pw;
import '../models/models.dart';

class PdfService {
  static Future<Uint8List> quote(Organization org, Quote q,
      {String reference = ''}) {
    final ref = reference.isNotEmpty
        ? reference
        : 'Q-${DateTime.now().year}-${DateTime.now().millisecondsSinceEpoch % 100000}';
    return _businessDoc(
      org: org, title: 'QUOTE', reference: ref, issueDate: DateTime.now(),
      recipientTitle: 'Quote for',
      recipientName: q.clientName, recipientEmail: q.clientEmail,
      recipientAddress: q.clientAddress,
      items: q.items, subtotal: q.subtotal, tax: q.tax,
      taxPercent: q.taxPercent, total: q.total, notes: q.notes,
    );
  }

  static Future<Uint8List> invoice(Organization org, Invoice inv) {
    return _businessDoc(
      org: org, title: 'INVOICE', reference: inv.invoiceNumber,
      issueDate: inv.issueDate, dueDate: inv.dueDate,
      recipientTitle: 'Bill to',
      recipientName: inv.clientName, recipientEmail: inv.clientEmail,
      recipientAddress: inv.clientAddress,
      items: inv.items, subtotal: inv.subtotal, tax: inv.tax,
      taxPercent: inv.taxPercent, total: inv.total, notes: inv.notes,
    );
  }

  static Future<Uint8List> offerLetter(Organization org, OfferLetter o) {
    final money = NumberFormat.currency(symbol: '\$');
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
    );
  }

  static Future<Uint8List> letter(
      Organization org, LetterType type, Map<String, dynamic> data) {
    return _letterDoc(
      org: org,
      issueDate: _parseDate(data['issue_date']) ?? DateTime.now(),
      recipientName: (data['employee_name'] as String?) ?? '',
      recipientAddress: '',
      subject: _subjectFor(type),
      greeting: 'Dear ${_firstName((data['employee_name'] as String?) ?? 'Sir/Madam')},',
      paragraphs: _letterBody(type, org, data),
      signatoryName: (data['hr_name'] as String?) ?? '',
      signatoryTitle: 'Human Resources',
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
    required List<LineItem> items,
    required double subtotal,
    required double tax,
    required double taxPercent,
    required double total,
    required String notes,
  }) async {
    final doc = pw.Document();
    final money = NumberFormat.currency(symbol: '\$');
    final df = DateFormat.yMMMd();

    doc.addPage(pw.MultiPage(
      pageFormat: PdfPageFormat.a4,
      margin: const pw.EdgeInsets.fromLTRB(40, 40, 40, 40),
      footer: (c) => _pageFooter(c),
      build: (c) => [
        pw.Row(
          crossAxisAlignment: pw.CrossAxisAlignment.start,
          children: [
            pw.Expanded(child: _orgBlock(org)),
            pw.Column(crossAxisAlignment: pw.CrossAxisAlignment.end, children: [
              pw.Text(title, style: pw.TextStyle(fontSize: 28, fontWeight: pw.FontWeight.bold, letterSpacing: 2)),
              pw.SizedBox(height: 4),
              pw.Text('# $reference', style: const pw.TextStyle(color: PdfColors.grey600)),
            ]),
          ],
        ),
        pw.SizedBox(height: 30),
        pw.Divider(color: PdfColors.grey300),
        pw.SizedBox(height: 20),
        pw.Row(
          crossAxisAlignment: pw.CrossAxisAlignment.start,
          children: [
            pw.Expanded(
              child: _labelBlock(recipientTitle.toUpperCase(), [
                if (recipientName.isNotEmpty)
                  pw.Text(recipientName, style: pw.TextStyle(fontWeight: pw.FontWeight.bold)),
                if (recipientEmail.isNotEmpty) pw.Text(recipientEmail),
                if (recipientAddress.isNotEmpty) pw.Text(recipientAddress),
              ]),
            ),
            pw.Column(crossAxisAlignment: pw.CrossAxisAlignment.end, children: [
              _kvLine('Issue date', df.format(issueDate)),
              if (dueDate != null) ...[
                pw.SizedBox(height: 4),
                _kvLine('Due date', df.format(dueDate)),
              ],
            ]),
          ],
        ),
        pw.SizedBox(height: 30),
        _itemsTable(items, money),
        pw.SizedBox(height: 10),
        pw.Align(
          alignment: pw.Alignment.centerRight,
          child: pw.Container(
            width: 240,
            child: pw.Column(children: [
              _totalRow('Subtotal', money.format(subtotal)),
              _totalRow('Tax (${taxPercent.toStringAsFixed(1)}%)', money.format(tax)),
              pw.Container(height: 1, color: PdfColors.grey400, margin: const pw.EdgeInsets.symmetric(vertical: 6)),
              _totalRow('TOTAL', money.format(total), bold: true),
            ]),
          ),
        ),
        if (notes.trim().isNotEmpty) ...[
          pw.SizedBox(height: 36),
          pw.Text('NOTES', style: _labelStyle()),
          pw.SizedBox(height: 6),
          pw.Text(notes, style: const pw.TextStyle(fontSize: 11)),
        ],
      ],
    ));

    return doc.save();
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
  }) async {
    final doc = pw.Document();
    final df = DateFormat.yMMMd();

    doc.addPage(pw.MultiPage(
      pageFormat: PdfPageFormat.a4,
      margin: const pw.EdgeInsets.fromLTRB(50, 50, 50, 50),
      footer: (c) => _pageFooter(c),
      build: (c) => [
        _orgBlock(org),
        pw.SizedBox(height: 6),
        pw.Container(height: 2, color: PdfColors.black),
        pw.SizedBox(height: 30),
        pw.Text(df.format(issueDate), style: const pw.TextStyle(fontSize: 11)),
        pw.SizedBox(height: 20),
        if (recipientName.isNotEmpty)
          pw.Text(recipientName, style: pw.TextStyle(fontWeight: pw.FontWeight.bold)),
        if (recipientAddress.isNotEmpty) ...[
          pw.SizedBox(height: 2),
          pw.Text(recipientAddress, style: const pw.TextStyle(fontSize: 11)),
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

  static String _subjectFor(LetterType t) => switch (t) {
        LetterType.experience => 'Experience Letter',
        LetterType.relieving => 'Relieving Letter',
        LetterType.recommendation => 'Letter of Recommendation',
        LetterType.warning => 'Formal Warning',
        LetterType.termination => 'Termination of Employment',
        LetterType.appreciation => 'Letter of Appreciation',
        LetterType.promotion => 'Promotion & Role Change',
        LetterType.salaryRevision => 'Salary Revision',
      };

  static List<String> _letterBody(
      LetterType t, Organization org, Map<String, dynamic> d) {
    final df = DateFormat.yMMMd();
    final money = NumberFormat.currency(symbol: '\$');
    final name = (d['employee_name'] as String?) ?? 'the employee';
    final position = (d['position'] as String?) ?? '';
    final company = org.name.isEmpty ? (d['company_name'] as String? ?? 'the Company') : org.name;
    final joining = _parseDate(d['joining_date']);
    final last = _parseDate(d['last_working_day']);
    final details = (d['details'] as String?)?.trim() ?? '';

    switch (t) {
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

  static pw.Widget _orgBlock(Organization org) {
    final hasLogo = org.name.trim().isNotEmpty;
    final initials = hasLogo ? _initials(org.name) : '?';
    return pw.Row(crossAxisAlignment: pw.CrossAxisAlignment.start, children: [
      pw.Container(
        width: 44, height: 44,
        decoration: pw.BoxDecoration(
          color: PdfColors.black,
          borderRadius: pw.BorderRadius.circular(6),
        ),
        child: pw.Center(
          child: pw.Text(initials,
              style: pw.TextStyle(color: PdfColors.white, fontSize: 16, fontWeight: pw.FontWeight.bold)),
        ),
      ),
      pw.SizedBox(width: 12),
      pw.Column(crossAxisAlignment: pw.CrossAxisAlignment.start, children: [
        pw.Text(org.name.isEmpty ? 'Your Company' : org.name,
            style: pw.TextStyle(fontSize: 14, fontWeight: pw.FontWeight.bold)),
        if (org.tagline.isNotEmpty)
          pw.Text(org.tagline, style: const pw.TextStyle(fontSize: 10, color: PdfColors.grey700)),
        if (org.address.isNotEmpty)
          pw.Text(org.address, style: const pw.TextStyle(fontSize: 9.5, color: PdfColors.grey700)),
        pw.Row(children: [
          if (org.phone.isNotEmpty)
            pw.Text(org.phone, style: const pw.TextStyle(fontSize: 9.5, color: PdfColors.grey700)),
          if (org.phone.isNotEmpty && org.email.isNotEmpty)
            pw.Text(' · ', style: const pw.TextStyle(color: PdfColors.grey500)),
          if (org.email.isNotEmpty)
            pw.Text(org.email, style: const pw.TextStyle(fontSize: 9.5, color: PdfColors.grey700)),
        ]),
        if (org.website.isNotEmpty)
          pw.Text(org.website, style: const pw.TextStyle(fontSize: 9.5, color: PdfColors.grey700)),
      ]),
    ]);
  }

  static pw.Widget _itemsTable(List<LineItem> items, NumberFormat money) {
    final header = ['DESCRIPTION', 'QTY', 'UNIT', 'AMOUNT'];
    final rows = items.map((i) => [
          i.description.isEmpty ? '—' : i.description,
          i.quantity.toStringAsFixed(i.quantity % 1 == 0 ? 0 : 2),
          money.format(i.unitPrice),
          money.format(i.total),
        ]).toList();
    return pw.Table(
      columnWidths: const {
        0: pw.FlexColumnWidth(5),
        1: pw.FlexColumnWidth(1),
        2: pw.FlexColumnWidth(2),
        3: pw.FlexColumnWidth(2),
      },
      border: null,
      children: [
        pw.TableRow(
          decoration: const pw.BoxDecoration(
            border: pw.Border(bottom: pw.BorderSide(color: PdfColors.black, width: 1)),
          ),
          children: [
            for (int i = 0; i < header.length; i++)
              pw.Padding(
                padding: const pw.EdgeInsets.symmetric(vertical: 8),
                child: pw.Text(header[i],
                    textAlign: i == 0 ? pw.TextAlign.left : pw.TextAlign.right,
                    style: _labelStyle()),
              ),
          ],
        ),
        for (final r in rows)
          pw.TableRow(
            decoration: const pw.BoxDecoration(
              border: pw.Border(bottom: pw.BorderSide(color: PdfColors.grey300)),
            ),
            children: [
              for (int i = 0; i < r.length; i++)
                pw.Padding(
                  padding: const pw.EdgeInsets.symmetric(vertical: 8),
                  child: pw.Text(r[i],
                      textAlign: i == 0 ? pw.TextAlign.left : pw.TextAlign.right,
                      style: const pw.TextStyle(fontSize: 11)),
                ),
            ],
          ),
      ],
    );
  }

  static pw.Widget _totalRow(String label, String value, {bool bold = false}) {
    final style = pw.TextStyle(
      fontSize: bold ? 13 : 11.5,
      fontWeight: bold ? pw.FontWeight.bold : pw.FontWeight.normal,
      letterSpacing: bold ? 0.5 : 0,
    );
    return pw.Padding(
      padding: const pw.EdgeInsets.symmetric(vertical: 2),
      child: pw.Row(mainAxisAlignment: pw.MainAxisAlignment.spaceBetween, children: [
        pw.Text(label, style: style),
        pw.Text(value, style: style),
      ]),
    );
  }

  static pw.Widget _labelBlock(String label, List<pw.Widget> content) {
    return pw.Column(crossAxisAlignment: pw.CrossAxisAlignment.start, children: [
      pw.Text(label, style: _labelStyle()),
      pw.SizedBox(height: 6),
      ...content,
    ]);
  }

  static pw.Widget _kvLine(String label, String value) {
    return pw.Row(mainAxisSize: pw.MainAxisSize.min, children: [
      pw.Text('${label.toUpperCase()}  ', style: _labelStyle()),
      pw.Text(value, style: const pw.TextStyle(fontSize: 11)),
    ]);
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

  static pw.TextStyle _labelStyle() => pw.TextStyle(
      fontSize: 9, fontWeight: pw.FontWeight.bold, color: PdfColors.grey600, letterSpacing: 0.8);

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
}
