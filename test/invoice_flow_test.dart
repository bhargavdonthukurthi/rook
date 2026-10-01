// The invoice creation flow: organization defaults, server-assigned numbers, tax presets, merged client/project fields,
// honest save/issue buttons, the locked state of an issued invoice, and duplicating an invoice.
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:shared_preferences/shared_preferences.dart';

import 'package:business_saas/models/models.dart';
import 'package:business_saas/screens/invoice_form_screen.dart';
import 'package:business_saas/services/draft_store.dart';
import 'package:business_saas/services/session.dart';
import 'package:business_saas/utils/invoice_defaults.dart';
import 'package:business_saas/widgets/common.dart';

Organization _org({int dueDays = 15, String terms = '', Map<String, dynamic> meta = const {}, String currency = '₹'}) => Organization(
      id: 1,
      name: 'Acme',
      currency: currency,
      defaultDueDays: dueDays,
      defaultPaymentTerms: terms,
      bankDetails: 'IBAN 123',
      metaJson: meta,
    );

final _client = Client(id: 11, name: 'Globex Ltd', contactName: 'Hank', email: 'ap@globex.test', address: '1 Main St');

Future<void> _pumpForm(
  WidgetTester tester, {
  Document? doc,
  Client? initialClient,
  InvoiceFormPreload? preload,
  Size size = const Size(1200, 2400),
}) async {
  await tester.binding.setSurfaceSize(size);
  addTearDown(() => tester.binding.setSurfaceSize(null));
  await tester.pumpWidget(MaterialApp(
    home: InvoiceFormScreen(doc: doc, initialClient: initialClient, preload: preload ?? InvoiceFormPreload(org: _org())),
  ));
  await tester.pumpAndSettle();
}

Document _issuedInvoice() => Document(
      id: 5,
      orgId: 1,
      kind: 'invoice',
      reference: 'INV-0005',
      clientId: 11,
      clientName: 'Globex Ltd',
      status: DocumentStatus.approved,
      items: [LineItem(description: 'Work', quantity: 2, unitPrice: 100)],
    );

