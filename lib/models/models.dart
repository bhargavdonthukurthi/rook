import 'dart:convert';

import '../utils/money.dart';

// One shared pattern: building a RegExp per cell on every total made large tables slow.
final RegExp _nonNumericChars = RegExp(r'[^0-9.-]');

int? parseIntOrNull(dynamic value) {
  if (value == null) return null;
  if (value is int) return value;
  if (value is num) return value.toInt();
  if (value is String) {
    final trimmed = value.trim();
    if (trimmed.isEmpty) return null;
    return int.tryParse(trimmed);
  }
  return null;
}


enum LineItemType {
  standard,
  flatFee,
  descriptionOnly;

  String get dbValue => name;
  static LineItemType fromDb(String? v) => LineItemType.values.firstWhere(
        (e) => e.name == v,
        orElse: () => LineItemType.standard,
      );
}

class LineItem {
  String description;
  double quantity;
  double unitPrice;
  LineItemType type;

  LineItem({
    this.description = '',
    this.quantity = 1,
    this.unitPrice = 0,
    this.type = LineItemType.standard,
  });

  /// The line total in minor units, rounded once (mirrors backend/app/money.py).
  int totalMinor(int exponent) => lineTotalMinor(type.name, quantity, unitPrice, exponent);

  /// The line total in major units at two decimals; use [totalMinor] when the currency is known.
  double get total => fromMinor(totalMinor(2), 2);
}

class CustomTable {
  List<String> headers;
  List<List<String>> rows;
  int? amountColumnIndex;
  // When both are set (and distinct from each other), the Amount column is
  // read-only and computed as Quantity * Rate per row instead of being a
  // freely-typed cell. Null on any pre-existing table, so nothing changes
  // for a document that predates these fields.
  int? quantityColumnIndex;
  int? rateColumnIndex;
  // Per-column relative width weight and per-row minimum height, in the same
  // units the editor lays cells out in. Null until the user actually drags a
  // resize handle -- every renderer must treat an absent/length-mismatched
  // value as "no custom sizing" and fall back to today's behavior, so a
  // document nobody has resized renders identically before and after this
  // field existed.
  List<double>? columnWidths;
  List<double>? rowHeights;
  // Optional heading rendered above this table's grid. Null/empty means no
  // heading, matching the behavior before this field existed.
  String? label;
  // showSubtotal/showTotal both default true so a single-table document (every
  // document that predates these fields) renders its Subtotal/Tax/Total exactly
  // as it always has. showTotal only takes effect when this table is
  // positionally the LAST table in the document -- checked at render time, not
  // stored here -- so it rolls up every table's subtotal into one grand total.
  bool showSubtotal;
  bool showTotal;
  // Only takes effect on the last table, when showTotal is also true: renders
  // the grand total as a separate right-aligned box instead of extra rows
  // inside this table's own grid. Defaults false -- every document that
  // predates this field only ever rendered the in-grid rows, so that's the
  // behavior a document nobody has touched keeps getting.
  bool boxedTotal;
  // Optional font size override (pt). When null, typography auto-adapts by column count.
  double? fontSize;
  // Optional cell padding override (pt). When null, auto-adapts to font size.
  double? cellPadding;
  // Explicit orientation: 'portrait' | 'landscape' | null (auto/portrait).
  String? orientation;
  // Whether merged cells (horizontal << and vertical ^^) visually center their
  // content horizontally and vertically. Defaults to true.
  bool centerMergedCells;

  CustomTable({
    required this.headers,
    required this.rows,
    this.amountColumnIndex,
    this.quantityColumnIndex,
    this.rateColumnIndex,
    this.columnWidths,
    this.rowHeights,
    this.label,
    this.showSubtotal = true,
    this.showTotal = true,
    this.boxedTotal = false,
    this.fontSize,
    this.cellPadding,
    this.orientation,
    this.centerMergedCells = true,
  });

  factory CustomTable.defaultTable({bool boxedTotal = true, bool centerMergedCells = true}) => CustomTable(
        headers: ['#', 'Item description', 'Quantity', 'Rate', 'Amount'],
        rows: [['', '', '', '', '']],
        amountColumnIndex: 4,
        quantityColumnIndex: 2,
        rateColumnIndex: 3,
        boxedTotal: boxedTotal,
        centerMergedCells: centerMergedCells,
      );

  // True only when Quantity and Rate are both configured and point at two
  // different columns -- otherwise Amount stays a freely-typed cell.
  bool get hasAutoAmount =>
      quantityColumnIndex != null &&
      rateColumnIndex != null &&
      quantityColumnIndex != rateColumnIndex;

  bool isHeaderRow(int rowIndex) {
    if (rowIndex < 0 || rowIndex >= rows.length) return false;
    final row = rows[rowIndex];
    return row.length > 1 && row.sublist(1).every((c) => c == '<<');
  }

  void convertToHeaderRow(int rowIndex, [String? text]) {
    if (rowIndex < 0 || rowIndex >= rows.length) return;
    final row = rows[rowIndex];
    if (text != null) {
      if (row.isNotEmpty) {
        row[0] = text;
      } else {
        row.add(text);
      }
    }
    for (int i = 1; i < headers.length; i++) {
      if (i < row.length) {
        row[i] = '<<';
      } else {
        row.add('<<');
      }
    }
  }

  void splitHeaderRow(int rowIndex) {
    if (rowIndex < 0 || rowIndex >= rows.length) return;
    final row = rows[rowIndex];
    for (int i = 1; i < row.length; i++) {
      if (row[i] == '<<') row[i] = '';
    }
  }

  void addHeaderRow([String text = '']) {
    final newRow = List<String>.generate(headers.length, (i) => i == 0 ? text : '<<');
    rows.add(newRow);
  }

  /// Returns the vertical merge span (startRow, endRow) for cell (rIdx, cIdx).
  (int startRow, int endRow) verticalMergeSpan(int rIdx, int cIdx) {
    if (rIdx < 0 || rIdx >= rows.length || cIdx < 0) return (rIdx, rIdx);
    int start = rIdx;
    while (start > 0 && cIdx < rows[start].length && rows[start][cIdx] == '^^') {
      start--;
    }
    int end = rIdx;
    while (end + 1 < rows.length && cIdx < rows[end + 1].length && rows[end + 1][cIdx] == '^^') {
      end++;
    }
    return (start, end);
  }

  /// Returns the horizontal merge span (startCol, endCol) for row rIdx and cell cIdx.
  (int startCol, int endCol) horizontalMergeSpan(int rIdx, int cIdx) {
    if (rIdx < 0 || rIdx >= rows.length || cIdx < 0) return (cIdx, cIdx);
    final row = rows[rIdx];
    if (cIdx >= row.length) return (cIdx, cIdx);
    int start = cIdx;
    while (start > 0 && row[start] == '<<') {
      start--;
    }
    int end = cIdx;
    while (end + 1 < row.length && row[end + 1] == '<<') {
      end++;
    }
    return (start, end);
  }

  double _numericCell(int rowIndex, int colIndex) {
    if (rowIndex < 0 || rowIndex >= rows.length) return 0;
    final row = rows[rowIndex];
    if (colIndex < 0 || colIndex >= row.length) return 0;
    return double.tryParse(row[colIndex].replaceAll(_nonNumericChars, '')) ?? 0;
  }

  double computedAmountForRow(int rowIndex) {
    if (isHeaderRow(rowIndex)) return 0;
    if (!hasAutoAmount) return _numericCell(rowIndex, amountColumnIndex ?? -1);
    return _numericCell(rowIndex, quantityColumnIndex!) * _numericCell(rowIndex, rateColumnIndex!);
  }

  /// Each row is rounded once to minor units and the rows are summed exactly.
  int subtotalMinor(int exponent) {
    if (amountColumnIndex == null || amountColumnIndex! < 0 || amountColumnIndex! >= headers.length) {
      return 0;
    }
    int sum = 0;
    for (int i = 0; i < rows.length; i++) {
      if (isHeaderRow(i)) continue;
      sum += toMinor(computedAmountForRow(i), exponent);
    }
    return sum;
  }

  double get subtotal => fromMinor(subtotalMinor(2), 2);
}

/// The subtotal of a document's lines or tables, in minor units.
int documentSubtotalMinor(
  bool isCustomTable,
  CustomTable? customTable,
  List<CustomTable>? additionalTables,
  List<LineItem> items,
  int exponent,
) {
  if (isCustomTable && customTable != null) {
    return [customTable, ...?additionalTables].fold(0, (s, t) => s + t.subtotalMinor(exponent));
  }
  return items.fold(0, (s, i) => s + i.totalMinor(exponent));
}

