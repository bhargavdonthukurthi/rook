import 'dart:convert';
import 'package:flutter/foundation.dart';

import '../models/models.dart';
import '../theme/org_theme_controller.dart';
import 'api_client.dart';
import 'session.dart';
import 'package:shared_preferences/shared_preferences.dart';

final modulesNotifier = ValueNotifier<int>(0);

/// Screen-facing repository backed exclusively by the Rook API.
///
/// Its legacy method names keep existing widgets focused on UI while the
/// server now owns authorization, tenant scoping, calculations, and storage.
class Database {
  static int _orgId() => Session.requireOrgId();
  static String _orgPath() => '/organizations/${_orgId()}';

  static List<Map<String, dynamic>> _rows(dynamic value) =>
      (value as List<dynamic>).map((row) => Map<String, dynamic>.from(row as Map)).toList();
  static Map<String, dynamic> _row(dynamic value) => Map<String, dynamic>.from(value as Map);

  static Map<String, dynamic> _organizationPayload(Organization value) => {
        'name': value.name,
        'tagline': value.tagline,
        'industry': value.industry,
        'address': value.address,
        'phone': value.phone,
        'email': value.email,
        'website': value.website,
        'tax_id': value.taxId,
        'registration_number': value.registrationNumber,
        'founded_year': value.foundedYear,
        'company_size': value.companySize,
        'logo_url': value.logoUrl,
        'stamp_url': value.stampUrl,
        'signature_url': value.signatureUrl,
        'bank_details': value.bankDetails,
        'currency': value.currency,
        'letterhead_url': value.letterheadUrl,
        'name_arabic': value.nameArabic,
        'brand_color': value.brandColor,
        'default_pdf_template': value.defaultPdfTemplate,
        'quote_number_prefix': value.quoteNumberPrefix,
        'invoice_number_prefix': value.invoiceNumberPrefix,
        'next_quote_number': value.nextQuoteNumber,
        'next_invoice_number': value.nextInvoiceNumber,
        'default_payment_terms': value.defaultPaymentTerms,
        'default_due_days': value.defaultDueDays,
        'fiscal_year_start_month': value.fiscalYearStartMonth,
        'business_type': value.businessType,
        'meta_json': value.metaJson,
      };

  static Map<String, dynamic> _taxRatePayload(TaxRate value) => {
        'name': value.name,
        'percent': value.percent,
        'is_default': value.isDefault,
      };

  @visibleForTesting
  static Map<String, dynamic> employeePayload(Employee value) => _employeePayload(value);

  static Map<String, dynamic> _employeePayload(Employee value) => {
        'name': value.name,
        'first_name': value.firstName,
        'last_name': value.lastName,
        'middle_name': value.middleName,
        'preferred_name': value.preferredName,
        'email': value.email,
        'personal_email': value.personalEmail,
        'phone': value.phone,
        'alternate_phone': value.alternatePhone,
        'role': value.role,
        'department': value.department,
        'joining_date': value.joiningDate.toIso8601String().substring(0, 10),
        'status': value.status,
        'nationality': value.nationality,
        'passport_expiry': value.passportExpiry?.toIso8601String().substring(0, 10),
        if (value.probationEndDate != null) 'probation_end_date': value.probationEndDate!.toIso8601String().substring(0, 10),
        if (value.noticeStartDate != null) 'notice_start_date': value.noticeStartDate!.toIso8601String().substring(0, 10),
        'worker_type': value.workerType,
        'contractor_type': value.contractorType,
        'employee_code': value.employeeCode,
        'employment_type': value.employmentType,
        if (value.managerId != null) 'manager_id': value.managerId,
        'work_location': value.workLocation,
        'address': value.address,
        if (value.leavingDate != null) 'leaving_date': value.leavingDate!.toIso8601String().substring(0, 10),
        if (value.terminationReason.isNotEmpty) 'termination_reason': value.terminationReason,
        'meta_json': value.metaJson,
        if (!value.piiHidden) ...{
          'salary': value.salary,
          'national_id': value.nationalId,
          'passport_number': value.passportNumber,
          if (value.dateOfBirth != null) 'date_of_birth': value.dateOfBirth!.toIso8601String().substring(0, 10),
        },
      };

  static Map<String, dynamic> _compensationPayload(Compensation value) => value.toJson();

  static Map<String, dynamic> _clientPayload(Client value) => {
        'name': value.name,
        'contact_name': value.contactName,
        'email': value.email,
        'phone': value.phone,
        'address': value.address,
        'industry': value.industry,
        'website': value.website,
        'notes': value.notes,
        'status': value.status,
        'meta_json': value.metaJson,
      };

  static Map<String, dynamic> _projectPayload(Project value) => {
        'client_id': value.clientId,
        'name': value.name,
        'tagline': value.tagline,
        'contract_value': value.contractValue,
        'status': value.status,
        'start_date': value.startDate.toIso8601String(),
        'end_date': value.endDate?.toIso8601String(),
        'meta_json': value.metaJson,
      };

  static Map<String, dynamic> _milestonePayload(ProjectMilestone value) => {
        'title': value.title,
        'billing_percentage': value.billingPercentage,
        'amount': value.amount,
        'status': value.status,
        'invoice_id': value.invoiceId,
      };

  static Map<String, dynamic> _expensePayload(ProjectExpense value) => {
        'type': value.type,
        'description': value.description,
        'amount': value.amount,
        'date_logged': value.dateLogged.toIso8601String(),
      };

  static Map<String, dynamic> _tablePayload(CustomTable t) => {
        'headers': t.headers,
        'rows': t.rows,
        'amount_column_index': t.amountColumnIndex,
        'quantity_column_index': t.quantityColumnIndex,
        'rate_column_index': t.rateColumnIndex,
        'column_widths': t.columnWidths,
        'row_heights': t.rowHeights,
        'label': t.label,
        'show_subtotal': t.showSubtotal,
        'show_total': t.showTotal,
        'boxed_total': t.boxedTotal,
        'font_size': t.fontSize,
        'cell_padding': t.cellPadding,
        'orientation': t.orientation,
        'center_merged_cells': t.centerMergedCells,
      };