void main() {
  setUp(() {
    SharedPreferences.setMockInitialValues({});     // local drafts live in shared preferences
    Session.orgId = 1;
    Session.role = 'owner';
  });
  tearDown(() {
    Session.orgId = null;
    Session.role = null;
  });

  group('defaults', () {
    test('come from the organization, with its own payment wording first', () {
      final d = InvoiceDefaults.fromOrganization(_org(dueDays: 30, terms: 'Net 30 Days.', meta: {'default_retention_percent': 5.0}));
      expect(d.dueDays, 30);
      expect(d.paymentTerms, 'Net 30 Days.');
      expect(d.retentionPercent, 5.0);
      expect(d.bankDetails, 'IBAN 123');
    });

    test('describe the period and retention when the organization has no wording', () {
      expect(InvoiceDefaults.fromOrganization(_org(dueDays: 0)).paymentTerms, 'Payment due on receipt.');
      expect(InvoiceDefaults.fromOrganization(_org(dueDays: 45)).paymentTerms, 'Payment due within 45 days from invoice date.');
      expect(suggestedPaymentTerms(days: 15, retention: 10),
          '90% Progress payment due within 15 days.\n10% Retention upon final inspection & handover.');
      expect(suggestedPaymentTerms(days: 0, retention: 5),
          '95% Progress payment due on receipt.\n5% Retention upon final inspection & handover.');
    });

    test('ignore nonsense in the organization settings', () {
      final d = InvoiceDefaults.fromOrganization(_org(dueDays: -3, meta: {'default_retention_percent': 'lots'}));
      expect(d.dueDays, 0);
      expect(d.retentionPercent, 0);
    });

    test('owners and admins issue; everyone else sends for approval', () {
      expect(issueTargetStatus(isAdmin: true), DocumentStatus.approved);
      expect(issueTargetStatus(isAdmin: false), DocumentStatus.pendingApproval);
    });

    test('only draft, open and pending-approval invoices are pre-issue', () {
      for (final s in DocumentStatus.values) {
        final expected = {DocumentStatus.draft, DocumentStatus.open, DocumentStatus.pendingApproval}.contains(s);
        expect(isPreIssueStatus(s), expected, reason: '$s');
      }
    });
  });

  group('duplicating an invoice', () {
    test('keeps the content but not the identity, status, dates or payments', () {
      final original = Document(
        id: 9,
        orgId: 1,
        kind: 'invoice',
        reference: 'INV-0009',
        clientId: 11,
        clientName: 'Globex Ltd',
        status: DocumentStatus.paid,
        issueDate: DateTime(2026, 1, 1),
        dueDate: DateTime(2026, 1, 31),
        items: [LineItem(description: 'Work', quantity: 2, unitPrice: 100)],
        taxPercent: 5,
        retentionPercent: 10,
        retentionReleaseDate: DateTime(2027, 1, 1),
        storageKey: 'a/b.pdf',
        balanceDue: 0,
        currencyCode: 'AED',
      );
      final now = DateTime(2026, 6, 1);
      final copy = original.duplicateAsDraft(now: now);
      expect(copy.id, isNull);
      expect(copy.reference, '');
      expect(copy.status, DocumentStatus.draft);
      expect(copy.storageKey, isNull);
      expect(copy.issueDate, now);
      expect(copy.dueDate, DateTime(2026, 7, 1), reason: 'keeps the 30-day period');
      expect(copy.clientId, 11);
      expect(copy.taxPercent, 5);
      expect(copy.items.single.description, 'Work');
      expect(copy.items.single, isNot(same(original.items.single)), reason: 'edits to the copy must not change the original');
      expect(copy.retentionReleaseDate, DateTime(2027, 6, 1));
      expect(copy.currencyCode, 'AED');
    });
  });

  group('new invoice form', () {
    testWidgets('the number is read-only and says it is assigned on save', (tester) async {
      await _pumpForm(tester);
      expect(find.text('Assigned when you save'), findsOneWidget);
      final field = tester.widget<TextField>(find.widgetWithText(TextField, 'Assigned when you save').first);
      expect(field.readOnly, isTrue);
      expect(find.text('New invoice'), findsOneWidget);
    });

    testWidgets('starts from the organization defaults', (tester) async {
      await _pumpForm(
        tester,
        preload: InvoiceFormPreload(
          org: _org(dueDays: 30, terms: 'Net 30 Days. 5% Retention withheld.', meta: {'default_retention_percent': 5.0}),
        ),
      );
      expect(find.widgetWithText(TextField, 'Net 30 Days. 5% Retention withheld.'), findsOneWidget);
      expect(find.text('Net 30'), findsOneWidget);
      // The preset's 5% retention is already on the invoice: its editor is shown (with 5% selected) and it is not offered again.
      expect(tester.widget<ChoiceChip>(find.widgetWithText(ChoiceChip, '5%')).selected, isTrue);
      expect(find.text('Add retention'), findsNothing);
      expect(find.textContaining('Retention held (5.0%)'), findsOneWidget);   // in the totals
    });

    testWidgets('without any extras the optional lines are offered, not shown', (tester) async {
      await _pumpForm(tester);
      for (final extra in ['retention', 'discount', 'shipping', 'adjustment', 'round off']) {
        expect(find.text('Add $extra'), findsOneWidget, reason: extra);
      }
      expect(find.text('Shipping charges'), findsNothing);
      expect(find.text('Discount'), findsNothing);
    });

    testWidgets('there is one project field, not a picker plus a name box', (tester) async {
      await _pumpForm(tester);
      expect(find.text('Project (optional)'), findsOneWidget);
      expect(find.text('Project name (optional)'), findsNothing);
      expect(find.text('Not linked to a project'), findsNothing);
    });

    testWidgets('tax is a dropdown of the named rates, starting on the default one', (tester) async {
      await _pumpForm(
        tester,
        preload: InvoiceFormPreload(
          org: _org(),
          taxRates: [TaxRate(id: 1, name: 'Zero-rated', percent: 0), TaxRate(id: 2, name: 'VAT', percent: 5, isDefault: true)],
        ),
      );
      expect(find.text('VAT (5%)'), findsOneWidget);
      expect(find.text('Tax %'), findsNothing);
    });

    testWidgets('without tax rates a plain percentage box is shown', (tester) async {
      await _pumpForm(tester);
      expect(find.text('Tax %'), findsOneWidget);
    });
  });

  group('layout', () {
    testWidgets('on a wide screen the form uses the whole width: work on the left, terms and money in a side panel', (tester) async {
      await _pumpForm(tester, size: const Size(1440, 1800));
      final clientLeft = tester.getTopLeft(find.text('BILL TO')).dx;
      final numberLeft = tester.getTopLeft(find.text('Invoice number')).dx;
      expect(clientLeft, lessThan(100), reason: 'the left pane starts at the edge, not in a narrow centred column');
      expect(numberLeft, greaterThan(1440 - 400 - 40), reason: 'the number, dates, tax and totals sit in the right-hand panel');
      expect(tester.getTopLeft(find.text('Grand total')).dx, greaterThan(1440 - 400 - 40));
      final itemsRight = tester.getBottomRight(find.byType(LineItemsSection)).dx;
      expect(itemsRight, greaterThan(900), reason: 'the items table is stretched across the left pane');
    });

    testWidgets('on a narrow screen everything stacks in one column', (tester) async {
      await _pumpForm(tester, size: const Size(900, 2400));
      final billTo = tester.getTopLeft(find.text('BILL TO'));
      final number = tester.getTopLeft(find.text('Invoice number'));
      expect(number.dy, greaterThan(billTo.dy), reason: 'the summary comes after the client and items');
      expect((number.dx - billTo.dx).abs(), lessThan(40), reason: 'same column');
    });
  });

  group('big tables', () {
    Document tableDoc(int rows) => Document(
          id: 20,
          orgId: 1,
          kind: 'invoice',
          reference: 'INV-0020',
          status: DocumentStatus.draft,
          isCustomTable: true,
          customTable: CustomTable(
            headers: ['Item', 'Qty', 'Rate', 'Amount'],
            rows: [for (var i = 0; i < rows; i++) ['Item $i', '1', '100', '']],
            amountColumnIndex: 3,
            quantityColumnIndex: 1,
            rateColumnIndex: 2,
          ),
        );

    testWidgets('editing a cell updates the totals in the header and the side panel', (tester) async {
      await _pumpForm(tester, doc: tableDoc(3), size: const Size(1440, 2000), preload: InvoiceFormPreload(org: _org()));
      expect(find.text('Total: ₹300.00'), findsOneWidget);
      await tester.tap(find.text('1').first);                                     // click the first row's quantity cell
      await tester.pumpAndSettle();
      await tester.enterText(find.widgetWithText(TextField, '1'), '2');          // first row: 2 x 100
      await tester.pump();
      expect(find.text('Total: ₹400.00'), findsOneWidget);
      expect(find.text('₹400.00'), findsWidgets, reason: 'the grand total in the side panel follows too');
      expect(find.text('Total: ₹300.00'), findsNothing);
    });

    testWidgets('a 300-row invoice opens with a bounded number of text fields', (tester) async {
      await _pumpForm(tester, doc: tableDoc(300), size: const Size(1440, 1800), preload: InvoiceFormPreload(org: _org()));
      expect(find.text('Item 299'), findsNothing, reason: 'rows are built lazily');
      expect(find.byType(TextField).evaluate().length, lessThan(60), reason: 'cells are plain text until clicked');
      expect(find.text('Total: ₹30,000.00'), findsOneWidget, reason: 'but the totals still cover every row');
    });

    testWidgets('the totals use the decimals of the organization currency from the first moment', (tester) async {
      final yen = Organization(id: 1, name: 'Acme', currency: 'JPY');
      final doc = Document(
        id: 21, orgId: 1, kind: 'invoice', reference: 'INV-0021', status: DocumentStatus.draft,
        items: [LineItem(description: 'x', quantity: 3, unitPrice: 1.5)],
      );
      await _pumpForm(tester, doc: doc, size: const Size(1440, 1800), preload: InvoiceFormPreload(org: yen));
      final totals = find.byWidgetPredicate((w) => w is Text && (w.data ?? '').startsWith('Total:'));
      expect(totals, findsOneWidget);
      final shown = (tester.widget<Text>(totals).data ?? '');
      expect(shown.endsWith('5'), isTrue, reason: '3 x 1.5 = 4.5 rounds to 5 whole yen; shown: $shown');
      expect(shown.contains('.'), isFalse, reason: 'yen has no decimals; shown: $shown');
    });
  });

  group('optional lines', () {
    testWidgets('are added on demand, edited in place, and removed again', (tester) async {
      await _pumpForm(tester, size: const Size(1440, 2000));
      expect(find.text('Shipping charges'), findsNothing);
      await tester.tap(find.text('Add shipping'));
      await tester.pumpAndSettle();
      expect(find.text('Shipping charges'), findsOneWidget);
      expect(find.text('Add shipping'), findsNothing, reason: 'an added line is no longer offered');
      await tester.enterText(find.widgetWithText(TextField, '0').first, '25');
      await tester.pumpAndSettle();
      expect(find.text('Shipping charges'), findsWidgets);        // the totals now list it too
      await tester.tap(find.byTooltip('Remove shipping'));
      await tester.pumpAndSettle();
      expect(find.text('Add shipping'), findsOneWidget);
      expect(find.byTooltip('Remove shipping'), findsNothing);
    });

    testWidgets('retention starts at the organization preset when it is added, and removing it clears it', (tester) async {
      await _pumpForm(tester, size: const Size(1440, 2000), preload: InvoiceFormPreload(org: _org(meta: {'default_retention_percent': 10.0}, dueDays: 15)));
      expect(tester.widget<ChoiceChip>(find.widgetWithText(ChoiceChip, '10%')).selected, isTrue);
      await tester.tap(find.byTooltip('Remove retention'));
      await tester.pumpAndSettle();
      expect(find.text('Add retention'), findsOneWidget);
      expect(find.textContaining('Retention held'), findsNothing);
    });

    testWidgets('an invoice that already uses some lines opens with them shown', (tester) async {
      final doc = Document(id: 8, orgId: 1, kind: 'invoice', reference: 'INV-0008', status: DocumentStatus.draft, discountValue: 5, shippingCharges: 12);
      await _pumpForm(tester, doc: doc, size: const Size(1440, 2000), preload: InvoiceFormPreload(org: _org()));
      expect(find.byTooltip('Remove discount'), findsOneWidget);
      expect(find.byTooltip('Remove shipping'), findsOneWidget);
      expect(find.text('Add discount'), findsNothing);
      expect(find.text('Add adjustment'), findsOneWidget);
    });
  });

  group('client section', () {
    testWidgets('a client chosen up front shows a summary instead of repeated fields', (tester) async {
      await _pumpForm(tester, initialClient: _client, preload: InvoiceFormPreload(org: _org(), clients: [_client]));
      expect(find.byKey(const ValueKey('client-summary')), findsOneWidget);
      expect(find.text('ap@globex.test'), findsOneWidget);
      expect(find.text('Client name'), findsNothing);
    });

    testWidgets('"edit" reveals the fields, and the saved details can be restored', (tester) async {
      await _pumpForm(tester, initialClient: _client, preload: InvoiceFormPreload(org: _org(), clients: [_client]));
      await tester.tap(find.text('Edit these details for this invoice'));
      await tester.pumpAndSettle();
      expect(find.text('Client name'), findsOneWidget);
      expect(find.byKey(const ValueKey('client-summary')), findsNothing);
      await tester.tap(find.text('Use the saved client details'));
      await tester.pumpAndSettle();
      expect(find.byKey(const ValueKey('client-summary')), findsOneWidget);
    });

    testWidgets('with no client chosen the contact fields are there to type into', (tester) async {
      await _pumpForm(tester);
      expect(find.text('Client name'), findsOneWidget);
      expect(find.text('Client email'), findsOneWidget);
      expect(find.text('Address'), findsOneWidget);
    });
  });

  group('buttons', () {
    testWidgets('an admin gets Save draft and Save & issue', (tester) async {
      await _pumpForm(tester);
      expect(find.text('Save draft'), findsOneWidget);
      expect(find.text('Save & issue'), findsOneWidget);
      expect(find.text('Create Invoice'), findsNothing);
    });

    testWidgets('a member can only submit for approval', (tester) async {
      Session.role = 'member';
      await _pumpForm(tester);
      expect(find.text('Save draft'), findsOneWidget);
      expect(find.text('Submit for approval'), findsOneWidget);
      expect(find.text('Save & issue'), findsNothing);
    });

    testWidgets('issuing asks for confirmation and explains what it locks', (tester) async {
      await _pumpForm(tester);
      await tester.tap(find.text('Save & issue'));
      await tester.pumpAndSettle();
      expect(find.text('Issue this invoice?'), findsOneWidget);
      expect(find.textContaining('can no longer be changed'), findsOneWidget);
      await tester.tap(find.text('Cancel'));
      await tester.pumpAndSettle();
      expect(find.text('Issue this invoice?'), findsNothing);
    });
  });

  group('an issued invoice', () {
    InvoiceFormPreload locked({bool canVoid = true}) => InvoiceFormPreload(
          org: _org(),
          clients: [_client],
          transitions: DocumentTransitions(
            status: DocumentStatus.approved,
            allowed: canVoid ? [DocumentStatus.overdue, DocumentStatus.voided] : [],
            moneyLocked: true,
            canRecordPayment: true,
          ),
        );

    testWidgets('explains the lock and offers void and duplicate', (tester) async {
      await _pumpForm(tester, doc: _issuedInvoice(), preload: locked());
      expect(find.text('This invoice has been issued'), findsOneWidget);
      expect(find.text('Void invoice'), findsOneWidget);
      expect(find.text('Duplicate as new draft'), findsOneWidget);
      expect(find.text('Save changes'), findsOneWidget);
      expect(find.text('Save & issue'), findsNothing);
      expect(find.text('Save draft'), findsNothing);
    });

    testWidgets('does not offer void when the server does not allow it', (tester) async {
      await _pumpForm(tester, doc: _issuedInvoice(), preload: locked(canVoid: false));
      expect(find.text('Void invoice'), findsNothing);
      expect(find.text('Duplicate as new draft'), findsOneWidget);
    });

    testWidgets('amount fields cannot be edited but the notes can', (tester) async {
      await _pumpForm(tester, doc: _issuedInvoice(), preload: locked());
      Finder blocked(String label) => find.ancestor(of: find.text(label), matching: find.byType(IgnorePointer));
      expect(find.descendant(of: find.byType(Scaffold), matching: find.text('Client')), findsWidgets);
      final clientBlocked = tester.widgetList<IgnorePointer>(find.byType(IgnorePointer)).where((w) => w.ignoring).length;
      expect(clientBlocked, greaterThanOrEqualTo(3), reason: 'client, items, tax/issue date and more-options are locked');
      expect(tester.widgetList<IgnorePointer>(blocked('Notes for the client')).where((w) => w.ignoring), isEmpty);
      expect(tester.widgetList<IgnorePointer>(blocked('Payment terms')).where((w) => w.ignoring), isEmpty);
    });

    testWidgets('the client and project cannot be changed, but the subject and fields can', (tester) async {
      await _pumpForm(tester, doc: _issuedInvoice(), preload: locked());
      bool isBlocked(Finder f) =>
          tester.widgetList<IgnorePointer>(find.ancestor(of: f, matching: find.byType(IgnorePointer))).any((w) => w.ignoring);
      expect(isBlocked(find.text('Project (optional)')), isTrue);
      expect(isBlocked(find.text('Client')), isTrue);
      expect(isBlocked(find.text('Add subject')), isFalse);
      expect(isBlocked(find.text('Add field')), isFalse);
    });

    testWidgets('a draft shows no lock banner', (tester) async {
      final draft = Document(id: 6, orgId: 1, kind: 'invoice', reference: 'INV-0006', status: DocumentStatus.draft);
      await _pumpForm(
        tester,
        doc: draft,
        preload: InvoiceFormPreload(
          org: _org(),
          transitions: const DocumentTransitions(
              status: DocumentStatus.draft, allowed: [DocumentStatus.open], moneyLocked: false, canRecordPayment: false),
        ),
      );
      expect(find.text('This invoice has been issued'), findsNothing);
      expect(find.text('Invoice INV-0006'), findsOneWidget);
    });
  });

  group('saving and issuing', () {
    Future<void> openForm(WidgetTester tester, _FakeGateway gateway, {Document? doc, InvoiceFormPreload? preload}) async {
      await tester.binding.setSurfaceSize(const Size(1200, 2400));
      addTearDown(() => tester.binding.setSurfaceSize(null));
      await tester.pumpWidget(MaterialApp(
        home: Builder(
          builder: (context) => Scaffold(
            body: Center(
              child: ElevatedButton(
                onPressed: () => Navigator.push(
                  context,
                  MaterialPageRoute(
                    builder: (_) => InvoiceFormScreen(
                      doc: doc,
                      preload: preload ?? InvoiceFormPreload(org: _org()),
                      gateway: gateway,
                      autosaveInterval: const Duration(seconds: 1),
                    ),
                  ),
                ),
                child: const Text('open form'),
              ),
            ),
          ),
        ),
      ));
      await tester.tap(find.text('open form'));
      await tester.pumpAndSettle();
    }

    testWidgets('saving a draft sends a blank number, shows the one the server assigned, and then updates', (tester) async {
      final gateway = _FakeGateway();
      await openForm(tester, gateway);
      await tester.tap(find.text('Save draft'));
      await tester.pumpAndSettle();
      expect(gateway.calls, ['create']);
      expect(gateway.referencesSent, ['']);
      expect(find.text('Draft saved as INV-0042'), findsOneWidget);
      expect(find.text('Invoice INV-0042'), findsOneWidget);
      expect(find.text('Assigned when you save'), findsNothing);
      await tester.tap(find.text('Save draft'));
      await tester.pumpAndSettle();
      expect(gateway.calls, ['create', 'update']);
      expect(gateway.referencesSent, ['', 'INV-0042'], reason: 'the second save keeps the number the server assigned');
    });

    testWidgets('an admin issuing saves, moves the invoice to approved, stores the PDF and closes', (tester) async {
      final gateway = _FakeGateway();
      await openForm(tester, gateway);
      await tester.tap(find.text('Save & issue'));
      await tester.pumpAndSettle();
      await tester.tap(find.text('Issue'));
      await tester.pumpAndSettle();
      expect(gateway.calls, ['create', 'status:approved', 'pdf']);
      expect(find.text('open form'), findsOneWidget, reason: 'the form closes after issuing');
    });

    testWidgets('a member submitting for approval does not issue and stores no PDF yet', (tester) async {
      Session.role = 'member';
      final gateway = _FakeGateway();
      await openForm(tester, gateway);
      await tester.tap(find.text('Submit for approval'));
      await tester.pumpAndSettle();
      await tester.tap(find.text('Send'));
      await tester.pumpAndSettle();
      expect(gateway.calls, ['create', 'status:pendingApproval']);
    });

    testWidgets('cancelling the confirmation changes nothing', (tester) async {
      final gateway = _FakeGateway();
      await openForm(tester, gateway);
      await tester.tap(find.text('Save & issue'));
      await tester.pumpAndSettle();
      await tester.tap(find.text('Cancel'));
      await tester.pumpAndSettle();
      expect(gateway.calls, isEmpty);
    });

    testWidgets('a failed save shows the error, keeps the form open and never issues', (tester) async {
      final gateway = _FakeGateway()..failCreate = Exception('Invoice number INV-0001 is already in use');
      await openForm(tester, gateway);
      await tester.tap(find.text('Save & issue'));
      await tester.pumpAndSettle();
      await tester.tap(find.text('Issue'));
      await tester.pumpAndSettle();
      expect(gateway.calls, ['create']);
      expect(find.textContaining('already in use'), findsOneWidget);
      expect(find.text('Save & issue'), findsOneWidget, reason: 'still on the form');
    });

    testWidgets('typing a project name that is not a saved project saves it as a plain label', (tester) async {
      final gateway = _FakeGateway();
      await openForm(tester, gateway, preload: InvoiceFormPreload(org: _org(), projects: [Project(id: 3, orgId: 1, name: 'Tower A')]));
      await tester.enterText(find.widgetWithText(TextField, 'Pick a saved project, or type a name'), 'Villa 9');
      await tester.pumpAndSettle();
      expect(find.byTooltip('Linked to a saved project'), findsNothing);
      await tester.tap(find.text('Save draft'));
      await tester.pumpAndSettle();
      expect(gateway.documentsSent.single.project, 'Villa 9');
      expect(gateway.documentsSent.single.projectId, isNull);
    });

    testWidgets('picking a suggestion links the saved project, and typing over it unlinks it again', (tester) async {
      final gateway = _FakeGateway();
      await openForm(tester, gateway, preload: InvoiceFormPreload(org: _org(), projects: [Project(id: 3, orgId: 1, name: 'Tower A')]));
      await tester.enterText(find.widgetWithText(TextField, 'Pick a saved project, or type a name'), 'Tow');
      await tester.pumpAndSettle();
      await tester.tap(find.text('Tower A').last);
      await tester.pumpAndSettle();
      expect(find.byTooltip('Linked to a saved project'), findsOneWidget);
      await tester.tap(find.text('Save draft'));
      await tester.pumpAndSettle();
      expect(gateway.documentsSent.last.projectId, 3);
      expect(gateway.documentsSent.last.project, 'Tower A');
      await tester.enterText(find.widgetWithText(TextField, 'Tower A'), 'Tower B');
      await tester.pumpAndSettle();
      expect(find.byTooltip('Linked to a saved project'), findsNothing);
    });

    testWidgets('a subject and labelled fields are added on demand, saved with the invoice and sent to the PDF', (tester) async {
      final gateway = _FakeGateway();
      await openForm(tester, gateway);
      expect(find.text('Subject'), findsNothing);
      await tester.tap(find.text('Add subject'));
      await tester.pumpAndSettle();
      await tester.enterText(find.widgetWithText(TextField, 'e.g. Progress billing for Tower A, phase 2'), 'Phase 2 billing');
      await tester.tap(find.text('Add PO number'));
      await tester.pumpAndSettle();
      await tester.enterText(find.widgetWithText(TextField, 'Value'), '4521');
      await tester.tap(find.text('Add field'));                         // left empty on purpose: must not be saved
      await tester.pumpAndSettle();
      expect(find.text('Add subject'), findsNothing, reason: 'an added subject is no longer offered');
      await tester.tap(find.text('Save & issue'));
      await tester.pumpAndSettle();
      await tester.tap(find.text('Issue'));
      await tester.pumpAndSettle();
      final sent = gateway.documentsSent.single;
      expect(sent.subject, 'Phase 2 billing');
      expect(sent.metaJson['custom_fields'], [{'label': 'PO number', 'value': '4521'}]);
      expect(gateway.lastPdfSubject, 'Phase 2 billing');
      expect(gateway.lastExtraFields, [('PO number', '4521')]);
    });

    testWidgets('removing a subject or a field takes it off the saved invoice', (tester) async {
      final gateway = _FakeGateway();
      final doc = Document(
        id: 12, orgId: 1, kind: 'invoice', reference: 'INV-0012', subject: 'Old subject',
        metaJson: {'custom_fields': [{'label': 'Site', 'value': 'Block C'}]},
      );
      await openForm(tester, gateway, doc: doc);
      expect(find.widgetWithText(TextField, 'Block C'), findsOneWidget);
      await tester.tap(find.byTooltip('Remove subject'));
      await tester.tap(find.byTooltip('Remove field'));
      await tester.pumpAndSettle();
      await tester.tap(find.text('Save draft'));
      await tester.pumpAndSettle();
      expect(gateway.documentsSent.single.subject, '');
      expect(gateway.documentsSent.single.metaJson['custom_fields'], isEmpty);
    });

    testWidgets('the subject and fields stay editable on an issued invoice', (tester) async {
      await openForm(
        tester,
        _FakeGateway(),
        doc: _issuedInvoice(),
        preload: InvoiceFormPreload(
          org: _org(),
          transitions: const DocumentTransitions(status: DocumentStatus.approved, allowed: [], moneyLocked: true, canRecordPayment: true),
        ),
      );
      final blocked = tester
          .widgetList<IgnorePointer>(find.ancestor(of: find.text('Add subject'), matching: find.byType(IgnorePointer)))
          .where((w) => w.ignoring);
      expect(blocked, isEmpty);
    });

    // ---------------------------------------------------------------- drafts and unsaved changes

    const subjectHint = 'e.g. Progress billing for Tower A, phase 2';
    final newDraftKey = DraftStore.keyFor(1, null);

    Future<void> editSubject(WidgetTester tester, String text) async {
      await tester.tap(find.text('Add subject'));
      await tester.pumpAndSettle();
      await tester.enterText(find.widgetWithText(TextField, subjectHint), text);
      await tester.pump(const Duration(seconds: 2));          // past the autosave interval
      await tester.pump();
    }

    testWidgets('an untouched form closes at once: no prompt and no draft', (tester) async {
      await openForm(tester, _FakeGateway());
      await tester.pump(const Duration(seconds: 3));
      await tester.tap(find.byIcon(Icons.arrow_back));
      await tester.pumpAndSettle();
      expect(find.text('Leave with unsaved changes?'), findsNothing);
      expect(find.text('open form'), findsOneWidget);
      expect(await DraftStore.load(newDraftKey), isNull);
    });

    testWidgets('edits are kept as a draft on the device within a few seconds, and the title says so', (tester) async {
      await openForm(tester, _FakeGateway());
      await editSubject(tester, 'Phase 2');
      final draft = await DraftStore.load(newDraftKey);
      expect(draft, isNotNull);
      expect(Document.fromDraftJson(draft!.doc).subject, 'Phase 2');
      expect(find.textContaining('kept on this device'), findsOneWidget);
    });

    testWidgets('leaving with unsaved changes asks; "Keep editing" stays on the form', (tester) async {
      await openForm(tester, _FakeGateway());
      await editSubject(tester, 'Phase 2');
      await tester.tap(find.byIcon(Icons.arrow_back));
      await tester.pumpAndSettle();
      expect(find.text('Leave with unsaved changes?'), findsOneWidget);
      await tester.tap(find.text('Keep editing'));
      await tester.pumpAndSettle();
      expect(find.text('Leave with unsaved changes?'), findsNothing);
      expect(find.text('Save & issue'), findsOneWidget, reason: 'still on the form');
      expect(find.widgetWithText(TextField, 'Phase 2'), findsOneWidget);
    });

    testWidgets('"Discard changes" leaves and removes the draft', (tester) async {
      await openForm(tester, _FakeGateway());
      await editSubject(tester, 'Phase 2');
      await tester.tap(find.byIcon(Icons.arrow_back));
      await tester.pumpAndSettle();
      await tester.tap(find.text('Discard changes'));
      await tester.pumpAndSettle();
      expect(find.text('open form'), findsOneWidget);
      expect(await DraftStore.load(newDraftKey), isNull);
    });

    testWidgets('"Save draft" in the prompt saves for real and then leaves', (tester) async {
      final gateway = _FakeGateway();
      await openForm(tester, gateway);
      await editSubject(tester, 'Phase 2');
      await tester.tap(find.byIcon(Icons.arrow_back));
      await tester.pumpAndSettle();
      await tester.tap(find.descendant(of: find.byType(AlertDialog), matching: find.text('Save draft')));
      await tester.pumpAndSettle();
      expect(gateway.calls, ['create']);
      expect(gateway.documentsSent.single.subject, 'Phase 2');
      expect(find.text('open form'), findsOneWidget);
      expect(await DraftStore.load(newDraftKey), isNull);
    });

    testWidgets('undoing the edit removes the prompt and the draft', (tester) async {
      await openForm(tester, _FakeGateway());
      await editSubject(tester, 'Phase 2');
      expect(await DraftStore.load(newDraftKey), isNotNull);
      await tester.tap(find.byTooltip('Remove subject'));
      await tester.pump(const Duration(seconds: 2));
      await tester.pump();
      expect(await DraftStore.load(newDraftKey), isNull);
      await tester.tap(find.byIcon(Icons.arrow_back));
      await tester.pumpAndSettle();
      expect(find.text('Leave with unsaved changes?'), findsNothing);
      expect(find.text('open form'), findsOneWidget);
    });

    testWidgets('saving clears the draft, says when it was saved, and leaving no longer asks', (tester) async {
      await openForm(tester, _FakeGateway());
      await editSubject(tester, 'Phase 2');
      await tester.tap(find.text('Save draft'));
      await tester.pumpAndSettle();
      expect(await DraftStore.load(newDraftKey), isNull);
      expect(find.textContaining('Saved '), findsWidgets);
      expect(find.textContaining('kept on this device'), findsNothing);
      await tester.tap(find.byIcon(Icons.arrow_back));
      await tester.pumpAndSettle();
      expect(find.text('Leave with unsaved changes?'), findsNothing);
      expect(find.text('open form'), findsOneWidget);
    });

    testWidgets('a draft left by an earlier session is offered, and restoring brings the edits back', (tester) async {
      final earlier = Document(orgId: 1, kind: 'invoice', subject: 'Saved earlier', notes: 'half-written note');
      await DraftStore.save(newDraftKey, earlier.toDraftJson());
      await openForm(tester, _FakeGateway());
      expect(find.textContaining('You have unsaved changes from'), findsOneWidget);
      await tester.tap(find.text('Restore'));
      await tester.pumpAndSettle();
      expect(find.widgetWithText(TextField, 'Saved earlier'), findsOneWidget);
      expect(find.textContaining('Restored from a draft'), findsOneWidget);
      // The restored content is not on the server, so leaving asks first.
      await tester.tap(find.byIcon(Icons.arrow_back));
      await tester.pumpAndSettle();
      expect(find.text('Leave with unsaved changes?'), findsOneWidget);
    });

    testWidgets('"Discard" on the draft banner removes the draft and the banner', (tester) async {
      await DraftStore.save(newDraftKey, Document(orgId: 1, kind: 'invoice', subject: 'Old').toDraftJson());
      await openForm(tester, _FakeGateway());
      await tester.tap(find.text('Discard'));
      await tester.pumpAndSettle();
      expect(find.textContaining('You have unsaved changes from'), findsNothing);
      expect(await DraftStore.load(newDraftKey), isNull);
    });

    testWidgets('a draft of another invoice or another organization is not offered', (tester) async {
      await DraftStore.save(DraftStore.keyFor(1, 99), Document(orgId: 1, kind: 'invoice', subject: 'Other').toDraftJson());
      await DraftStore.save(DraftStore.keyFor(2, null), Document(orgId: 2, kind: 'invoice', subject: 'Other org').toDraftJson());
      await openForm(tester, _FakeGateway());
      expect(find.textContaining('You have unsaved changes from'), findsNothing);
    });

    testWidgets('the system back button and browser back are guarded too', (tester) async {
      await openForm(tester, _FakeGateway());
      await editSubject(tester, 'Phase 2');
      await tester.binding.handlePopRoute();
      await tester.pumpAndSettle();
      expect(find.text('Leave with unsaved changes?'), findsOneWidget);
      await tester.tap(find.text('Keep editing'));
      await tester.pumpAndSettle();
      expect(find.text('Save & issue'), findsOneWidget);
    });

    testWidgets('the system back button on an untouched form just closes it', (tester) async {
      await openForm(tester, _FakeGateway());
      await tester.binding.handlePopRoute();
      await tester.pumpAndSettle();
      expect(find.text('open form'), findsOneWidget);
    });

    testWidgets('Ctrl+S saves without leaving the form', (tester) async {
      final gateway = _FakeGateway();
      await openForm(tester, gateway);
      await tester.sendKeyDownEvent(LogicalKeyboardKey.controlLeft);
      await tester.sendKeyEvent(LogicalKeyboardKey.keyS);
      await tester.sendKeyUpEvent(LogicalKeyboardKey.controlLeft);
      await tester.pumpAndSettle();
      expect(gateway.calls, ['create']);
      expect(find.text('Save & issue'), findsOneWidget, reason: 'the form stays open');
    });

    testWidgets('voiding asks first, then asks the server', (tester) async {
      final gateway = _FakeGateway();
      await openForm(
        tester,
        gateway,
        doc: _issuedInvoice(),
        preload: InvoiceFormPreload(
          org: _org(),
          clients: [_client],
          transitions: const DocumentTransitions(
              status: DocumentStatus.approved, allowed: [DocumentStatus.voided], moneyLocked: true, canRecordPayment: true),
        ),
      );
      await tester.tap(find.text('Void invoice'));
      await tester.pumpAndSettle();
      expect(find.text('Void this invoice?'), findsOneWidget);
      expect(gateway.calls, isEmpty);
      await tester.tap(find.descendant(of: find.byType(AlertDialog), matching: find.text('Void invoice')));
      await tester.pumpAndSettle();
      expect(gateway.calls.first, 'status:voided');
    });

    testWidgets('duplicating opens a fresh draft with the same content and no number', (tester) async {
      final gateway = _FakeGateway();
      await openForm(
        tester,
        gateway,
        doc: _issuedInvoice(),
        preload: InvoiceFormPreload(
          org: _org(),
          clients: [_client],
          transitions: const DocumentTransitions(
              status: DocumentStatus.approved, allowed: [], moneyLocked: true, canRecordPayment: true),
        ),
      );
      await tester.tap(find.text('Duplicate as new draft'));
      await tester.pumpAndSettle();
      expect(find.text('New invoice'), findsOneWidget);
      expect(find.text('Save & issue'), findsOneWidget);
      expect(find.text('This invoice has been issued'), findsNothing);
      expect(find.text('Assigned when you save'), findsOneWidget);
    });
  });
}