class Quote {
  int? projectId;
  String reference;
  String currency;
  DateTime? issueDate;
  DateTime? validUntil;
  String clientName, clientEmail, clientAddress, notes;
  String project, paymentTerms, bankDetails, pdfLayout;
  String subject;
  String salutation;
  String tableLabel;
  double taxPercent;
  List<LineItem> items;
  bool isCustomTable;
  CustomTable? customTable;
  List<CustomTable>? additionalTables;
  double retentionPercent;
  double retentionAmount;
  DateTime? retentionReleaseDate;
  String retentionStatus;
  double discountValue;
  bool discountIsPercent;
  double shippingCharges;
  double adjustment;
  double roundOff;
  bool showSubtotal;

  Quote({
    this.projectId,
    this.reference = '',
    this.currency = '',
    this.issueDate,
    this.validUntil,
    this.clientName = '', this.clientEmail = '', this.clientAddress = '',
    this.notes = '', this.taxPercent = 0, List<LineItem>? items,
    this.project = '', this.paymentTerms = '', this.bankDetails = '', this.pdfLayout = 'letterhead',
    this.subject = '',
    this.salutation = '',
    this.tableLabel = '',
    this.isCustomTable = false, this.customTable, this.additionalTables,
    this.retentionPercent = 0, this.retentionAmount = 0, this.retentionReleaseDate,
    this.retentionStatus = 'held',
    this.discountValue = 0, this.discountIsPercent = true, this.shippingCharges = 0,
    this.adjustment = 0, this.roundOff = 0,
    this.showSubtotal = false,
  }) : items = items ?? [LineItem()];

  int get _exponent => exponentForCurrency(currency);
  // Integer minor-unit arithmetic shared with the server (utils/money.dart); the getters below are the decimals.
  MoneyBreakdown get breakdown => computeBreakdown(
        documentSubtotalMinor(isCustomTable, customTable, additionalTables, items, _exponent),
        _exponent,
        discountValue: discountValue,
        discountIsPercent: discountIsPercent,
        taxPercent: taxPercent,
        shippingCharges: shippingCharges,
        adjustment: adjustment,
        roundOff: roundOff,
        retentionPercent: retentionPercent,
      );
  double get subtotal => fromMinor(breakdown.subtotal, _exponent);
  double get discountAmount => fromMinor(breakdown.discount, _exponent);
  double get netSubtotal => fromMinor(breakdown.net, _exponent);
  double get tax => fromMinor(breakdown.tax, _exponent);
  double get total => fromMinor(breakdown.total, _exponent);
}

class Invoice {
  int? projectId;
  String invoiceNumber, clientName, clientEmail, clientAddress, notes;
  String currency;
  String project, paymentTerms, bankDetails, pdfLayout;
  String tableLabel;
  DateTime issueDate, dueDate;
  double taxPercent;
  List<LineItem> items;
  bool isCustomTable;
  CustomTable? customTable;
  List<CustomTable>? additionalTables;
  double retentionPercent;
  double retentionAmount;
  DateTime? retentionReleaseDate;
  String retentionStatus;
  double balanceDue;
  double discountValue;
  bool discountIsPercent;
  double shippingCharges;
  double adjustment;
  double roundOff;

  Invoice({
    this.projectId,
    this.invoiceNumber = '', this.currency = '', this.clientName = '', this.clientEmail = '',
    this.clientAddress = '', DateTime? issueDate, DateTime? dueDate,
    this.notes = '', this.taxPercent = 0, List<LineItem>? items,
    this.project = '', this.paymentTerms = '', this.bankDetails = '', this.pdfLayout = 'letterhead',
    this.tableLabel = '',
    this.isCustomTable = false, this.customTable, this.additionalTables,
    this.retentionPercent = 0, this.retentionAmount = 0, this.retentionReleaseDate,
    this.retentionStatus = 'held', this.balanceDue = 0,
    this.discountValue = 0, this.discountIsPercent = true, this.shippingCharges = 0,
    this.adjustment = 0, this.roundOff = 0,
  })  : issueDate = issueDate ?? DateTime.now(),
        dueDate = dueDate ?? DateTime.now().add(const Duration(days: 15)),
        items = items ?? [LineItem()];

  int get _exponent => exponentForCurrency(currency);
  // Integer minor-unit arithmetic shared with the server (utils/money.dart); the getters below are the decimals.
  MoneyBreakdown get breakdown => computeBreakdown(
        documentSubtotalMinor(isCustomTable, customTable, additionalTables, items, _exponent),
        _exponent,
        discountValue: discountValue,
        discountIsPercent: discountIsPercent,
        taxPercent: taxPercent,
        shippingCharges: shippingCharges,
        adjustment: adjustment,
        roundOff: roundOff,
        retentionPercent: retentionPercent,
      );
  double get subtotal => fromMinor(breakdown.subtotal, _exponent);
  double get discountAmount => fromMinor(breakdown.discount, _exponent);
  double get netSubtotal => fromMinor(breakdown.net, _exponent);
  double get tax => fromMinor(breakdown.tax, _exponent);
  double get total => fromMinor(breakdown.total, _exponent);
}

class Employee {
  int? id;
  String name, email, phone, role, department, status;
  String nationality, nationalId, passportNumber;
  double salary;
  DateTime joiningDate;
  DateTime? dateOfBirth;
  DateTime? passportExpiry;
  Map<String, dynamic> metaJson;
  // Set by the server: the personal fields below are hidden from this caller (masked list responses)
  // or cannot be decrypted. A record in either state must never write those fields back.
  bool piiMasked;
  bool piiUnavailable;

  Employee({
    this.id, this.name = '', this.email = '', this.phone = '', this.role = '',
    this.department = '', this.salary = 0, DateTime? joiningDate,
    this.status = 'Active',
    this.nationality = '', this.nationalId = '', this.passportNumber = '',
    this.dateOfBirth, this.passportExpiry,
    this.metaJson = const {},
    this.piiMasked = false, this.piiUnavailable = false,
  }) : joiningDate = joiningDate ?? DateTime.now();

  factory Employee.fromRow(Map<String, dynamic> r) => Employee(
        id: parseIntOrNull(r['id']),

        name: (r['name'] ?? '') as String,
        email: (r['email'] ?? '') as String,
        phone: (r['phone'] ?? '') as String,
        role: (r['role'] ?? '') as String,
        department: (r['department'] ?? '') as String,
        salary: (r['salary'] as num?)?.toDouble() ?? 0,
        joiningDate: DateTime.tryParse(r['joining_date']?.toString() ?? '') ?? DateTime.now(),
        status: (r['status'] ?? 'Active') as String,
        nationality: (r['nationality'] ?? '') as String,
        nationalId: (r['national_id'] ?? '') as String,
        passportNumber: (r['passport_number'] ?? '') as String,
        dateOfBirth: DateTime.tryParse(r['date_of_birth']?.toString() ?? ''),
        passportExpiry: DateTime.tryParse(r['passport_expiry']?.toString() ?? ''),
        metaJson: r['meta_json'] is String
            ? (jsonDecode(r['meta_json']) as Map<String, dynamic>? ?? const {})
            : (r['meta_json'] is Map
                ? Map<String, dynamic>.from(r['meta_json'] as Map)
                : const {}),
        piiMasked: r['pii_masked'] == true,
        piiUnavailable: r['pii_unavailable'] == true,
      );

  /// True when the salary, date of birth, national ID and passport number shown are not the real values.
  bool get piiHidden => piiMasked || piiUnavailable;

  /// The identity number printed on documents (passport, else national ID). Blank when the real value is hidden, so a
  /// masked placeholder can never end up on a letter.
  String get documentId => piiHidden ? '' : (passportNumber.isNotEmpty ? passportNumber : nationalId);

  bool get hasId => passportNumber.isNotEmpty || nationalId.isNotEmpty;

  bool get passportExpiringSoon {
    final exp = passportExpiry;
    if (exp == null) return false;
    return exp.difference(DateTime.now()).inDays <= 90;
  }

  String get emergencyContactName => (metaJson['emergency_contact_name'] ?? '') as String;
  String get emergencyContactPhone => (metaJson['emergency_contact_phone'] ?? '') as String;
  String get emergencyContactRelation => (metaJson['emergency_contact_relation'] ?? '') as String;
  String get employmentType => (metaJson['employment_type'] ?? 'Full-time') as String;
  String get workLocation => (metaJson['work_location'] ?? '') as String;
  String get bankName => (metaJson['bank_name'] ?? '') as String;
  String get accountNumber => (metaJson['account_number'] ?? '') as String;
  String get ifscCode => (metaJson['ifsc_code'] ?? '') as String;
  String get upiId => (metaJson['upi_id'] ?? '') as String;
}