  static Map<String, dynamic> _documentPayload(Document value) {
    final items = value.items
        .map((item) => {
              'description': item.description,
              'quantity': item.quantity,
              'unit_price': item.unitPrice,
              'type': item.type.dbValue,
            })
        .toList();
    final table = value.isCustomTable && value.customTable != null
        ? _tablePayload(value.customTable!)
        : null;
    final additionalTables = value.isCustomTable && value.additionalTables != null
        ? value.additionalTables!.map(_tablePayload).toList()
        : null;
    return {
      'client_id': value.clientId,
      'project_id': value.projectId,
      'kind': value.kind,
      // Symbol or code; the server normalizes it and keeps the document's currency fixed once it is issued.
      'currency': value.currency.isNotEmpty ? value.currency : (value.currencyCode.isNotEmpty ? value.currencyCode : null),
      'reference': value.reference,
      'recipient': value.clientName,
      'client_email': value.clientEmail,
      'client_address': value.clientAddress,
      'status': value.status.dbValue,
      'issue_date': value.issueDate.toIso8601String(),
      'due_date': value.dueDate?.toIso8601String(),
      'notes': value.notes,
      'tax_percent': value.taxPercent,
      'items': items,
      'custom_table': table,
      'additional_tables': additionalTables,
      'project': value.project,
      'payment_terms': value.paymentTerms,
      'bank_details': value.bankDetails,
      'pdf_layout': value.pdfLayout,
      'retention_percent': value.retentionPercent,
      'retention_release_date': value.retentionReleaseDate?.toIso8601String(),
      'retention_status': value.retentionStatus,
      'discount_value': value.discountValue,
      'discount_is_percent': value.discountIsPercent,
      'shipping_charges': value.shippingCharges,
      'adjustment': value.adjustment,
      'round_off': value.roundOff,
      'meta_json': {
        ...value.metaJson,
        'subject': value.subject,
        'salutation': value.salutation,
        'show_subtotal': value.showSubtotal,
      },
    };
  }

  // -------------------- Organizations -------------------------------------

  static Future<Organization> createOrg({
    required int ownerUserId,
    required Organization o,
    String? businessType,
    Map<String, dynamic>? metaJson,
    List<String>? enabledModules,
  }) async {
    final payload = _organizationPayload(o);
    if (businessType != null) payload['business_type'] = businessType;
    if (metaJson != null) payload['meta_json'] = metaJson;
    if (enabledModules != null) payload['enabled_modules'] = enabledModules;
    final saved = _row(await ApiClient.post('/organizations', body: payload));
    return Organization.fromRow(saved);
  }

  static Future<Organization?> getOrganization() async {
    if (Session.orgId == null) return null;
    final org = Organization.fromRow(_row(await ApiClient.get(_orgPath())));
    Session.currentOrg = org;
    Session.cachedCurrency = org.currency;
    orgThemeController.setBrandColorHex(org.brandColor);
    SharedPreferences.getInstance().then((p) => p.setString('session_org_currency_${org.id}', org.currency));
    return org;
  }

  static Future<Organization> saveOrganization(Organization value) async {
    final saved = Organization.fromRow(_row(await ApiClient.put(_orgPath(), body: _organizationPayload(value))));
    Session.currentOrg = saved;
    Session.cachedCurrency = saved.currency;
    orgThemeController.setBrandColorHex(saved.brandColor);
    SharedPreferences.getInstance().then((p) => p.setString('session_org_currency_${saved.id}', saved.currency));
    return saved;
  }

  static Future<List<OrgRef>> listOrgsForUser(int _) async =>
      _rows(await ApiClient.get('/organizations')).map(OrgRef.fromRow).toList();

  static Future<Organization> uploadBrandingAsset({
    required String assetType,
    required List<int> bytes,
    required String filename,
    required String contentType,
  }) async =>
      Organization.fromRow(_row(await ApiClient.upload('${_orgPath()}/branding/$assetType',
          bytes: Uint8List.fromList(bytes), filename: filename, contentType: contentType)));

  static Future<List<String>> getEnabledModules() async =>
      (await ApiClient.get('${_orgPath()}/modules') as List<dynamic>).map((e) => e as String).toList();

  static Future<List<String>> updateEnabledModules(List<String> moduleIds) async {
    final res = (await ApiClient.put('${_orgPath()}/modules', body: {'enabled_modules': moduleIds}) as List<dynamic>)
        .map((e) => e as String)
        .toList();
    modulesNotifier.value++;
    return res;
  }

  // -------------------- Tax rates ------------------------------------------

  static Future<List<TaxRate>> listTaxRates() async =>
      _rows(await ApiClient.get('${_orgPath()}/tax-rates')).map(TaxRate.fromRow).toList();

  static Future<TaxRate> saveTaxRate(TaxRate value) async => TaxRate.fromRow(_row(value.id == null
      ? await ApiClient.post('${_orgPath()}/tax-rates', body: _taxRatePayload(value))
      : await ApiClient.put('${_orgPath()}/tax-rates/${value.id}', body: _taxRatePayload(value))));

  static Future<void> deleteTaxRate(int id) => ApiClient.delete('${_orgPath()}/tax-rates/$id');

  // -------------------- Audit log ------------------------------------------

  static Future<List<AuditEvent>> listEvents({String? eventType, DateTime? since, DateTime? until}) async {
    final query = <String, String>{
      if (eventType != null) 'event_type': eventType,
      if (since != null) 'since': since.toIso8601String(),
      if (until != null) 'until': until.toIso8601String(),
    };
    return _rows(await ApiClient.get('${_orgPath()}/events', query: query)).map(AuditEvent.fromRow).toList();
  }

  // -------------------- Employees and attachments -------------------------

  static Future<List<Employee>> listEmployees() async =>
      _rows(await ApiClient.get('${_orgPath()}/employees')).map(Employee.fromRow).toList();

  static Future<Employee> createEmployee(Employee value) async =>
      Employee.fromRow(_row(await ApiClient.post('${_orgPath()}/employees', body: _employeePayload(value))));

  static Future<Employee> updateEmployee(Employee value) async =>
      Employee.fromRow(_row(await ApiClient.put('${_orgPath()}/employees/${value.id}', body: _employeePayload(value))));

  static Future<void> deleteEmployee(int id) => ApiClient.delete('${_orgPath()}/employees/$id');

  static Future<Employee> getEmployee(int id) async =>
      Employee.fromRow(_row(await ApiClient.get('${_orgPath()}/employees/$id')));

  static Future<Employee> terminateEmployee(
    int id, {
    required String leavingDate,
    String terminationReason = '',
    int? reassignReportsToManagerId,
    String notes = '',
  }) async {
    final body = {
      'leaving_date': leavingDate,
      'termination_reason': terminationReason,
      if (reassignReportsToManagerId != null) 'reassign_reports_to_manager_id': reassignReportsToManagerId,
      'notes': notes,
    };
    return Employee.fromRow(_row(await ApiClient.post('${_orgPath()}/employees/$id/terminate', body: body)));
  }

  static Future<Employee> archiveEmployee(int id) async =>
      Employee.fromRow(_row(await ApiClient.post('${_orgPath()}/employees/$id/archive')));

  static Future<Employee> restoreEmployee(int id) async =>
      Employee.fromRow(_row(await ApiClient.post('${_orgPath()}/employees/$id/restore')));

  static Future<List<EmployeeAssignment>> listEmployeeAssignments(int employeeId) async =>
      _rows(await ApiClient.get('${_orgPath()}/employees/$employeeId/assignments'))
          .map(EmployeeAssignment.fromJson)
          .toList();

  static Future<List<EmployeeDocument>> listEmployeeDocuments(int employeeId) async =>
      _rows(await ApiClient.get('${_orgPath()}/employees/$employeeId/documents'))
          .map(EmployeeDocument.fromJson)
          .toList();

