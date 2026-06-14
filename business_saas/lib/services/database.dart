import 'package:bcrypt/bcrypt.dart';
import '../config.dart';
import '../models/models.dart';
import 'session.dart';
import 'turso_client.dart';

class Database {
  // -------------------- Migrations --------------------

  /// Idempotent. Runs on every app start. Creates tables and seeds the
  /// super-admin user from Config.users (first run only).
  static Future<void> migrate() async {
    await TursoClient.batch(_ddl);
    await _seedSuperAdmin();
    await _migrateV2();
  }

  /// Adds new columns to documents table. Each ALTER is tried individually
  /// so existing columns (duplicate runs) are silently ignored.
  static Future<void> _migrateV2() async {
    final alters = {
      'status': "ALTER TABLE documents ADD COLUMN status TEXT NOT NULL DEFAULT 'draft'",
      'issue_date': 'ALTER TABLE documents ADD COLUMN issue_date TEXT',
      'due_date': 'ALTER TABLE documents ADD COLUMN due_date TEXT',
      'client_email': "ALTER TABLE documents ADD COLUMN client_email TEXT NOT NULL DEFAULT ''",
      'client_address': "ALTER TABLE documents ADD COLUMN client_address TEXT NOT NULL DEFAULT ''",
      'notes': "ALTER TABLE documents ADD COLUMN notes TEXT NOT NULL DEFAULT ''",
      'tax_percent': 'ALTER TABLE documents ADD COLUMN tax_percent REAL NOT NULL DEFAULT 0',
      'items_json': "ALTER TABLE documents ADD COLUMN items_json TEXT NOT NULL DEFAULT '[]'",
      'balance_due': 'ALTER TABLE documents ADD COLUMN balance_due REAL NOT NULL DEFAULT 0',
      'storage_key': 'ALTER TABLE documents ADD COLUMN storage_key TEXT',
      // Note: SQLite ALTER TABLE cannot use dynamic defaults like datetime('now')
      // updated_at is set explicitly in UPDATE statements
      'updated_at': 'ALTER TABLE documents ADD COLUMN updated_at TEXT',
    };
    for (final entry in alters.entries) {
      try {
        await TursoClient.execute(entry.value);
        // ignore: avoid_print
        print('[DB migrate] Added column: ${entry.key}');
      } catch (e) {
        // Column already exists — safe to ignore.
        // ignore: avoid_print
        print('[DB migrate] Column ${entry.key} already exists (ok): $e');
      }
    }
    // Verify the schema actually has the new columns
    try {
      final rows = await TursoClient.query(
          "SELECT status, issue_date, due_date, items_json FROM documents LIMIT 0");
      // ignore: avoid_print
      print('[DB migrate] v2 verified — documents table has new columns. Rows checked: ${rows.length}');
    } catch (e) {
      // ignore: avoid_print
      print('[DB migrate] WARNING — verification failed: $e');
    }
  }