class OfferLetter {
  String candidateName, candidateAddress, position, department, reportingTo;
  String companyName, companyAddress, hrName;
  DateTime startDate;
  double salary;
  OfferLetter({
    this.candidateName = '', this.candidateAddress = '', this.position = '',
    this.department = '', this.reportingTo = '', this.companyName = '',
    this.companyAddress = '', this.hrName = '', DateTime? startDate, this.salary = 0,
  }) : startDate = startDate ?? DateTime.now().add(const Duration(days: 14));
}

class UndertakingLetter {
  String clientName, project, poBox, attn;
  DateTime issueDate;
  List<Employee> selectedEmployees;
  String companyName, hrName;

  UndertakingLetter({
    this.clientName = '',
    this.project = '',
    this.poBox = '',
    this.attn = '',
    DateTime? issueDate,
    List<Employee>? selectedEmployees,
    this.companyName = '',
    this.hrName = '',
  })  : issueDate = issueDate ?? DateTime.now(),
        selectedEmployees = selectedEmployees ?? [];
}

enum LetterType {
  experience, relieving, recommendation, warning, termination,
  appreciation, promotion, salaryRevision, undertaking,
}

extension LetterTypeX on LetterType {
  String get label => switch (this) {
        LetterType.experience => 'Experience Letter',
        LetterType.relieving => 'Relieving Letter',
        LetterType.recommendation => 'Recommendation Letter',
        LetterType.warning => 'Warning Letter',
        LetterType.termination => 'Termination Letter',
        LetterType.appreciation => 'Appreciation Letter',
        LetterType.promotion => 'Promotion Letter',
        LetterType.salaryRevision => 'Salary Revision Letter',
        LetterType.undertaking => 'Undertaking Letter',
      };
}

class Organization {
  int? id;
  String slug;
  String name, tagline, industry, address, phone, email, website;
  String taxId, registrationNumber, foundedYear, companySize, logoUrl;
  String stampUrl, signatureUrl;
  String bankDetails;
  String currency;
  // Branding
  String letterheadUrl, nameArabic, brandColor;
  String defaultPdfTemplate;
  // General preferences
  String quoteNumberPrefix, invoiceNumberPrefix, defaultPaymentTerms;
  int nextQuoteNumber, nextInvoiceNumber, defaultDueDays, fiscalYearStartMonth;
  String businessType;
  Map<String, dynamic> metaJson;

  Organization({
    this.id, this.slug = '',
    this.name = '', this.tagline = '', this.industry = '', this.address = '',
    this.phone = '', this.email = '', this.website = '', this.taxId = '',
    this.registrationNumber = '', this.foundedYear = '', this.companySize = '',
    this.logoUrl = '', this.stampUrl = '', this.signatureUrl = '',
    this.bankDetails = '', this.currency = '₹',
    this.letterheadUrl = '', this.nameArabic = '', this.brandColor = '0F3284',
    this.defaultPdfTemplate = 'letterhead',
    this.quoteNumberPrefix = 'Q-', this.invoiceNumberPrefix = 'INV-',
    this.defaultPaymentTerms = '', this.nextQuoteNumber = 1, this.nextInvoiceNumber = 1,
    this.defaultDueDays = 15, this.fiscalYearStartMonth = 1,
    this.businessType = 'general',
    this.metaJson = const {},
  });

  factory Organization.fromRow(Map<String, dynamic> r) => Organization(
        id: parseIntOrNull(r['id']),

        slug: (r['slug'] ?? '') as String,
        name: (r['name'] ?? '') as String,
        tagline: (r['tagline'] ?? '') as String,
        industry: (r['industry'] ?? '') as String,
        address: (r['address'] ?? '') as String,
        phone: (r['phone'] ?? '') as String,
        email: (r['email'] ?? '') as String,
        website: (r['website'] ?? '') as String,
        taxId: (r['tax_id'] ?? '') as String,
        registrationNumber: (r['registration_number'] ?? '') as String,
        foundedYear: (r['founded_year'] ?? '') as String,
        companySize: (r['company_size'] ?? '') as String,
        logoUrl: (r['logo_url'] ?? '') as String,
        stampUrl: (r['stamp_url'] ?? '') as String,
        signatureUrl: (r['signature_url'] ?? '') as String,
        bankDetails: (r['bank_details'] ?? '') as String,
        currency: (r['currency'] ?? '₹') as String,
        letterheadUrl: (r['letterhead_url'] ?? '') as String,
        nameArabic: (r['name_arabic'] ?? '') as String,
        brandColor: (r['brand_color'] ?? '0F3284') as String,
        defaultPdfTemplate: (r['default_pdf_template'] ?? 'letterhead') as String,
        quoteNumberPrefix: (r['quote_number_prefix'] ?? 'Q-') as String,
        invoiceNumberPrefix: (r['invoice_number_prefix'] ?? 'INV-') as String,
        defaultPaymentTerms: (r['default_payment_terms'] ?? '') as String,
        nextQuoteNumber: parseIntOrNull(r['next_quote_number']) ?? 1,
        nextInvoiceNumber: parseIntOrNull(r['next_invoice_number']) ?? 1,
        defaultDueDays: parseIntOrNull(r['default_due_days']) ?? 15,
        fiscalYearStartMonth: parseIntOrNull(r['fiscal_year_start_month']) ?? 1,
        businessType: (r['business_type'] ?? 'general') as String,
        metaJson: r['meta_json'] is String
            ? (jsonDecode(r['meta_json']) as Map<String, dynamic>? ?? const {})
            : (r['meta_json'] is Map
                ? Map<String, dynamic>.from(r['meta_json'] as Map)
                : const {}),
      );

  bool get isSetup => name.trim().isNotEmpty;
  Organization copy() => Organization(
        id: id, slug: slug,
        name: name, tagline: tagline, industry: industry, address: address,
        phone: phone, email: email, website: website, taxId: taxId,
        registrationNumber: registrationNumber, foundedYear: foundedYear,
        companySize: companySize, logoUrl: logoUrl,
        stampUrl: stampUrl, signatureUrl: signatureUrl,
        bankDetails: bankDetails, currency: currency,
        letterheadUrl: letterheadUrl, nameArabic: nameArabic,
        brandColor: brandColor, defaultPdfTemplate: defaultPdfTemplate,
        quoteNumberPrefix: quoteNumberPrefix,
        invoiceNumberPrefix: invoiceNumberPrefix,
        defaultPaymentTerms: defaultPaymentTerms,
        nextQuoteNumber: nextQuoteNumber,
        nextInvoiceNumber: nextInvoiceNumber,
        defaultDueDays: defaultDueDays,
        fiscalYearStartMonth: fiscalYearStartMonth,
        businessType: businessType,
        metaJson: Map<String, dynamic>.from(metaJson),
      );
}

class TaxRate {
  int? id;
  String name;
  double percent;
  bool isDefault;
  TaxRate({this.id, this.name = '', this.percent = 0, this.isDefault = false});

  factory TaxRate.fromRow(Map<String, dynamic> r) => TaxRate(
        id: parseIntOrNull(r['id']),
        name: (r['name'] ?? '') as String,
        percent: (r['percent'] as num?)?.toDouble() ?? 0,
        isDefault: (r['is_default'] == 1 || r['is_default'] == true),
      );
}

class AuditEvent {
  final int id;
  final String eventType;
  final String? entityType;
  final int? entityId;
  final Map<String, dynamic> payload;
  final String? actorName;
  final String? ipAddress;
  final DateTime createdAt;

  const AuditEvent({
    required this.id,
    required this.eventType,
    this.entityType,
    this.entityId,
    required this.payload,
    this.actorName,
    this.ipAddress,
    required this.createdAt,
  });

  factory AuditEvent.fromRow(Map<String, dynamic> r) {
    Map<String, dynamic> payload = {};
    try {
      payload = jsonDecode((r['payload_json'] ?? '{}') as String) as Map<String, dynamic>;
    } catch (_) {}
    return AuditEvent(
      id: parseIntOrNull(r['id']) ?? 0,
      eventType: (r['event_type'] ?? '') as String,
      entityType: r['entity_type'] as String?,
      entityId: parseIntOrNull(r['entity_id']),
      payload: payload,
      actorName: r['actor_name'] as String?,
      ipAddress: r['ip_address'] as String?,
      createdAt: DateTime.tryParse(r['created_at']?.toString() ?? '') ?? DateTime.now(),
    );
  }

  bool get isSecurityEvent => eventType.startsWith('auth.') || eventType.startsWith('org.');
}

class StampPlacement {
  int pageIndex;
  double stampX; // relative [0..1]
  double stampY; // relative [0..1]
  double stampSize; // size in px on screen preview
  bool showStamp;
  double signX; // relative [0..1]
  double signY; // relative [0..1]
  double signSize; // size in px on screen preview
  bool showSign;
  double canvasWidth; // width of screen preview canvas in px
  double canvasHeight; // height of screen preview canvas in px