  static Future<EmployeeDocument> saveEmployeeDocument(int employeeId, Map<String, dynamic> docData) async =>
      EmployeeDocument.fromJson(_row(await ApiClient.post('${_orgPath()}/employees/$employeeId/documents', body: docData)));

  static Future<void> deleteEmployeeDocument(int employeeId, int docId) =>
      ApiClient.delete('${_orgPath()}/employees/$employeeId/documents/$docId');

  static Future<List<Department>> listDepartments() async =>
      _rows(await ApiClient.get('${_orgPath()}/departments')).map(Department.fromJson).toList();

  /// The unmasked record (owner/admin only). Every call is recorded in the audit log.
  static Future<Employee> getEmployeePii(int id) async =>
      Employee.fromRow(_row(await ApiClient.get('${_orgPath()}/employees/$id/pii')));

  /// The employees as they must appear on a document: masked records are replaced by their real values when the caller may
  /// see them (owner/admin; each reveal is audited). Anyone else keeps the masked record, whose [Employee.documentId] is blank.
  static Future<List<Employee>> revealForDocuments(List<Employee> employees, {Future<Employee> Function(int id)? fetch}) async {
    final load = fetch ?? getEmployeePii;
    return [
      for (final e in employees)
        if (e.piiMasked && e.id != null && Session.canManage) await load(e.id!) else e,
    ];
  }

  // -------------------- Employee Compensations ----------------------------

  static Future<List<Compensation>> listCompensations(int employeeId) async =>
      _rows(await ApiClient.get('${_orgPath()}/employees/$employeeId/compensations'))
          .map(Compensation.fromRow)
          .toList();

  static Future<Compensation?> getActiveCompensation(int employeeId, {DateTime? date}) async {
    final query = date != null ? {'date': date.toIso8601String().substring(0, 10)} : null;
    final row = _row(await ApiClient.get('${_orgPath()}/employees/$employeeId/compensations/active', query: query));
    return row.isEmpty ? null : Compensation.fromRow(row);
  }

  static Future<Compensation> saveCompensation(int employeeId, Compensation value) async {
    final path = value.id == null
        ? '${_orgPath()}/employees/$employeeId/compensations'
        : '${_orgPath()}/employees/$employeeId/compensations/${value.id}';
    final res = value.id == null
        ? await ApiClient.post(path, body: _compensationPayload(value))
        : await ApiClient.put(path, body: _compensationPayload(value));
    return Compensation.fromRow(_row(res));
  }

  static Future<void> deleteCompensation(int employeeId, int compId) =>
      ApiClient.delete('${_orgPath()}/employees/$employeeId/compensations/$compId');

  // -------------------- Timesheets ----------------------------------------

  static Future<List<TimesheetEntry>> listTimesheets({
    int? employeeId,
    int? projectId,
    String? startDate,
    String? endDate,
    String? status,
  }) async {
    final query = <String, String>{
      if (employeeId != null) 'employee_id': employeeId.toString(),
      if (projectId != null) 'project_id': projectId.toString(),
      if (startDate != null) 'start_date': startDate,
      if (endDate != null) 'end_date': endDate,
      if (status != null && status != 'ALL') 'status': status,
    };
    return _rows(await ApiClient.get('${_orgPath()}/timesheets', query: query.isEmpty ? null : query))
        .map(TimesheetEntry.fromRow)
        .toList();
  }

  static Future<TimesheetEntry> getTimesheet(int id) async =>
      TimesheetEntry.fromRow(_row(await ApiClient.get('${_orgPath()}/timesheets/$id')));

  static Future<TimesheetEntry> saveTimesheet(TimesheetEntry value) async {
    final path = value.id == null ? '${_orgPath()}/timesheets' : '${_orgPath()}/timesheets/${value.id}';
    final payload = value.toJson();
    final res = value.id == null
        ? await ApiClient.post(path, body: payload)
        : await ApiClient.put(path, body: payload);
    return TimesheetEntry.fromRow(_row(res));
  }

  static Future<void> deleteTimesheet(int id) =>
      ApiClient.delete('${_orgPath()}/timesheets/$id');

  static Future<Map<String, dynamic>> updateTimesheetStatus(
    List<int> timesheetIds,
    String status, {
    String rejectionReason = '',
  }) async {
    final res = await ApiClient.post(
      '${_orgPath()}/timesheets/status',
      body: {
        'timesheet_ids': timesheetIds,
        'status': status,
        if (rejectionReason.isNotEmpty) 'rejection_reason': rejectionReason,
      },
    );
    return _row(res);
  }

  static Future<TimesheetSummary> getTimesheetsSummary({
    int? employeeId,
    int? projectId,
    String? startDate,
    String? endDate,
  }) async {
    final query = <String, String>{
      if (employeeId != null) 'employee_id': employeeId.toString(),
      if (projectId != null) 'project_id': projectId.toString(),
      if (startDate != null) 'start_date': startDate,
      if (endDate != null) 'end_date': endDate,
    };
    return TimesheetSummary.fromMap(
        _row(await ApiClient.get('${_orgPath()}/timesheets/summary', query: query.isEmpty ? null : query)));
  }

  // -------------------- Contracts & Billing -------------------------------

  static Future<List<Contract>> listContracts({int? projectId, String? status}) async {
    final query = <String, String>{
      if (projectId != null) 'project_id': projectId.toString(),
      if (status != null && status != 'ALL') 'status': status,
    };
    return _rows(await ApiClient.get('${_orgPath()}/contracts', query: query.isEmpty ? null : query))
        .map(Contract.fromRow)
        .toList();
  }

  static Future<Contract> getContract(int id) async =>
      Contract.fromRow(_row(await ApiClient.get('${_orgPath()}/contracts/$id')));

  static Future<Contract> saveContract(Contract value) async {
    final path = value.id == null ? '${_orgPath()}/contracts' : '${_orgPath()}/contracts/${value.id}';
    final payload = value.toPayload();
    final res = value.id == null
        ? await ApiClient.post(path, body: payload)
        : await ApiClient.put(path, body: payload);
    return Contract.fromRow(_row(res));
  }

  static Future<void> deleteContract(int id) =>
      ApiClient.delete('${_orgPath()}/contracts/$id');

  static Future<List<ContractItem>> listContractItems(int contractId) async =>
      _rows(await ApiClient.get('${_orgPath()}/contracts/$contractId/items'))
          .map(ContractItem.fromRow)
          .toList();

  static Future<ContractItem> saveContractItem(int contractId, ContractItem value) async {
    final path = value.id == null
        ? '${_orgPath()}/contracts/$contractId/items'
        : '${_orgPath()}/contracts/$contractId/items/${value.id}';
    final payload = value.toPayload();
    final res = value.id == null
        ? await ApiClient.post(path, body: payload)
        : await ApiClient.put(path, body: payload);
    return ContractItem.fromRow(_row(res));
  }

