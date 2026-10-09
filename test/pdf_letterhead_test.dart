import 'package:flutter_test/flutter_test.dart';
import 'package:business_saas/models/models.dart';
import 'package:business_saas/services/pdf_service.dart';

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  test('PdfService.invoice generates PDF successfully', () async {
    final org = Organization(
      name: 'Nikith Nova Tech',
      currency: 'AED',
      letterheadUrl: '',
      defaultPdfTemplate: 'letterhead',
    );
    final inv = Invoice(
      invoiceNumber: 'INV-001',
      clientName: 'Test Client',
      pdfLayout: 'letterhead',
      items: [
        LineItem(description: 'Test Item', quantity: 1, unitPrice: 100),
      ],
    );

    final pdfBytes = await PdfService.invoice(org, inv);
    // ignore: avoid_print
    print('Generated PDF length (letterhead): ${pdfBytes.length} bytes');
    expect(pdfBytes, isNotEmpty);
    expect(pdfBytes.length, greaterThan(400000));
  });

  test('PdfService.invoice respects explicit modern layout', () async {
    final org = Organization(
      name: 'Nikith Nova Tech',
      currency: 'AED',
      letterheadUrl: '',
      defaultPdfTemplate: 'modern',
    );
    final inv = Invoice(
      invoiceNumber: 'INV-002',
      clientName: 'Test Client',
      pdfLayout: 'modern',
      items: [
        LineItem(description: 'Test Item', quantity: 1, unitPrice: 100),
      ],
    );

    final pdfBytes = await PdfService.invoice(org, inv);
    // ignore: avoid_print
    print('Generated PDF length (modern): ${pdfBytes.length} bytes');
    expect(pdfBytes, isNotEmpty);
    // Modern layout embeds the high-res 2.1MB assets/logo.png
    expect(pdfBytes.length, greaterThan(1000000));
  });
}