  static const List<String> _ddl = [
    // Identity
    '''
    CREATE TABLE IF NOT EXISTS users (
      id              INTEGER PRIMARY KEY AUTOINCREMENT,
      username        TEXT NOT NULL UNIQUE COLLATE NOCASE,
      email           TEXT COLLATE NOCASE,
      display_name    TEXT NOT NULL DEFAULT '',
      password_hash   TEXT NOT NULL,
      is_super_admin  INTEGER NOT NULL DEFAULT 0,
      status          TEXT NOT NULL DEFAULT 'active',
      default_org_id  INTEGER,
      last_login_at   TEXT,
      created_at      TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at      TEXT NOT NULL DEFAULT (datetime('now'))
    )
    ''',
    // Tenants
    '''
    CREATE TABLE IF NOT EXISTS orgs (
      id                  INTEGER PRIMARY KEY AUTOINCREMENT,
      slug                TEXT NOT NULL UNIQUE COLLATE NOCASE,
      name                TEXT NOT NULL,
      tagline             TEXT, industry TEXT, address TEXT,
      phone TEXT, email TEXT, website TEXT,
      tax_id TEXT, registration_number TEXT,
      founded_year TEXT, company_size TEXT, logo_url TEXT,
      status              TEXT NOT NULL DEFAULT 'active',
      created_by_user_id  INTEGER,
      created_at          TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at          TEXT NOT NULL DEFAULT (datetime('now'))
    )
    ''',
    // Membership
    '''
    CREATE TABLE IF NOT EXISTS org_members (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      org_id      INTEGER NOT NULL,
      user_id     INTEGER NOT NULL,
      role        TEXT NOT NULL CHECK(role IN ('owner','admin','member','viewer')),
      invited_by  INTEGER,
      joined_at   TEXT NOT NULL DEFAULT (datetime('now')),
      UNIQUE(org_id, user_id)
    )
    ''',
    'CREATE INDEX IF NOT EXISTS idx_org_members_user ON org_members(user_id)',
    'CREATE INDEX IF NOT EXISTS idx_org_members_org  ON org_members(org_id)',

    // Tenant data
    '''
    CREATE TABLE IF NOT EXISTS employees (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      org_id INTEGER NOT NULL,
      name TEXT NOT NULL, email TEXT, role TEXT, department TEXT,
      salary REAL, joining_date TEXT, status TEXT DEFAULT 'Active',
      date_of_birth TEXT, nationality TEXT,
      national_id TEXT, passport_number TEXT, passport_expiry TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    )
    ''',
    'CREATE INDEX IF NOT EXISTS idx_employees_org ON employees(org_id)',
    '''
    CREATE TABLE IF NOT EXISTS documents (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      org_id INTEGER NOT NULL,
      kind TEXT NOT NULL CHECK(kind IN ('quote','invoice')),
      reference TEXT, recipient TEXT, total REAL,
      created_by_user_id INTEGER,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    )
    ''',
    'CREATE INDEX IF NOT EXISTS idx_documents_org_kind ON documents(org_id, kind)',
    '''
    CREATE TABLE IF NOT EXISTS attachments (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      org_id INTEGER NOT NULL,
      owner_type TEXT NOT NULL,
      owner_id INTEGER NOT NULL,
      filename TEXT, mime_type TEXT, size_bytes INTEGER,
      bytes BLOB,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    )
    ''',
    'CREATE INDEX IF NOT EXISTS idx_attachments_owner ON attachments(org_id, owner_type, owner_id)',
    '''
    CREATE TABLE IF NOT EXISTS clients (
      id            INTEGER PRIMARY KEY AUTOINCREMENT,
      org_id        INTEGER NOT NULL,
      name          TEXT NOT NULL,
      contact_name  TEXT NOT NULL DEFAULT '',
      email         TEXT NOT NULL DEFAULT '',
      phone         TEXT NOT NULL DEFAULT '',
      address       TEXT NOT NULL DEFAULT '',
      industry      TEXT NOT NULL DEFAULT '',
      website       TEXT NOT NULL DEFAULT '',
      notes         TEXT NOT NULL DEFAULT '',
      status        TEXT NOT NULL DEFAULT 'Active',
      created_at    TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at    TEXT NOT NULL DEFAULT (datetime('now'))
    )
    ''',
    'CREATE INDEX IF NOT EXISTS idx_clients_org ON clients(org_id)',
  ];

  static Future<void> _seedSuperAdmin() async {
    final rows = await TursoClient.query('SELECT COUNT(*) AS n FROM users');
    final count = (rows.first['n'] as int?) ?? 0;
    if (count > 0) return;
    if (Config.users.isEmpty) return;
    final seed = Config.users.first;
    final hash = BCrypt.hashpw(seed.password, BCrypt.gensalt());
    await TursoClient.execute('''
      INSERT INTO users (username, email, display_name, password_hash, is_super_admin)
      VALUES (?, ?, ?, ?, 1)
    ''', [seed.username, seed.email, seed.displayName, hash]);
  }

  // -------------------- Auth helpers --------------------

  /// Returns AuthUser if credentials match an active user; null otherwise.
  static Future<AuthUser?> authenticate(String username, String password) async {
    final rows = await TursoClient.query('''
      SELECT id, username, display_name, email, password_hash, is_super_admin, status
        FROM users WHERE username = ? COLLATE NOCASE LIMIT 1
    ''', [username.trim()]);
    if (rows.isEmpty) return null;
    final r = rows.first;
    if ((r['status'] as String?) != 'active') return null;
    final hash = (r['password_hash'] as String?) ?? '';
    if (hash.isEmpty) return null;
    if (!BCrypt.checkpw(password, hash)) return null;
    final user = AuthUser(
      id: r['id'] as int,
      username: (r['username'] ?? '') as String,
      displayName: (r['display_name'] ?? '') as String,
      email: (r['email'] ?? '') as String,
      isSuperAdmin: ((r['is_super_admin'] as int?) ?? 0) == 1,
    );
    await TursoClient.execute(
        'UPDATE users SET last_login_at = datetime(\'now\') WHERE id = ?', [user.id]);
    return user;
  }

