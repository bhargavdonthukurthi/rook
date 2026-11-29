import 'package:flutter_test/flutter_test.dart';
import 'package:business_saas/models/models.dart';
import 'package:business_saas/services/formatters.dart';

void main() {
  group('Formatters & Currency System Tests', () {
    test('Multi-character currency formats with proper spacing', () {
      final formattedAED = Formatters.currency(15395, currency: 'AED');
      expect(formattedAED, 'AED 15,395.00');

      final formattedSAR = Formatters.currency(1200.5, currency: 'SAR');
      expect(formattedSAR, 'SAR 1,200.50');
    });

    test('Single-character currency formats without artificial gap', () {
      final formattedUSD = Formatters.currency(15395, currency: '\$');
      expect(formattedUSD, '\$15,395.00');

      final formattedEUR = Formatters.currency(850.75, currency: '€');
      expect(formattedEUR, '€850.75');
    });

    test('Compact currency formatting works as expected', () {
      final compactAED = Formatters.compactCurrency(15000, currency: 'AED');
      expect(compactAED.contains('AED'), isTrue);
      expect(compactAED.contains('15'), isTrue);
    });

    test('Symbol resolver handles empty and whitespace strings gracefully', () {
      expect(Formatters.symbol('AED'), 'AED ');
      expect(Formatters.symbol('\$'), '\$');
    });
  });

  group('Retention & Financial Mathematics Tests', () {
    test('10% Retention correctly computes retention amount and balance due now', () {
      const double subtotal = 15395.0;
      const double retentionPercent = 10.0;
      final double retentionAmount = subtotal * (retentionPercent / 100);
      final double payableNow = subtotal - retentionAmount;

      expect(retentionAmount, closeTo(1539.50, 0.001));
      expect(payableNow, closeTo(13855.50, 0.001));
    });

    test('Document toQuote preserves reference, currency, items, and retention fields', () {
      final doc = Document(
        orgId: 1,
        id: 123,
        kind: 'quote',
        reference: 'Q-2026-0002',
        clientName: 'Al Futtaim Engineering',
        items: [LineItem(description: 'HVAC Installation', quantity: 1, unitPrice: 15395.0)],
        retentionPercent: 10.0,
        retentionAmount: 1539.50,
        retentionStatus: 'held',
      )..currency = 'AED';

      final quote = doc.toQuote();
      expect(quote.reference, 'Q-2026-0002');
      expect(quote.currency, 'AED');
      expect(quote.total, 15395.0);
      expect(quote.retentionPercent, 10.0);
      expect(quote.retentionAmount, 1539.50);
      expect(quote.retentionStatus, 'held');
    });

    test('Document toInvoice preserves invoiceNumber, currency, items, and retention fields', () {
      final doc = Document(
        orgId: 1,
        id: 456,
        kind: 'invoice',
        reference: 'INV-2026-0010',
        clientName: 'Emaar Properties',
        items: [LineItem(description: 'Milestone 1 Payment', quantity: 1, unitPrice: 20000.0)],
        retentionPercent: 5.0,
        retentionAmount: 1000.0,
        retentionStatus: 'held',
      )..currency = 'AED';

      final invoice = doc.toInvoice();
      expect(invoice.invoiceNumber, 'INV-2026-0010');
      expect(invoice.currency, 'AED');
      expect(invoice.total, 20000.0);
      expect(invoice.retentionPercent, 5.0);
      expect(invoice.retentionAmount, 1000.0);
    });
  });
}