  static Future<void> deleteContractItem(int contractId, int itemId) =>
      ApiClient.delete('${_orgPath()}/contracts/$contractId/items/$itemId');

  static Future<List<ContractChangeOrder>> listChangeOrders(int contractId) async =>
      _rows(await ApiClient.get('${_orgPath()}/contracts/$contractId/change-orders'))
          .map(ContractChangeOrder.fromRow)
          .toList();

  static Future<ContractChangeOrder> saveChangeOrder(int contractId, ContractChangeOrder value) async {
    final path = value.id == null
        ? '${_orgPath()}/contracts/$contractId/change-orders'
        : '${_orgPath()}/contracts/$contractId/change-orders/${value.id}';
    final payload = value.toPayload();
    final res = value.id == null
        ? await ApiClient.post(path, body: payload)
        : await ApiClient.put(path, body: payload);
    return ContractChangeOrder.fromRow(_row(res));
  }

  static Future<ContractChangeOrder> updateChangeOrderStatus(
    int contractId,
    int changeOrderId,
    String status,
  ) async {
    final res = await ApiClient.post(
      '${_orgPath()}/contracts/$contractId/change-orders/$changeOrderId/status',
      body: {'status': status},
    );
    return ContractChangeOrder.fromRow(_row(res));
  }

  static Future<void> deleteChangeOrder(int contractId, int changeOrderId) =>
      ApiClient.delete('${_orgPath()}/contracts/$contractId/change-orders/$changeOrderId');

  static Future<ContractUnbilledWork> getContractUnbilledWork(int contractId) async {
    final res = _row(await ApiClient.get('${_orgPath()}/contracts/$contractId/unbilled-work'));
    return ContractUnbilledWork.fromJson(res);
  }

  static Future<Map<String, dynamic>> generateContractInvoice({
    required int contractId,
    String? issueDate,
    String? dueDate,
    List<int> timesheetIds = const [],
    List<int> milestoneIds = const [],
    List<int> contractItemIds = const [],
    Map<String, double> itemProgressPercentages = const {},
    String notes = '',
    bool applyRetention = true,
  }) async {
    final body = {
      'contract_id': contractId,
      if (issueDate != null) 'issue_date': issueDate,
      if (dueDate != null) 'due_date': dueDate,
      'timesheet_ids': timesheetIds,
      'milestone_ids': milestoneIds,
      'contract_item_ids': contractItemIds,
      'item_progress_percentages': itemProgressPercentages,
      'notes': notes,
      'apply_retention': applyRetention,
    };
    final res = await ApiClient.post('${_orgPath()}/contracts/$contractId/generate-invoice', body: body);
    return _row(res);
  }

  // -------------------- Employee Financial Management --------------------

  // Advances
  static Future<List<EmployeeAdvance>> listAdvances({int? employeeId, String? status}) async {
    final query = <String, String>{
      if (employeeId != null) 'employee_id': employeeId.toString(),
      if (status != null && status != 'ALL') 'status': status,
    };
    return _rows(await ApiClient.get('${_orgPath()}/advances', query: query.isEmpty ? null : query))
        .map(EmployeeAdvance.fromRow)
        .toList();
  }

  static Future<EmployeeAdvance> getAdvance(int id) async =>
      EmployeeAdvance.fromRow(_row(await ApiClient.get('${_orgPath()}/advances/$id')));

  static Future<EmployeeAdvance> saveAdvance(EmployeeAdvance value) async {
    final path = value.id == null
        ? '${_orgPath()}/employees/${value.employeeId}/advances'
        : '${_orgPath()}/advances/${value.id}';
    final payload = value.toPayload();
    final res = value.id == null
        ? await ApiClient.post(path, body: payload)
        : await ApiClient.put(path, body: payload);
    return EmployeeAdvance.fromRow(_row(res));
  }

  static Future<EmployeeAdvance> disburseAdvance(
    int id, {
    String? paymentReference,
    String? disbursedDate,
    String? notes,
  }) async {
    final body = <String, dynamic>{
      if (paymentReference != null) 'payment_reference': paymentReference,
      if (disbursedDate != null) 'disbursed_date': disbursedDate,
      if (notes != null) 'notes': notes,
    };
    final res = await ApiClient.post('${_orgPath()}/advances/$id/disburse', body: body);
    return EmployeeAdvance.fromRow(_row(res));
  }

  static Future<EmployeeAdvance> repayAdvance(
    int id, {
    required int amountMinor,
    String? paymentReference,
    String? repaidDate,
    String? notes,
  }) async {
    final body = <String, dynamic>{
      'amount_minor': amountMinor,
      if (paymentReference != null) 'payment_reference': paymentReference,
      if (repaidDate != null) 'repayment_date': repaidDate,
      if (notes != null) 'notes': notes,
    };
    final res = await ApiClient.post('${_orgPath()}/advances/$id/repay', body: body);
    return EmployeeAdvance.fromRow(_row(res));
  }

  static Future<void> deleteAdvance(int id) =>
      ApiClient.delete('${_orgPath()}/advances/$id');

  // Loans
  static Future<List<EmployeeLoan>> listLoans({int? employeeId, String? status}) async {
    final query = <String, String>{
      if (employeeId != null) 'employee_id': employeeId.toString(),
      if (status != null && status != 'ALL') 'status': status,
    };
    return _rows(await ApiClient.get('${_orgPath()}/loans', query: query.isEmpty ? null : query))
        .map(EmployeeLoan.fromRow)
        .toList();
  }

  static Future<EmployeeLoan> getLoan(int id) async =>
      EmployeeLoan.fromRow(_row(await ApiClient.get('${_orgPath()}/loans/$id')));

  static Future<EmployeeLoan> saveLoan(EmployeeLoan value) async {
    final path = value.id == null
        ? '${_orgPath()}/employees/${value.employeeId}/loans'
        : '${_orgPath()}/loans/${value.id}';
    final payload = value.toPayload();
    final res = value.id == null
        ? await ApiClient.post(path, body: payload)
        : await ApiClient.put(path, body: payload);
    return EmployeeLoan.fromRow(_row(res));
  }

  static Future<EmployeeLoan> disburseLoan(
    int id, {
    String? paymentReference,
    String? disbursedDate,
    String? startDeductionDate,
    String? notes,
  }) async {
    final body = <String, dynamic>{
      if (paymentReference != null) 'payment_reference': paymentReference,
      if (disbursedDate != null) 'disbursed_date': disbursedDate,
      if (startDeductionDate != null) 'start_deduction_date': startDeductionDate,
      if (notes != null) 'notes': notes,
    };
    final res = await ApiClient.post('${_orgPath()}/loans/$id/disburse', body: body);
    return EmployeeLoan.fromRow(_row(res));
  }

  static Future<EmployeeLoan> repayLoan(
    int id, {
    required int amountMinor,
    String? paymentReference,
    String? repaidDate,
    String? notes,
  }) async {
    final body = <String, dynamic>{
      'amount_minor': amountMinor,
      if (paymentReference != null) 'payment_reference': paymentReference,
      if (repaidDate != null) 'repayment_date': repaidDate,
      if (notes != null) 'notes': notes,
    };
    final res = await ApiClient.post('${_orgPath()}/loans/$id/repay', body: body);
    return EmployeeLoan.fromRow(_row(res));
  }

