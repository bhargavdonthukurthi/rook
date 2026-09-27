import 'package:flutter_test/flutter_test.dart';
import 'package:business_saas/models/models.dart';
import 'package:business_saas/services/pdf_service.dart';
void main() {
  TestWidgetsFlutterBinding.ensureInitialized();
  test('exports horizontal, vertical and rectangular merges', () async {
    final bytes = await PdfService.quote(
      Organization(name: 'Merge layout check', currency: 'USD'),
      Quote(isCustomTable: true, customTable: CustomTable(
        headers: ['Description', 'Detail', 'Amount'],
        rows: [
          ['Centered rectangle', '<<', '10'],
          ['^^', '<<', '20'],
          ['Horizontal only', '<<', '30'],
          ['Vertical only', 'Row A', '40'],
          ['^^', 'Row B', '50'],
        ],
        rowHeights: [30, 90, 40, 30, 70],
        amountColumnIndex: 2,
      )),
    );
    expect(bytes.length, greaterThan(1000));
  });
}
