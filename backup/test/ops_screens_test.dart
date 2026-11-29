// Smoke tests for the screens that talk to the Phase 12/13 endpoints. There is no server in a widget test, so every
// request fails; these check that each screen builds, shows its loading / error state and respects the user's role
// instead of throwing.
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';

import 'package:business_saas/models/models.dart';
import 'package:business_saas/screens/settings/api_keys_section.dart';
import 'package:business_saas/screens/settings/data_export_section.dart';
import 'package:business_saas/screens/settings/notifications_section.dart';
import 'package:business_saas/services/session.dart';
import 'package:business_saas/widgets/deleted_orgs_panel.dart';

Future<void> _pump(WidgetTester tester, Widget child) async {
  await tester.binding.setSurfaceSize(const Size(1200, 1000));
  addTearDown(() => tester.binding.setSurfaceSize(null));
  await tester.pumpWidget(MaterialApp(home: Scaffold(body: SizedBox(height: 1000, child: child))));
  await tester.pump();
}

void main() {
  setUp(() {
    Session.orgId = 1;
    Session.role = 'owner';
  });
  tearDown(() {
    Session.orgId = null;
    Session.role = null;
  });

  testWidgets('notifications: shows the status tabs and an error when the server is unreachable', (tester) async {
    await _pump(tester, const NotificationsSection());
    expect(find.text('To review'), findsOneWidget);
    expect(find.text('Approved'), findsOneWidget);
    expect(find.text('Dismissed'), findsOneWidget);
    await tester.pumpAndSettle();
    expect(find.textContaining('Error'), findsWidgets);
    expect(tester.takeException(), isNull);
  });

  testWidgets('api keys: owners get the create button, members get a plain explanation', (tester) async {
    await _pump(tester, const ApiKeysSection());
    expect(find.text('Create key'), findsOneWidget);
    await tester.pumpAndSettle();
    expect(tester.takeException(), isNull);

    Session.role = 'member';
    await _pump(tester, const ApiKeysSection());
    await tester.pumpAndSettle();
    expect(find.text('Create key'), findsNothing);
    expect(find.textContaining('Only owners and admins'), findsOneWidget);
  });

  testWidgets('data & export: owners see export and delete, admins see neither action', (tester) async {
    await _pump(tester, const DataExportSection());
    expect(find.text('Export to JSON'), findsOneWidget);
    expect(find.text('Delete organization…'), findsOneWidget);

    Session.role = 'admin';
    await _pump(tester, const DataExportSection());
    expect(find.text('Export to JSON'), findsNothing);
    expect(find.text('Delete organization…'), findsNothing);
    expect(find.textContaining('Only the organization owner'), findsOneWidget);
  });

  testWidgets('deleting asks for the slug and keeps the button disabled until it matches', (tester) async {
    await _pump(tester, const DataExportSection());
    await tester.tap(find.text('Delete organization…'));
    await tester.pumpAndSettle();
    expect(find.textContaining('to confirm'), findsOneWidget);
    final deleteButton = find.widgetWithText(FilledButton, 'Delete');
    expect(tester.widget<FilledButton>(deleteButton).onPressed, isNull);
  });

  testWidgets('deleted organizations panel renders nothing when there is nothing to restore', (tester) async {
    await _pump(tester, const DeletedOrgsPanel());
    await tester.pumpAndSettle();
    expect(find.text('Recently deleted'), findsNothing);
    expect(tester.takeException(), isNull);
  });

  group('create API key dialog', () {
    const scopes = [
      ApiKeyScope('clients:read', 'Read clients'),
      ApiKeyScope('clients:write', 'Create and update clients'),
      ApiKeyScope('documents:read', 'Read documents'),
    ];

    testWidgets('needs a name and at least one permission before it submits', (tester) async {
      await _pump(tester, const Center(child: CreateApiKeyDialog(scopes: scopes)));
      await tester.tap(find.text('Create'));
      await tester.pump();
      expect(find.text('Give the key a name'), findsOneWidget);
      await tester.enterText(find.byType(TextField).first, 'Assistant');
      await tester.tap(find.text('Create'));
      await tester.pump();
      expect(find.text('Choose at least one permission'), findsOneWidget);
    });

    testWidgets('"Read only" ticks exactly the read permissions and "Clear" empties them', (tester) async {
      await _pump(tester, const Center(child: CreateApiKeyDialog(scopes: scopes)));
      await tester.tap(find.text('Read only'));
      await tester.pump();
      List<bool?> ticks() => tester.widgetList<CheckboxListTile>(find.byType(CheckboxListTile)).map((t) => t.value).toList();
      expect(ticks(), [true, false, true]);
      await tester.tap(find.text('Clear'));
      await tester.pump();
      expect(ticks(), [false, false, false]);
    });
  });

  testWidgets('the new key is shown in full with a copy button', (tester) async {
    const info = ApiKeyInfo(id: 1, name: 'Assistant', keyPrefix: 'rk_live_abcd', secret: 'rk_live_abcdEFGHsecret');
    await _pump(tester, const Center(child: NewApiKeyDialog(info: info)));
    expect(find.text('rk_live_abcdEFGHsecret'), findsOneWidget);
    expect(find.text('Copy'), findsOneWidget);
    expect(find.text("I've saved it"), findsOneWidget);
  });

  group('notification draft card', () {
    NotificationDraft draft({String status = 'pending', String recipient = 'buyer@example.com'}) => NotificationDraft(
        id: 1, kind: 'invoice_reminder', title: 'Payment reminder: INV-1', body: 'Hello there', recipient: recipient, status: status);

    Widget card(NotificationDraft d, {bool canDecide = true, bool canEmail = false}) => SingleChildScrollView(
          child: NotificationDraftCard(
            draft: d,
            busy: false,
            onApprove: canDecide ? () {} : null,
            onDismiss: canDecide ? () {} : null,
            onEmail: canEmail ? () {} : null,
            onCopy: () {},
          ),
        );

    testWidgets('a pending draft offers approve and dismiss to people who may decide', (tester) async {
      await _pump(tester, card(draft()));
      expect(find.text('Payment reminder: INV-1'), findsOneWidget);
      expect(find.text('To: buyer@example.com'), findsOneWidget);
      expect(find.text('Approve'), findsOneWidget);
      expect(find.text('Dismiss'), findsOneWidget);
    });

    testWidgets('members see the draft but are told who decides', (tester) async {
      await _pump(tester, card(draft(), canDecide: false));
      expect(find.text('Approve'), findsNothing);
      expect(find.textContaining('owner or admin decides'), findsOneWidget);
    });

    testWidgets('an approved draft offers email and copy but no further decision', (tester) async {
      await _pump(tester, card(draft(status: 'approved'), canEmail: true));
      expect(find.text('Approve'), findsNothing);
      expect(find.text('Open in email'), findsOneWidget);
      expect(find.text('Copy text'), findsOneWidget);
    });
  });
}
