// The local draft safety net: converting an invoice to JSON and back, and storing it on the device.
import 'dart:convert';

import 'package:flutter_test/flutter_test.dart';
import 'package:shared_preferences/shared_preferences.dart';

import 'package:business_saas/models/models.dart';
import 'package:business_saas/services/draft_store.dart';

Document _full() => Document(
      id: 7,
      orgId: 1,
      clientId: 11,
      projectId: 3,
      kind: 'invoice',
      reference: 'INV-0007',
      clientName: 'Globex Ltd',
      clientEmail: 'ap@globex.test',
      clientAddress: '1 Main St',
      status: DocumentStatus.pendingApproval,
      issueDate: DateTime.utc(2026, 3, 1),
      dueDate: DateTime.utc(2026, 3, 31),
      notes: 'Thanks',
      taxPercent: 5,
      items: [LineItem(description: 'Survey', quantity: 2.5, unitPrice: 100, type: LineItemType.flatFee)],
      project: 'Tower A',
      paymentTerms: 'Net 30',
      bankDetails: 'IBAN 1',
      subject: 'Phase 2',
      metaJson: {'currency': '€', 'custom_fields': [{'label': 'PO', 'value': '4521'}]},
      isCustomTable: true,
      customTable: CustomTable(
        headers: ['Item', 'Qty', 'Rate', 'Amount'],
        rows: [['Wall', '2', '50', ''], ['Section', '<<', '<<', '<<']],
        amountColumnIndex: 3,
        quantityColumnIndex: 1,
        rateColumnIndex: 2,
      ),
      additionalTables: [
        CustomTable(headers: ['A', 'B'], rows: [['x', '1']], amountColumnIndex: 1),
      ],
      retentionPercent: 10,
      retentionReleaseDate: DateTime.utc(2027, 3, 1),
      discountValue: 3,
      discountIsPercent: false,
      shippingCharges: 4,
      adjustment: -2,
      roundOff: 0.5,
      currencyCode: 'EUR',
      storageKey: 'a/b.pdf',
    );

void main() {
  setUp(() => SharedPreferences.setMockInitialValues({}));

  group('invoice to JSON and back', () {
    test('nothing the form edits is lost, including both tables and the extra fields', () {
      final original = _full();
      final copy = Document.fromDraftJson(jsonDecode(jsonEncode(original.toDraftJson())) as Map<String, dynamic>);
      // Comparing the JSON of both is the strictest check: every field the draft carries must survive the trip.
      expect(jsonEncode(copy.toDraftJson()), jsonEncode(original.toDraftJson()));
      expect(copy.id, 7);
      expect(copy.status, DocumentStatus.pendingApproval);
      expect(copy.items.single.type, LineItemType.flatFee);
      expect(copy.customTable!.rows[1], ['Section', '<<', '<<', '<<']);
      expect(copy.additionalTables!.single.headers, ['A', 'B']);
      expect(copy.customFieldPairs, [('PO', '4521')]);
      expect(copy.dueDate, DateTime.utc(2026, 3, 31));
    });

    test('a bare document round-trips too', () {
      final bare = Document(orgId: 1, kind: 'invoice');
      final copy = Document.fromDraftJson(jsonDecode(jsonEncode(bare.toDraftJson())) as Map<String, dynamic>);
      expect(copy.id, isNull);
      expect(copy.customTable, isNull);
      expect(copy.additionalTables, isNull);
      expect(copy.status, DocumentStatus.draft);
    });

    test('missing or odd values fall back to safe defaults instead of throwing', () {
      final copy = Document.fromDraftJson({'kind': 'invoice', 'items': [{}], 'status': 'nonsense'});
      expect(copy.status, DocumentStatus.draft);
      expect(copy.items.single.quantity, 1);
      expect(copy.taxPercent, 0);
    });
  });

  group('DraftStore', () {
    test('keys are per organization and per invoice, with one slot for a new invoice', () {
      expect(DraftStore.keyFor(1, null), 'invoice_draft:1:new');
      expect(DraftStore.keyFor(1, 9), 'invoice_draft:1:9');
      expect(DraftStore.keyFor(2, 9), isNot(DraftStore.keyFor(1, 9)));
    });

    test('a saved draft loads back with its time and content', () async {
      final key = DraftStore.keyFor(1, null);
      final at = DateTime.utc(2026, 3, 1, 9, 30);
      await DraftStore.save(key, _full().toDraftJson(), baseUpdatedAt: '2026-02-01T00:00:00Z', now: at);
      final entry = await DraftStore.load(key);
      expect(entry, isNotNull);
      expect(entry!.savedAt.toUtc(), at);
      expect(entry.baseUpdatedAt, '2026-02-01T00:00:00Z');
      expect(Document.fromDraftJson(entry.doc).reference, 'INV-0007');
    });

    test('saving again replaces the draft, and clearing removes it', () async {
      final key = DraftStore.keyFor(1, 4);
      await DraftStore.save(key, {'reference': 'one'});
      await DraftStore.save(key, {'reference': 'two'});
      expect((await DraftStore.load(key))!.doc['reference'], 'two');
      await DraftStore.clear(key);
      expect(await DraftStore.load(key), isNull);
    });

    test('nothing stored is simply null, and a corrupt entry is ignored rather than crashing', () async {
      expect(await DraftStore.load('invoice_draft:1:new'), isNull);
      SharedPreferences.setMockInitialValues({'invoice_draft:1:new': '{not json'});
      expect(await DraftStore.load('invoice_draft:1:new'), isNull);
      SharedPreferences.setMockInitialValues({'invoice_draft:1:new': jsonEncode({'saved_at': 'yesterday', 'doc': {}})});
      expect(await DraftStore.load('invoice_draft:1:new'), isNull);
    });

    test('drafts for different invoices do not touch each other', () async {
      await DraftStore.save(DraftStore.keyFor(1, 1), {'reference': 'a'});
      await DraftStore.save(DraftStore.keyFor(1, 2), {'reference': 'b'});
      await DraftStore.clear(DraftStore.keyFor(1, 1));
      expect(await DraftStore.load(DraftStore.keyFor(1, 1)), isNull);
      expect((await DraftStore.load(DraftStore.keyFor(1, 2)))!.doc['reference'], 'b');
    });
  });
}