  static Future<void> deleteLoan(int id) =>
      ApiClient.delete('${_orgPath()}/loans/$id');

  // Reimbursements
  static Future<List<EmployeeReimbursement>> listReimbursements({
    int? employeeId,
    String? status,
    int? projectId,
  }) async {
    final query = <String, String>{
      if (employeeId != null) 'employee_id': employeeId.toString(),
      if (status != null && status != 'ALL') 'status': status,
      if (projectId != null) 'project_id': projectId.toString(),
    };
    return _rows(await ApiClient.get('${_orgPath()}/reimbursements', query: query.isEmpty ? null : query))
        .map(EmployeeReimbursement.fromRow)
        .toList();
  }

  static Future<EmployeeReimbursement> getReimbursement(int id) async =>
      EmployeeReimbursement.fromRow(_row(await ApiClient.get('${_orgPath()}/reimbursements/$id')));

  static Future<EmployeeReimbursement> saveReimbursement(EmployeeReimbursement value) async {
    final path = value.id == null
        ? '${_orgPath()}/employees/${value.employeeId}/reimbursements'
        : '${_orgPath()}/reimbursements/${value.id}';
    final payload = value.toPayload();
    final res = value.id == null
        ? await ApiClient.post(path, body: payload)
        : await ApiClient.put(path, body: payload);
    return EmployeeReimbursement.fromRow(_row(res));
  }

  static Future<EmployeeReimbursement> submitReimbursement(int id) async {
    final res = await ApiClient.post('${_orgPath()}/reimbursements/$id/submit');
    return EmployeeReimbursement.fromRow(_row(res));
  }

  static Future<EmployeeReimbursement> approveReimbursement(int id, {String? notes}) async {
    final body = <String, dynamic>{
      if (notes != null) 'notes': notes,
    };
    final res = await ApiClient.post('${_orgPath()}/reimbursements/$id/approve', body: body);
    return EmployeeReimbursement.fromRow(_row(res));
  }

  static Future<EmployeeReimbursement> rejectReimbursement(int id, {required String reason}) async {
    final body = <String, dynamic>{
      'reason': reason,
    };
    final res = await ApiClient.post('${_orgPath()}/reimbursements/$id/reject', body: body);
    return EmployeeReimbursement.fromRow(_row(res));
  }

  static Future<EmployeeReimbursement> payReimbursement(
    int id, {
    String paymentMethod = 'DIRECT',
    String? paymentReference,
    String? notes,
  }) async {
    final body = <String, dynamic>{
      'payment_method': paymentMethod,
      if (paymentReference != null) 'payment_reference': paymentReference,
      if (notes != null) 'notes': notes,
    };
    final res = await ApiClient.post('${_orgPath()}/reimbursements/$id/pay', body: body);
    return EmployeeReimbursement.fromRow(_row(res));
  }

  static Future<void> deleteReimbursement(int id) =>
      ApiClient.delete('${_orgPath()}/reimbursements/$id');

  // Ledger & Financial Summary
  static Future<List<EmployeeLedgerEntry>> listEmployeeLedger(
    int employeeId, {
    String? entryType,
    String? direction,
  }) async {
    final query = <String, String>{
      if (entryType != null) 'entry_type': entryType,
      if (direction != null) 'direction': direction,
    };
    return _rows(await ApiClient.get(
      '${_orgPath()}/employees/$employeeId/ledger',
      query: query.isEmpty ? null : query,
    )).map(EmployeeLedgerEntry.fromRow).toList();
  }

  static Future<EmployeeFinancialSummary> getEmployeeFinancialSummary(int employeeId) async {
    final res = _row(await ApiClient.get('${_orgPath()}/employees/$employeeId/financial-summary'));
    return EmployeeFinancialSummary.fromRow(res);
  }

  // -------------------- Payroll & Payslips (Phase 5) --------------------

  static Future<List<PayrollRun>> listPayrollRuns({String? status}) async {
    final query = <String, String>{
      if (status != null && status != 'ALL') 'status': status,
    };
    return _rows(await ApiClient.get('${_orgPath()}/payroll-runs', query: query.isEmpty ? null : query))
        .map(PayrollRun.fromRow)
        .toList();
  }

  static Future<PayrollRun> getPayrollRun(int id) async =>
      PayrollRun.fromRow(_row(await ApiClient.get('${_orgPath()}/payroll-runs/$id')));

  static Future<PayrollRun> savePayrollRun({
    int? id,
    required String title,
    required String periodStart,
    required String periodEnd,
    required String payDate,
    String currency = '₹',
    String notes = '',
  }) async {
    final path = id == null ? '${_orgPath()}/payroll-runs' : '${_orgPath()}/payroll-runs/$id';
    final payload = {
      'title': title,
      'period_start': periodStart,
      'period_end': periodEnd,
      'pay_date': payDate,
      'currency': currency,
      'notes': notes,
    };
    final res = id == null
        ? await ApiClient.post(path, body: payload)
        : await ApiClient.put(path, body: payload);
    return PayrollRun.fromRow(_row(res));
  }

  static Future<PayrollRun> calculatePayrollRun(
    int id, {
    List<int>? overrideEntryIds,
    String? overrideReason,
  }) async {
    final body = <String, dynamic>{
      if (overrideEntryIds != null && overrideEntryIds.isNotEmpty) 'override_entry_ids': overrideEntryIds,
      if (overrideReason != null && overrideReason.isNotEmpty) 'override_reason': overrideReason,
    };
    final res = await ApiClient.post(
      '${_orgPath()}/payroll-runs/$id/calculate',
      body: body.isEmpty ? null : body,
    );
    return PayrollRun.fromRow(_row(res));
  }

  // --- Pay Groups ---
  static Future<List<PayGroup>> listPayGroups() async {
    return _rows(await ApiClient.get('${_orgPath()}/pay-groups'))
        .map(PayGroup.fromRow)
        .toList();
  }

  static Future<PayGroup> getPayGroup(int id) async {
    final res = await ApiClient.get('${_orgPath()}/pay-groups/$id');
    return PayGroup.fromRow(_row(res));
  }

  static Future<PayGroup> savePayGroup(PayGroup group) async {
    final path = group.id == null ? '${_orgPath()}/pay-groups' : '${_orgPath()}/pay-groups/${group.id}';
    final res = group.id == null
        ? await ApiClient.post(path, body: group.toJson())
        : await ApiClient.put(path, body: group.toJson());
    return PayGroup.fromRow(_row(res));
  }

  static Future<void> deletePayGroup(int id) =>
      ApiClient.delete('${_orgPath()}/pay-groups/$id');

