import 'dart:convert';

class LineItem {
  String description;
  double quantity;
  double unitPrice;
  LineItem({this.description = '', this.quantity = 1, this.unitPrice = 0});
  double get total => quantity * unitPrice;
}

class Quote {
  String clientName, clientEmail, clientAddress, notes;
  double taxPercent;
  List<LineItem> items;
  Quote({
    this.clientName = '', this.clientEmail = '', this.clientAddress = '',
    this.notes = '', this.taxPercent = 0, List<LineItem>? items,
  }) : items = items ?? [LineItem()];
  double get subtotal => items.fold(0, (s, i) => s + i.total);
  double get tax => subtotal * (taxPercent / 100);
  double get total => subtotal + tax;
}

class Invoice {
  String invoiceNumber, clientName, clientEmail, clientAddress, notes;
  DateTime issueDate, dueDate;
  double taxPercent;
  List<LineItem> items;
  Invoice({
    this.invoiceNumber = '', this.clientName = '', this.clientEmail = '',
    this.clientAddress = '', DateTime? issueDate, DateTime? dueDate,
    this.notes = '', this.taxPercent = 0, List<LineItem>? items,
  })  : issueDate = issueDate ?? DateTime.now(),
        dueDate = dueDate ?? DateTime.now().add(const Duration(days: 15)),
        items = items ?? [LineItem()];
  double get subtotal => items.fold(0, (s, i) => s + i.total);
  double get tax => subtotal * (taxPercent / 100);
  double get total => subtotal + tax;
}

class Employee {
  int? id;
  String name, email, role, department, status;
  String nationality, nationalId, passportNumber;
  double salary;
  DateTime joiningDate;
  DateTime? dateOfBirth;
  DateTime? passportExpiry;

  Employee({
    this.id, this.name = '', this.email = '', this.role = '',
    this.department = '', this.salary = 0, DateTime? joiningDate,
    this.status = 'Active',
    this.nationality = '', this.nationalId = '', this.passportNumber = '',
    this.dateOfBirth, this.passportExpiry,
  }) : joiningDate = joiningDate ?? DateTime.now();

  factory Employee.fromRow(Map<String, dynamic> r) => Employee(
        id: r['id'] as int?,
        name: (r['name'] ?? '') as String,
        email: (r['email'] ?? '') as String,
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
      );

  bool get hasId => passportNumber.isNotEmpty || nationalId.isNotEmpty;

  bool get passportExpiringSoon {
    final exp = passportExpiry;
    if (exp == null) return false;
    return exp.difference(DateTime.now()).inDays <= 90;
  }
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

enum LetterType {
  experience, relieving, recommendation, warning, termination,
  appreciation, promotion, salaryRevision,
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
      };
}

class Organization {
  int? id;
  String slug;
  String name, tagline, industry, address, phone, email, website;
  String taxId, registrationNumber, foundedYear, companySize, logoUrl;
  Organization({
    this.id, this.slug = '',
    this.name = '', this.tagline = '', this.industry = '', this.address = '',
    this.phone = '', this.email = '', this.website = '', this.taxId = '',
    this.registrationNumber = '', this.foundedYear = '', this.companySize = '',
    this.logoUrl = '',
  });

  factory Organization.fromRow(Map<String, dynamic> r) => Organization(
        id: r['id'] as int?,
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
      );

  bool get isSetup => name.trim().isNotEmpty;
  Organization copy() => Organization(
        id: id, slug: slug,
        name: name, tagline: tagline, industry: industry, address: address,
        phone: phone, email: email, website: website, taxId: taxId,
        registrationNumber: registrationNumber, foundedYear: foundedYear,
        companySize: companySize, logoUrl: logoUrl,
      );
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
        id: (r['id'] as int?) ?? 0,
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
  paid;

  String get dbValue => switch (this) {
        DocumentStatus.draft => 'draft',
        DocumentStatus.open => 'open',
        DocumentStatus.pendingApproval => 'pending_approval',
        DocumentStatus.overdue => 'overdue',
        DocumentStatus.partiallyPaid => 'partially_paid',
        DocumentStatus.approved => 'approved',
        DocumentStatus.paid => 'paid',
      };

  String get label => switch (this) {
        DocumentStatus.draft => 'DRAFT',
        DocumentStatus.open => 'OPEN',
        DocumentStatus.pendingApproval => 'PENDING APPROVAL',
        DocumentStatus.overdue => 'OVERDUE',
        DocumentStatus.partiallyPaid => 'PARTIALLY PAID',
        DocumentStatus.approved => 'APPROVED',
        DocumentStatus.paid => 'PAID',
      };

