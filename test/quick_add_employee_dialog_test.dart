import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:business_saas/models/models.dart';
import 'package:business_saas/widgets/quick_add_employee_dialog.dart';

void main() {
  Widget buildTestableWidget(Widget child) {
    return MaterialApp(
      home: Scaffold(
        body: child,
      ),
    );
  }

  group('QuickAddEmployeeDialog Widget Tests', () {
    testWidgets('renders all essential fields and controls', (tester) async {
      await tester.pumpWidget(buildTestableWidget(
        const QuickAddEmployeeDialog(),
      ));
      await tester.pumpAndSettle();

      expect(find.text('Quick Add Staff'), findsOneWidget);
      expect(find.text('Direct Employee'), findsOneWidget);
      expect(find.text('Contractor / Freelancer'), findsOneWidget);
      expect(find.text('Full Name *'), findsOneWidget);
      expect(find.text('Work Email'), findsOneWidget);
      expect(find.text('Job Title / Role'), findsOneWidget);
      expect(find.text('Department'), findsOneWidget);
      expect(find.text('Joining Date'), findsOneWidget);
      expect(find.text('Base Salary / Rate'), findsOneWidget);
      expect(find.text('Add Staff'), findsOneWidget);
      expect(find.text('Cancel'), findsOneWidget);
    });

    testWidgets('validates required name field before submitting', (tester) async {
      await tester.pumpWidget(buildTestableWidget(
        const QuickAddEmployeeDialog(),
      ));
      await tester.pumpAndSettle();

      // Click Add Staff without typing name
      await tester.tap(find.text('Add Staff'));
      await tester.pumpAndSettle();

      expect(find.text('Full name is required'), findsOneWidget);
    });

    testWidgets('populates Employee and returns on submit', (tester) async {
      Employee? submittedEmployee;

      await tester.pumpWidget(MaterialApp(
        home: Scaffold(
          body: Builder(
            builder: (context) => ElevatedButton(
              onPressed: () async {
                submittedEmployee = await showDialog<Employee>(
                  context: context,
                  builder: (_) => const QuickAddEmployeeDialog(),
                );
              },
              child: const Text('Open'),
            ),
          ),
        ),
      ));

      await tester.tap(find.text('Open'));
      await tester.pumpAndSettle();

      // Enter Name
      await tester.enterText(
        find.widgetWithText(TextField, 'e.g. Zaid Khan'),
        'Zaid Khan',
      );
      // Enter Email
      await tester.enterText(
        find.widgetWithText(TextField, 'e.g. zaid@company.com'),
        'zaid@example.ae',
      );
      // Enter Salary
      await tester.enterText(
        find.widgetWithText(TextField, 'e.g. 5000'),
        '4150',
      );

      await tester.tap(find.text('Add Staff'));
      await tester.pumpAndSettle();

      expect(submittedEmployee, isNotNull);
      expect(submittedEmployee!.name, 'Zaid Khan');
      expect(submittedEmployee!.firstName, 'Zaid');
      expect(submittedEmployee!.lastName, 'Khan');
      expect(submittedEmployee!.email, 'zaid@example.ae');
      expect(submittedEmployee!.salary, 4150.0);
    });

    testWidgets('invokes onOpenFullForm callback when requested', (tester) async {
      bool fullFormRequested = false;

      await tester.pumpWidget(MaterialApp(
        home: Scaffold(
          body: Builder(
            builder: (context) => ElevatedButton(
              onPressed: () {
                showDialog(
                  context: context,
                  builder: (_) => QuickAddEmployeeDialog(
                    onOpenFullForm: () {
                      fullFormRequested = true;
                    },
                  ),
                );
              },
              child: const Text('Open'),
            ),
          ),
        ),
      ));

      await tester.tap(find.text('Open'));
      await tester.pumpAndSettle();

      expect(find.text('Open Detailed Form'), findsOneWidget);
      await tester.tap(find.text('Open Detailed Form'));
      await tester.pumpAndSettle();

      expect(fullFormRequested, isTrue);
    });
  });
}