  StampPlacement({
    this.pageIndex = 0,
    this.stampX = 0.55,
    this.stampY = 0.65,
    this.stampSize = 95,
    this.showStamp = true,
    this.signX = 0.15,
    this.signY = 0.68,
    this.signSize = 95,
    this.showSign = true,
    this.canvasWidth = 500,
    this.canvasHeight = 700,
  });

  double get relativeStampWidth => canvasWidth > 0 ? (stampSize / canvasWidth).clamp(0.02, 0.80) : 0.18;
  double get relativeStampHeight => canvasHeight > 0 ? (stampSize / canvasHeight).clamp(0.02, 0.80) : 0.18;

  double get relativeSignWidth => canvasWidth > 0 ? (signSize / canvasWidth).clamp(0.02, 0.80) : 0.18;
  double get relativeSignHeight => canvasHeight > 0 ? (signSize / canvasHeight).clamp(0.02, 0.80) : 0.18;
}

/// Authenticated user (held in Session.user).
class AuthUser {
  final int id;
  final String username;
  final String displayName;
  final String email;
  final bool isSuperAdmin;
  const AuthUser({
    required this.id,
    required this.username,
    required this.displayName,
    required this.email,
    required this.isSuperAdmin,
  });

  // Compatibility shim for screens that previously read photoUrl from
  // the Google sign-in account.
  String? get photoUrl => null;

  // Legacy alias — replaced by Session.canManage, but some screens still
  // reference auth.isAdmin.
  bool get isAdmin => isSuperAdmin;
}

/// Lightweight org reference loaded with the user's memberships at login.
class OrgRef {
  final int id;
  final String slug;
  final String name;
  final String role;
  const OrgRef({
    required this.id,
    required this.slug,
    required this.name,
    required this.role,
  });

  factory OrgRef.fromRow(Map<String, dynamic> r) => OrgRef(
        id: parseIntOrNull(r['id']) ?? 0,

        slug: (r['slug'] ?? '') as String,
        name: (r['name'] ?? '') as String,
        role: (r['role'] ?? 'viewer') as String,
      );
}

class DashboardStats {
  final int employees, quotes, invoices;
  const DashboardStats({this.employees = 0, this.quotes = 0, this.invoices = 0});
}

// ─────────────────────────────────────────────
//  Document status
// ─────────────────────────────────────────────

enum DocumentStatus {
  draft,
  open,
  pendingApproval,
  overdue,
  partiallyPaid,
  approved,
  paid,
  paidRetention,
  voided,
  rejected;

  String get dbValue => switch (this) {
        DocumentStatus.draft => 'draft',
        DocumentStatus.open => 'open',
        DocumentStatus.pendingApproval => 'pending_approval',
        DocumentStatus.overdue => 'overdue',
        DocumentStatus.partiallyPaid => 'partially_paid',
        DocumentStatus.approved => 'approved',
        DocumentStatus.paid => 'paid',
        DocumentStatus.paidRetention => 'paid_retention',
        DocumentStatus.voided => 'void',
        DocumentStatus.rejected => 'rejected',
      };

  String get label => switch (this) {
        DocumentStatus.draft => 'DRAFT',
        DocumentStatus.open => 'OPEN',
        DocumentStatus.pendingApproval => 'PENDING APPROVAL',
        DocumentStatus.overdue => 'OVERDUE',
        DocumentStatus.partiallyPaid => 'PARTIALLY PAID',
        DocumentStatus.approved => 'APPROVED',
        DocumentStatus.paid => 'PAID',
        DocumentStatus.paidRetention => 'PAID (RETENTION HELD)',
        DocumentStatus.voided => 'VOID',
        DocumentStatus.rejected => 'REJECTED',
      };

  static DocumentStatus fromDb(String? v) => switch (v) {
        'open' => DocumentStatus.open,
        'pending_approval' => DocumentStatus.pendingApproval,
        'overdue' => DocumentStatus.overdue,
        'partially_paid' => DocumentStatus.partiallyPaid,
        'approved' => DocumentStatus.approved,
        'paid' => DocumentStatus.paid,
        'paid_retention' => DocumentStatus.paidRetention,
        'void' => DocumentStatus.voided,
        'rejected' => DocumentStatus.rejected,
        _ => DocumentStatus.draft,
      };
}

/// What the server allows for one document right now
/// (`GET .../documents/{id}/transitions`): the statuses the caller may move it
/// to, whether its amounts are locked, and whether a payment can be recorded.
class DocumentTransitions {
  final DocumentStatus status;
  final List<DocumentStatus> allowed;
  final bool moneyLocked;
  final bool canRecordPayment;

  const DocumentTransitions({
    required this.status,
    required this.allowed,
    required this.moneyLocked,
    required this.canRecordPayment,
  });

  factory DocumentTransitions.fromJson(Map<String, dynamic> json) => DocumentTransitions(
        status: DocumentStatus.fromDb(json['status'] as String?),
        allowed: [
          for (final s in (json['allowed'] as List? ?? const [])) DocumentStatus.fromDb(s as String?),
        ],
        moneyLocked: json['money_locked'] == true,
        canRecordPayment: json['can_record_payment'] == true,
      );
}

// ─────────────────────────────────────────────
//  Persisted document (invoice or quote record)
// ─────────────────────────────────────────────

class Document {
  int? id;
  int orgId;
  int? clientId;
  int? projectId;
  String kind; // 'invoice' | 'quote'
  String reference;
  String clientName;
  String clientEmail;
  String clientAddress;
  DocumentStatus status;
  DateTime issueDate;
  DateTime? dueDate;
  String notes;
  double taxPercent;
  List<LineItem> items;
  double total;
  double balanceDue;
  // Server-authoritative money (ARCHITECTURE.md §10.3): the ISO currency the document was issued in and its
  // totals in minor units. Null/empty for a document that has not been saved yet.
  String currencyCode;
  int? totalMinor;
  int? balanceDueMinor;
  String? storageKey; // OCI object key
  int? createdByUserId;
  DateTime createdAt;
  DateTime updatedAt;
  String project, paymentTerms, bankDetails, pdfLayout;
  String subject;
  String salutation;
  Map<String, dynamic> metaJson;
  bool isCustomTable;
  CustomTable? customTable;
  List<CustomTable>? additionalTables;
  double retentionPercent;
  double retentionAmount;
  DateTime? retentionReleaseDate;
  String retentionStatus;
  double discountValue;
  bool discountIsPercent;
  double shippingCharges;
  double adjustment;
  double roundOff;
  bool showSubtotal;

  Document({
    this.id,
    required this.orgId,
    this.clientId,
    this.projectId,
    required this.kind,
    this.reference = '',
    this.clientName = '',
    this.clientEmail = '',
    this.clientAddress = '',
    this.status = DocumentStatus.draft,
    DateTime? issueDate,
    this.dueDate,
    this.notes = '',
    this.taxPercent = 0,
    List<LineItem>? items,
    this.total = 0,
    this.balanceDue = 0,
    this.currencyCode = '',
    this.totalMinor,
    this.balanceDueMinor,
    this.storageKey,
    this.createdByUserId,
    DateTime? createdAt,
    DateTime? updatedAt,
    this.project = '',
    this.paymentTerms = '',
    this.bankDetails = '',
    this.pdfLayout = 'letterhead',
    this.subject = '',
    this.salutation = '',
    this.metaJson = const {},
    this.isCustomTable = false,
    this.customTable,
    this.additionalTables,
    this.retentionPercent = 0,
    this.retentionAmount = 0,
    this.retentionReleaseDate,
    this.retentionStatus = 'held',
    this.discountValue = 0,
    this.discountIsPercent = true,
    this.shippingCharges = 0,
    this.adjustment = 0,
    this.roundOff = 0,
    this.showSubtotal = true,
  })  : issueDate = issueDate ?? DateTime.now(),
        items = items ?? [],
        createdAt = createdAt ?? DateTime.now(),
        updatedAt = updatedAt ?? DateTime.now();

  int get _exponent => exponentForCurrency(currencyCode.isNotEmpty ? currencyCode : currency);
  // Integer minor-unit arithmetic shared with the server (utils/money.dart); the getters below are the decimals.
  MoneyBreakdown get breakdown => computeBreakdown(
        documentSubtotalMinor(isCustomTable, customTable, additionalTables, items, _exponent),
        _exponent,
        discountValue: discountValue,
        discountIsPercent: discountIsPercent,
        taxPercent: taxPercent,
        shippingCharges: shippingCharges,
        adjustment: adjustment,
        roundOff: roundOff,
        retentionPercent: retentionPercent,
      );
  double get subtotal => fromMinor(breakdown.subtotal, _exponent);
  double get discountAmount => fromMinor(breakdown.discount, _exponent);
  double get netSubtotal => fromMinor(breakdown.net, _exponent);
  double get tax => fromMinor(breakdown.tax, _exponent);
  double get computedTotal => fromMinor(breakdown.total, _exponent);