  static DocumentStatus fromDb(String? v) => switch (v) {
        'open' => DocumentStatus.open,
        'pending_approval' => DocumentStatus.pendingApproval,
        'overdue' => DocumentStatus.overdue,
        'partially_paid' => DocumentStatus.partiallyPaid,
        'approved' => DocumentStatus.approved,
        'paid' => DocumentStatus.paid,
        _ => DocumentStatus.draft,
      };
}

// ─────────────────────────────────────────────
//  Persisted document (invoice or quote record)
// ─────────────────────────────────────────────

class Document {
  int? id;
  int orgId;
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
  String? storageKey; // OCI object key
  int? createdByUserId;
  DateTime createdAt;
  DateTime updatedAt;

  Document({
    this.id,
    required this.orgId,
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
    this.storageKey,
    this.createdByUserId,
    DateTime? createdAt,
    DateTime? updatedAt,
  })  : issueDate = issueDate ?? DateTime.now(),
        items = items ?? [],
        createdAt = createdAt ?? DateTime.now(),
        updatedAt = updatedAt ?? DateTime.now();

  double get subtotal => items.fold(0, (s, i) => s + i.total);
  double get tax => subtotal * (taxPercent / 100);
  double get computedTotal => subtotal + tax;

  String get itemsJson {
    return jsonEncode(items
        .map((i) => {
              'description': i.description,
              'quantity': i.quantity,
              'unitPrice': i.unitPrice,
            })
        .toList());
  }

  static List<LineItem> _parseItems(String? json) {
    if (json == null || json.isEmpty || json == '[]') return [];
    try {
      final list = jsonDecode(json) as List;
      return list
          .map((m) => LineItem(
                description: (m['description'] as String?) ?? '',
                quantity: (m['quantity'] as num?)?.toDouble() ?? 1,
                unitPrice: (m['unitPrice'] as num?)?.toDouble() ?? 0,
              ))
          .toList();
    } catch (_) {
      return [];
    }
  }

  factory Document.fromRow(Map<String, dynamic> r) => Document(
        id: r['id'] as int?,
        orgId: (r['org_id'] as int?) ?? 0,
        kind: (r['kind'] ?? 'invoice') as String,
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
        items: Document._parseItems(r['items_json'] as String?),
        total: (r['total'] as num?)?.toDouble() ?? 0,
        balanceDue: (r['balance_due'] as num?)?.toDouble() ?? 0,
        storageKey: r['storage_key'] as String?,
        createdByUserId: r['created_by_user_id'] as int?,
        createdAt:
            DateTime.tryParse(r['created_at']?.toString() ?? '') ?? DateTime.now(),
        updatedAt:
            DateTime.tryParse(r['updated_at']?.toString() ?? '') ?? DateTime.now(),
      );

  Invoice toInvoice() => Invoice(
        invoiceNumber: reference,
        clientName: clientName,
        clientEmail: clientEmail,
        clientAddress: clientAddress,
        issueDate: issueDate,
        dueDate: dueDate ?? issueDate.add(const Duration(days: 15)),
        notes: notes,
        taxPercent: taxPercent,
        items: items.isEmpty ? [LineItem()] : List.from(items),
      );

  Quote toQuote() => Quote(
        clientName: clientName,
        clientEmail: clientEmail,
        clientAddress: clientAddress,
        notes: notes,
        taxPercent: taxPercent,
        items: items.isEmpty ? [LineItem()] : List.from(items),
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
    DateTime? createdAt,
    DateTime? updatedAt,
  })  : createdAt = createdAt ?? DateTime.now(),
        updatedAt = updatedAt ?? DateTime.now();

  factory Client.fromRow(Map<String, dynamic> r) => Client(
        id: r['id'] as int?,
        name: (r['name'] ?? '') as String,
        contactName: (r['contact_name'] ?? '') as String,
        email: (r['email'] ?? '') as String,
        phone: (r['phone'] ?? '') as String,
        address: (r['address'] ?? '') as String,
        industry: (r['industry'] ?? '') as String,
        website: (r['website'] ?? '') as String,
        notes: (r['notes'] ?? '') as String,
        status: (r['status'] ?? 'Active') as String,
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
        id: r['id'] as int?,
        ownerType: (r['owner_type'] ?? '') as String,
        ownerId: (r['owner_id'] as int?) ?? 0,
        filename: (r['filename'] ?? '') as String,
        mimeType: (r['mime_type'] ?? '') as String,
        sizeBytes: (r['size_bytes'] as int?) ?? 0,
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