  // --- Pay Rate Rules ---
  static Future<List<PayRateRule>> listPayRateRules({String? ruleType, bool? isActive}) async {
    final query = <String, String>{
      if (ruleType != null) 'rule_type': ruleType,
      if (isActive != null) 'is_active': isActive.toString(),
    };
    return _rows(await ApiClient.get('${_orgPath()}/pay-rate-rules', query: query.isEmpty ? null : query))
        .map(PayRateRule.fromRow)
        .toList();
  }

  static Future<PayRateRule> savePayRateRule(PayRateRule rule) async {
    final res = await ApiClient.post('${_orgPath()}/pay-rate-rules', body: rule.toJson());
    return PayRateRule.fromRow(_row(res));
  }

  static Future<void> deletePayRateRule(int id) =>
      ApiClient.delete('${_orgPath()}/pay-rate-rules/$id');

  // --- Employee Leaves ---
  static Future<List<EmployeeLeave>> listLeaves({int? employeeId, String? status}) async {
    final query = <String, String>{
      if (employeeId != null) 'employee_id': employeeId.toString(),
      if (status != null) 'status': status,
    };
    return _rows(await ApiClient.get('${_orgPath()}/leaves', query: query.isEmpty ? null : query))
        .map(EmployeeLeave.fromRow)
        .toList();
  }

  static Future<EmployeeLeave> createLeave(int employeeId, EmployeeLeave leave) async {
    final res = await ApiClient.post('${_orgPath()}/employees/$employeeId/leaves', body: leave.toJson());
    return EmployeeLeave.fromRow(_row(res));
  }

  static Future<EmployeeLeave> updateLeaveStatus(int leaveId, String status) async {
    final res = await ApiClient.patch('${_orgPath()}/leaves/$leaveId/status', body: {'status': status});
    return EmployeeLeave.fromRow(_row(res));
  }

  static Future<PayrollRun> approvePayrollRun(int id) async {
    final res = await ApiClient.post('${_orgPath()}/payroll-runs/$id/approve');
    return PayrollRun.fromRow(_row(res));
  }

  static Future<PayrollRun> payPayrollRun(
    int id, {
    String? paymentReference,
    String? paidDate,
    String? notes,
  }) async {
    final body = <String, dynamic>{
      if (paymentReference != null) 'payment_reference': paymentReference,
      if (paidDate != null) 'paid_date': paidDate,
      if (notes != null) 'notes': notes,
    };
    final res = await ApiClient.post('${_orgPath()}/payroll-runs/$id/pay', body: body);
    return PayrollRun.fromRow(_row(res));
  }

  static Future<PayrollRun> cancelPayrollRun(int id) async {
    final res = await ApiClient.post('${_orgPath()}/payroll-runs/$id/cancel');
    return PayrollRun.fromRow(_row(res));
  }

  static Future<void> deletePayrollRun(int id) =>
      ApiClient.delete('${_orgPath()}/payroll-runs/$id');

  static Future<List<Payslip>> listPayslips({int? runId, int? employeeId}) async {
    final query = <String, String>{
      if (runId != null) 'run_id': runId.toString(),
      if (employeeId != null) 'employee_id': employeeId.toString(),
    };
    return _rows(await ApiClient.get('${_orgPath()}/payslips', query: query.isEmpty ? null : query))
        .map(Payslip.fromRow)
        .toList();
  }

  static Future<Payslip> getPayslip(int id) async =>
      Payslip.fromRow(_row(await ApiClient.get('${_orgPath()}/payslips/$id')));

  static Future<Payslip> updatePayslip(int id, {String? notes}) async {
    final body = <String, dynamic>{
      if (notes != null) 'notes': notes,
    };
    final res = await ApiClient.put('${_orgPath()}/payslips/$id', body: body);
    return Payslip.fromRow(_row(res));
  }

  // -------------------- Automation drafts ---------------------------------

  static Future<List<NotificationDraft>> listNotificationDrafts({String status = 'pending'}) async =>
      _rows(await ApiClient.get('${_orgPath()}/notification-drafts', query: {'status': status}))
          .map(NotificationDraft.fromRow)
          .toList();

  static Future<NotificationDraft> decideNotificationDraft(int id, {required bool approve}) async =>
      NotificationDraft.fromRow(
          _row(await ApiClient.post('${_orgPath()}/notification-drafts/$id/${approve ? 'approve' : 'dismiss'}')));

  // -------------------- API keys ------------------------------------------

  static Future<List<ApiKeyScope>> listApiKeyScopes() async =>
      _rows(await ApiClient.get('${_orgPath()}/api-keys/scopes')).map(ApiKeyScope.fromRow).toList();

  static Future<List<ApiKeyInfo>> listApiKeys() async =>
      _rows(await ApiClient.get('${_orgPath()}/api-keys')).map(ApiKeyInfo.fromRow).toList();

  static Future<ApiKeyInfo> createApiKey({required String name, required List<String> scopes, int? expiresInDays}) async =>
      ApiKeyInfo.fromRow(_row(await ApiClient.post('${_orgPath()}/api-keys', body: {
        'name': name,
        'scopes': scopes,
        if (expiresInDays != null) 'expires_in_days': expiresInDays,
      })));

  static Future<void> revokeApiKey(int id) => ApiClient.delete('${_orgPath()}/api-keys/$id');

  // -------------------- Export and organization lifecycle -----------------

  /// Everything the organization owns, as JSON bytes (owner only; audited).
  static Future<Uint8List> exportOrganization({bool includeFiles = false}) =>
      ApiClient.download('${_orgPath()}/export${includeFiles ? '?include_files=true' : ''}');

  /// Soft delete: the organization disappears now and is purged after the grace period unless restored.
  static Future<void> deleteOrganization(String confirmSlug) =>
      ApiClient.delete('${_orgPath()}?confirm=${Uri.encodeQueryComponent(confirmSlug)}');

  static Future<List<DeletedOrganization>> listDeletedOrganizations() async =>
      _rows(await ApiClient.get('/deleted-organizations')).map(DeletedOrganization.fromRow).toList();

  static Future<void> restoreOrganization(int id) => ApiClient.post('/deleted-organizations/$id/restore');

  static Future<List<Attachment>> listAttachments(String ownerType, int ownerId) async {
    if (ownerType != 'employee') throw UnsupportedError('Only employee attachments are supported');
    return _rows(await ApiClient.get('${_orgPath()}/employees/$ownerId/attachments')).map(Attachment.fromRow).toList();
  }

  static Future<Attachment> addAttachment({
    required String ownerType,
    required int ownerId,
    required String filename,
    required String mimeType,
    required List<int> bytes,
  }) async {
    if (ownerType != 'employee') throw UnsupportedError('Only employee attachments are supported');
    return Attachment.fromRow(_row(await ApiClient.upload('${_orgPath()}/employees/$ownerId/attachments',
        bytes: Uint8List.fromList(bytes), filename: filename, contentType: mimeType)));
  }

  static Future<Uint8List> getAttachmentBytes(int id) => ApiClient.download('${_orgPath()}/attachments/$id/content');
  static Future<void> deleteAttachment(int id) => ApiClient.delete('${_orgPath()}/attachments/$id');