  /// Orgs this user is a member of.
  static Future<List<OrgRef>> listOrgsForUser(int userId) async {
    final rows = await TursoClient.query('''
      SELECT o.id, o.slug, o.name, m.role
        FROM org_members m
        JOIN orgs o ON o.id = m.org_id
       WHERE m.user_id = ? AND o.status = 'active'
       ORDER BY o.name
    ''', [userId]);
    return rows.map(OrgRef.fromRow).toList();
  }

  // -------------------- Orgs --------------------

  static Future<Organization> createOrg({
    required int ownerUserId,
    required Organization o,
  }) async {
    final slug = _slugify(o.name);
    final (_, id) = await TursoClient.execute('''
      INSERT INTO orgs
        (slug, name, tagline, industry, address, phone, email, website,
         tax_id, registration_number, founded_year, company_size, logo_url,
         created_by_user_id)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ''', [
      slug, o.name, o.tagline, o.industry, o.address, o.phone, o.email,
      o.website, o.taxId, o.registrationNumber, o.foundedYear, o.companySize,
      o.logoUrl, ownerUserId,
    ]);
    await TursoClient.execute('''
      INSERT INTO org_members (org_id, user_id, role, invited_by)
      VALUES (?, ?, 'owner', ?)
    ''', [id, ownerUserId, ownerUserId]);
    // Set as default if user has none yet
    await TursoClient.execute('''
      UPDATE users SET default_org_id = ?
        WHERE id = ? AND default_org_id IS NULL
    ''', [id, ownerUserId]);
    o.id = id;
    o.slug = slug;
    return o;
  }

  static Future<Organization?> getOrganization() async {
    final orgId = Session.orgId;
    if (orgId == null) return null;
    final rows = await TursoClient.query(
        'SELECT * FROM orgs WHERE id = ? LIMIT 1', [orgId]);
    if (rows.isEmpty) return null;
    return Organization.fromRow(rows.first);
  }

  static Future<Organization> saveOrganization(Organization o) async {
    final orgId = Session.requireOrgId();
    await TursoClient.execute('''
      UPDATE orgs
         SET name=?, tagline=?, industry=?, address=?, phone=?, email=?,
             website=?, tax_id=?, registration_number=?, founded_year=?,
             company_size=?, logo_url=?, updated_at=datetime('now')
       WHERE id = ?
    ''', [
      o.name, o.tagline, o.industry, o.address, o.phone, o.email,
      o.website, o.taxId, o.registrationNumber, o.foundedYear,
      o.companySize, o.logoUrl, orgId,
    ]);
    return (await getOrganization())!;
  }

  // -------------------- Employees --------------------

  static Future<List<Employee>> listEmployees() async {
    final orgId = Session.requireOrgId();
    final rows = await TursoClient.query(
        'SELECT * FROM employees WHERE org_id = ? ORDER BY created_at DESC, id DESC',
        [orgId]);
    return rows.map(Employee.fromRow).toList();
  }

  static Future<Employee> createEmployee(Employee e) async {
    final orgId = Session.requireOrgId();
    final (_, id) = await TursoClient.execute('''
      INSERT INTO employees
        (org_id, name, email, role, department, salary, joining_date, status,
         date_of_birth, nationality, national_id, passport_number, passport_expiry)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ''', [
      orgId, e.name, e.email, e.role, e.department, e.salary,
      e.joiningDate.toIso8601String(), e.status,
      e.dateOfBirth?.toIso8601String(), e.nationality, e.nationalId,
      e.passportNumber, e.passportExpiry?.toIso8601String(),
    ]);
    e.id = id;
    return e;
  }

  static Future<Employee> updateEmployee(Employee e) async {
    final orgId = Session.requireOrgId();
    await TursoClient.execute('''
      UPDATE employees
         SET name=?, email=?, role=?, department=?, salary=?,
             joining_date=?, status=?,
             date_of_birth=?, nationality=?, national_id=?,
             passport_number=?, passport_expiry=?,
             updated_at=datetime('now')
       WHERE org_id = ? AND id = ?
    ''', [
      e.name, e.email, e.role, e.department, e.salary,
      e.joiningDate.toIso8601String(), e.status,
      e.dateOfBirth?.toIso8601String(), e.nationality, e.nationalId,
      e.passportNumber, e.passportExpiry?.toIso8601String(),
      orgId, e.id,
    ]);
    return e;
  }

  static Future<void> deleteEmployee(int id) async {
    final orgId = Session.requireOrgId();
    // Explicitly cascade attachments (libSQL HTTP API doesn't enforce FKs).
    await TursoClient.execute('''
      DELETE FROM attachments
       WHERE org_id = ? AND owner_type = 'employee' AND owner_id = ?
    ''', [orgId, id]);
    await TursoClient.execute(
        'DELETE FROM employees WHERE org_id = ? AND id = ?', [orgId, id]);
  }