/// Records what the form asks the server to do, and answers like the real server would.
class _FakeGateway extends InvoiceFormGateway {
  final List<String> calls = [];
  final List<String> referencesSent = [];
  final List<Document> documentsSent = [];
  List<(String, String)> lastExtraFields = const [];
  String lastPdfSubject = '';
  Object? failCreate;

  Document _answer(Document doc) => Document(id: 42, orgId: doc.orgId, kind: 'invoice', reference: doc.reference.isEmpty ? 'INV-0042' : doc.reference);

  @override
  Future<Document> create(Document doc) async {
    calls.add('create');
    documentsSent.add(doc);
    referencesSent.add(doc.reference);
    if (failCreate != null) throw failCreate!;
    return _answer(doc);
  }

  @override
  Future<Document> update(Document doc) async {
    calls.add('update');
    documentsSent.add(doc);
    referencesSent.add(doc.reference);
    return _answer(doc);
  }

  @override
  Future<void> setStatus(int id, DocumentStatus status) async => calls.add('status:${status.name}');

  @override
  Future<DocumentTransitions> transitions(int id) async =>
      const DocumentTransitions(status: DocumentStatus.draft, allowed: [], moneyLocked: false, canRecordPayment: false);

  @override
  Future<String?> storePdf(int id, Invoice invoice,
      {required String subject, required bool showSubtotal, required String currency, List<(String, String)> extraFields = const []}) async {
    calls.add('pdf');
    lastExtraFields = extraFields;
    lastPdfSubject = subject;
    return 'org/invoice/$id.pdf';
  }
}