  // -------------------- Clients -------------------------------------------

  static Future<List<Client>> listClients() async =>
      _rows(await ApiClient.get('${_orgPath()}/clients')).map(Client.fromRow).toList();
  static Future<Client> createClient(Client value) async =>
      Client.fromRow(_row(await ApiClient.post('${_orgPath()}/clients', body: _clientPayload(value))));
  static Future<Client> updateClient(Client value) async =>
      Client.fromRow(_row(await ApiClient.put('${_orgPath()}/clients/${value.id}', body: _clientPayload(value))));
  static Future<void> deleteClient(int id) => ApiClient.delete('${_orgPath()}/clients/$id');

  static Future<List<Document>> listDocumentsForClient(int clientId, {bool quotes = true, bool invoices = true}) async {
    final rows = [
      if (quotes) ..._rows(await ApiClient.get('${_orgPath()}/documents', query: {'kind': 'quote', 'client_id': '$clientId'})),
      if (invoices) ..._rows(await ApiClient.get('${_orgPath()}/documents', query: {'kind': 'invoice', 'client_id': '$clientId'})),
    ];
    return rows.map(Document.fromRow).toList();
  }

  /// Loads a list that belongs to another module. Returns an empty list instead of failing when that module is switched off
  /// (not asked for, or the server answers 403), so one disabled module never blanks a screen that merely mentions it.
  static Future<List<T>> optionalModuleList<T>(bool enabled, Future<List<T>> Function() load) async {
    if (!enabled) return const [];
    try {
      return await load();
    } on ApiException catch (e) {
      if (e.statusCode == 403) return const [];
      rethrow;
    }
  }

  // -------------------- Documents / invoices ------------------------------

  static Future<DashboardStats> getStats() async {
    if (Session.orgId == null) return const DashboardStats();
    final response = _row(await ApiClient.get('${_orgPath()}/dashboard'));
    final stats = _row(response['stats']);
    return DashboardStats(employees: (stats['employees'] as num?)?.toInt() ?? 0,
        quotes: (stats['quotes'] as num?)?.toInt() ?? 0, invoices: (stats['invoices'] as num?)?.toInt() ?? 0);
  }

  static Future<void> logDocument({required String kind, required String reference, required String recipient, required double total}) async {
    final item = LineItem(description: 'Total', quantity: 1, unitPrice: total);
    await createDocument(Document(orgId: _orgId(), kind: kind, reference: reference, clientName: recipient, items: [item]));
  }

  static Future<List<Document>> listDocuments(String kind) async =>
      _rows(await ApiClient.get('${_orgPath()}/documents', query: {'kind': kind})).map(Document.fromRow).toList();
  static Future<Document?> getDocument(int id) async {
    try {
      return Document.fromRow(_row(await ApiClient.get('${_orgPath()}/documents/$id')));
    } on ApiException catch (e) {
      if (e.statusCode == 404) return null;
      rethrow;
    }
  }
  static Future<Document> createDocument(Document value) async =>
      Document.fromRow(_row(await ApiClient.post('${_orgPath()}/documents', body: _documentPayload(value))));
  static Future<Document> updateDocument(Document value) async =>
      Document.fromRow(_row(await ApiClient.put('${_orgPath()}/documents/${value.id}', body: _documentPayload(value))));
  static Future<void> updateDocumentStatus(int id, DocumentStatus status) async =>
      ApiClient.patch('${_orgPath()}/documents/$id/status', body: {'status': status.dbValue});
  static Future<DocumentTransitions> getDocumentTransitions(int id) async =>
      DocumentTransitions.fromJson(_row(await ApiClient.get('${_orgPath()}/documents/$id/transitions')));
  static Future<Document> uploadDocumentPdf(int id, List<int> bytes, String filename) async =>
      Document.fromRow(_row(await ApiClient.upload('${_orgPath()}/documents/$id/pdf', bytes: Uint8List.fromList(bytes), filename: filename, contentType: 'application/pdf')));
  static Future<Uint8List> downloadDocumentPdf(int id) => ApiClient.download('${_orgPath()}/documents/$id/pdf');

  static InvoiceSummary computeInvoiceSummary(List<Document> invoices) {
    final now = DateTime.now();
    final today = DateTime(now.year, now.month, now.day);
    final in30 = today.add(const Duration(days: 30));
    double outstanding = 0, dueToday = 0, due30 = 0, overdue = 0, totalDays = 0;
    var paidCount = 0;
    for (final invoice in invoices) {
      if (invoice.status != DocumentStatus.paid &&
          invoice.status != DocumentStatus.draft &&
          invoice.status != DocumentStatus.voided) {
        outstanding += invoice.balanceDue;
        final due = invoice.dueDate;
        if (due != null) {
          final date = DateTime(due.year, due.month, due.day);
          if (date.isBefore(today)) {
            overdue += invoice.balanceDue;
          } else if (date.isAtSameMomentAs(today)) {
            dueToday += invoice.balanceDue;
          } else if (!date.isAfter(in30)) {
            due30 += invoice.balanceDue;
          }
        }
      }
      if (invoice.status == DocumentStatus.paid) {
        final days = invoice.updatedAt.difference(invoice.issueDate).inDays;
        if (days >= 0) { totalDays += days; paidCount++; }
      }
    }
    return InvoiceSummary(totalOutstanding: outstanding, dueToday: dueToday, dueWithin30Days: due30,
        overdue: overdue, avgDaysToPay: paidCount == 0 ? 0 : totalDays / paidCount);
  }

  static Future<void> recordPayment({
    required int invoiceId,
    required double amount,
    required DateTime date,
    required String method,
    required String notes,
    Map<String, dynamic> metaJson = const {},
  }) async {
    await ApiClient.post('${_orgPath()}/invoices/$invoiceId/payments', body: {
      'amount': amount,
      'payment_date': date.toIso8601String(),
      'method': method,
      'notes': notes,
      'meta_json': metaJson,
    });
  }
  static Future<List<InvoicePayment>> getPaymentsForInvoice(int invoiceId) async =>
      _rows(await ApiClient.get('${_orgPath()}/invoices/$invoiceId/payments')).map(InvoicePayment.fromRow).toList();
  static Future<void> deletePayment(int paymentId) => ApiClient.delete('${_orgPath()}/payments/$paymentId');
  static Future<List<Map<String, dynamic>>> getAllPayments() async => _rows(await ApiClient.get('${_orgPath()}/payments'));

  // -------------------- Members / letters ---------------------------------

  static Future<List<OrgMember>> listMembers() async =>
      _rows(await ApiClient.get('${_orgPath()}/members')).map(OrgMember.fromRow).toList();
  // -------------------- Atomic Workflows ----------------------------------

  static Future<Map<String, dynamic>> createMilestoneInvoice({
    required int projectId,
    required int milestoneId,
    required Document invoice,
  }) async {
    final payload = _documentPayload(invoice);
    return _row(await ApiClient.post(
      '${_orgPath()}/projects/$projectId/milestones/$milestoneId/invoice',
      body: payload,
    ));
  }