  // -------------------- Dashboard / Documents --------------------

  static Future<DashboardStats> getStats() async {
    final orgId = Session.orgId;
    if (orgId == null) return const DashboardStats();
    try {
      final rows = await TursoClient.query('''
        SELECT
          (SELECT COUNT(*) FROM employees WHERE org_id = ?1)                      AS employees,
          (SELECT COUNT(*) FROM documents WHERE org_id = ?1 AND kind = 'quote')   AS quotes,
          (SELECT COUNT(*) FROM documents WHERE org_id = ?1 AND kind = 'invoice') AS invoices
      ''', [orgId]);
      if (rows.isEmpty) return const DashboardStats();
      final r = rows.first;
      return DashboardStats(
        employees: (r['employees'] as int?) ?? 0,
        quotes: (r['quotes'] as int?) ?? 0,
        invoices: (r['invoices'] as int?) ?? 0,
      );
    } catch (_) {
      return const DashboardStats();
    }
  }

  static Future<void> logDocument({
    required String kind,
    required String reference,
    required String recipient,
    required double total,
  }) async {
    final orgId = Session.orgId;
    if (orgId == null) return;
    try {
      await TursoClient.execute('''
        INSERT INTO documents (org_id, kind, reference, recipient, total, created_by_user_id)
        VALUES (?, ?, ?, ?, ?, ?)
      ''', [orgId, kind, reference, recipient, total, Session.user?.id]);
    } catch (_) {}
  }

  // -------------------- Documents (full CRUD) --------------------

  static Future<List<Document>> listDocuments(String kind) async {
    final orgId = Session.requireOrgId();
    final rows = await TursoClient.query('''
      SELECT * FROM documents
       WHERE org_id = ? AND kind = ?
       ORDER BY created_at DESC, id DESC
    ''', [orgId, kind]);
    return rows.map(Document.fromRow).toList();
  }

  static Future<Document?> getDocument(int id) async {
    final orgId = Session.requireOrgId();
    final rows = await TursoClient.query('''
      SELECT * FROM documents WHERE org_id = ? AND id = ? LIMIT 1
    ''', [orgId, id]);
    if (rows.isEmpty) return null;
    return Document.fromRow(rows.first);
  }

  static Future<Document> createDocument(Document doc) async {
    final orgId = Session.requireOrgId();
    final total = doc.computedTotal;
    final (_, id) = await TursoClient.execute('''
      INSERT INTO documents
        (org_id, kind, reference, recipient, client_email, client_address,
         status, issue_date, due_date, notes, tax_percent, items_json,
         total, balance_due, storage_key, created_by_user_id)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ''', [
      orgId, doc.kind, doc.reference, doc.clientName, doc.clientEmail,
      doc.clientAddress, doc.status.dbValue,
      doc.issueDate.toIso8601String(),
      doc.dueDate?.toIso8601String(),
      doc.notes, doc.taxPercent, doc.itemsJson,
      total, total, // balance_due starts = total
      doc.storageKey,
      Session.user?.id,
    ]);
    doc.id = id;
    doc.total = total;
    doc.balanceDue = total;
    return doc;
  }

  static Future<Document> updateDocument(Document doc) async {
    final orgId = Session.requireOrgId();
    final total = doc.computedTotal;
    await TursoClient.execute('''
      UPDATE documents
         SET reference=?, recipient=?, client_email=?, client_address=?,
             status=?, issue_date=?, due_date=?, notes=?, tax_percent=?,
             items_json=?, total=?, balance_due=?, storage_key=?,
             updated_at=datetime('now')
       WHERE org_id = ? AND id = ?
    ''', [
      doc.reference, doc.clientName, doc.clientEmail, doc.clientAddress,
      doc.status.dbValue,
      doc.issueDate.toIso8601String(),
      doc.dueDate?.toIso8601String(),
      doc.notes, doc.taxPercent, doc.itemsJson,
      total, doc.balanceDue, doc.storageKey,
      orgId, doc.id,
    ]);
    doc.total = total;
    return doc;
  }

  static Future<void> updateDocumentStatus(int id, DocumentStatus status) async {
    final orgId = Session.requireOrgId();
    await TursoClient.execute('''
      UPDATE documents
         SET status=?, updated_at=datetime('now')
       WHERE org_id = ? AND id = ?
    ''', [status.dbValue, orgId, id]);
  }