  /// Extra labelled fields the user added to this document ("PO number: 4521"), stored in meta_json so no schema change is needed.
  List<(String, String)> get customFieldPairs => [
        for (final e in (metaJson['custom_fields'] as List? ?? const []))
          if (e is Map && '${e['label'] ?? ''}'.trim().isNotEmpty && '${e['value'] ?? ''}'.trim().isNotEmpty)
            ('${e['label']}'.trim(), '${e['value']}'.trim()),
      ];

  String get clientDisplayName {
    final d = (metaJson['client_display_name'] as String?)?.trim() ?? '';
    return d.isNotEmpty ? d : clientName;
  }
  set clientDisplayName(String val) => metaJson = {...metaJson, 'client_display_name': val.trim()};

  // The symbol the document was written with; for one created elsewhere (an API client) without it, the symbol of the
  // currency the server recorded, so a USD invoice is never shown with the organization's own symbol.
  String get currency => (metaJson['currency'] as String?)?.trim().isNotEmpty == true
      ? (metaJson['currency'] as String).trim()
      : (currencyCode.isNotEmpty ? symbolForCode(currencyCode) : '');
  set currency(String val) => metaJson = {...metaJson, 'currency': val.trim()};

  static Map<String, dynamic> _tableToMap(CustomTable t) => {
        'headers': t.headers,
        'rows': t.rows,
        'amountColumnIndex': t.amountColumnIndex,
        'quantityColumnIndex': t.quantityColumnIndex,
        'rateColumnIndex': t.rateColumnIndex,
        'columnWidths': t.columnWidths,
        'rowHeights': t.rowHeights,
        'label': t.label,
        'showSubtotal': t.showSubtotal,
        'showTotal': t.showTotal,
        'boxedTotal': t.boxedTotal,
        'fontSize': t.fontSize,
        'cellPadding': t.cellPadding,
        'orientation': t.orientation,
        'centerMergedCells': t.centerMergedCells,
      };

  static CustomTable _tableFromMap(Map map) => CustomTable(
        headers: List<String>.from(map['headers'] as List? ?? []),
        rows: (map['rows'] as List? ?? [])
            .map((r) => List<String>.from(r as List? ?? []))
            .toList(),
        amountColumnIndex: parseIntOrNull(map['amountColumnIndex']),
        quantityColumnIndex: parseIntOrNull(map['quantityColumnIndex']),
        rateColumnIndex: parseIntOrNull(map['rateColumnIndex']),
        columnWidths: (map['columnWidths'] as List?)?.map((e) => (e as num).toDouble()).toList(),
        rowHeights: (map['rowHeights'] as List?)?.map((e) => (e as num).toDouble()).toList(),
        label: map['label'] as String?,
        showSubtotal: (map['showSubtotal'] as bool?) ?? true,
        showTotal: (map['showTotal'] as bool?) ?? true,
        boxedTotal: (map['boxedTotal'] as bool?) ?? false,
        fontSize: (map['fontSize'] as num?)?.toDouble(),
        cellPadding: (map['cellPadding'] as num?)?.toDouble(),
        orientation: map['orientation'] as String?,
        centerMergedCells: (map['centerMergedCells'] as bool?) ?? true,
      );

  String get itemsJson {
    if (isCustomTable && customTable != null) {
      return jsonEncode({
        'isCustomTable': true,
        ..._tableToMap(customTable!),
        'additionalTables': additionalTables?.map(_tableToMap).toList(),
      });
    }
    return jsonEncode(items
        .map((i) => {
              'description': i.description,
              'quantity': i.quantity,
              'unitPrice': i.unitPrice,
              'type': i.type.dbValue,
            })
        .toList());
  }

  static (List<LineItem>, bool, CustomTable?, List<CustomTable>?) _parseItemsOrTable(String? json) {
    if (json == null || json.isEmpty || json == '[]') {
      return ([], false, null, null);
    }
    try {
      final decoded = jsonDecode(json);
      if (decoded is Map && decoded['isCustomTable'] == true) {
        final table = _tableFromMap(decoded);
        final additionalRaw = decoded['additionalTables'] as List?;
        final additional = additionalRaw?.map((m) => _tableFromMap(m as Map)).toList();
        return ([], true, table, additional);
      } else if (decoded is List) {
        final list = decoded
            .map((m) => LineItem(
                  description: (m['description'] as String?) ?? '',
                  quantity: (m['quantity'] as num?)?.toDouble() ?? 1,
                  unitPrice: (m['unitPrice'] as num?)?.toDouble() ?? 0,
                  type: LineItemType.fromDb(m['type'] as String?),
                ))
            .toList();
        return (list, false, null, null);
      }
    } catch (_) {}
    return ([], false, null, null);
  }

  factory Document.fromRow(Map<String, dynamic> r) {
    final (items, isCustomTable, customTable, additionalTables) =
        Document._parseItemsOrTable(r['items_json'] as String?);
    Map<String, dynamic> meta = {};
    final rawMeta = r['meta_json'];
    if (rawMeta is String && rawMeta.isNotEmpty) {
      try {
        meta = jsonDecode(rawMeta) as Map<String, dynamic>;
      } catch (_) {}
    } else if (rawMeta is Map) {
      meta = Map<String, dynamic>.from(rawMeta);
    }
    final rawKind = (r['kind'] ?? 'invoice') as String;
    final showSubtotal = meta['show_subtotal'] == null
        ? (rawKind == 'quote' ? false : true)
        : (meta['show_subtotal'] == true || meta['show_subtotal'] == 1);
    final subject = (r['subject'] != null && (r['subject'] as String).isNotEmpty)
        ? (r['subject'] as String)
        : ((meta['subject'] ?? '') as String);
    final salutation = ((meta['salutation'] ?? '') as String);
    return Document(
      id: parseIntOrNull(r['id']),
      orgId: parseIntOrNull(r['org_id']) ?? 0,
      clientId: parseIntOrNull(r['client_id']),
      projectId: parseIntOrNull(r['project_id']),
      kind: rawKind,
      reference: (r['reference'] ?? '') as String,
      clientName: (r['recipient'] ?? '') as String,
      clientEmail: (r['client_email'] ?? '') as String,
      clientAddress: (r['client_address'] ?? '') as String,
      status: DocumentStatus.fromDb(r['status'] as String?),
      issueDate: DateTime.tryParse(r['issue_date']?.toString() ?? '') ??
          DateTime.now(),
      dueDate: DateTime.tryParse(r['due_date']?.toString() ?? ''),
      notes: (r['notes'] ?? '') as String,
      taxPercent: (r['tax_percent'] as num?)?.toDouble() ?? 0,
      items: items,
      isCustomTable: isCustomTable,
      customTable: customTable,
      additionalTables: additionalTables,
      total: (r['total'] as num?)?.toDouble() ?? 0,
      balanceDue: (r['balance_due'] as num?)?.toDouble() ?? 0,
      currencyCode: (r['currency'] as String?) ?? '',
      totalMinor: parseIntOrNull(r['total_minor']),
      balanceDueMinor: parseIntOrNull(r['balance_due_minor']),
      storageKey: r['storage_key'] as String?,
      createdByUserId: parseIntOrNull(r['created_by_user_id']),

      createdAt:
          DateTime.tryParse(r['created_at']?.toString() ?? '') ?? DateTime.now(),
      updatedAt:
          DateTime.tryParse(r['updated_at']?.toString() ?? '') ?? DateTime.now(),
      project: (r['project'] ?? '') as String,
      paymentTerms: (r['payment_terms'] ?? '') as String,
      bankDetails: (r['bank_details'] ?? '') as String,
      pdfLayout: (r['pdf_layout'] ?? 'letterhead') as String,
      subject: subject,
      salutation: salutation,
      metaJson: meta,
      showSubtotal: showSubtotal,
      retentionPercent: (r['retention_percent'] as num?)?.toDouble() ?? 0,
      retentionAmount: (r['retention_amount'] as num?)?.toDouble() ?? 0,
      retentionReleaseDate: DateTime.tryParse(r['retention_release_date']?.toString() ?? ''),
      retentionStatus: (r['retention_status'] ?? 'held') as String,
      discountValue: (r['discount_value'] as num?)?.toDouble() ?? 0,
      discountIsPercent: (r['discount_is_percent'] == 1 || r['discount_is_percent'] == true),
      shippingCharges: (r['shipping_charges'] as num?)?.toDouble() ?? 0,
      adjustment: (r['adjustment'] as num?)?.toDouble() ?? 0,
      roundOff: (r['round_off'] as num?)?.toDouble() ?? 0,
    );
  }

