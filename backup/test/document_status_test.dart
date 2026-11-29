import 'package:business_saas/models/models.dart';
import 'package:flutter_test/flutter_test.dart';

void main() {
  group('DocumentStatus', () {
    test('every status round-trips through its database value', () {
      for (final status in DocumentStatus.values) {
        expect(DocumentStatus.fromDb(status.dbValue), status, reason: status.name);
      }
    });

    test('void and rejected use the backend spellings', () {
      expect(DocumentStatus.voided.dbValue, 'void');
      expect(DocumentStatus.rejected.dbValue, 'rejected');
      expect(DocumentStatus.fromDb('void'), DocumentStatus.voided);
      expect(DocumentStatus.fromDb('rejected'), DocumentStatus.rejected);
    });

    test('every status has a distinct label', () {
      final labels = DocumentStatus.values.map((s) => s.label).toSet();
      expect(labels.length, DocumentStatus.values.length);
      expect(DocumentStatus.voided.label, 'VOID');
    });
  });

  group('DocumentTransitions.fromJson', () {
    test('parses what the server returns', () {
      final t = DocumentTransitions.fromJson({
        'kind': 'invoice',
        'status': 'approved',
        'allowed': ['overdue', 'void'],
        'money_locked': true,
        'can_record_payment': true,
      });
      expect(t.status, DocumentStatus.approved);
      expect(t.allowed, [DocumentStatus.overdue, DocumentStatus.voided]);
      expect(t.moneyLocked, isTrue);
      expect(t.canRecordPayment, isTrue);
    });

    test('a payment-driven invoice has nothing to change', () {
      final t = DocumentTransitions.fromJson({
        'kind': 'invoice',
        'status': 'partially_paid',
        'allowed': <String>[],
        'money_locked': true,
        'can_record_payment': true,
      });
      expect(t.allowed, isEmpty);
    });

    test('missing fields fall back safely', () {
      final t = DocumentTransitions.fromJson({'status': 'draft'});
      expect(t.allowed, isEmpty);
      expect(t.moneyLocked, isFalse);
      expect(t.canRecordPayment, isFalse);
    });
  });
}
