// Models and payload rules behind the Phase 12/13 screens: automation drafts, API keys, deleted organizations,
// and the rule that a masked employee record never writes its placeholders back.
import 'package:flutter_test/flutter_test.dart';

import 'package:business_saas/models/models.dart';
import 'package:business_saas/services/database.dart';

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
}
