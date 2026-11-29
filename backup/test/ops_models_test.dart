// Models and payload rules behind the Phase 12/13 screens: automation drafts, API keys, deleted organizations,
// and the rule that a masked employee record never writes its placeholders back.
import 'package:flutter_test/flutter_test.dart';

import 'package:business_saas/models/models.dart';
import 'package:business_saas/services/api_client.dart';
import 'package:business_saas/utils/money.dart';
import 'package:business_saas/services/database.dart';
import 'package:business_saas/services/session.dart';

void main() {
  group('NotificationDraft', () {
    test('parses a server row and labels its kind', () {
      final d = NotificationDraft.fromRow({
        'id': 4,
        'kind': 'invoice_reminder',
        'title': 'Payment reminder: invoice INV-1 is 7 days overdue',
        'body': 'Hello',
        'recipient': 'buyer@example.com',
        'status': 'pending',
        'entity_type': 'documents',
        'entity_id': 9,
        'created_at': '2026-03-10 09:00:00',
      });
      expect(d.id, 4);
      expect(d.isPending, isTrue);
      expect(d.kindLabel, 'Payment reminder');
      expect(d.entityId, 9);
      expect(d.createdAt, isNotNull);
      expect(d.createdAt!.toUtc(), DateTime.utc(2026, 3, 10, 9));
    });

    test('labels every kind the worker produces and falls back for new ones', () {
      String label(String kind) => NotificationDraft.fromRow({'id': 1, 'kind': kind, 'title': 't'}).kindLabel;
      expect(label('retention_alert'), 'Retention due');
      expect(label('budget_alert'), 'Budget alert');
      expect(label('something_new'), 'Notification');
    });

    test('a decided draft is not pending', () {
      expect(NotificationDraft.fromRow({'id': 1, 'kind': 'x', 'title': 't', 'status': 'approved'}).isPending, isFalse);
    });
  });

  group('ApiKeyInfo', () {
    Map<String, dynamic> row({String? revoked, String? expires, String? key}) => {
          'id': 2,
          'name': 'Invoice assistant',
          'key_prefix': 'rk_live_abcd',
          'scopes': ['clients:read', 'documents:draft'],
          'created_at': '2026-03-01 10:00:00',
          'last_used_at': null,
          'expires_at': expires,
          'revoked_at': revoked,
          if (key != null) 'key': key,
        };

    test('an unexpired, unrevoked key is active and has no secret when listed', () {
      final k = ApiKeyInfo.fromRow(row(expires: '2999-01-01 00:00:00'));
      expect(k.isActive, isTrue);
      expect(k.secret, isNull);
      expect(k.scopes, ['clients:read', 'documents:draft']);
      expect(k.lastUsedAt, isNull);
    });

    test('the plaintext key is only there on the create response', () {
      expect(ApiKeyInfo.fromRow(row(key: 'rk_live_secret')).secret, 'rk_live_secret');
    });

    test('revoked and expired keys are not active', () {
      expect(ApiKeyInfo.fromRow(row(revoked: '2026-03-02 00:00:00')).isActive, isFalse);
      final expired = ApiKeyInfo.fromRow(row(expires: '2001-01-01 00:00:00'));
      expect(expired.isExpired, isTrue);
      expect(expired.isActive, isFalse);
    });
  });

  test('DeletedOrganization reads the purge date', () {
    final o = DeletedOrganization.fromRow({'id': 3, 'slug': 'acme-1', 'name': 'Acme', 'purge_after': '2026-04-09T09:00:00Z'});
    expect(o.slug, 'acme-1');
    expect(o.purgeAfter!.toUtc(), DateTime.utc(2026, 4, 9, 9));
    expect(DeletedOrganization.fromRow({'id': 1, 'slug': 's', 'name': 'n'}).purgeAfter, isNull);
  });

  group('employee personal details', () {
    Map<String, dynamic> row({bool masked = false, bool unavailable = false}) => {
          'id': 5,
          'name': 'Ada',
          'joining_date': '2026-01-01',
          'salary': masked || unavailable ? null : 50000,
          'national_id': masked ? '•••••3210' : (unavailable ? '' : 'ID-9876543210'),
          'passport_number': masked ? '••••4567' : 'P1234567',
          'date_of_birth': masked || unavailable ? null : '1990-05-17',
          if (masked) 'pii_masked': true,
          if (unavailable) 'pii_unavailable': true,
        };

    test('a normal record reads its values and is not hidden', () {
      final e = Employee.fromRow(row());
      expect(e.piiHidden, isFalse);
      expect(e.salary, 50000);
      expect(e.nationalId, 'ID-9876543210');
    });

    test('masked and unreadable records are flagged, and a null salary is zero, not a crash', () {
      final masked = Employee.fromRow(row(masked: true));
      expect(masked.piiMasked, isTrue);
      expect(masked.piiHidden, isTrue);
      expect(masked.salary, 0);
      expect(masked.dateOfBirth, isNull);
      expect(Employee.fromRow(row(unavailable: true)).piiHidden, isTrue);
    });

    test('a normal record sends its personal fields', () {
      final payload = Database.employeePayload(Employee.fromRow(row()));
      expect(payload.keys, containsAll(['salary', 'national_id', 'passport_number', 'date_of_birth']));
      expect(payload['national_id'], 'ID-9876543210');
    });

    test('a masked or unreadable record never writes its placeholders back', () {
      for (final flagged in [row(masked: true), row(unavailable: true)]) {
        final payload = Database.employeePayload(Employee.fromRow(flagged));
        for (final field in ['salary', 'national_id', 'passport_number', 'date_of_birth']) {
          expect(payload.containsKey(field), isFalse, reason: '$field must be left out');
        }
        expect(payload['name'], 'Ada');
        expect(payload.containsKey('passport_expiry'), isTrue);
      }
    });
  });

  group('employee IDs on letters', () {
    Employee masked(int id) => Employee(id: id, name: 'W$id', nationalId: '•••••3210', passportNumber: '••••4567', piiMasked: true);
    Employee plain(int id) => Employee(id: id, name: 'P$id', passportNumber: 'P1234567', nationalId: 'N99');

    tearDown(() => Session.role = null);

    test('the printed ID prefers the passport, falls back to the national ID, and is blank when hidden', () {
      expect(plain(1).documentId, 'P1234567');
      expect(Employee(id: 2, nationalId: 'N99').documentId, 'N99');
      expect(masked(3).documentId, '', reason: 'a masked placeholder must never reach a letter');
      expect(Employee(id: 4, passportNumber: 'X', piiUnavailable: true).documentId, '');
    });

    test('an owner or admin gets the real values for masked workers, in the same order', () async {
      Session.role = 'admin';
      final fetched = <int>[];
      final out = await Database.revealForDocuments([masked(1), plain(2), masked(3)], fetch: (id) async {
        fetched.add(id);
        return Employee(id: id, name: 'W$id', passportNumber: 'REAL$id');
      });
      expect(fetched, [1, 3], reason: 'only masked records are fetched');
      expect(out.map((e) => e.documentId), ['REAL1', 'P1234567', 'REAL3']);
    });

    test('everyone else keeps the masked records and fetches nothing', () async {
      Session.role = 'member';
      var calls = 0;
      final out = await Database.revealForDocuments([masked(1), plain(2)], fetch: (id) async {
        calls++;
        return Employee(id: id);
      });
      expect(calls, 0);
      expect(out.map((e) => e.documentId), ['', 'P1234567']);
      expect(out.where((e) => e.piiHidden).length, 1);
    });
  });

  group('lists that belong to another module', () {
    test('are not requested when the module is off', () async {
      var calls = 0;
      final out = await Database.optionalModuleList<int>(false, () async {
        calls++;
        return [1];
      });
      expect(out, isEmpty);
      expect(calls, 0);
    });

    test('come back as loaded when the module is on', () async {
      expect(await Database.optionalModuleList<int>(true, () async => [1, 2]), [1, 2]);
    });

    test('are empty rather than an error when the server says the module is off (403)', () async {
      final out = await Database.optionalModuleList<int>(true, () async => throw const ApiException(403, 'module off'));
      expect(out, isEmpty);
    });

    test('real failures still surface', () async {
      await expectLater(
        Database.optionalModuleList<int>(true, () async => throw const ApiException(500, 'boom')),
        throwsA(isA<ApiException>().having((e) => e.statusCode, 'status', 500)),
      );
    });
  });

  group('the currency shown on a document', () {
    test('is the symbol it was written with', () {
      final doc = Document(orgId: 1, kind: 'invoice', currencyCode: 'USD', metaJson: {'currency': '€'});
      expect(doc.currency, '€');
    });

    test('falls back to the server-recorded currency for documents created elsewhere', () {
      expect(Document(orgId: 1, kind: 'invoice', currencyCode: 'USD').currency, r'$');
      expect(Document(orgId: 1, kind: 'invoice', currencyCode: 'AED').currency, 'AED');
      expect(Document(orgId: 1, kind: 'invoice').currency, '', reason: 'unsaved: the organization default applies');
    });

    test('every symbol the organization form offers round-trips through its code', () {
      for (final symbol in ['₹', r'$', '€', '£']) {
        expect(symbolForCode(normalizeCurrency(symbol)), symbol);
      }
      expect(symbolForCode('KWD'), 'KWD');
      expect(symbolForCode(null), '');
    });
  });

  group('custom fields on a document', () {
    test('are read from meta_json, trimmed, and incomplete rows are ignored', () {
      final doc = Document(orgId: 1, kind: 'invoice', metaJson: {
        'custom_fields': [
          {'label': ' PO number ', 'value': ' 4521 '},
          {'label': 'Site', 'value': ''},
          {'label': '', 'value': 'orphan'},
          'not a map',
        ],
      });
      expect(doc.customFieldPairs, [('PO number', '4521')]);
    });

    test('a document with none has an empty list', () {
      expect(Document(orgId: 1, kind: 'invoice').customFieldPairs, isEmpty);
    });
  });
}