  /// Compute invoice payment summary from an already-loaded list (synchronous).
  static InvoiceSummary computeInvoiceSummary(List<Document> invoices) {
    final now = DateTime.now();
    final today = DateTime(now.year, now.month, now.day);
    final in30 = today.add(const Duration(days: 30));
    double outstanding = 0, dueToday = 0, due30 = 0, overdue = 0;
    int paidCount = 0;
    double totalDays = 0;

    for (final inv in invoices) {
      final isOpen = inv.status != DocumentStatus.paid &&
          inv.status != DocumentStatus.draft;
      if (isOpen) {
        outstanding += inv.balanceDue;
        final dd = inv.dueDate;
        if (dd != null) {
          final due = DateTime(dd.year, dd.month, dd.day);
          if (due.isBefore(today)) {
            overdue += inv.balanceDue;
          } else if (due.isAtSameMomentAs(today)) {
            dueToday += inv.balanceDue;
          } else if (!due.isAfter(in30)) {
            due30 += inv.balanceDue;
          }
        }
      }
      if (inv.status == DocumentStatus.paid) {
        final days = inv.updatedAt.difference(inv.issueDate).inDays;
        if (days >= 0) {
          totalDays += days;
          paidCount++;
        }
      }
    }
    return InvoiceSummary(
      totalOutstanding: outstanding,
      dueToday: dueToday,
      dueWithin30Days: due30,
      overdue: overdue,
      avgDaysToPay: paidCount > 0 ? totalDays / paidCount : 0,
    );
  }

  // -------------------- Clients --------------------

  static Future<List<Client>> listClients() async {
    final orgId = Session.requireOrgId();
    final rows = await TursoClient.query(
        'SELECT * FROM clients WHERE org_id = ? ORDER BY name ASC',
        [orgId]);
    return rows.map(Client.fromRow).toList();
  }

  static Future<Client> createClient(Client c) async {
    final orgId = Session.requireOrgId();
    final (_, id) = await TursoClient.execute('''
      INSERT INTO clients
        (org_id, name, contact_name, email, phone, address, industry, website, notes, status)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ''', [
      orgId, c.name, c.contactName, c.email, c.phone,
      c.address, c.industry, c.website, c.notes, c.status,
    ]);
    c.id = id;
    return c;
  }

  static Future<Client> updateClient(Client c) async {
    final orgId = Session.requireOrgId();
    await TursoClient.execute('''
      UPDATE clients
         SET name=?, contact_name=?, email=?, phone=?, address=?,
             industry=?, website=?, notes=?, status=?,
             updated_at=datetime('now')
       WHERE org_id = ? AND id = ?
    ''', [
      c.name, c.contactName, c.email, c.phone, c.address,
      c.industry, c.website, c.notes, c.status,
      orgId, c.id,
    ]);
    return c;
  }

  static Future<void> deleteClient(int id) async {
    final orgId = Session.requireOrgId();
    await TursoClient.execute(
        'DELETE FROM clients WHERE org_id = ? AND id = ?', [orgId, id]);
  }

  // -------------------- Members --------------------

  static Future<List<Map<String, dynamic>>> listMembers(int orgId) async {
    return TursoClient.query('''
      SELECT u.id, u.username, u.display_name, u.email, m.role, m.joined_at
        FROM org_members m JOIN users u ON u.id = m.user_id
       WHERE m.org_id = ? ORDER BY m.joined_at
    ''', [orgId]);
  }

  /// Invite-only: creates a user + membership in two statements.
  static Future<int> inviteUser({
    required int orgId,
    required String username,
    required String email,
    required String displayName,
    required String password,
    required String role,
    required int invitedBy,
  }) async {
    final hash = BCrypt.hashpw(password, BCrypt.gensalt());
    final (_, userId) = await TursoClient.execute('''
      INSERT INTO users (username, email, display_name, password_hash)
      VALUES (?, ?, ?, ?)
    ''', [username, email, displayName, hash]);
    await TursoClient.execute('''
      INSERT INTO org_members (org_id, user_id, role, invited_by)
      VALUES (?, ?, ?, ?)
    ''', [orgId, userId, role, invitedBy]);
    return userId!;
  }

  // -------------------- helpers --------------------

  static String _slugify(String name) {
    final base = name
        .toLowerCase()
        .replaceAll(RegExp(r'[^a-z0-9]+'), '-')
        .replaceAll(RegExp(r'^-+|-+$'), '');
    final suffix = DateTime.now().millisecondsSinceEpoch.toRadixString(36);
    return base.isEmpty ? 'org-$suffix' : '$base-$suffix';
  }
}