  static Future<Map<String, dynamic>> claimRetentionRelease({
    required int invoiceId,
    required Document releaseInvoice,
  }) async {
    final payload = _documentPayload(releaseInvoice);
    return _row(await ApiClient.post(
      '${_orgPath()}/invoices/$invoiceId/retention-release',
      body: payload,
    ));
  }

  static Future<Map<String, dynamic>> convertQuoteToInvoice({
    required int quoteId,
    required Document invoice,
  }) async {
    final payload = _documentPayload(invoice);
    return _row(await ApiClient.post(
      '${_orgPath()}/quotes/$quoteId/convert-to-invoice',
      body: payload,
    ));
  }

  static Future<Map<String, dynamic>> convertQuoteToProject(int quoteId) async =>
      _row(await ApiClient.post('${_orgPath()}/quotes/$quoteId/create-project'));
  static Future<List<LetterRecord>> listLetters() async => _rows(await ApiClient.get('${_orgPath()}/letters')).map(LetterRecord.fromRow).toList();
  static Future<void> deleteLetter(int id) => ApiClient.delete('${_orgPath()}/letters/$id');
  static Future<Uint8List> downloadLetterPdf(int id) => ApiClient.download('${_orgPath()}/letters/$id/pdf');
  static Future<LetterRecord> uploadLetter({required LetterRecord letter, required List<int> pdfBytes, required String filename}) async {
    final metadata = jsonEncode({
      'employee_id': letter.employeeId, 'candidate_name': letter.candidateName, 'letter_type': letter.letterType,
      'issue_date': letter.issueDate.toIso8601String(), 'subject': letter.subject, 'signatory_name': letter.signatoryName,
      'signatory_title': letter.signatoryTitle, 'details': letter.details, 'meta_json': letter.metaMap,
    });
    return LetterRecord.fromRow(_row(await ApiClient.upload('${_orgPath()}/letters', bytes: Uint8List.fromList(pdfBytes),
        filename: filename, contentType: 'application/pdf', fields: {'metadata': metadata})));
  }

  // -------------------- Projects ------------------------------------------

  static Future<Project> saveProject(Project value) async => Project.fromRow(value.id == null
      ? _row(await ApiClient.post('${_orgPath()}/projects', body: _projectPayload(value)))
      : _row(await ApiClient.put('${_orgPath()}/projects/${value.id}', body: _projectPayload(value))));
  static Future<List<Project>> listProjects() async => _rows(await ApiClient.get('${_orgPath()}/projects')).map(Project.fromRow).toList();
  static Future<List<Project>> listProjectsForClient(int clientId) async => _rows(await ApiClient.get('${_orgPath()}/projects', query: {'client_id': '$clientId'})).map(Project.fromRow).toList();
  static Future<Project?> getProject(int id) async {
    try { return Project.fromRow(_row(await ApiClient.get('${_orgPath()}/projects/$id'))); }
    on ApiException catch (e) { if (e.statusCode == 404) return null; rethrow; }
  }
  static Future<void> deleteProject(int id) => ApiClient.delete('${_orgPath()}/projects/$id');
  static Future<ProjectMilestone> saveMilestone(ProjectMilestone value) async => ProjectMilestone.fromRow(value.id == null
      ? _row(await ApiClient.post('${_orgPath()}/projects/${value.projectId}/milestones', body: _milestonePayload(value)))
      : _row(await ApiClient.put('${_orgPath()}/projects/${value.projectId}/milestones/${value.id}', body: _milestonePayload(value))));
  static Future<List<ProjectMilestone>> listMilestones(int projectId) async => _rows(await ApiClient.get('${_orgPath()}/projects/$projectId/milestones')).map(ProjectMilestone.fromRow).toList();
  static Future<void> deleteMilestone(int id) => ApiClient.delete('${_orgPath()}/milestones/$id');
  static Future<ProjectExpense> saveExpense(ProjectExpense value) async => ProjectExpense.fromRow(value.id == null
      ? _row(await ApiClient.post('${_orgPath()}/projects/${value.projectId}/expenses', body: _expensePayload(value)))
      : _row(await ApiClient.put('${_orgPath()}/projects/${value.projectId}/expenses/${value.id}', body: _expensePayload(value))));
  static Future<List<ProjectExpense>> listExpenses(int projectId) async => _rows(await ApiClient.get('${_orgPath()}/projects/$projectId/expenses')).map(ProjectExpense.fromRow).toList();
  static Future<void> deleteExpense(int id) => ApiClient.delete('${_orgPath()}/expenses/$id');
  static Future<ProjectProfitability> getProjectProfitability(int projectId) async {
    final row = _row(await ApiClient.get('${_orgPath()}/projects/$projectId/profitability'));
    return ProjectProfitability.fromMap(row);
  }
  static Future<PortfolioProfitabilitySummary> getPortfolioProfitability() async {
    final row = _row(await ApiClient.get('${_orgPath()}/projects/profitability-summary'));
    return PortfolioProfitabilitySummary.fromMap(row);
  }
  static Future<Map<String, dynamic>> getDashboard() async => _row(await ApiClient.get('${_orgPath()}/dashboard'));
  static Future<double> getTotalExpenses() async => ((_row(await ApiClient.get('${_orgPath()}/dashboard'))['total_expenses'] as num?) ?? 0).toDouble();
  static Future<List<Document>> getUpcomingRetentions() async => _rows(_row(await ApiClient.get('${_orgPath()}/dashboard'))['upcoming_retentions']).map(Document.fromRow).toList();
  static Future<List<Map<String, dynamic>>> getProjectsProfitabilitySummary() async => _rows(_row(await ApiClient.get('${_orgPath()}/dashboard'))['projects_profitability']);

  // -------------------- Members / Team -------------------------------------


  static Future<OrgMember> addMember({
    required String displayName,
    required String email,
    String password = '',
    String role = 'member',
    bool createHrEmployee = true,
    String department = '',
    String employeeRole = '',
    double salary = 0,
  }) async {
    final payload = {
      'display_name': displayName,
      'email': email,
      'password': password,
      'role': role,
      'create_hr_employee': createHrEmployee,
      'department': department,
      'employee_role': employeeRole,
      'salary': salary,
    };
    final res = _row(await ApiClient.post('${_orgPath()}/members', body: payload));
    return OrgMember.fromRow(res);
  }

  static Future<void> updateMemberRole(int userId, String role) async =>
      ApiClient.put('${_orgPath()}/members/$userId/role', body: {'role': role});

  static Future<String> resetMemberPassword(int userId, {String password = ''}) async {
    final res = _row(await ApiClient.put('${_orgPath()}/members/$userId/password', body: {'password': password}));
    return res['new_password'] as String;
  }

  static Future<void> removeMember(int userId) async =>
      ApiClient.delete('${_orgPath()}/members/$userId');
}

