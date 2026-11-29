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
  // Whether table headers are hidden in the rendered PDF. Defaults to false.
  bool hideHeaders;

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
    this.hideHeaders = false,
  });

  factory CustomTable.defaultTable({bool boxedTotal = true, bool centerMergedCells = true, bool hideHeaders = false}) => CustomTable(
        headers: ['#', 'Item description', 'Quantity', 'Rate', 'Amount'],
        rows: [['', '', '', '', '']],
        amountColumnIndex: 4,
        quantityColumnIndex: 2,
        rateColumnIndex: 3,
        boxedTotal: boxedTotal,
        centerMergedCells: centerMergedCells,
        hideHeaders: hideHeaders,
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

class CompensationComponent {
  int? id;
  int? compensationId;
  String componentType; // EARNING, DEDUCTION, REIMBURSEMENT, BENEFIT
  String name;
  int amountMinor;
  double percentage;
  String frequency; // RECURRING, ONE_TIME
  bool isTaxable;
  Map<String, dynamic> metaJson;

  CompensationComponent({
    this.id,
    this.compensationId,
    this.componentType = 'EARNING',
    this.name = '',
    this.amountMinor = 0,
    this.percentage = 0.0,
    this.frequency = 'RECURRING',
    this.isTaxable = true,
    this.metaJson = const {},
  });

  double get amount => amountMinor / 100.0;
  set amount(double val) => amountMinor = (val * 100).round();

  factory CompensationComponent.fromRow(Map<String, dynamic> r) => CompensationComponent(
        id: parseIntOrNull(r['id']),
        compensationId: parseIntOrNull(r['compensation_id']),
        componentType: (r['component_type'] ?? 'EARNING') as String,
        name: (r['name'] ?? '') as String,
        amountMinor: (r['amount_minor'] as num?)?.toInt() ?? 0,
        percentage: (r['percentage'] as num?)?.toDouble() ?? 0.0,
        frequency: (r['frequency'] ?? 'RECURRING') as String,
        isTaxable: r['is_taxable'] == 1 || r['is_taxable'] == true,
        metaJson: r['meta_json'] is String
            ? (jsonDecode(r['meta_json']) as Map<String, dynamic>? ?? const {})
            : (r['meta_json'] is Map
                ? Map<String, dynamic>.from(r['meta_json'] as Map)
                : const {}),
      );

  Map<String, dynamic> toJson() => {
        if (id != null) 'id': id,
        'component_type': componentType,
        'name': name,
        'amount_minor': amountMinor,
        'amount': amount,
        'percentage': percentage,
        'frequency': frequency,
        'is_taxable': isTaxable,
        'meta_json': metaJson,
      };
}

class Compensation {
  int? id;
  int? orgId;
  int? employeeId;
  String payType; // monthly_salary, monthly_with_lop, hourly, daily, shift
  int rateMinor;
  String currency;
  int overtimeRateMinor;
  double overtimeMultiplier;
  double standardHoursPerDay;
  double standardHoursPerWeek;
  int? payGroupId;
  String status; // ACTIVE, SUPERSEDED, TERMINATED
  DateTime effectiveFrom;
  DateTime? effectiveTo;
  String notes;
  List<CompensationComponent> components;
  Map<String, dynamic> metaJson;

  Compensation({
    this.id,
    this.orgId,
    this.employeeId,
    this.payType = 'monthly_salary',
    this.rateMinor = 0,
    this.currency = '₹',
    this.overtimeRateMinor = 0,
    this.overtimeMultiplier = 1.5,
    this.standardHoursPerDay = 8.0,
    this.standardHoursPerWeek = 40.0,
    this.payGroupId,
    this.status = 'ACTIVE',
    DateTime? effectiveFrom,
    this.effectiveTo,
    this.notes = '',
    this.components = const [],
    this.metaJson = const {},
  }) : effectiveFrom = effectiveFrom ?? DateTime.now();

  double get rate => rateMinor / 100.0;
  set rate(double val) => rateMinor = (val * 100).round();

  double get overtimeRate => overtimeRateMinor / 100.0;
  set overtimeRate(double val) => overtimeRateMinor = (val * 100).round();

  factory Compensation.fromRow(Map<String, dynamic> r) {
    final compsRaw = r['components'] as List? ?? [];
    return Compensation(
      id: parseIntOrNull(r['id']),
      orgId: parseIntOrNull(r['org_id']),
      employeeId: parseIntOrNull(r['employee_id']),
      payType: (r['pay_type'] ?? 'monthly_salary') as String,
      rateMinor: (r['rate_minor'] as num?)?.toInt() ?? 0,
      currency: (r['currency'] ?? '₹') as String,
      overtimeRateMinor: (r['overtime_rate_minor'] as num?)?.toInt() ?? 0,
      overtimeMultiplier: (r['overtime_multiplier'] as num?)?.toDouble() ?? 1.5,
      standardHoursPerDay: (r['standard_hours_per_day'] as num?)?.toDouble() ?? 8.0,
      standardHoursPerWeek: (r['standard_hours_per_week'] as num?)?.toDouble() ?? 40.0,
      payGroupId: parseIntOrNull(r['pay_group_id']),
      status: (r['status'] ?? 'ACTIVE') as String,
      effectiveFrom: DateTime.tryParse(r['effective_from']?.toString() ?? '') ?? DateTime.now(),
      effectiveTo: DateTime.tryParse(r['effective_to']?.toString() ?? ''),
      notes: (r['notes'] ?? '') as String,
      components: compsRaw
          .map((c) => CompensationComponent.fromRow(c as Map<String, dynamic>))
          .toList(),
      metaJson: r['meta_json'] is String
          ? (jsonDecode(r['meta_json']) as Map<String, dynamic>? ?? const {})
          : (r['meta_json'] is Map
              ? Map<String, dynamic>.from(r['meta_json'] as Map)
              : const {}),
    );
  }

  Map<String, dynamic> toJson() => {
        if (id != null) 'id': id,
        'pay_type': payType,
        'rate_minor': rateMinor,
        'rate': rate,
        'currency': currency,
        'overtime_rate_minor': overtimeRateMinor,
        'overtime_rate': overtimeRate,
        'overtime_multiplier': overtimeMultiplier,
        'standard_hours_per_day': standardHoursPerDay,
        'standard_hours_per_week': standardHoursPerWeek,
        if (payGroupId != null) 'pay_group_id': payGroupId,
        'status': status,
        'effective_from': effectiveFrom.toIso8601String().substring(0, 10),
        if (effectiveTo != null) 'effective_to': effectiveTo!.toIso8601String().substring(0, 10),
        'notes': notes,
        'components': components.map((c) => c.toJson()).toList(),
        'meta_json': metaJson,
      };

  bool get isHourly => payType.toLowerCase() == 'hourly';
  bool get isDaily => payType.toLowerCase() == 'daily';
  bool get isShift => payType.toLowerCase() == 'shift';
  bool get isAnnual => payType.toLowerCase() == 'annual_salary';
  bool get isMonthly => !isHourly && !isDaily && !isShift && !isAnnual;

  String get ratePeriodLabel {
    if (isHourly) return '/ hour';
    if (isDaily) return '/ day';
    if (isShift) return '/ shift';
    if (isAnnual) return '/ year';
    return '/ month';
  }

  String get ratePeriodShort {
    if (isHourly) return '/ hr';
    if (isDaily) return '/ day';
    if (isShift) return '/ shift';
    if (isAnnual) return '/ yr';
    return '/ mo';
  }

  String get payTypeLabel {
    if (isHourly) return 'Hourly Rate';
    if (isDaily) return 'Daily Rate';
    if (isShift) return 'Shift Rate';
    if (isAnnual) return 'Annual Salary';
    return 'Monthly Salary';
  }

  String get payCardHeader {
    if (isHourly) return 'HOURLY RATE';
    if (isDaily) return 'DAILY RATE';
    if (isShift) return 'SHIFT RATE';
    if (isAnnual) return 'ANNUAL BASE PAY';
    return 'MONTHLY BASE PAY';
  }
}

class PayGroup {
  final int? id;
  final int? orgId;
  final String name;
  final String frequency; // WEEKLY, BIWEEKLY, SEMI_MONTHLY, MONTHLY
  final double standardHoursPerDay;
  final double standardHoursPerWeek;
  final String description;
  final Map<String, dynamic> metaJson;

  const PayGroup({
    this.id,
    this.orgId,
    required this.name,
    this.frequency = 'MONTHLY',
    this.standardHoursPerDay = 8.0,
    this.standardHoursPerWeek = 40.0,
    this.description = '',
    this.metaJson = const {},
  });

  factory PayGroup.fromRow(Map<String, dynamic> r) => PayGroup(
    id: parseIntOrNull(r['id']),
    orgId: parseIntOrNull(r['org_id']),
    name: (r['name'] ?? '') as String,
    frequency: (r['frequency'] ?? 'MONTHLY') as String,
    standardHoursPerDay: (r['standard_hours_per_day'] as num?)?.toDouble() ?? 8.0,
    standardHoursPerWeek: (r['standard_hours_per_week'] as num?)?.toDouble() ?? 40.0,
    description: (r['description'] ?? '') as String,
    metaJson: r['meta_json'] is String
        ? (jsonDecode(r['meta_json']) as Map<String, dynamic>? ?? const {})
        : (r['meta_json'] is Map
            ? Map<String, dynamic>.from(r['meta_json'] as Map)
            : const {}),
  );

  Map<String, dynamic> toJson() => {
    if (id != null) 'id': id,
    'name': name,
    'frequency': frequency,
    'standard_hours_per_day': standardHoursPerDay,
    'standard_hours_per_week': standardHoursPerWeek,
    'description': description,
    'meta_json': metaJson,
  };
}

class PayRateRule {
  final int? id;
  final int? orgId;
  final String ruleType; // WORKER_PROJECT, WORKER_SITE, TRADE_ROLE, ORG_DEFAULT
  final int? employeeId;
  final int? projectId;
  final String location;
  final String role;
  final int rateMinor;
  final int overtimeRateMinor;
  final String currency;
  final String effectiveFrom;
  final String? effectiveTo;
  final String notes;
  final Map<String, dynamic> metaJson;

  const PayRateRule({
    this.id,
    this.orgId,
    this.ruleType = 'WORKER_PROJECT',
    this.employeeId,
    this.projectId,
    this.location = '',
    this.role = '',
    this.rateMinor = 0,
    this.overtimeRateMinor = 0,
    this.currency = '₹',
    required this.effectiveFrom,
    this.effectiveTo,
    this.notes = '',
    this.metaJson = const {},
  });

  double rate(String cur) => fromMinor(rateMinor, exponentForCurrency(cur));
  double overtimeRate(String cur) => fromMinor(overtimeRateMinor, exponentForCurrency(cur));

  factory PayRateRule.fromRow(Map<String, dynamic> r) => PayRateRule(
    id: parseIntOrNull(r['id']),
    orgId: parseIntOrNull(r['org_id']),
    ruleType: (r['rule_type'] ?? 'WORKER_PROJECT') as String,
    employeeId: parseIntOrNull(r['employee_id']),
    projectId: parseIntOrNull(r['project_id']),
    location: (r['location'] ?? '') as String,
    role: (r['role'] ?? '') as String,
    rateMinor: (r['rate_minor'] as num?)?.toInt() ?? 0,
    overtimeRateMinor: (r['overtime_rate_minor'] as num?)?.toInt() ?? 0,
    currency: (r['currency'] ?? '₹') as String,
    effectiveFrom: (r['effective_from'] ?? '') as String,
    effectiveTo: r['effective_to'] as String?,
    notes: (r['notes'] ?? '') as String,
    metaJson: r['meta_json'] is String
        ? (jsonDecode(r['meta_json']) as Map<String, dynamic>? ?? const {})
        : (r['meta_json'] is Map
            ? Map<String, dynamic>.from(r['meta_json'] as Map)
            : const {}),
  );

  Map<String, dynamic> toJson() => {
    if (id != null) 'id': id,
    'rule_type': ruleType,
    if (employeeId != null) 'employee_id': employeeId,
    if (projectId != null) 'project_id': projectId,
    'location': location,
    'role': role,
    'rate_minor': rateMinor,
    'rate': rateMinor / 100.0,
    'overtime_rate_minor': overtimeRateMinor,
    'overtime_rate': overtimeRateMinor / 100.0,
    'currency': currency,
    'effective_from': effectiveFrom,
    if (effectiveTo != null) 'effective_to': effectiveTo,
    'notes': notes,
    'meta_json': metaJson,
  };
}

class EmployeeLeave {
  final int? id;
  final int? orgId;
  final int employeeId;
  final String leaveType; // UNPAID, PAID, SICK, ANNUAL, CASUAL
  final String startDate;
  final String endDate;
  final double daysCount;
  final double hoursCount;
  final String status; // DRAFT, REQUESTED, APPROVED, REJECTED
  final String reason;
  final int? approvedByUserId;
  final String? approvedDate;
  final Map<String, dynamic> metaJson;

  const EmployeeLeave({
    this.id,
    this.orgId,
    required this.employeeId,
    this.leaveType = 'UNPAID',
    required this.startDate,
    required this.endDate,
    this.daysCount = 1.0,
    this.hoursCount = 8.0,
    this.status = 'APPROVED',
    this.reason = '',
    this.approvedByUserId,
    this.approvedDate,
    this.metaJson = const {},
  });

  factory EmployeeLeave.fromRow(Map<String, dynamic> r) => EmployeeLeave(
    id: parseIntOrNull(r['id']),
    orgId: parseIntOrNull(r['org_id']),
    employeeId: parseIntOrNull(r['employee_id']) ?? 0,
    leaveType: (r['leave_type'] ?? 'UNPAID') as String,
    startDate: (r['start_date'] ?? '') as String,
    endDate: (r['end_date'] ?? '') as String,
    daysCount: (r['days_count'] as num?)?.toDouble() ?? 1.0,
    hoursCount: (r['hours_count'] as num?)?.toDouble() ?? 8.0,
    status: (r['status'] ?? 'APPROVED') as String,
    reason: (r['reason'] ?? '') as String,
    approvedByUserId: parseIntOrNull(r['approved_by_user_id']),
    approvedDate: r['approved_date'] as String?,
    metaJson: r['meta_json'] is String
        ? (jsonDecode(r['meta_json']) as Map<String, dynamic>? ?? const {})
        : (r['meta_json'] is Map
            ? Map<String, dynamic>.from(r['meta_json'] as Map)
            : const {}),
  );

  Map<String, dynamic> toJson() => {
    if (id != null) 'id': id,
    'employee_id': employeeId,
    'leave_type': leaveType,
    'start_date': startDate,
    'end_date': endDate,
    'days_count': daysCount,
    'hours_count': hoursCount,
    'status': status,
    'reason': reason,
    'meta_json': metaJson,
  };
}

class Employee {
  int? id;
  String name;
  String firstName;
  String lastName;
  String middleName;
  String preferredName;
  String email;
  String personalEmail;
  String phone;
  String alternatePhone;
  String role;
  String department;
  String status;
  String nationality;
  String nationalId;
  String passportNumber;
  double salary;
  DateTime joiningDate;
  DateTime? probationEndDate;
  DateTime? noticeStartDate;
  DateTime? terminationDate;
  String terminationReason;
  DateTime? dateOfBirth;
  DateTime? passportExpiry;
  Map<String, dynamic> metaJson;

  // Workforce & Hierarchy fields
  String workerType; // employee, contractor
  String contractorType; // subcontractor, etc.
  String employeeCode;
  String employmentType; // FULL_TIME, PART_TIME, CONTRACT, TEMPORARY, HOURLY
  int? managerId;
  String managerName;
  String workLocation;
  String address;
  DateTime? leavingDate;
  Compensation? activeCompensation;

  // Aggregated metadata from backend
  int documentsCount;
  int expiringDocsCount;
  int directReportsCount;

  // Set by the server: the personal fields below are hidden from this caller (masked list responses)
  // or cannot be decrypted. A record in either state must never write those fields back.
  bool piiMasked;
  bool piiUnavailable;

  Employee({
    this.id,
    this.name = '',
    this.firstName = '',
    this.lastName = '',
    this.middleName = '',
    this.preferredName = '',
    this.email = '',
    this.personalEmail = '',
    this.phone = '',
    this.alternatePhone = '',
    this.role = '',
    this.department = '',
    this.salary = 0,
    DateTime? joiningDate,
    this.probationEndDate,
    this.noticeStartDate,
    this.terminationDate,
    this.terminationReason = '',
    this.status = 'Active',
    this.nationality = '',
    this.nationalId = '',
    this.passportNumber = '',
    this.dateOfBirth,
    this.passportExpiry,
    this.workerType = 'employee',
    this.contractorType = '',
    this.employeeCode = '',
    this.employmentType = 'FULL_TIME',
    this.managerId,
    this.managerName = '',
    this.workLocation = '',
    this.address = '',
    this.leavingDate,
    this.activeCompensation,
    this.documentsCount = 0,
    this.expiringDocsCount = 0,
    this.directReportsCount = 0,
    this.metaJson = const {},
    this.piiMasked = false,
    this.piiUnavailable = false,
  }) : joiningDate = joiningDate ?? DateTime.now();

  factory Employee.fromRow(Map<String, dynamic> r) {
    final rawFirst = (r['first_name'] ?? '') as String;
    final rawLast = (r['last_name'] ?? '') as String;
    final rawName = (r['name'] ?? '') as String;
    String firstName = rawFirst;
    String lastName = rawLast;
    if (firstName.isEmpty && rawName.isNotEmpty) {
      final parts = rawName.split(' ');
      firstName = parts.first;
      if (parts.length > 1) {
        lastName = parts.sublist(1).join(' ');
      }
    }

    return Employee(
      id: parseIntOrNull(r['id']),
      name: rawName,
      firstName: firstName,
      lastName: lastName,
      middleName: (r['middle_name'] ?? '') as String,
      preferredName: (r['preferred_name'] ?? '') as String,
      email: (r['email'] ?? '') as String,
      personalEmail: (r['personal_email'] ?? '') as String,
      phone: (r['phone'] ?? '') as String,
      alternatePhone: (r['alternate_phone'] ?? '') as String,
      role: (r['role'] ?? '') as String,
      department: (r['department'] ?? '') as String,
      salary: (r['salary'] as num?)?.toDouble() ?? 0,
      joiningDate: DateTime.tryParse(r['joining_date']?.toString() ?? '') ?? DateTime.now(),
      probationEndDate: DateTime.tryParse(r['probation_end_date']?.toString() ?? ''),
      noticeStartDate: DateTime.tryParse(r['notice_start_date']?.toString() ?? ''),
      terminationDate: DateTime.tryParse(r['termination_date']?.toString() ?? ''),
      terminationReason: (r['termination_reason'] ?? '') as String,
      status: (r['status'] ?? 'Active') as String,
      nationality: (r['nationality'] ?? '') as String,
      nationalId: (r['national_id'] ?? '') as String,
      passportNumber: (r['passport_number'] ?? '') as String,
      dateOfBirth: DateTime.tryParse(r['date_of_birth']?.toString() ?? ''),
      passportExpiry: DateTime.tryParse(r['passport_expiry']?.toString() ?? ''),
      workerType: (r['worker_type'] ?? 'employee') as String,
      contractorType: (r['contractor_type'] ?? '') as String,
      employeeCode: (r['employee_code'] ?? '') as String,
      employmentType: (r['employment_type'] ?? (r['meta_json'] is Map ? (r['meta_json']['employment_type'] ?? 'FULL_TIME') : 'FULL_TIME')) as String,
      managerId: parseIntOrNull(r['manager_id']),
      managerName: (r['manager_name'] ?? '') as String,
      workLocation: (r['work_location'] ?? (r['meta_json'] is Map ? (r['meta_json']['work_location'] ?? '') : '')) as String,
      address: (r['address'] ?? '') as String,
      leavingDate: DateTime.tryParse(r['leaving_date']?.toString() ?? ''),
      documentsCount: parseIntOrNull(r['documents_count']) ?? 0,
      expiringDocsCount: parseIntOrNull(r['expiring_docs_count']) ?? 0,
      directReportsCount: parseIntOrNull(r['direct_reports_count']) ?? 0,
      metaJson: r['meta_json'] is String
          ? (jsonDecode(r['meta_json']) as Map<String, dynamic>? ?? const {})
          : (r['meta_json'] is Map
              ? Map<String, dynamic>.from(r['meta_json'] as Map)
              : const {}),
      piiMasked: r['pii_masked'] == true,
      piiUnavailable: r['pii_unavailable'] == true,
    );
  }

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

  bool get isTerminated => status.toLowerCase() == 'terminated';
  bool get isArchived => status.toLowerCase() == 'archived';
  bool get isActive => status.toLowerCase() == 'active';
  bool get isNotice => noticeStartDate != null || status.toLowerCase().contains('notice');
  bool get isContractor => workerType.toLowerCase() == 'contractor' || workerType.toLowerCase() == 'subcontractor';

  String get displayName {
    if (preferredName.isNotEmpty) {
      if (firstName.isNotEmpty && lastName.isNotEmpty) {
        return '$firstName ($preferredName) $lastName';
      }
      return preferredName;
    }
    if (name.isNotEmpty) return name;
    final combined = '$firstName $lastName'.trim();
    return combined.isNotEmpty ? combined : 'Employee';
  }

  String get initials {
    if (firstName.isNotEmpty && lastName.isNotEmpty) {
      return '${firstName[0]}${lastName[0]}'.toUpperCase();
    }
    if (displayName.isNotEmpty) {
      final parts = displayName.trim().split(' ');
      if (parts.length >= 2 && parts[0].isNotEmpty && parts[1].isNotEmpty) {
        return '${parts[0][0]}${parts[1][0]}'.toUpperCase();
      }
      return displayName[0].toUpperCase();
    }
    return 'E';
  }

  String get emergencyContactName => (metaJson['emergency_contact_name'] ?? '') as String;
  String get emergencyContactPhone => (metaJson['emergency_contact_phone'] ?? '') as String;
  String get emergencyContactRelation => (metaJson['emergency_contact_relation'] ?? '') as String;
  String get bankName => (metaJson['bank_name'] ?? '') as String;
  String get accountNumber => (metaJson['account_number'] ?? '') as String;
  String get ifscCode => (metaJson['ifsc_code'] ?? '') as String;
  String get upiId => (metaJson['upi_id'] ?? '') as String;
  String get currency => activeCompensation?.currency ?? (metaJson['currency'] as String?) ?? '';

  bool get isHourly {
    final pt = activeCompensation?.payType.toLowerCase();
    if (pt == 'hourly') return true;
    final et = employmentType.toUpperCase().replaceAll('-', '_');
    if (et == 'HOURLY') return true;
    return false;
  }

  bool get isDaily => activeCompensation?.payType.toLowerCase() == 'daily';
  bool get isShift => activeCompensation?.payType.toLowerCase() == 'shift';
  bool get isAnnual => activeCompensation?.payType.toLowerCase() == 'annual_salary';
  bool get isMonthly => !isHourly && !isDaily && !isShift && !isAnnual;

  /// Full rate period label with leading slash, e.g. '/ hour', '/ day', '/ shift', '/ year', '/ month'
  String get ratePeriodLabel {
    if (isHourly) return '/ hour';
    if (isDaily) return '/ day';
    if (isShift) return '/ shift';
    if (isAnnual) return '/ year';
    return '/ month';
  }

  /// Compact rate period label with leading slash, e.g. '/ hr', '/ day', '/ shift', '/ yr', '/ mo'
  String get ratePeriodShort {
    if (isHourly) return '/ hr';
    if (isDaily) return '/ day';
    if (isShift) return '/ shift';
    if (isAnnual) return '/ yr';
    return '/ mo';
  }

  /// Human-readable pay unit label, e.g. 'Hourly Rate', 'Daily Rate', 'Shift Rate', 'Annual Salary', 'Monthly Salary'
  String get payTypeLabel {
    if (isHourly) return 'Hourly Rate';
    if (isDaily) return 'Daily Rate';
    if (isShift) return 'Shift Rate';
    if (isAnnual) return 'Annual Salary';
    return 'Monthly Salary';
  }

  /// Card/container header, e.g. 'HOURLY RATE', 'DAILY RATE', 'SHIFT RATE', 'ANNUAL BASE PAY', 'MONTHLY BASE PAY'
  String get payCardHeader {
    if (isHourly) return 'HOURLY RATE';
    if (isDaily) return 'DAILY RATE';
    if (isShift) return 'SHIFT RATE';
    if (isAnnual) return 'ANNUAL BASE PAY';
    return 'MONTHLY BASE PAY';
  }
}

class EmployeeDocument {
  int? id;
  int employeeId;
  String documentType;
  String title;
  String documentNumberMasked;
  DateTime? issueDate;
  DateTime? expiryDate;
  String status;
  String temporalStatus;
  bool isExpiringSoon;
  bool isExpired;
  int? daysRemaining;
  String fileUrl;
  int? attachmentId;
  String notes;
  Map<String, dynamic> metaJson;

  EmployeeDocument({
    this.id,
    required this.employeeId,
    required this.documentType,
    required this.title,
    this.documentNumberMasked = '',
    this.issueDate,
    this.expiryDate,
    this.status = 'VERIFIED',
    this.temporalStatus = 'VALID',
    this.isExpiringSoon = false,
    this.isExpired = false,
    this.daysRemaining,
    this.fileUrl = '',
    this.attachmentId,
    this.notes = '',
    this.metaJson = const {},
  });

  factory EmployeeDocument.fromJson(Map<String, dynamic> json) => EmployeeDocument(
        id: parseIntOrNull(json['id']),
        employeeId: parseIntOrNull(json['employee_id']) ?? 0,
        documentType: (json['document_type'] ?? '') as String,
        title: (json['title'] ?? '') as String,
        documentNumberMasked: (json['document_number_masked'] ?? '') as String,
        issueDate: DateTime.tryParse(json['issue_date']?.toString() ?? ''),
        expiryDate: DateTime.tryParse(json['expiry_date']?.toString() ?? ''),
        status: (json['status'] ?? 'VERIFIED') as String,
        temporalStatus: (json['temporal_status'] ?? 'VALID') as String,
        isExpiringSoon: json['is_expiring_soon'] == true,
        isExpired: json['is_expired'] == true,
        daysRemaining: parseIntOrNull(json['days_remaining']),
        fileUrl: (json['file_url'] ?? '') as String,
        attachmentId: parseIntOrNull(json['attachment_id']),
        notes: (json['notes'] ?? '') as String,
        metaJson: json['meta_json'] is Map
            ? Map<String, dynamic>.from(json['meta_json'] as Map)
            : const {},
      );

  Map<String, dynamic> toJson() => {
        'document_type': documentType,
        'title': title,
        'document_number': documentNumberMasked,
        if (issueDate != null) 'issue_date': issueDate!.toIso8601String().substring(0, 10),
        if (expiryDate != null) 'expiry_date': expiryDate!.toIso8601String().substring(0, 10),
        'status': status,
        'file_url': fileUrl,
        if (attachmentId != null) 'attachment_id': attachmentId,
        'notes': notes,
        'meta_json': metaJson,
      };
}

class EmployeeAssignment {
  int? id;
  int employeeId;
  String jobTitle;
  String department;
  int? managerId;
  String managerName;
  String location;
  String employmentType;
  DateTime? effectiveFrom;
  DateTime? effectiveTo;
  String notes;

  EmployeeAssignment({
    this.id,
    required this.employeeId,
    required this.jobTitle,
    this.department = '',
    this.managerId,
    this.managerName = '',
    this.location = '',
    this.employmentType = 'FULL_TIME',
    this.effectiveFrom,
    this.effectiveTo,
    this.notes = '',
  });

  factory EmployeeAssignment.fromJson(Map<String, dynamic> json) => EmployeeAssignment(
        id: parseIntOrNull(json['id']),
        employeeId: parseIntOrNull(json['employee_id']) ?? 0,
        jobTitle: (json['job_title'] ?? '') as String,
        department: (json['department'] ?? '') as String,
        managerId: parseIntOrNull(json['manager_id']),
        managerName: (json['manager_name'] ?? '') as String,
        location: (json['location'] ?? '') as String,
        employmentType: (json['employment_type'] ?? 'FULL_TIME') as String,
        effectiveFrom: DateTime.tryParse(json['effective_from']?.toString() ?? ''),
        effectiveTo: DateTime.tryParse(json['effective_to']?.toString() ?? ''),
        notes: (json['notes'] ?? '') as String,
      );
}

class Department {
  int? id;
  String name;
  String code;
  bool isActive;

  Department({
    this.id,
    required this.name,
    this.code = '',
    this.isActive = true,
  });

  factory Department.fromJson(Map<String, dynamic> json) => Department(
        id: parseIntOrNull(json['id']),
        name: (json['name'] ?? '') as String,
        code: (json['code'] ?? '') as String,
        isActive: json['is_active'] == 1 || json['is_active'] == true,
      );
}

class TimesheetEntry {
  int? id;
  int? orgId;
  int employeeId;
  int? projectId;
  int? contractId;
  int? invoiceId;
  DateTime? billedAt;
  String workDate; // YYYY-MM-DD
  String? startTime;
  String? endTime;
  int breakMinutes;
  double totalHours;
  double regularHours;
  double overtimeHours;
  bool isBillable;
  String billingCategory;

  int costRateMinor;
  double get costRate => fromMinor(costRateMinor, 2);
  String costPayType;
  int costOvertimeRateMinor;
  double get costOvertimeRate => fromMinor(costOvertimeRateMinor, 2);

  int billingRateMinor;
  double get billingRate => fromMinor(billingRateMinor, 2);
  int billingOvertimeRateMinor;
  double get billingOvertimeRate => fromMinor(billingOvertimeRateMinor, 2);

  int costAmountMinor;
  double get costAmount => fromMinor(costAmountMinor, 2);
  int billableAmountMinor;
  double get billableAmount => fromMinor(billableAmountMinor, 2);

  String notes;
  String location;
  String status; // DRAFT, SUBMITTED, APPROVED, REJECTED, LOCKED
  DateTime? submittedAt;
  int? submittedByUserId;
  DateTime? approvedAt;
  int? approvedByUserId;
  String rejectionReason;
  Map<String, dynamic> metaJson;

  String employeeName;
  String employeeCode;
  String workerType;
  String projectName;

  TimesheetEntry({
    this.id,
    this.orgId,
    required this.employeeId,
    this.projectId,
    this.contractId,
    this.invoiceId,
    this.billedAt,
    required this.workDate,
    this.startTime,
    this.endTime,
    this.breakMinutes = 0,
    required this.totalHours,
    this.regularHours = 0,
    this.overtimeHours = 0,
    this.isBillable = true,
    this.billingCategory = 'standard',
    this.costRateMinor = 0,
    this.costPayType = 'hourly',
    this.costOvertimeRateMinor = 0,
    this.billingRateMinor = 0,
    this.billingOvertimeRateMinor = 0,
    this.costAmountMinor = 0,
    this.billableAmountMinor = 0,
    this.notes = '',
    this.location = '',
    this.status = 'DRAFT',
    this.submittedAt,
    this.submittedByUserId,
    this.approvedAt,
    this.approvedByUserId,
    this.rejectionReason = '',
    this.metaJson = const {},
    this.employeeName = '',
    this.employeeCode = '',
    this.workerType = 'employee',
    this.projectName = '',
  });

  factory TimesheetEntry.fromRow(Map<String, dynamic> r) => TimesheetEntry(
        id: parseIntOrNull(r['id']),
        orgId: parseIntOrNull(r['org_id']),
        employeeId: parseIntOrNull(r['employee_id']) ?? 0,
        projectId: parseIntOrNull(r['project_id']),
        contractId: parseIntOrNull(r['contract_id']),
        invoiceId: parseIntOrNull(r['invoice_id']),
        billedAt: DateTime.tryParse(r['billed_at']?.toString() ?? ''),
        workDate: (r['work_date'] ?? '') as String,
        startTime: r['start_time'] as String?,
        endTime: r['end_time'] as String?,
        breakMinutes: (r['break_minutes'] as num?)?.toInt() ?? 0,
        totalHours: (r['total_hours'] as num?)?.toDouble() ?? 0,
        regularHours: (r['regular_hours'] as num?)?.toDouble() ?? 0,
        overtimeHours: (r['overtime_hours'] as num?)?.toDouble() ?? 0,
        isBillable: (r['is_billable'] == 1 || r['is_billable'] == true),
        billingCategory: (r['billing_category'] ?? 'standard') as String,
        costRateMinor: (r['cost_rate_minor'] as num?)?.toInt() ?? 0,
        costPayType: (r['cost_pay_type'] ?? 'hourly') as String,
        costOvertimeRateMinor: (r['cost_overtime_rate_minor'] as num?)?.toInt() ?? 0,
        billingRateMinor: (r['billing_rate_minor'] as num?)?.toInt() ?? 0,
        billingOvertimeRateMinor: (r['billing_overtime_rate_minor'] as num?)?.toInt() ?? 0,
        costAmountMinor: (r['cost_amount_minor'] as num?)?.toInt() ?? 0,
        billableAmountMinor: (r['billable_amount_minor'] as num?)?.toInt() ?? 0,
        notes: (r['notes'] ?? '') as String,
        location: (r['location'] ?? '') as String,
        status: (r['status'] ?? 'DRAFT') as String,
        submittedAt: DateTime.tryParse(r['submitted_at']?.toString() ?? ''),
        submittedByUserId: parseIntOrNull(r['submitted_by_user_id']),
        approvedAt: DateTime.tryParse(r['approved_at']?.toString() ?? ''),
        approvedByUserId: parseIntOrNull(r['approved_by_user_id']),
        rejectionReason: (r['rejection_reason'] ?? '') as String,
        metaJson: r['meta_json'] is String
            ? (jsonDecode(r['meta_json']) as Map<String, dynamic>? ?? const {})
            : (r['meta_json'] is Map ? Map<String, dynamic>.from(r['meta_json'] as Map) : const {}),
        employeeName: (r['employee_name'] ?? '') as String,
        employeeCode: (r['employee_code'] ?? '') as String,
        workerType: (r['worker_type'] ?? 'employee') as String,
        projectName: (r['project_name'] ?? '') as String,
      );

  Map<String, dynamic> toJson() => {
        if (id != null) 'id': id,
        'employee_id': employeeId,
        'project_id': projectId,
        if (contractId != null) 'contract_id': contractId,
        'work_date': workDate,
        'start_time': startTime,
        'end_time': endTime,
        'break_minutes': breakMinutes,
        'total_hours': totalHours,
        if (regularHours > 0) 'regular_hours': regularHours,
        if (overtimeHours > 0) 'overtime_hours': overtimeHours,
        'is_billable': isBillable,
        'billing_category': billingCategory,
        if (billingRateMinor > 0) 'billing_rate_minor': billingRateMinor,
        if (billingOvertimeRateMinor > 0) 'billing_overtime_rate_minor': billingOvertimeRateMinor,
        'notes': notes,
        'location': location,
        'meta_json': metaJson,
      };
}

class TimesheetSummary {
  final int entriesCount;
  final double totalHours;
  final double regularHours;
  final double overtimeHours;
  final double billableHours;
  final double nonBillableHours;
  final double billableAmount;
  final int billableAmountMinor;
  final double? costAmount;
  final int? costAmountMinor;
  final Map<String, int> statusBreakdown;

  const TimesheetSummary({
    this.entriesCount = 0,
    this.totalHours = 0,
    this.regularHours = 0,
    this.overtimeHours = 0,
    this.billableHours = 0,
    this.nonBillableHours = 0,
    this.billableAmount = 0,
    this.billableAmountMinor = 0,
    this.costAmount,
    this.costAmountMinor,
    this.statusBreakdown = const {},
  });

  factory TimesheetSummary.fromMap(Map<String, dynamic> m) => TimesheetSummary(
        entriesCount: (m['entries_count'] as num?)?.toInt() ?? 0,
        totalHours: (m['total_hours'] as num?)?.toDouble() ?? 0,
        regularHours: (m['regular_hours'] as num?)?.toDouble() ?? 0,
        overtimeHours: (m['overtime_hours'] as num?)?.toDouble() ?? 0,
        billableHours: (m['billable_hours'] as num?)?.toDouble() ?? 0,
        nonBillableHours: (m['non_billable_hours'] as num?)?.toDouble() ?? 0,
        billableAmount: (m['billable_amount'] as num?)?.toDouble() ?? 0,
        billableAmountMinor: (m['billable_amount_minor'] as num?)?.toInt() ?? 0,
        costAmount: (m['cost_amount'] as num?)?.toDouble(),
        costAmountMinor: (m['cost_amount_minor'] as num?)?.toInt(),
        statusBreakdown: (m['status_breakdown'] as Map?)?.map(
              (k, v) => MapEntry(k.toString(), (v as num).toInt()),
            ) ??
            const {},
      );
}

class Contract {
  int? id;
  int? orgId;
  int projectId;
  int? clientId;
  String contractNumber;
  String title;
  String contractType; // CLIENT, SUBCONTRACTOR
  String billingModel; // FIXED_PRICE, TIME_AND_MATERIALS, UNIT_PRICE, MILESTONE, PROGRESS_SOV, HYBRID
  int originalValueMinor;
  double get originalValue => fromMinor(originalValueMinor, exponentForCurrency(currency));
  int revisedValueMinor;
  double get revisedValue => fromMinor(revisedValueMinor, exponentForCurrency(currency));
  int approvedChangeOrdersMinor;
  double get approvedChangeOrders => fromMinor(approvedChangeOrdersMinor, exponentForCurrency(currency));
  String currency;
  double retentionPercent;
  String status; // DRAFT, ACTIVE, COMPLETED, TERMINATED, SUSPENDED
  String startDate; // YYYY-MM-DD
  String? endDate;
  String paymentTerms;
  String billingFrequency;
  String notes;
  Map<String, dynamic> metaJson;
  String projectName;
  String clientName;
  DateTime? createdAt;
  DateTime? updatedAt;

  Contract({
    this.id,
    this.orgId,
    required this.projectId,
    this.clientId,
    required this.contractNumber,
    required this.title,
    this.contractType = 'CLIENT',
    this.billingModel = 'FIXED_PRICE',
    this.originalValueMinor = 0,
    this.revisedValueMinor = 0,
    this.approvedChangeOrdersMinor = 0,
    this.currency = '₹',
    this.retentionPercent = 0.0,
    this.status = 'ACTIVE',
    required this.startDate,
    this.endDate,
    this.paymentTerms = '',
    this.billingFrequency = 'MONTHLY',
    this.notes = '',
    this.metaJson = const {},
    this.projectName = '',
    this.clientName = '',
    this.createdAt,
    this.updatedAt,
  });

  factory Contract.fromRow(Map<String, dynamic> r) => Contract(
    id: parseIntOrNull(r['id']),
    orgId: parseIntOrNull(r['org_id']),
    projectId: parseIntOrNull(r['project_id']) ?? 0,
    clientId: parseIntOrNull(r['client_id']),
    contractNumber: (r['contract_number'] ?? '') as String,
    title: (r['title'] ?? '') as String,
    contractType: (r['contract_type'] ?? 'CLIENT') as String,
    billingModel: (r['billing_model'] ?? 'FIXED_PRICE') as String,
    originalValueMinor: (r['original_value_minor'] as num?)?.toInt() ?? 0,
    revisedValueMinor: (r['revised_value_minor'] as num?)?.toInt() ?? (r['original_value_minor'] as num?)?.toInt() ?? 0,
    approvedChangeOrdersMinor: (r['approved_change_orders_minor'] as num?)?.toInt() ?? 0,
    currency: (r['currency'] ?? '₹') as String,
    retentionPercent: (r['retention_percent'] as num?)?.toDouble() ?? 0.0,
    status: (r['status'] ?? 'ACTIVE') as String,
    startDate: (r['start_date'] ?? '') as String,
    endDate: r['end_date'] as String?,
    paymentTerms: (r['payment_terms'] ?? '') as String,
    billingFrequency: (r['billing_frequency'] ?? 'MONTHLY') as String,
    notes: (r['notes'] ?? '') as String,
    metaJson: r['meta_json'] is String
        ? (jsonDecode(r['meta_json']) as Map<String, dynamic>? ?? const {})
        : (r['meta_json'] is Map ? Map<String, dynamic>.from(r['meta_json'] as Map) : const {}),
    projectName: (r['project_name'] ?? '') as String,
    clientName: (r['client_name'] ?? '') as String,
    createdAt: DateTime.tryParse(r['created_at']?.toString() ?? ''),
    updatedAt: DateTime.tryParse(r['updated_at']?.toString() ?? ''),
  );

  Map<String, dynamic> toPayload() => {
    'project_id': projectId,
    if (clientId != null) 'client_id': clientId,
    'contract_number': contractNumber,
    'title': title,
    'contract_type': contractType,
    'billing_model': billingModel,
    'original_value_minor': originalValueMinor,
    'currency': currency,
    'retention_percent': retentionPercent,
    'status': status,
    'start_date': startDate,
    if (endDate != null && endDate!.isNotEmpty) 'end_date': endDate,
    'payment_terms': paymentTerms,
    'billing_frequency': billingFrequency,
    'notes': notes,
    'meta_json': metaJson,
  };
}

class ContractItem {
  int? id;
  int? orgId;
  int? contractId;
  String itemNumber;
  String description;
  String itemType; // FIXED, TIME_MATERIAL, UNIT, MILESTONE, SOV
  String unitOfMeasure;
  double quantity;
  int unitRateMinor;
  double get unitRate => fromMinor(unitRateMinor, 2);
  int totalAmountMinor;
  double get totalAmount => fromMinor(totalAmountMinor, 2);
  double progressPercent;
  int billedAmountMinor;
  double get billedAmount => fromMinor(billedAmountMinor, 2);
  bool retentionApplicable;
  String status; // PENDING, IN_PROGRESS, COMPLETED, BILLED
  int sortOrder;
  DateTime? createdAt;

  ContractItem({
    this.id,
    this.orgId,
    this.contractId,
    this.itemNumber = '',
    required this.description,
    this.itemType = 'FIXED',
    this.unitOfMeasure = 'UNITS',
    this.quantity = 1.0,
    this.unitRateMinor = 0,
    this.totalAmountMinor = 0,
    this.progressPercent = 0.0,
    this.billedAmountMinor = 0,
    this.retentionApplicable = true,
    this.status = 'PENDING',
    this.sortOrder = 0,
    this.createdAt,
  });

  factory ContractItem.fromRow(Map<String, dynamic> r) => ContractItem(
    id: parseIntOrNull(r['id']),
    orgId: parseIntOrNull(r['org_id']),
    contractId: parseIntOrNull(r['contract_id']),
    itemNumber: (r['item_number'] ?? '') as String,
    description: (r['description'] ?? '') as String,
    itemType: (r['item_type'] ?? 'FIXED') as String,
    unitOfMeasure: (r['unit_of_measure'] ?? 'UNITS') as String,
    quantity: (r['quantity'] as num?)?.toDouble() ?? 1.0,
    unitRateMinor: (r['unit_rate_minor'] as num?)?.toInt() ?? 0,
    totalAmountMinor: (r['total_amount_minor'] as num?)?.toInt() ?? 0,
    progressPercent: (r['progress_percent'] as num?)?.toDouble() ?? 0.0,
    billedAmountMinor: (r['billed_amount_minor'] as num?)?.toInt() ?? 0,
    retentionApplicable: r['retention_applicable'] == 1 || r['retention_applicable'] == true,
    status: (r['status'] ?? 'PENDING') as String,
    sortOrder: (r['sort_order'] as num?)?.toInt() ?? 0,
    createdAt: DateTime.tryParse(r['created_at']?.toString() ?? ''),
  );

  Map<String, dynamic> toPayload() => {
    'item_number': itemNumber,
    'description': description,
    'item_type': itemType,
    'unit_of_measure': unitOfMeasure,
    'quantity': quantity,
    'unit_rate_minor': unitRateMinor,
    'total_amount_minor': totalAmountMinor,
    'progress_percent': progressPercent,
    'retention_applicable': retentionApplicable,
    'status': status,
    'sort_order': sortOrder,
  };
}

class ContractChangeOrder {
  int? id;
  int? orgId;
  int? contractId;
  String changeOrderNumber;
  String title;
  String description;
  int amountMinor;
  double get amount => fromMinor(amountMinor, 2);
  int timeExtensionDays;
  String status; // DRAFT, SUBMITTED, APPROVED, REJECTED, CANCELLED
  String? requestedDate;
  String? approvedDate;
  int? approvedByUserId;
  String? effectiveDate;
  Map<String, dynamic> metaJson;
  DateTime? createdAt;
  DateTime? updatedAt;

  ContractChangeOrder({
    this.id,
    this.orgId,
    this.contractId,
    required this.changeOrderNumber,
    required this.title,
    this.description = '',
    this.amountMinor = 0,
    this.timeExtensionDays = 0,
    this.status = 'DRAFT',
    this.requestedDate,
    this.approvedDate,
    this.approvedByUserId,
    this.effectiveDate,
    this.metaJson = const {},
    this.createdAt,
    this.updatedAt,
  });

  factory ContractChangeOrder.fromRow(Map<String, dynamic> r) => ContractChangeOrder(
    id: parseIntOrNull(r['id']),
    orgId: parseIntOrNull(r['org_id']),
    contractId: parseIntOrNull(r['contract_id']),
    changeOrderNumber: (r['change_order_number'] ?? '') as String,
    title: (r['title'] ?? '') as String,
    description: (r['description'] ?? '') as String,
    amountMinor: (r['amount_minor'] as num?)?.toInt() ?? 0,
    timeExtensionDays: (r['time_extension_days'] as num?)?.toInt() ?? 0,
    status: (r['status'] ?? 'DRAFT') as String,
    requestedDate: r['requested_date'] as String?,
    approvedDate: r['approved_date'] as String?,
    approvedByUserId: parseIntOrNull(r['approved_by_user_id']),
    effectiveDate: r['effective_date'] as String?,
    metaJson: r['meta_json'] is String
        ? (jsonDecode(r['meta_json']) as Map<String, dynamic>? ?? const {})
        : (r['meta_json'] is Map ? Map<String, dynamic>.from(r['meta_json'] as Map) : const {}),
    createdAt: DateTime.tryParse(r['created_at']?.toString() ?? ''),
    updatedAt: DateTime.tryParse(r['updated_at']?.toString() ?? ''),
  );

  Map<String, dynamic> toPayload() => {
    'change_order_number': changeOrderNumber,
    'title': title,
    'description': description,
    'amount_minor': amountMinor,
    'time_extension_days': timeExtensionDays,
    'status': status,
    if (requestedDate != null && requestedDate!.isNotEmpty) 'requested_date': requestedDate,
    if (effectiveDate != null && effectiveDate!.isNotEmpty) 'effective_date': effectiveDate,
    'meta_json': metaJson,
  };
}

class ContractUnbilledWork {
  final Contract contract;
  final List<TimesheetEntry> unbilledTimesheets;
  final List<ProjectMilestone> unbilledMilestones;
  final List<ContractItem> unbilledSovItems;

  ContractUnbilledWork({
    required this.contract,
    required this.unbilledTimesheets,
    required this.unbilledMilestones,
    required this.unbilledSovItems,
  });

  factory ContractUnbilledWork.fromJson(Map<String, dynamic> json) => ContractUnbilledWork(
    contract: Contract.fromRow(json['contract'] as Map<String, dynamic>? ?? {}),
    unbilledTimesheets: ((json['unbilled_timesheets'] as List?) ?? [])
        .map((e) => TimesheetEntry.fromRow(e as Map<String, dynamic>))
        .toList(),
    unbilledMilestones: ((json['unbilled_milestones'] as List?) ?? [])
        .map((e) => ProjectMilestone.fromRow(e as Map<String, dynamic>))
        .toList(),
    unbilledSovItems: ((json['unbilled_sov_items'] as List?) ?? [])
        .map((e) => ContractItem.fromRow(e as Map<String, dynamic>))
        .toList(),
  );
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
    this.businessType = 'custom',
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
        businessType: (r['business_type'] ?? 'custom') as String,
        metaJson: r['meta_json'] is String
            ? (jsonDecode(r['meta_json']) as Map<String, dynamic>? ?? const {})
            : (r['meta_json'] is Map
                ? Map<String, dynamic>.from(r['meta_json'] as Map)
                : const {}),
      );

  bool get isSetup => name.trim().isNotEmpty;

  double get standardHoursPerDay =>
      (metaJson['standard_hours_per_day'] as num?)?.toDouble() ?? 8.0;
  set standardHoursPerDay(double v) {
    metaJson['standard_hours_per_day'] = v;
  }

  double get standardHoursPerWeek =>
      (metaJson['standard_hours_per_week'] as num?)?.toDouble() ?? 40.0;
  set standardHoursPerWeek(double v) {
    metaJson['standard_hours_per_week'] = v;
  }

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
        'hideHeaders': t.hideHeaders,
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
        hideHeaders: (map['hideHeaders'] as bool?) ?? false,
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
  int? contractId;
  String title;
  double billingPercentage;
  double amount;
  String status; // 'Pending' | 'Approved' | 'Invoiced'
  int? invoiceId; // linked invoice document ID
  DateTime createdAt;

  ProjectMilestone({
    this.id,
    required this.projectId,
    this.contractId,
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
        contractId: parseIntOrNull(r['contract_id']),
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

class CostBreakdown {
  final int laborMinor;
  final double labor;
  final int timesheetLaborMinor;
  final double timesheetLabor;
  final int directLaborExpenseMinor;
  final double directLaborExpense;
  final int materialsMinor;
  final double materials;
  final int equipmentMinor;
  final double equipment;
  final int subcontractorMinor;
  final double subcontractor;
  final int reimbursementsMinor;
  final double reimbursements;
  final int travelMinor;
  final double travel;
  final int overheadMinor;
  final double overhead;
  final int otherMinor;
  final double other;
  final int totalMinor;
  final double total;

  const CostBreakdown({
    this.laborMinor = 0,
    this.labor = 0.0,
    this.timesheetLaborMinor = 0,
    this.timesheetLabor = 0.0,
    this.directLaborExpenseMinor = 0,
    this.directLaborExpense = 0.0,
    this.materialsMinor = 0,
    this.materials = 0.0,
    this.equipmentMinor = 0,
    this.equipment = 0.0,
    this.subcontractorMinor = 0,
    this.subcontractor = 0.0,
    this.reimbursementsMinor = 0,
    this.reimbursements = 0.0,
    this.travelMinor = 0,
    this.travel = 0.0,
    this.overheadMinor = 0,
    this.overhead = 0.0,
    this.otherMinor = 0,
    this.other = 0.0,
    this.totalMinor = 0,
    this.total = 0.0,
  });

  factory CostBreakdown.fromMap(Map<String, dynamic>? r) {
    if (r == null) return const CostBreakdown();
    return CostBreakdown(
      laborMinor: (r['labor_minor'] as num?)?.toInt() ?? 0,
      labor: (r['labor'] as num?)?.toDouble() ?? 0.0,
      timesheetLaborMinor: (r['timesheet_labor_minor'] as num?)?.toInt() ?? 0,
      timesheetLabor: (r['timesheet_labor'] as num?)?.toDouble() ?? 0.0,
      directLaborExpenseMinor: (r['direct_labor_expense_minor'] as num?)?.toInt() ?? 0,
      directLaborExpense: (r['direct_labor_expense'] as num?)?.toDouble() ?? 0.0,
      materialsMinor: (r['materials_minor'] as num?)?.toInt() ?? 0,
      materials: (r['materials'] as num?)?.toDouble() ?? 0.0,
      equipmentMinor: (r['equipment_minor'] as num?)?.toInt() ?? 0,
      equipment: (r['equipment'] as num?)?.toDouble() ?? 0.0,
      subcontractorMinor: (r['subcontractor_minor'] as num?)?.toInt() ?? 0,
      subcontractor: (r['subcontractor'] as num?)?.toDouble() ?? 0.0,
      reimbursementsMinor: (r['reimbursements_minor'] as num?)?.toInt() ?? 0,
      reimbursements: (r['reimbursements'] as num?)?.toDouble() ?? 0.0,
      travelMinor: (r['travel_minor'] as num?)?.toInt() ?? 0,
      travel: (r['travel'] as num?)?.toDouble() ?? 0.0,
      overheadMinor: (r['overhead_minor'] as num?)?.toInt() ?? 0,
      overhead: (r['overhead'] as num?)?.toDouble() ?? 0.0,
      otherMinor: (r['other_minor'] as num?)?.toInt() ?? 0,
      other: (r['other'] as num?)?.toDouble() ?? 0.0,
      totalMinor: (r['total_minor'] as num?)?.toInt() ?? 0,
      total: (r['total'] as num?)?.toDouble() ?? 0.0,
    );
  }
}

class LaborHoursSummary {
  final double regularHours;
  final double overtimeHours;
  final double totalHours;

  const LaborHoursSummary({
    this.regularHours = 0.0,
    this.overtimeHours = 0.0,
    this.totalHours = 0.0,
  });

  factory LaborHoursSummary.fromMap(Map<String, dynamic>? r) {
    if (r == null) return const LaborHoursSummary();
    return LaborHoursSummary(
      regularHours: (r['regular_hours'] as num?)?.toDouble() ?? 0.0,
      overtimeHours: (r['overtime_hours'] as num?)?.toDouble() ?? 0.0,
      totalHours: (r['total_hours'] as num?)?.toDouble() ?? 0.0,
    );
  }
}

class ProjectProfitability {
  final int projectId;
  final String projectName;
  final String currency;
  final double contractValue;
  final int contractValueMinor;
  final double revisedContractValue;
  final int revisedContractValueMinor;
  final double revenue;
  final int revenueMinor;
  final double cashCollected;
  final int cashCollectedMinor;
  final double outstandingReceivable;
  final int outstandingReceivableMinor;
  final double retentionHeld;
  final int retentionHeldMinor;
  final double unbilledWork;
  final int unbilledWorkMinor;
  final double cost;
  final int costMinor;
  final CostBreakdown costBreakdown;
  final LaborHoursSummary laborHours;
  final double subcontractorCommitments;
  final int subcontractorCommitmentsMinor;
  final double profit;
  final int profitMinor;
  final double grossMarginPercent;
  final double projectedProfit;
  final int projectedProfitMinor;
  final double projectedMarginPercent;
  final double costBurnRatePercent;
  final double invoicedProgressPercent;
  final double cashRealizationPercent;
  final bool isOverBudget;
  final bool isAtRisk;
  final int invoicesCount;
  final int expensesCount;
  final int timesheetsCount;
  final int reimbursementsCount;

  const ProjectProfitability({
    required this.projectId,
    this.projectName = '',
    this.currency = '₹',
    this.contractValue = 0.0,
    this.contractValueMinor = 0,
    this.revisedContractValue = 0.0,
    this.revisedContractValueMinor = 0,
    this.revenue = 0.0,
    this.revenueMinor = 0,
    this.cashCollected = 0.0,
    this.cashCollectedMinor = 0,
    this.outstandingReceivable = 0.0,
    this.outstandingReceivableMinor = 0,
    this.retentionHeld = 0.0,
    this.retentionHeldMinor = 0,
    this.unbilledWork = 0.0,
    this.unbilledWorkMinor = 0,
    this.cost = 0.0,
    this.costMinor = 0,
    this.costBreakdown = const CostBreakdown(),
    this.laborHours = const LaborHoursSummary(),
    this.subcontractorCommitments = 0.0,
    this.subcontractorCommitmentsMinor = 0,
    this.profit = 0.0,
    this.profitMinor = 0,
    this.grossMarginPercent = 0.0,
    this.projectedProfit = 0.0,
    this.projectedProfitMinor = 0,
    this.projectedMarginPercent = 0.0,
    this.costBurnRatePercent = 0.0,
    this.invoicedProgressPercent = 0.0,
    this.cashRealizationPercent = 0.0,
    this.isOverBudget = false,
    this.isAtRisk = false,
    this.invoicesCount = 0,
    this.expensesCount = 0,
    this.timesheetsCount = 0,
    this.reimbursementsCount = 0,
  });

  factory ProjectProfitability.fromMap(Map<String, dynamic> r) {
    return ProjectProfitability(
      projectId: parseIntOrNull(r['project_id']) ?? 0,
      projectName: (r['project_name'] ?? '') as String,
      currency: (r['currency'] ?? '₹') as String,
      contractValue: (r['contract_value'] as num?)?.toDouble() ?? 0.0,
      contractValueMinor: (r['contract_value_minor'] as num?)?.toInt() ?? 0,
      revisedContractValue: (r['revised_contract_value'] as num?)?.toDouble() ?? 0.0,
      revisedContractValueMinor: (r['revised_contract_value_minor'] as num?)?.toInt() ?? 0,
      revenue: (r['revenue'] as num?)?.toDouble() ?? 0.0,
      revenueMinor: (r['revenue_minor'] as num?)?.toInt() ?? 0,
      cashCollected: (r['cash_collected'] as num?)?.toDouble() ?? 0.0,
      cashCollectedMinor: (r['cash_collected_minor'] as num?)?.toInt() ?? 0,
      outstandingReceivable: (r['outstanding_receivable'] as num?)?.toDouble() ?? 0.0,
      outstandingReceivableMinor: (r['outstanding_receivable_minor'] as num?)?.toInt() ?? 0,
      retentionHeld: (r['retention_held'] as num?)?.toDouble() ?? 0.0,
      retentionHeldMinor: (r['retention_held_minor'] as num?)?.toInt() ?? 0,
      unbilledWork: (r['unbilled_work'] as num?)?.toDouble() ?? 0.0,
      unbilledWorkMinor: (r['unbilled_work_minor'] as num?)?.toInt() ?? 0,
      cost: (r['cost'] as num?)?.toDouble() ?? 0.0,
      costMinor: (r['cost_minor'] as num?)?.toInt() ?? 0,
      costBreakdown: CostBreakdown.fromMap(r['cost_breakdown'] as Map<String, dynamic>?),
      laborHours: LaborHoursSummary.fromMap(r['labor_hours'] as Map<String, dynamic>?),
      subcontractorCommitments: (r['subcontractor_commitments'] as num?)?.toDouble() ?? 0.0,
      subcontractorCommitmentsMinor: (r['subcontractor_commitments_minor'] as num?)?.toInt() ?? 0,
      profit: (r['profit'] as num?)?.toDouble() ?? 0.0,
      profitMinor: (r['profit_minor'] as num?)?.toInt() ?? 0,
      grossMarginPercent: (r['gross_margin_percent'] as num?)?.toDouble() ?? 0.0,
      projectedProfit: (r['projected_profit'] as num?)?.toDouble() ?? 0.0,
      projectedProfitMinor: (r['projected_profit_minor'] as num?)?.toInt() ?? 0,
      projectedMarginPercent: (r['projected_margin_percent'] as num?)?.toDouble() ?? 0.0,
      costBurnRatePercent: (r['cost_burn_rate_percent'] as num?)?.toDouble() ?? 0.0,
      invoicedProgressPercent: (r['invoiced_progress_percent'] as num?)?.toDouble() ?? 0.0,
      cashRealizationPercent: (r['cash_realization_percent'] as num?)?.toDouble() ?? 0.0,
      isOverBudget: r['is_over_budget'] == true,
      isAtRisk: r['is_at_risk'] == true,
      invoicesCount: (r['invoices_count'] as num?)?.toInt() ?? 0,
      expensesCount: (r['expenses_count'] as num?)?.toInt() ?? 0,
      timesheetsCount: (r['timesheets_count'] as num?)?.toInt() ?? 0,
      reimbursementsCount: (r['reimbursements_count'] as num?)?.toInt() ?? 0,
    );
  }
}

class PortfolioProjectProfitability {
  final int id;
  final String name;
  final String status;
  final String currency;
  final double contractValue;
  final int contractValueMinor;
  final double revisedContractValue;
  final int revisedContractValueMinor;
  final double revenue;
  final int revenueMinor;
  final double cost;
  final int costMinor;
  final double profit;
  final int profitMinor;
  final double grossMarginPercent;
  final double costBurnRatePercent;
  final double invoicedProgressPercent;
  final double cashCollected;
  final int cashCollectedMinor;
  final bool isOverBudget;
  final bool isAtRisk;

  const PortfolioProjectProfitability({
    required this.id,
    required this.name,
    this.status = 'Active',
    this.currency = '₹',
    this.contractValue = 0.0,
    this.contractValueMinor = 0,
    this.revisedContractValue = 0.0,
    this.revisedContractValueMinor = 0,
    this.revenue = 0.0,
    this.revenueMinor = 0,
    this.cost = 0.0,
    this.costMinor = 0,
    this.profit = 0.0,
    this.profitMinor = 0,
    this.grossMarginPercent = 0.0,
    this.costBurnRatePercent = 0.0,
    this.invoicedProgressPercent = 0.0,
    this.cashCollected = 0.0,
    this.cashCollectedMinor = 0,
    this.isOverBudget = false,
    this.isAtRisk = false,
  });

  factory PortfolioProjectProfitability.fromMap(Map<String, dynamic> r) {
    return PortfolioProjectProfitability(
      id: parseIntOrNull(r['id']) ?? 0,
      name: (r['name'] ?? '') as String,
      status: (r['status'] ?? 'Active') as String,
      currency: (r['currency'] ?? '₹') as String,
      contractValue: (r['contract_value'] as num?)?.toDouble() ?? 0.0,
      contractValueMinor: (r['contract_value_minor'] as num?)?.toInt() ?? 0,
      revisedContractValue: (r['revised_contract_value'] as num?)?.toDouble() ?? 0.0,
      revisedContractValueMinor: (r['revised_contract_value_minor'] as num?)?.toInt() ?? 0,
      revenue: (r['revenue'] as num?)?.toDouble() ?? 0.0,
      revenueMinor: (r['revenue_minor'] as num?)?.toInt() ?? 0,
      cost: (r['cost'] as num?)?.toDouble() ?? 0.0,
      costMinor: (r['cost_minor'] as num?)?.toInt() ?? 0,
      profit: (r['profit'] as num?)?.toDouble() ?? 0.0,
      profitMinor: (r['profit_minor'] as num?)?.toInt() ?? 0,
      grossMarginPercent: (r['gross_margin_percent'] as num?)?.toDouble() ?? 0.0,
      costBurnRatePercent: (r['cost_burn_rate_percent'] as num?)?.toDouble() ?? 0.0,
      invoicedProgressPercent: (r['invoiced_progress_percent'] as num?)?.toDouble() ?? 0.0,
      cashCollected: (r['cash_collected'] as num?)?.toDouble() ?? 0.0,
      cashCollectedMinor: (r['cash_collected_minor'] as num?)?.toInt() ?? 0,
      isOverBudget: r['is_over_budget'] == true,
      isAtRisk: r['is_at_risk'] == true,
    );
  }
}

class PortfolioProfitabilitySummary {
  final String currency;
  final int totalProjects;
  final int activeProjects;
  final int atRiskProjectsCount;
  final int overBudgetProjectsCount;
  final double portfolioContractValue;
  final int portfolioContractValueMinor;
  final double portfolioRevisedContractValue;
  final int portfolioRevisedContractValueMinor;
  final double portfolioRevenue;
  final int portfolioRevenueMinor;
  final double portfolioCost;
  final int portfolioCostMinor;
  final double portfolioProfit;
  final int portfolioProfitMinor;
  final double portfolioMarginPercent;
  final double portfolioCashCollected;
  final int portfolioCashCollectedMinor;
  final double portfolioBurnRatePercent;
  final List<PortfolioProjectProfitability> projects;

  const PortfolioProfitabilitySummary({
    this.currency = '₹',
    this.totalProjects = 0,
    this.activeProjects = 0,
    this.atRiskProjectsCount = 0,
    this.overBudgetProjectsCount = 0,
    this.portfolioContractValue = 0.0,
    this.portfolioContractValueMinor = 0,
    this.portfolioRevisedContractValue = 0.0,
    this.portfolioRevisedContractValueMinor = 0,
    this.portfolioRevenue = 0.0,
    this.portfolioRevenueMinor = 0,
    this.portfolioCost = 0.0,
    this.portfolioCostMinor = 0,
    this.portfolioProfit = 0.0,
    this.portfolioProfitMinor = 0,
    this.portfolioMarginPercent = 0.0,
    this.portfolioCashCollected = 0.0,
    this.portfolioCashCollectedMinor = 0,
    this.portfolioBurnRatePercent = 0.0,
    this.projects = const [],
  });

  factory PortfolioProfitabilitySummary.fromMap(Map<String, dynamic> r) {
    final rawProjects = r['projects'] as List<dynamic>? ?? [];
    return PortfolioProfitabilitySummary(
      currency: (r['currency'] ?? '₹') as String,
      totalProjects: (r['total_projects'] as num?)?.toInt() ?? 0,
      activeProjects: (r['active_projects'] as num?)?.toInt() ?? 0,
      atRiskProjectsCount: (r['at_risk_projects_count'] as num?)?.toInt() ?? 0,
      overBudgetProjectsCount: (r['over_budget_projects_count'] as num?)?.toInt() ?? 0,
      portfolioContractValue: (r['portfolio_contract_value'] as num?)?.toDouble() ?? 0.0,
      portfolioContractValueMinor: (r['portfolio_contract_value_minor'] as num?)?.toInt() ?? 0,
      portfolioRevisedContractValue: (r['portfolio_revised_contract_value'] as num?)?.toDouble() ?? 0.0,
      portfolioRevisedContractValueMinor: (r['portfolio_revised_contract_value_minor'] as num?)?.toInt() ?? 0,
      portfolioRevenue: (r['portfolio_revenue'] as num?)?.toDouble() ?? 0.0,
      portfolioRevenueMinor: (r['portfolio_revenue_minor'] as num?)?.toInt() ?? 0,
      portfolioCost: (r['portfolio_cost'] as num?)?.toDouble() ?? 0.0,
      portfolioCostMinor: (r['portfolio_cost_minor'] as num?)?.toInt() ?? 0,
      portfolioProfit: (r['portfolio_profit'] as num?)?.toDouble() ?? 0.0,
      portfolioProfitMinor: (r['portfolio_profit_minor'] as num?)?.toInt() ?? 0,
      portfolioMarginPercent: (r['portfolio_margin_percent'] as num?)?.toDouble() ?? 0.0,
      portfolioCashCollected: (r['portfolio_cash_collected'] as num?)?.toDouble() ?? 0.0,
      portfolioCashCollectedMinor: (r['portfolio_cash_collected_minor'] as num?)?.toInt() ?? 0,
      portfolioBurnRatePercent: (r['portfolio_burn_rate_percent'] as num?)?.toDouble() ?? 0.0,
      projects: rawProjects
          .whereType<Map<String, dynamic>>()
          .map(PortfolioProjectProfitability.fromMap)
          .toList(),
    );
  }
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

// ─────────────────────────────────────────────
//  Phase 4: Employee Financial Management
// ─────────────────────────────────────────────

class EmployeeAdvance {
  int? id;
  int? orgId;
  int employeeId;
  String advanceNumber;
  String advanceType; // SALARY, TRAVEL, EMERGENCY, SITE_DISBURSEMENT, OTHER
  int amountMinor;
  double get amount => fromMinor(amountMinor, exponentForCurrency(currency));
  int disbursedAmountMinor;
  double get disbursedAmount => fromMinor(disbursedAmountMinor, exponentForCurrency(currency));
  int repaidAmountMinor;
  double get repaidAmount => fromMinor(repaidAmountMinor, exponentForCurrency(currency));
  int get remainingAmountMinor => amountMinor - repaidAmountMinor;
  double get remainingAmount => fromMinor(remainingAmountMinor, exponentForCurrency(currency));
  String currency;
  String requestDate;
  String? neededByDate;
  String? disbursedDate;
  String status; // REQUESTED, APPROVED, DISBURSED, PARTIALLY_REPAID, REPAID, CANCELLED
  String recoveryMethod; // NEXT_PAYROLL, INSTALLMENTS, DIRECT
  int installmentsCount;
  String purpose;
  int? disbursedByUserId;
  String paymentReference;
  String notes;
  Map<String, dynamic> metaJson;
  String employeeName;
  String employeeCode;
  DateTime? createdAt;
  DateTime? updatedAt;

  EmployeeAdvance({
    this.id,
    this.orgId,
    required this.employeeId,
    this.advanceNumber = '',
    this.advanceType = 'SALARY',
    this.amountMinor = 0,
    this.disbursedAmountMinor = 0,
    this.repaidAmountMinor = 0,
    this.currency = '₹',
    required this.requestDate,
    this.neededByDate,
    this.disbursedDate,
    this.status = 'REQUESTED',
    this.recoveryMethod = 'NEXT_PAYROLL',
    this.installmentsCount = 1,
    this.purpose = '',
    this.disbursedByUserId,
    this.paymentReference = '',
    this.notes = '',
    this.metaJson = const {},
    this.employeeName = '',
    this.employeeCode = '',
    this.createdAt,
    this.updatedAt,
  });

  factory EmployeeAdvance.fromRow(Map<String, dynamic> r) {
    final Map<String, dynamic> meta = r['meta_json'] is String
        ? (jsonDecode(r['meta_json']) as Map<String, dynamic>? ?? const <String, dynamic>{})
        : (r['meta_json'] is Map ? Map<String, dynamic>.from(r['meta_json'] as Map) : const <String, dynamic>{});
    return EmployeeAdvance(
      id: parseIntOrNull(r['id']),
      orgId: parseIntOrNull(r['org_id']),
      employeeId: parseIntOrNull(r['employee_id']) ?? 0,
      advanceNumber: (r['advance_number'] ?? '') as String,
      advanceType: (r['advance_type'] ?? 'SALARY') as String,
      amountMinor: (r['amount_minor'] as num?)?.toInt() ?? 0,
      disbursedAmountMinor: (r['disbursed_amount_minor'] as num?)?.toInt() ?? 0,
      repaidAmountMinor: (r['repaid_amount_minor'] as num?)?.toInt() ?? 0,
      currency: ((r['currency'] ?? meta['currency']) as String?)?.trim() ?? '',
      requestDate: (r['request_date'] ?? meta['request_date'] ?? '') as String,
      neededByDate: (r['needed_by_date'] ?? meta['needed_by_date']) as String?,
      disbursedDate: r['disbursed_date'] as String?,
      status: (r['status'] ?? 'REQUESTED') as String,
      recoveryMethod: (r['recovery_method'] ?? 'NEXT_PAYROLL') as String,
      installmentsCount: (r['installments_count'] as num?)?.toInt() ?? (meta['installments_count'] as num?)?.toInt() ?? 1,
      purpose: (r['purpose'] ?? meta['purpose'] ?? '') as String,
      disbursedByUserId: parseIntOrNull(r['disbursed_by_user_id']),
      paymentReference: (r['payment_reference'] ?? meta['payment_reference'] ?? '') as String,
      notes: (r['notes'] ?? '') as String,
      metaJson: meta,
      employeeName: (r['employee_name'] ?? '') as String,
      employeeCode: (r['employee_code'] ?? '') as String,
      createdAt: DateTime.tryParse(r['created_at']?.toString() ?? ''),
      updatedAt: DateTime.tryParse(r['updated_at']?.toString() ?? ''),
    );
  }

  Map<String, dynamic> toPayload() => {
    'employee_id': employeeId,
    'advance_type': advanceType,
    'amount_minor': amountMinor,
    'currency': currency,
    'request_date': requestDate,
    if (neededByDate != null && neededByDate!.isNotEmpty) 'needed_by_date': neededByDate,
    'recovery_method': recoveryMethod,
    'installments_count': installmentsCount,
    'purpose': purpose,
    'notes': notes,
    'meta_json': metaJson,
  };
}

class EmployeeLoan {
  int? id;
  int? orgId;
  int employeeId;
  String loanNumber;
  String loanType; // PERSONAL, HOUSING, VEHICLE, EDUCATION, EMERGENCY, OTHER
  int principalAmountMinor;
  double get principalAmount => fromMinor(principalAmountMinor, exponentForCurrency(currency));
  double interestRatePercent;
  int termMonths;
  int monthlyInstallmentMinor;
  double get monthlyInstallment => fromMinor(monthlyInstallmentMinor, exponentForCurrency(currency));
  int totalRepayableMinor;
  double get totalRepayable => fromMinor(totalRepayableMinor, exponentForCurrency(currency));
  int totalRepaidMinor;
  double get totalRepaid => fromMinor(totalRepaidMinor, exponentForCurrency(currency));
  int balanceMinor;
  double get balance => fromMinor(balanceMinor, exponentForCurrency(currency));
  String currency;
  String requestDate;
  String? disbursedDate;
  String? startDeductionDate;
  String status; // REQUESTED, APPROVED, ACTIVE, PAID_OFF, DEFAULTED, CANCELLED
  String purpose;
  int? disbursedByUserId;
  String paymentReference;
  String notes;
  Map<String, dynamic> metaJson;
  String employeeName;
  String employeeCode;
  DateTime? createdAt;
  DateTime? updatedAt;

  EmployeeLoan({
    this.id,
    this.orgId,
    required this.employeeId,
    this.loanNumber = '',
    this.loanType = 'PERSONAL',
    this.principalAmountMinor = 0,
    this.interestRatePercent = 0.0,
    this.termMonths = 12,
    this.monthlyInstallmentMinor = 0,
    this.totalRepayableMinor = 0,
    this.totalRepaidMinor = 0,
    this.balanceMinor = 0,
    this.currency = '₹',
    required this.requestDate,
    this.disbursedDate,
    this.startDeductionDate,
    this.status = 'REQUESTED',
    this.purpose = '',
    this.disbursedByUserId,
    this.paymentReference = '',
    this.notes = '',
    this.metaJson = const {},
    this.employeeName = '',
    this.employeeCode = '',
    this.createdAt,
    this.updatedAt,
  });

  factory EmployeeLoan.fromRow(Map<String, dynamic> r) {
    final Map<String, dynamic> meta = r['meta_json'] is String
        ? (jsonDecode(r['meta_json']) as Map<String, dynamic>? ?? const <String, dynamic>{})
        : (r['meta_json'] is Map ? Map<String, dynamic>.from(r['meta_json'] as Map) : const <String, dynamic>{});
    return EmployeeLoan(
      id: parseIntOrNull(r['id']),
      orgId: parseIntOrNull(r['org_id']),
      employeeId: parseIntOrNull(r['employee_id']) ?? 0,
      loanNumber: (r['loan_number'] ?? '') as String,
      loanType: (r['loan_type'] ?? meta['loan_type'] ?? 'PERSONAL') as String,
      principalAmountMinor: (r['principal_minor'] as num?)?.toInt() ?? (r['principal_amount_minor'] as num?)?.toInt() ?? 0,
      interestRatePercent: (r['interest_rate'] as num?)?.toDouble() ?? (r['interest_rate_percent'] as num?)?.toDouble() ?? 0.0,
      termMonths: (r['term_months'] as num?)?.toInt() ?? 12,
      monthlyInstallmentMinor: (r['monthly_installment_minor'] as num?)?.toInt() ?? 0,
      totalRepayableMinor: (r['total_repayable_minor'] as num?)?.toInt() ?? 0,
      totalRepaidMinor: (r['total_repaid_minor'] as num?)?.toInt() ?? 0,
      balanceMinor: (r['balance_minor'] as num?)?.toInt() ?? 0,
      currency: ((r['currency'] ?? meta['currency']) as String?)?.trim() ?? '',
      requestDate: (r['request_date'] ?? meta['request_date'] ?? '') as String,
      disbursedDate: r['disbursed_date'] as String?,
      startDeductionDate: (r['start_deduction_date'] ?? meta['start_deduction_date']) as String?,
      status: (r['status'] ?? 'REQUESTED') as String,
      purpose: (r['purpose'] ?? meta['purpose'] ?? '') as String,
      disbursedByUserId: parseIntOrNull(r['disbursed_by_user_id']),
      paymentReference: (r['payment_reference'] ?? meta['payment_reference'] ?? '') as String,
      notes: (r['notes'] ?? '') as String,
      metaJson: meta,
      employeeName: (r['employee_name'] ?? '') as String,
      employeeCode: (r['employee_code'] ?? '') as String,
      createdAt: DateTime.tryParse(r['created_at']?.toString() ?? ''),
      updatedAt: DateTime.tryParse(r['updated_at']?.toString() ?? ''),
    );
  }

  Map<String, dynamic> toPayload() => {
    'employee_id': employeeId,
    'loan_type': loanType,
    'principal_minor': principalAmountMinor,
    'principal_amount_minor': principalAmountMinor,
    'interest_rate': interestRatePercent,
    'interest_rate_percent': interestRatePercent,
    'term_months': termMonths,
    'currency': currency,
    'request_date': requestDate,
    if (startDeductionDate != null && startDeductionDate!.isNotEmpty) 'start_deduction_date': startDeductionDate,
    'purpose': purpose,
    'notes': notes,
    'meta_json': metaJson,
  };
}

class EmployeeReimbursement {
  int? id;
  int? orgId;
  int employeeId;
  String claimNumber;
  String category; // TRAVEL, FUEL, MEALS, LODGING, TOOLS_MATERIALS, CLIENT_ENTERTAINMENT, MEDICAL, OTHER
  String title;
  String description;
  int amountMinor;
  double get amount => fromMinor(amountMinor, exponentForCurrency(currency));
  String currency;
  String expenseDate;
  String receiptUrl;
  int? projectId;
  int? contractId;
  bool isBillable;
  String status; // DRAFT, SUBMITTED, APPROVED, REJECTED, PAID
  DateTime? submittedAt;
  DateTime? approvedAt;
  int? approvedByUserId;
  String rejectionReason;
  String? paymentMethod; // PAYROLL, DIRECT
  DateTime? paidAt;
  String paymentReference;
  String notes;
  Map<String, dynamic> metaJson;
  String employeeName;
  String employeeCode;
  String projectName;
  DateTime? createdAt;
  DateTime? updatedAt;

  EmployeeReimbursement({
    this.id,
    this.orgId,
    required this.employeeId,
    this.claimNumber = '',
    this.category = 'TRAVEL',
    required this.title,
    this.description = '',
    this.amountMinor = 0,
    this.currency = '₹',
    required this.expenseDate,
    this.receiptUrl = '',
    this.projectId,
    this.contractId,
    this.isBillable = false,
    this.status = 'DRAFT',
    this.submittedAt,
    this.approvedAt,
    this.approvedByUserId,
    this.rejectionReason = '',
    this.paymentMethod,
    this.paidAt,
    this.paymentReference = '',
    this.notes = '',
    this.metaJson = const {},
    this.employeeName = '',
    this.employeeCode = '',
    this.projectName = '',
    this.createdAt,
    this.updatedAt,
  });

  factory EmployeeReimbursement.fromRow(Map<String, dynamic> r) {
    final Map<String, dynamic> meta = r['meta_json'] is String
        ? (jsonDecode(r['meta_json']) as Map<String, dynamic>? ?? const <String, dynamic>{})
        : (r['meta_json'] is Map ? Map<String, dynamic>.from(r['meta_json'] as Map) : const <String, dynamic>{});
    return EmployeeReimbursement(
      id: parseIntOrNull(r['id']),
      orgId: parseIntOrNull(r['org_id']),
      employeeId: parseIntOrNull(r['employee_id']) ?? 0,
      claimNumber: (r['claim_number'] ?? '') as String,
      category: (r['category'] ?? 'TRAVEL') as String,
      title: (r['title'] ?? meta['title'] ?? r['description'] ?? '') as String,
      description: (r['description'] ?? meta['description'] ?? '') as String,
      amountMinor: (r['amount_minor'] as num?)?.toInt() ?? 0,
      currency: ((r['currency'] ?? meta['currency']) as String?)?.trim() ?? '',
      expenseDate: (r['expense_date'] ?? '') as String,
      receiptUrl: (r['receipt_url'] ?? '') as String,
      projectId: parseIntOrNull(r['project_id']),
      contractId: parseIntOrNull(r['contract_id']),
      isBillable: r['is_billable'] == 1 || r['is_billable'] == true,
      status: (r['status'] ?? 'DRAFT') as String,
      submittedAt: DateTime.tryParse(r['submitted_at']?.toString() ?? ''),
      approvedAt: DateTime.tryParse(r['approved_at']?.toString() ?? ''),
      approvedByUserId: parseIntOrNull(r['approved_by_user_id']),
      rejectionReason: (r['rejection_reason'] ?? '') as String,
      paymentMethod: r['payment_method'] as String?,
      paidAt: DateTime.tryParse(r['paid_at']?.toString() ?? ''),
      paymentReference: (r['payment_reference'] ?? meta['payment_reference'] ?? '') as String,
      notes: (r['notes'] ?? '') as String,
      metaJson: meta,
      employeeName: (r['employee_name'] ?? '') as String,
      employeeCode: (r['employee_code'] ?? '') as String,
      projectName: (r['project_name'] ?? '') as String,
      createdAt: DateTime.tryParse(r['created_at']?.toString() ?? ''),
      updatedAt: DateTime.tryParse(r['updated_at']?.toString() ?? ''),
    );
  }

  Map<String, dynamic> toPayload() => {
    'employee_id': employeeId,
    'category': category,
    'title': title,
    'description': description.trim().isNotEmpty ? description.trim() : (title.trim().isNotEmpty ? title.trim() : category),
    'amount_minor': amountMinor,
    'currency': currency,
    'expense_date': expenseDate,
    'receipt_url': receiptUrl,
    if (projectId != null) 'project_id': projectId,
    if (contractId != null) 'contract_id': contractId,
    'is_billable': isBillable,
    'notes': notes,
    'meta_json': metaJson,
  };
}

class EmployeeLedgerEntry {
  final int? id;
  final int? orgId;
  final int employeeId;
  final String entryType; // ADVANCE_DISBURSEMENT, ADVANCE_REPAYMENT, LOAN_DISBURSEMENT, LOAN_REPAYMENT, REIMBURSEMENT_APPROVED, REIMBURSEMENT_PAID, PAYROLL_DEDUCTION, OTHER
  final String? referenceType;
  final int? referenceId;
  final String direction; // DEBIT, CREDIT
  final int amountMinor;
  double get amount => fromMinor(amountMinor, exponentForCurrency(currency));
  final int balanceAfterMinor;
  double get balanceAfter => fromMinor(balanceAfterMinor, exponentForCurrency(currency));
  final String currency;
  final String entryDate;
  final String description;
  final int? createdById;
  final DateTime? createdAt;
  final String employeeName;
  final String employeeCode;

  const EmployeeLedgerEntry({
    this.id,
    this.orgId,
    required this.employeeId,
    required this.entryType,
    this.referenceType,
    this.referenceId,
    required this.direction,
    required this.amountMinor,
    this.balanceAfterMinor = 0,
    this.currency = '₹',
    required this.entryDate,
    this.description = '',
    this.createdById,
    this.createdAt,
    this.employeeName = '',
    this.employeeCode = '',
  });

  factory EmployeeLedgerEntry.fromRow(Map<String, dynamic> r) => EmployeeLedgerEntry(
    id: parseIntOrNull(r['id']),
    orgId: parseIntOrNull(r['org_id']),
    employeeId: parseIntOrNull(r['employee_id']) ?? 0,
    entryType: (r['entry_type'] ?? '') as String,
    referenceType: r['reference_type'] as String?,
    referenceId: parseIntOrNull(r['reference_id']),
    direction: (r['direction'] ?? 'DEBIT') as String,
    amountMinor: (r['amount_minor'] as num?)?.toInt() ?? 0,
    balanceAfterMinor: (r['balance_after_minor'] as num?)?.toInt() ?? 0,
    currency: (r['currency'] as String?)?.trim() ?? '',
    entryDate: (r['entry_date'] ?? '') as String,
    description: (r['description'] ?? '') as String,
    createdById: parseIntOrNull(r['created_by_id']),
    createdAt: DateTime.tryParse(r['created_at']?.toString() ?? ''),
    employeeName: (r['employee_name'] ?? '') as String,
    employeeCode: (r['employee_code'] ?? '') as String,
  );
}

class EmployeeFinancialSummary {
  final int employeeId;
  final int totalAdvanceBalanceMinor;
  double totalAdvanceBalance(String currency) => fromMinor(totalAdvanceBalanceMinor, exponentForCurrency(currency));
  final int activeAdvancesCount;
  final int totalLoanBalanceMinor;
  double totalLoanBalance(String currency) => fromMinor(totalLoanBalanceMinor, exponentForCurrency(currency));
  final int activeLoansCount;
  final int totalPendingReimbursementMinor;
  double totalPendingReimbursement(String currency) => fromMinor(totalPendingReimbursementMinor, exponentForCurrency(currency));
  final int pendingReimbursementsCount;
  final int netReceivableMinor;
  double netReceivable(String currency) => fromMinor(netReceivableMinor, exponentForCurrency(currency));
  final int pendingRequestsCount;

  const EmployeeFinancialSummary({
    required this.employeeId,
    this.totalAdvanceBalanceMinor = 0,
    this.activeAdvancesCount = 0,
    this.totalLoanBalanceMinor = 0,
    this.activeLoansCount = 0,
    this.totalPendingReimbursementMinor = 0,
    this.pendingReimbursementsCount = 0,
    this.netReceivableMinor = 0,
    this.pendingRequestsCount = 0,
  });

  factory EmployeeFinancialSummary.fromRow(Map<String, dynamic> r) => EmployeeFinancialSummary(
    employeeId: parseIntOrNull(r['employee_id']) ?? 0,
    totalAdvanceBalanceMinor: (r['total_advance_balance_minor'] as num?)?.toInt() ?? 0,
    activeAdvancesCount: (r['active_advances_count'] as num?)?.toInt() ?? 0,
    totalLoanBalanceMinor: (r['total_loan_balance_minor'] as num?)?.toInt() ?? 0,
    activeLoansCount: (r['active_loans_count'] as num?)?.toInt() ?? 0,
    totalPendingReimbursementMinor: (r['total_pending_reimbursement_minor'] as num?)?.toInt() ?? 0,
    pendingReimbursementsCount: (r['pending_reimbursements_count'] as num?)?.toInt() ?? 0,
    netReceivableMinor: (r['net_receivable_minor'] as num?)?.toInt() ?? 0,
    pendingRequestsCount: (r['pending_requests_count'] as num?)?.toInt() ?? 0,
  );
}

class PayslipLineItem {
  final String category; // EARNING, DEDUCTION, REIMBURSEMENT
  final String name;
  final int amountMinor;
  final String? referenceType;
  final int? referenceId;
  final String unit; // HOURS, DAYS, SHIFTS, FIXED
  final double quantity;
  final int baseRateMinor;
  final double multiplier;
  final int effectiveRateMinor;
  final String rateSource;
  final String ruleUsed;
  final String sourceType;
  final List<int> sourceIds;
  final List<String> workDates;

  const PayslipLineItem({
    required this.category,
    required this.name,
    required this.amountMinor,
    this.referenceType,
    this.referenceId,
    this.unit = 'FIXED',
    this.quantity = 1.0,
    this.baseRateMinor = 0,
    this.multiplier = 1.0,
    this.effectiveRateMinor = 0,
    this.rateSource = '',
    this.ruleUsed = '',
    this.sourceType = '',
    this.sourceIds = const [],
    this.workDates = const [],
  });

  double amount(String currency) => fromMinor(amountMinor, exponentForCurrency(currency));
  double baseRate(String currency) => fromMinor(baseRateMinor, exponentForCurrency(currency));
  double effectiveRate(String currency) => fromMinor(effectiveRateMinor, exponentForCurrency(currency));

  factory PayslipLineItem.fromMap(Map<String, dynamic> m) => PayslipLineItem(
    category: (m['category'] ?? 'EARNING') as String,
    name: (m['name'] ?? '') as String,
    amountMinor: (m['amount_minor'] as num?)?.toInt() ?? 0,
    referenceType: m['reference_type'] as String?,
    referenceId: parseIntOrNull(m['reference_id']),
    unit: (m['unit'] ?? 'FIXED') as String,
    quantity: (m['quantity'] as num?)?.toDouble() ?? 1.0,
    baseRateMinor: (m['base_rate_minor'] as num?)?.toInt() ?? 0,
    multiplier: (m['multiplier'] as num?)?.toDouble() ?? 1.0,
    effectiveRateMinor: (m['effective_rate_minor'] as num?)?.toInt() ?? 0,
    rateSource: (m['rate_source'] ?? '') as String,
    ruleUsed: (m['rule_used'] ?? '') as String,
    sourceType: (m['source_type'] ?? '') as String,
    sourceIds: (m['source_ids'] as List? ?? []).map((e) => parseIntOrNull(e) ?? 0).toList(),
    workDates: (m['work_dates'] as List? ?? []).map((e) => e.toString()).toList(),
  );

  Map<String, dynamic> toMap() => {
    'category': category,
    'name': name,
    'amount_minor': amountMinor,
    'reference_type': referenceType,
    'reference_id': referenceId,
    'unit': unit,
    'quantity': quantity,
    'base_rate_minor': baseRateMinor,
    'multiplier': multiplier,
    'effective_rate_minor': effectiveRateMinor,
    'rate_source': rateSource,
    'rule_used': ruleUsed,
    'source_type': sourceType,
    'source_ids': sourceIds,
    'work_dates': workDates,
  };
}

class Payslip {
  final int? id;
  final int? orgId;
  final int payrollRunId;
  final int employeeId;
  final String payslipNumber;
  final String periodStart;
  final String periodEnd;
  final String payDate;
  final String currency;
  final int basicSalaryMinor;
  final int allowancesMinor;
  final int overtimePayMinor;
  final int grossPayMinor;
  final int statutoryDeductionsMinor;
  final int advanceDeductionMinor;
  final int loanDeductionMinor;
  final int otherDeductionsMinor;
  final int totalDeductionsMinor;
  final int reimbursementsMinor;
  final int netPayMinor;
  final double regularHours;
  final double overtimeHours;
  final String status; // DRAFT, APPROVED, PAID, CANCELLED
  final List<PayslipLineItem> lineItems;
  final String notes;
  final String employeeName;
  final String employeeCode;
  final String department;
  final String role;

  const Payslip({
    this.id,
    this.orgId,
    required this.payrollRunId,
    required this.employeeId,
    this.payslipNumber = '',
    required this.periodStart,
    required this.periodEnd,
    required this.payDate,
    this.currency = '₹',
    this.basicSalaryMinor = 0,
    this.allowancesMinor = 0,
    this.overtimePayMinor = 0,
    this.grossPayMinor = 0,
    this.statutoryDeductionsMinor = 0,
    this.advanceDeductionMinor = 0,
    this.loanDeductionMinor = 0,
    this.otherDeductionsMinor = 0,
    this.totalDeductionsMinor = 0,
    this.reimbursementsMinor = 0,
    this.netPayMinor = 0,
    this.regularHours = 0,
    this.overtimeHours = 0,
    this.status = 'DRAFT',
    this.lineItems = const [],
    this.notes = '',
    this.employeeName = '',
    this.employeeCode = '',
    this.department = '',
    this.role = '',
  });

  double basicSalary(String cur) => fromMinor(basicSalaryMinor, exponentForCurrency(cur));
  double allowances(String cur) => fromMinor(allowancesMinor, exponentForCurrency(cur));
  double overtimePay(String cur) => fromMinor(overtimePayMinor, exponentForCurrency(cur));
  double grossPay(String cur) => fromMinor(grossPayMinor, exponentForCurrency(cur));
  double totalDeductions(String cur) => fromMinor(totalDeductionsMinor, exponentForCurrency(cur));
  double reimbursements(String cur) => fromMinor(reimbursementsMinor, exponentForCurrency(cur));
  double netPay(String cur) => fromMinor(netPayMinor, exponentForCurrency(cur));

  factory Payslip.fromRow(Map<String, dynamic> r) {
    List<PayslipLineItem> items = [];
    final rawItems = r['line_items'] ?? r['line_items_json'];
    if (rawItems is List) {
      items = rawItems.map((e) => PayslipLineItem.fromMap(e as Map<String, dynamic>)).toList();
    } else if (rawItems is String && rawItems.isNotEmpty) {
      try {
        final decoded = jsonDecode(rawItems);
        if (decoded is List) {
          items = decoded.map((e) => PayslipLineItem.fromMap(e as Map<String, dynamic>)).toList();
        }
      } catch (_) {}
    }

    return Payslip(
      id: parseIntOrNull(r['id']),
      orgId: parseIntOrNull(r['org_id']),
      payrollRunId: parseIntOrNull(r['payroll_run_id']) ?? 0,
      employeeId: parseIntOrNull(r['employee_id']) ?? 0,
      payslipNumber: (r['payslip_number'] ?? '') as String,
      periodStart: (r['period_start'] ?? '') as String,
      periodEnd: (r['period_end'] ?? '') as String,
      payDate: (r['pay_date'] ?? '') as String,
      currency: (r['currency'] ?? '₹') as String,
      basicSalaryMinor: (r['basic_salary_minor'] as num?)?.toInt() ?? 0,
      allowancesMinor: (r['allowances_minor'] as num?)?.toInt() ?? 0,
      overtimePayMinor: (r['overtime_pay_minor'] as num?)?.toInt() ?? 0,
      grossPayMinor: (r['gross_pay_minor'] as num?)?.toInt() ?? 0,
      statutoryDeductionsMinor: (r['statutory_deductions_minor'] as num?)?.toInt() ?? 0,
      advanceDeductionMinor: (r['advance_deduction_minor'] as num?)?.toInt() ?? 0,
      loanDeductionMinor: (r['loan_deduction_minor'] as num?)?.toInt() ?? 0,
      otherDeductionsMinor: (r['other_deductions_minor'] as num?)?.toInt() ?? 0,
      totalDeductionsMinor: (r['total_deductions_minor'] as num?)?.toInt() ?? 0,
      reimbursementsMinor: (r['reimbursements_minor'] as num?)?.toInt() ?? 0,
      netPayMinor: (r['net_pay_minor'] as num?)?.toInt() ?? 0,
      regularHours: (r['regular_hours'] as num?)?.toDouble() ?? 0,
      overtimeHours: (r['overtime_hours'] as num?)?.toDouble() ?? 0,
      status: (r['status'] ?? 'DRAFT') as String,
      lineItems: items,
      notes: (r['notes'] ?? '') as String,
      employeeName: (r['employee_name'] ?? '') as String,
      employeeCode: (r['employee_code'] ?? '') as String,
      department: (r['department'] ?? '') as String,
      role: (r['role'] ?? '') as String,
    );
  }
}

class PayrollRun {
  final int? id;
  final int? orgId;
  final String runNumber;
  final String title;
  final String periodStart;
  final String periodEnd;
  final String payDate;
  final String currency;
  final String status; // DRAFT, CALCULATED, APPROVED, PAID, CANCELLED
  final int totalGrossMinor;
  final int totalDeductionsMinor;
  final int totalReimbursementsMinor;
  final int totalNetMinor;
  final int employeesCount;
  final String paymentReference;
  final String? paidDate;
  final String notes;
  final List<Map<String, dynamic>> exceptions;
  final List<Map<String, dynamic>> overrides;
  final Map<String, dynamic> metaJson;

  const PayrollRun({
    this.id,
    this.orgId,
    this.runNumber = '',
    required this.title,
    required this.periodStart,
    required this.periodEnd,
    required this.payDate,
    this.currency = '₹',
    this.status = 'DRAFT',
    this.totalGrossMinor = 0,
    this.totalDeductionsMinor = 0,
    this.totalReimbursementsMinor = 0,
    this.totalNetMinor = 0,
    this.employeesCount = 0,
    this.paymentReference = '',
    this.paidDate,
    this.notes = '',
    this.exceptions = const [],
    this.overrides = const [],
    this.metaJson = const {},
  });

  double totalGross(String cur) => fromMinor(totalGrossMinor, exponentForCurrency(cur));
  double totalDeductions(String cur) => fromMinor(totalDeductionsMinor, exponentForCurrency(cur));
  double totalReimbursements(String cur) => fromMinor(totalReimbursementsMinor, exponentForCurrency(cur));
  double totalNet(String cur) => fromMinor(totalNetMinor, exponentForCurrency(cur));

  bool get isDraft => status == 'DRAFT';
  bool get isCalculated => status == 'CALCULATED';
  bool get isApproved => status == 'APPROVED';
  bool get isPaid => status == 'PAID';
  bool get isCancelled => status == 'CANCELLED';

  bool get canCalculate => status == 'DRAFT' || status == 'CALCULATED';
  bool get canApprove => status == 'CALCULATED';
  bool get canPay => status == 'APPROVED';
  bool get canCancel => status != 'PAID' && status != 'CANCELLED';
  bool get canDelete => status == 'DRAFT' || status == 'CANCELLED';

  factory PayrollRun.fromRow(Map<String, dynamic> r) {
    Map<String, dynamic> meta = {};
    if (r['meta_json'] is String && (r['meta_json'] as String).isNotEmpty) {
      try {
        meta = jsonDecode(r['meta_json']) as Map<String, dynamic>;
      } catch (_) {}
    } else if (r['meta_json'] is Map) {
      meta = Map<String, dynamic>.from(r['meta_json'] as Map);
    }
    List<Map<String, dynamic>> excList = [];
    if (r['exceptions'] is List) {
      excList = (r['exceptions'] as List).whereType<Map<String, dynamic>>().toList();
    } else if (meta['exceptions'] is List) {
      excList = (meta['exceptions'] as List).whereType<Map<String, dynamic>>().toList();
    }
    List<Map<String, dynamic>> ovrList = [];
    if (r['overrides'] is List) {
      ovrList = (r['overrides'] as List).whereType<Map<String, dynamic>>().toList();
    } else if (meta['overrides'] is List) {
      ovrList = (meta['overrides'] as List).whereType<Map<String, dynamic>>().toList();
    }
    return PayrollRun(
      id: parseIntOrNull(r['id']),
      orgId: parseIntOrNull(r['org_id']),
      runNumber: (r['run_number'] ?? '') as String,
      title: (r['title'] ?? '') as String,
      periodStart: (r['period_start'] ?? '') as String,
      periodEnd: (r['period_end'] ?? '') as String,
      payDate: (r['pay_date'] ?? '') as String,
      currency: (r['currency'] ?? '₹') as String,
      status: (r['status'] ?? 'DRAFT') as String,
      totalGrossMinor: (r['total_gross_minor'] as num?)?.toInt() ?? 0,
      totalDeductionsMinor: (r['total_deductions_minor'] as num?)?.toInt() ?? 0,
      totalReimbursementsMinor: (r['total_reimbursements_minor'] as num?)?.toInt() ?? 0,
      totalNetMinor: (r['total_net_minor'] as num?)?.toInt() ?? 0,
      employeesCount: (r['employees_count'] as num?)?.toInt() ?? 0,
      paymentReference: (r['payment_reference'] ?? '') as String,
      paidDate: r['paid_date'] as String?,
      notes: (r['notes'] ?? '') as String,
      exceptions: excList,
      overrides: ovrList,
      metaJson: meta,
    );
  }
}