  /// Everything the invoice form edits, as plain JSON, for the local draft kept on this device (see DraftStore).
  Map<String, dynamic> toDraftJson() => {
        'id': id,
        'org_id': orgId,
        'client_id': clientId,
        'project_id': projectId,
        'kind': kind,
        'reference': reference,
        'client_name': clientName,
        'client_email': clientEmail,
        'client_address': clientAddress,
        'status': status.dbValue,
        'issue_date': issueDate.toIso8601String(),
        'due_date': dueDate?.toIso8601String(),
        'notes': notes,
        'tax_percent': taxPercent,
        'items': [
          for (final i in items)
            {'description': i.description, 'quantity': i.quantity, 'unit_price': i.unitPrice, 'type': i.type.dbValue},
        ],
        'project': project,
        'payment_terms': paymentTerms,
        'bank_details': bankDetails,
        'pdf_layout': pdfLayout,
        'subject': subject,
        'salutation': salutation,
        'meta_json': metaJson,
        'is_custom_table': isCustomTable,
        'custom_table': customTable == null ? null : _tableToMap(customTable!),
        'additional_tables': additionalTables?.map(_tableToMap).toList(),
        'retention_percent': retentionPercent,
        'retention_amount': retentionAmount,
        'retention_release_date': retentionReleaseDate?.toIso8601String(),
        'retention_status': retentionStatus,
        'discount_value': discountValue,
        'discount_is_percent': discountIsPercent,
        'shipping_charges': shippingCharges,
        'adjustment': adjustment,
        'round_off': roundOff,
        'show_subtotal': showSubtotal,
        'currency_code': currencyCode,
        'storage_key': storageKey,
      };

  factory Document.fromDraftJson(Map<String, dynamic> j) {
    double d(String key) => (j[key] as num?)?.toDouble() ?? 0;
    return Document(
      id: parseIntOrNull(j['id']),
      orgId: parseIntOrNull(j['org_id']) ?? 0,
      clientId: parseIntOrNull(j['client_id']),
      projectId: parseIntOrNull(j['project_id']),
      kind: (j['kind'] ?? 'invoice') as String,
      reference: (j['reference'] ?? '') as String,
      clientName: (j['client_name'] ?? '') as String,
      clientEmail: (j['client_email'] ?? '') as String,
      clientAddress: (j['client_address'] ?? '') as String,
      status: DocumentStatus.fromDb(j['status'] as String?),
      issueDate: DateTime.tryParse('${j['issue_date'] ?? ''}'),
      dueDate: DateTime.tryParse('${j['due_date'] ?? ''}'),
      notes: (j['notes'] ?? '') as String,
      taxPercent: d('tax_percent'),
      items: [
        for (final i in (j['items'] as List? ?? const []))
          LineItem(
            description: ((i as Map)['description'] ?? '') as String,
            quantity: (i['quantity'] as num?)?.toDouble() ?? 1,
            unitPrice: (i['unit_price'] as num?)?.toDouble() ?? 0,
            type: LineItemType.fromDb(i['type'] as String?),
          ),
      ],
      storageKey: j['storage_key'] as String?,
      project: (j['project'] ?? '') as String,
      paymentTerms: (j['payment_terms'] ?? '') as String,
      bankDetails: (j['bank_details'] ?? '') as String,
      pdfLayout: (j['pdf_layout'] ?? 'letterhead') as String,
      subject: (j['subject'] ?? '') as String,
      salutation: (j['salutation'] ?? '') as String,
      metaJson: Map<String, dynamic>.from((j['meta_json'] as Map?) ?? const {}),
      isCustomTable: j['is_custom_table'] == true,
      customTable: j['custom_table'] == null ? null : _tableFromMap(j['custom_table'] as Map),
      additionalTables: (j['additional_tables'] as List?)?.map((e) => _tableFromMap(e as Map)).toList(),
      retentionPercent: d('retention_percent'),
      retentionAmount: d('retention_amount'),
      retentionReleaseDate: DateTime.tryParse('${j['retention_release_date'] ?? ''}'),
      retentionStatus: (j['retention_status'] ?? 'held') as String,
      discountValue: d('discount_value'),
      discountIsPercent: j['discount_is_percent'] != false,
      shippingCharges: d('shipping_charges'),
      adjustment: d('adjustment'),
      roundOff: d('round_off'),
      showSubtotal: j['show_subtotal'] != false,
      currencyCode: (j['currency_code'] ?? '') as String,
    );
  }

  /// A new, unsaved draft with this document's client, items, tax and terms. It gets no number (the server assigns one
  /// when it is saved), today's date and the same payment period, and starts without any payments or PDF.
  Document duplicateAsDraft({DateTime? now}) {
    final today = now ?? DateTime.now();
    final gapDays = dueDate == null ? 15 : dueDate!.difference(issueDate).inDays.clamp(0, 365);
    return Document(
      orgId: orgId,
      clientId: clientId,
      projectId: projectId,
      kind: kind,
      reference: '',
      clientName: clientName,
      clientEmail: clientEmail,
      clientAddress: clientAddress,
      status: DocumentStatus.draft,
      issueDate: today,
      dueDate: today.add(Duration(days: gapDays)),
      notes: notes,
      taxPercent: taxPercent,
      items: [
        for (final i in items) LineItem(description: i.description, quantity: i.quantity, unitPrice: i.unitPrice, type: i.type),
      ],
      project: project,
      paymentTerms: paymentTerms,
      bankDetails: bankDetails,
      pdfLayout: pdfLayout,
      subject: subject,
      salutation: salutation,
      metaJson: Map<String, dynamic>.from(metaJson),
      isCustomTable: isCustomTable,
      customTable: customTable == null ? null : _tableFromMap(_tableToMap(customTable!)),
      additionalTables: additionalTables?.map((t) => _tableFromMap(_tableToMap(t))).toList(),
      retentionPercent: retentionPercent,
      retentionReleaseDate: retentionPercent > 0 ? today.add(const Duration(days: 365)) : null,
      retentionStatus: 'held',
      discountValue: discountValue,
      discountIsPercent: discountIsPercent,
      shippingCharges: shippingCharges,
      adjustment: adjustment,
      roundOff: roundOff,
      showSubtotal: showSubtotal,
      currencyCode: currencyCode,
    );
  }

  Invoice toInvoice() => Invoice(
        projectId: projectId,
        invoiceNumber: reference,
        currency: currency,
        clientName: clientName,
        clientEmail: clientEmail,
        clientAddress: clientAddress,
        issueDate: issueDate,
        dueDate: dueDate ?? issueDate.add(const Duration(days: 15)),
        notes: notes,
        taxPercent: taxPercent,
        items: items.isEmpty ? [LineItem()] : List.from(items),
        project: project,
        paymentTerms: paymentTerms,
        bankDetails: bankDetails,
        pdfLayout: pdfLayout,
        tableLabel: (metaJson['table_label'] as String?) ?? '',
        isCustomTable: isCustomTable,
        customTable: customTable,
        additionalTables: additionalTables,
        retentionPercent: retentionPercent,
        retentionAmount: retentionAmount,
        retentionReleaseDate: retentionReleaseDate,
        retentionStatus: retentionStatus,
        balanceDue: balanceDue,
        discountValue: discountValue,
        discountIsPercent: discountIsPercent,
        shippingCharges: shippingCharges,
        adjustment: adjustment,
        roundOff: roundOff,
      );

  Quote toQuote() => Quote(
        projectId: projectId,
        reference: reference,
        currency: currency,
        issueDate: issueDate,
        validUntil: dueDate,
        clientName: clientName,
        clientEmail: clientEmail,
        clientAddress: clientAddress,
        notes: notes,
        taxPercent: taxPercent,
        items: items.isEmpty ? [LineItem()] : List.from(items),
        project: project,
        paymentTerms: paymentTerms,
        bankDetails: bankDetails,
        pdfLayout: pdfLayout,
        subject: subject,
        salutation: salutation,
        showSubtotal: showSubtotal,
        tableLabel: (metaJson['table_label'] as String?) ?? '',
        isCustomTable: isCustomTable,
        customTable: customTable,
        additionalTables: additionalTables,
        retentionPercent: retentionPercent,
        retentionAmount: retentionAmount,
        retentionReleaseDate: retentionReleaseDate,
        retentionStatus: retentionStatus,
        discountValue: discountValue,
        discountIsPercent: discountIsPercent,
        shippingCharges: shippingCharges,
        adjustment: adjustment,
        roundOff: roundOff,
      );
}

// ─────────────────────────────────────────────
//  Invoice payment summary (computed, not stored)
// ─────────────────────────────────────────────

class InvoiceSummary {
  final double totalOutstanding;
  final double dueToday;
  final double dueWithin30Days;
  final double overdue;
  final double avgDaysToPay;
  const InvoiceSummary({
    this.totalOutstanding = 0,
    this.dueToday = 0,
    this.dueWithin30Days = 0,
    this.overdue = 0,
    this.avgDaysToPay = 0,
  });
}

// ─────────────────────────────────────────────
//  Invoice Payment Log Row
// ─────────────────────────────────────────────

class InvoicePayment {
  int? id;
  int orgId;
  int invoiceId;
  double amount;
  DateTime paymentDate;
  String method;
  String notes;
  Map<String, dynamic> metaJson;

  InvoicePayment({
    this.id,
    required this.orgId,
    required this.invoiceId,
    required this.amount,
    required this.paymentDate,
    this.method = 'Bank Transfer',
    this.notes = '',
    this.metaJson = const {},
  });

  factory InvoicePayment.fromRow(Map<String, dynamic> r) => InvoicePayment(
        id: parseIntOrNull(r['id']),
        orgId: parseIntOrNull(r['org_id']) ?? 0,
        invoiceId: parseIntOrNull(r['invoice_id']) ?? 0,

        amount: (r['amount'] as num).toDouble(),
        paymentDate: DateTime.parse(r['payment_date'] as String),
        method: (r['method'] ?? 'Bank Transfer') as String,
        notes: (r['notes'] ?? '') as String,
        metaJson: r['meta_json'] is String
            ? (jsonDecode(r['meta_json']) as Map<String, dynamic>? ?? const {})
            : (r['meta_json'] is Map
                ? Map<String, dynamic>.from(r['meta_json'] as Map)
                : const {}),
      );
}

// ─────────────────────────────────────────────
//  Client
// ─────────────────────────────────────────────

class Client {
  int? id;
  String name;         // company / client name
  String contactName;  // primary contact person
  String email;
  String phone;
  String address;
  String industry;
  String website;
  String notes;
  String status;       // 'Active' | 'Inactive'
  Map<String, dynamic> metaJson;
  DateTime createdAt;
  DateTime updatedAt;

  Client({
    this.id,
    this.name = '',
    this.contactName = '',
    this.email = '',
    this.phone = '',
    this.address = '',
    this.industry = '',
    this.website = '',
    this.notes = '',
    this.status = 'Active',
    this.metaJson = const {},
    DateTime? createdAt,
    DateTime? updatedAt,
  })  : createdAt = createdAt ?? DateTime.now(),
        updatedAt = updatedAt ?? DateTime.now();

  String get salutation => (metaJson['salutation'] as String?) ?? '';
  set salutation(String val) => metaJson = {...metaJson, 'salutation': val.trim()};

  String get displayName {
    final d = (metaJson['display_name'] as String?)?.trim() ?? '';
    return d.isNotEmpty ? d : name;
  }
  set displayName(String val) => metaJson = {...metaJson, 'display_name': val.trim()};
  bool get hasCustomDisplayName => (metaJson['display_name'] as String?)?.trim().isNotEmpty == true;

  factory Client.fromRow(Map<String, dynamic> r) => Client(
        id: parseIntOrNull(r['id']),

        name: (r['name'] ?? '') as String,
        contactName: (r['contact_name'] ?? '') as String,
        email: (r['email'] ?? '') as String,
        phone: (r['phone'] ?? '') as String,
        address: (r['address'] ?? '') as String,
        industry: (r['industry'] ?? '') as String,
        website: (r['website'] ?? '') as String,
        notes: (r['notes'] ?? '') as String,
        status: (r['status'] ?? 'Active') as String,
        metaJson: r['meta_json'] is String
            ? (jsonDecode(r['meta_json']) as Map<String, dynamic>? ?? const {})
            : (r['meta_json'] is Map
                ? Map<String, dynamic>.from(r['meta_json'] as Map)
                : const {}),
        createdAt:
            DateTime.tryParse(r['created_at']?.toString() ?? '') ?? DateTime.now(),
        updatedAt:
            DateTime.tryParse(r['updated_at']?.toString() ?? '') ?? DateTime.now(),
      );
}

class Attachment {
  int? id;
  String ownerType;
  int ownerId;
  String filename;
  String mimeType;
  int sizeBytes;
  DateTime createdAt;

  Attachment({
    this.id,
    required this.ownerType,
    required this.ownerId,
    required this.filename,
    this.mimeType = '',
    this.sizeBytes = 0,
    DateTime? createdAt,
  }) : createdAt = createdAt ?? DateTime.now();

  factory Attachment.fromRow(Map<String, dynamic> r) => Attachment(
        id: parseIntOrNull(r['id']),
        ownerType: (r['owner_type'] ?? '') as String,
        ownerId: parseIntOrNull(r['owner_id']) ?? 0,
        filename: (r['filename'] ?? '') as String,
        mimeType: (r['mime_type'] ?? '') as String,
        sizeBytes: parseIntOrNull(r['size_bytes']) ?? 0,

        createdAt: DateTime.tryParse(r['created_at']?.toString() ?? '') ?? DateTime.now(),
      );

  bool get isImage => mimeType.startsWith('image/');
  bool get isPdf => mimeType == 'application/pdf';

  String get sizeLabel {
    if (sizeBytes < 1024) return '$sizeBytes B';
    if (sizeBytes < 1024 * 1024) return '${(sizeBytes / 1024).toStringAsFixed(1)} KB';
    return '${(sizeBytes / 1024 / 1024).toStringAsFixed(1)} MB';
  }
}

// ─────────────────────────────────────────────
//  Persisted generated letter record
// ─────────────────────────────────────────────

class LetterRecord {
  int? id;
  int orgId;
  int? employeeId;
  String candidateName;
  String letterType;
  DateTime issueDate;
  String subject;
  String signatoryName;
  String signatoryTitle;
  String details;
  String metaJson;
  String? storageKey;
  int? createdByUserId;
  DateTime createdAt;

  LetterRecord({
    this.id,
    required this.orgId,
    this.employeeId,
    this.candidateName = '',
    required this.letterType,
    required this.issueDate,
    this.subject = '',
    this.signatoryName = '',
    this.signatoryTitle = '',
    this.details = '',
    this.metaJson = '{}',
    this.storageKey,
    this.createdByUserId,
    DateTime? createdAt,
  }) : createdAt = createdAt ?? DateTime.now();

  factory LetterRecord.fromRow(Map<String, dynamic> r) => LetterRecord(
        id: parseIntOrNull(r['id']),
        orgId: parseIntOrNull(r['org_id']) ?? 0,
        employeeId: parseIntOrNull(r['employee_id']),
        candidateName: (r['candidate_name'] ?? '') as String,
        letterType: (r['letter_type'] ?? '') as String,
        issueDate: DateTime.tryParse(r['issue_date']?.toString() ?? '') ?? DateTime.now(),
        subject: (r['subject'] ?? '') as String,
        signatoryName: (r['signatory_name'] ?? '') as String,
        signatoryTitle: (r['signatory_title'] ?? '') as String,
        details: (r['details'] ?? '') as String,
        metaJson: (r['meta_json'] ?? '{}') as String,
        storageKey: r['storage_key'] as String?,
        createdByUserId: parseIntOrNull(r['created_by_user_id']),

        createdAt: DateTime.tryParse(r['created_at']?.toString() ?? '') ?? DateTime.now(),
      );

  Map<String, dynamic> get metaMap {
    try {
      return jsonDecode(metaJson) as Map<String, dynamic>;
    } catch (_) {
      return {};
    }
  }
}

class Project {
  int? id;
  int orgId;
  int? clientId;
  String name;
  String tagline;
  double contractValue;
  String status; // 'Active' | 'Completed' | 'Paused'
  Map<String, dynamic> metaJson;
  DateTime startDate;
  DateTime? endDate;
  DateTime createdAt;
  DateTime updatedAt;

  Project({
    this.id,
    required this.orgId,
    this.clientId,
    this.name = '',
    this.tagline = '',
    this.contractValue = 0,
    this.status = 'Active',
    this.metaJson = const {},
    DateTime? startDate,
    this.endDate,
    DateTime? createdAt,
    DateTime? updatedAt,
  })  : startDate = startDate ?? DateTime.now(),
        createdAt = createdAt ?? DateTime.now(),
        updatedAt = updatedAt ?? DateTime.now();

  factory Project.fromRow(Map<String, dynamic> r) => Project(
        id: parseIntOrNull(r['id']),
        orgId: parseIntOrNull(r['org_id']) ?? 0,
        clientId: parseIntOrNull(r['client_id']),

        name: (r['name'] ?? '') as String,
        tagline: (r['tagline'] ?? '') as String,
        contractValue: (r['contract_value'] as num?)?.toDouble() ?? 0,
        status: (r['status'] ?? 'Active') as String,
        metaJson: r['meta_json'] is String
            ? (jsonDecode(r['meta_json']) as Map<String, dynamic>? ?? const {})
            : (r['meta_json'] is Map
                ? Map<String, dynamic>.from(r['meta_json'] as Map)
                : const {}),
        startDate: DateTime.tryParse(r['start_date']?.toString() ?? '') ?? DateTime.now(),
        endDate: DateTime.tryParse(r['end_date']?.toString() ?? ''),
        createdAt: DateTime.tryParse(r['created_at']?.toString() ?? '') ?? DateTime.now(),
        updatedAt: DateTime.tryParse(r['updated_at']?.toString() ?? '') ?? DateTime.now(),
      );

  String get priority => (metaJson['priority'] ?? 'Medium') as String;
  String get poNumber => (metaJson['po_number'] ?? '') as String;
  String get billingType => (metaJson['billing_type'] ?? 'Milestone') as String;
  String get projectManager => (metaJson['project_manager'] ?? '') as String;
}

class ProjectMilestone {
  int? id;
  int projectId;
  String title;
  double billingPercentage;
  double amount;
  String status; // 'Pending' | 'Approved' | 'Invoiced'
  int? invoiceId; // linked invoice document ID
  DateTime createdAt;

  ProjectMilestone({
    this.id,
    required this.projectId,
    this.title = '',
    this.billingPercentage = 0,
    this.amount = 0,
    this.status = 'Pending',
    this.invoiceId,
    DateTime? createdAt,
  }) : createdAt = createdAt ?? DateTime.now();

  factory ProjectMilestone.fromRow(Map<String, dynamic> r) => ProjectMilestone(
        id: parseIntOrNull(r['id']),
        projectId: parseIntOrNull(r['project_id']) ?? 0,
        title: (r['title'] ?? '') as String,
        billingPercentage: (r['billing_percentage'] as num?)?.toDouble() ?? 0,
        amount: (r['amount'] as num?)?.toDouble() ?? 0,
        status: (r['status'] ?? 'Pending') as String,
        invoiceId: parseIntOrNull(r['invoice_id']),

        createdAt: DateTime.tryParse(r['created_at']?.toString() ?? '') ?? DateTime.now(),
      );
}

class ProjectExpense {
  int? id;
  int projectId;
  String type; // 'Labor' | 'Materials' | 'Equipment' | 'Subcontractor' | 'Other'
  String description;
  double amount;
  DateTime dateLogged;

  ProjectExpense({
    this.id,
    required this.projectId,
    this.type = 'Labor',
    this.description = '',
    this.amount = 0,
    DateTime? dateLogged,
  }) : dateLogged = dateLogged ?? DateTime.now();

  factory ProjectExpense.fromRow(Map<String, dynamic> r) => ProjectExpense(
        id: parseIntOrNull(r['id']),
        projectId: parseIntOrNull(r['project_id']) ?? 0,

        type: (r['type'] ?? 'Labor') as String,
        description: (r['description'] ?? '') as String,
        amount: (r['amount'] as num?)?.toDouble() ?? 0,
        dateLogged: DateTime.tryParse(r['date_logged']?.toString() ?? '') ?? DateTime.now(),
      );
}

class OrgMember {
  final int userId;
  final String username;
  final String displayName;
  final String email;
  final String role;
  final DateTime joinedAt;

  const OrgMember({
    required this.userId,
    required this.username,
    required this.displayName,
    required this.email,
    required this.role,
    required this.joinedAt,
  });

  factory OrgMember.fromRow(Map<String, dynamic> r) => OrgMember(
        userId: parseIntOrNull(r['user_id']) ?? parseIntOrNull(r['id']) ?? 0,
        username: (r['username'] ?? '') as String,
        displayName: (r['display_name'] ?? '') as String,
        email: (r['email'] ?? '') as String,
        role: (r['role'] ?? 'member') as String,
        joinedAt: DateTime.tryParse(r['joined_at']?.toString() ?? '') ?? DateTime.now(),
      );
}



// ─────────────────────────────────────────────
//  Automation drafts, API keys, organization lifecycle
// ─────────────────────────────────────────────

DateTime? _parseServerTime(dynamic value) {
  final text = value?.toString();
  if (text == null || text.isEmpty) return null;
  // The server stores UTC as "YYYY-MM-DD HH:MM:SS" or ISO-8601 with a Z.
  final normalized = text.contains('T') ? text : '${text.replaceFirst(' ', 'T')}Z';
  return DateTime.tryParse(normalized)?.toLocal();
}

/// A message the automation worker prepared (overdue reminder, retention alert, budget alert) for a person to approve.
/// Nothing is ever sent from the server; approving records the decision.
class NotificationDraft {
  final int id;
  final String kind, title, body, recipient, channel, status;
  final String? entityType;
  final int? entityId;
  final DateTime? createdAt;
  final DateTime? decidedAt;

  const NotificationDraft({
    required this.id,
    required this.kind,
    required this.title,
    this.body = '',
    this.recipient = '',
    this.channel = 'email',
    this.status = 'pending',
    this.entityType,
    this.entityId,
    this.createdAt,
    this.decidedAt,
  });

  factory NotificationDraft.fromRow(Map<String, dynamic> r) => NotificationDraft(
        id: parseIntOrNull(r['id']) ?? 0,
        kind: (r['kind'] ?? '') as String,
        title: (r['title'] ?? '') as String,
        body: (r['body'] ?? '') as String,
        recipient: (r['recipient'] ?? '') as String,
        channel: (r['channel'] ?? 'email') as String,
        status: (r['status'] ?? 'pending') as String,
        entityType: r['entity_type'] as String?,
        entityId: parseIntOrNull(r['entity_id']),
        createdAt: _parseServerTime(r['created_at']),
        decidedAt: _parseServerTime(r['decided_at']),
      );

  bool get isPending => status == 'pending';

  String get kindLabel => switch (kind) {
        'invoice_reminder' => 'Payment reminder',
        'retention_alert' => 'Retention due',
        'budget_alert' => 'Budget alert',
        _ => 'Notification',
      };
}

class ApiKeyScope {
  final String scope, description;
  const ApiKeyScope(this.scope, this.description);
  factory ApiKeyScope.fromRow(Map<String, dynamic> r) =>
      ApiKeyScope((r['scope'] ?? '') as String, (r['description'] ?? '') as String);
}

class ApiKeyInfo {
  final int id;
  final String name, keyPrefix;
  final List<String> scopes;
  final DateTime? createdAt, lastUsedAt, expiresAt, revokedAt;
  // Only present on the response to creating a key: the plaintext key, shown once and never retrievable again.
  final String? secret;

  const ApiKeyInfo({
    required this.id,
    required this.name,
    required this.keyPrefix,
    this.scopes = const [],
    this.createdAt,
    this.lastUsedAt,
    this.expiresAt,
    this.revokedAt,
    this.secret,
  });

  factory ApiKeyInfo.fromRow(Map<String, dynamic> r) => ApiKeyInfo(
        id: parseIntOrNull(r['id']) ?? 0,
        name: (r['name'] ?? '') as String,
        keyPrefix: (r['key_prefix'] ?? '') as String,
        scopes: [for (final s in (r['scopes'] as List? ?? const [])) s.toString()],
        createdAt: _parseServerTime(r['created_at']),
        lastUsedAt: _parseServerTime(r['last_used_at']),
        expiresAt: _parseServerTime(r['expires_at']),
        revokedAt: _parseServerTime(r['revoked_at']),
        secret: r['key'] as String?,
      );

  bool get isRevoked => revokedAt != null;
  bool get isExpired => expiresAt != null && expiresAt!.isBefore(DateTime.now());
  bool get isActive => !isRevoked && !isExpired;
}

/// An organization an owner has deleted that can still be restored until [purgeAfter].
class DeletedOrganization {
  final int id;
  final String slug, name;
  final DateTime? purgeAfter;
  const DeletedOrganization({required this.id, required this.slug, required this.name, this.purgeAfter});

  factory DeletedOrganization.fromRow(Map<String, dynamic> r) => DeletedOrganization(
        id: parseIntOrNull(r['id']) ?? 0,
        slug: (r['slug'] ?? '') as String,
        name: (r['name'] ?? '') as String,
        purgeAfter: _parseServerTime(r['purge_after']),
      );
}
