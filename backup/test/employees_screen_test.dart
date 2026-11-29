import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:business_saas/models/models.dart';
import 'package:business_saas/screens/employees_screen.dart';
import 'package:business_saas/screens/employee_profile_screen.dart';
import 'package:business_saas/services/database.dart';
import 'package:business_saas/services/session.dart';

Future<void> _pump(WidgetTester tester, Widget child) async {
  await tester.binding.setSurfaceSize(const Size(1200, 1000));
  addTearDown(() => tester.binding.setSurfaceSize(null));
  await tester.pumpWidget(
    MaterialApp(
      home: Scaffold(body: SizedBox(height: 1000, child: child)),
    ),
  );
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

  group('Employee Model & Master Data Foundations', () {
    test('displayName and initials format correctly with split names and preferred name', () {
      final emp = Employee(
        firstName: 'John',
        middleName: 'William',
        lastName: 'Doe',
        preferredName: 'Johnny',
        workerType: 'employee',
      );

      expect(emp.displayName, 'John (Johnny) Doe');
      expect(emp.initials, 'JD');
    });

    test('lifecycle state getters distinguish active, notice, terminated, and archived', () {
      final active = Employee(status: 'Active');
      expect(active.isActive, isTrue);
      expect(active.isTerminated, isFalse);
      expect(active.isArchived, isFalse);

      final notice = Employee(status: 'Notice Period');
      expect(notice.isNotice, isTrue);
      expect(notice.isActive, isFalse);

      final terminated = Employee(status: 'Terminated');
      expect(terminated.isTerminated, isTrue);
      expect(terminated.isActive, isFalse);

      final archived = Employee(status: 'Archived');
      expect(archived.isArchived, isTrue);
      expect(archived.isActive, isFalse);
    });

    test('contractor detection and contractorType evaluation', () {
      final directStaff = Employee(workerType: 'employee');
      expect(directStaff.isContractor, isFalse);

      final sub = Employee(workerType: 'subcontractor', contractorType: 'subcontractor');
      expect(sub.isContractor, isTrue);

      final freelancer = Employee(workerType: 'contractor', contractorType: 'freelancer');
      expect(freelancer.isContractor, isTrue);
      expect(freelancer.contractorType, 'freelancer');
    });

    test('fromRow correctly parses master data fields', () {
      final row = {
        'id': 42,
        'name': 'Sarah Connor',
        'first_name': 'Sarah',
        'middle_name': 'Jean',
        'last_name': 'Connor',
        'preferred_name': 'Sarah',
        'email': 'sconnor@example.com',
        'personal_email': 'sarah.personal@example.com',
        'phone': '+1 555 1234',
        'alternate_phone': '+1 555 5678',
        'role': 'Lead Engineer',
        'department': 'Engineering',
        'status': 'Active',
        'worker_type': 'employee',
        'contractor_type': '',
        'manager_id': 10,
        'manager_name': 'John Reese',
        'direct_reports_count': 3,
        'documents_count': 4,
        'expiring_docs_count': 1,
        'joining_date': '2026-01-15',
        'probation_end_date': '2026-04-15',
        'notice_start_date': null,
        'salary': 12000.0,
      };

      final emp = Employee.fromRow(row);
      expect(emp.id, 42);
      expect(emp.firstName, 'Sarah');
      expect(emp.middleName, 'Jean');
      expect(emp.lastName, 'Connor');
      expect(emp.preferredName, 'Sarah');
      expect(emp.personalEmail, 'sarah.personal@example.com');
      expect(emp.alternatePhone, '+1 555 5678');
      expect(emp.managerId, 10);
      expect(emp.managerName, 'John Reese');
      expect(emp.directReportsCount, 3);
      expect(emp.documentsCount, 4);
      expect(emp.expiringDocsCount, 1);
      expect(emp.probationEndDate, DateTime(2026, 4, 15));
    });

    test('EmployeeDocument dynamically computes temporal expiry status and badges', () {
      final validDoc = EmployeeDocument.fromJson({
        'id': 1,
        'employee_id': 42,
        'document_type': 'passport',
        'title': 'International Passport',
        'temporal_status': 'VALID',
        'is_expiring_soon': false,
        'is_expired': false,
      });
      expect(validDoc.temporalStatus, 'VALID');
      expect(validDoc.isExpiringSoon, isFalse);

      final expiringSoonDoc = EmployeeDocument.fromJson({
        'id': 2,
        'employee_id': 42,
        'document_type': 'visa',
        'title': 'Employment Visa',
        'temporal_status': 'EXPIRING_SOON',
        'is_expiring_soon': true,
        'is_expired': false,
      });
      expect(expiringSoonDoc.temporalStatus, 'EXPIRING_SOON');
      expect(expiringSoonDoc.isExpiringSoon, isTrue);

      final expiredDoc = EmployeeDocument.fromJson({
        'id': 3,
        'employee_id': 42,
        'document_type': 'national_id',
        'title': 'National Identity Card',
        'temporal_status': 'EXPIRED',
        'is_expiring_soon': false,
        'is_expired': true,
      });
      expect(expiredDoc.temporalStatus, 'EXPIRED');
      expect(expiredDoc.isExpired, isTrue);
    });

    test('employeePayload properly serializes all master data and lifecycle fields', () {
      final emp = Employee(
        id: 1,
        name: 'Alex Mercer',
        firstName: 'Alex',
        lastName: 'Mercer',
        email: 'alex@rook.io',
        personalEmail: 'alex.personal@gmail.com',
        phone: '+971 50 123 4567',
        alternatePhone: '+971 55 987 6543',
        role: 'Site Supervisor',
        department: 'Operations',
        workerType: 'contractor',
        contractorType: 'consultant',
        managerId: 5,
        status: 'Active',
        joiningDate: DateTime(2026, 3, 1),
        probationEndDate: DateTime(2026, 6, 1),
        noticeStartDate: null,
        salary: 8500.0,
      );

      final payload = Database.employeePayload(emp);
      expect(payload['first_name'], 'Alex');
      expect(payload['last_name'], 'Mercer');
      expect(payload['personal_email'], 'alex.personal@gmail.com');
      expect(payload['alternate_phone'], '+971 55 987 6543');
      expect(payload['worker_type'], 'contractor');
      expect(payload['contractor_type'], 'consultant');
      expect(payload['manager_id'], 5);
      expect(payload['probation_end_date'], '2026-06-01');
      expect(payload['salary'], 8500.0);
    });
  });

  group('EmployeesScreen Widgets', () {
    testWidgets('renders header, tabs, and action controls correctly', (tester) async {
      await _pump(tester, const EmployeesScreen());

      expect(find.text('Employees'), findsOneWidget);
      expect(find.text('Manage your team members, roles, departments, and records.'), findsOneWidget);
      expect(find.text('Payroll & Payslips'), findsOneWidget);
      expect(find.text('Add Employee'), findsOneWidget);

      await tester.pumpAndSettle();
      expect(tester.takeException(), isNull);
    });

    testWidgets('EmployeeProfileScreen renders all 5 master data tabs cleanly', (tester) async {
      final sample = Employee(
        id: 99,
        name: 'Diana Prince',
        firstName: 'Diana',
        lastName: 'Prince',
        email: 'diana@rook.io',
        role: 'Chief Architect',
        department: 'Engineering',
        workerType: 'employee',
        status: 'Active',
        salary: 15000,
        metaJson: {'currency': 'AED'},
        joiningDate: DateTime(2026, 1, 1),
      );

      await _pump(
        tester,
        EmployeeProfileScreen(
          employeeId: 99,
          initialEmployee: sample,
        ),
      );

      // Verify Hero Header
      expect(find.text('Diana Prince'), findsWidgets);
      expect(find.text('Chief Architect'), findsWidgets);

      // Verify the 5 enterprise tabs
      expect(find.text('Overview'), findsOneWidget);
      expect(find.text('Employment & History'), findsOneWidget);
      expect(find.text('Compensation'), findsOneWidget);
      expect(find.text('Documents & Compliance'), findsOneWidget);
      expect(find.text('Activity & Financials'), findsOneWidget);

      // Verify Documents tab search and category chips
      await tester.tap(find.text('Documents & Compliance'));
      await tester.pumpAndSettle();
      expect(find.text('Worker Identity & Compliance Documents'), findsOneWidget);
      expect(find.textContaining('ALL'), findsWidgets);

      // Verify Financials tab inline KPI cards & action
      await tester.tap(find.text('Activity & Financials'));
      await tester.pumpAndSettle();
      expect(find.text('Open Full Financial Hub'), findsOneWidget);
      expect(find.text('Employee Financial Snapshot'), findsOneWidget);
      expect(find.text('Outstanding Advances'), findsOneWidget);
      expect(find.text('Active Loans'), findsOneWidget);

      expect(tester.takeException(), isNull);
    });

    testWidgets('EmployeeProfileScreen formats HOURLY compensation with / hour instead of / month', (tester) async {
      final hourlyEmp = Employee(
        id: 101,
        name: 'James Worker',
        firstName: 'James',
        lastName: 'Worker',
        email: 'james@rook.io',
        role: 'Site Welder',
        department: 'Operations',
        workerType: 'employee',
        employmentType: 'HOURLY',
        status: 'Active',
        salary: 40.0,
        metaJson: {'currency': 'AED'},
        joiningDate: DateTime(2026, 1, 1),
      );

      await _pump(
        tester,
        EmployeeProfileScreen(
          employeeId: 101,
          initialEmployee: hourlyEmp,
        ),
      );

      // Switch to Compensation tab
      await tester.tap(find.text('Compensation'));
      await tester.pumpAndSettle();

      // Verify Compensation tab shows HOURLY RATE header and / hour
      expect(find.text('HOURLY RATE'), findsOneWidget);
      expect(find.text('AED 40.00 / hour'), findsOneWidget);
      expect(find.textContaining('/ month'), findsNothing);

      expect(tester.takeException(), isNull);
    });

    test('Employee rate period getters correctly distinguish hourly, daily, shift, annual, and monthly', () {
      final hourly = Employee(employmentType: 'HOURLY', salary: 40.0);
      expect(hourly.isHourly, isTrue);
      expect(hourly.isMonthly, isFalse);
      expect(hourly.ratePeriodLabel, '/ hour');
      expect(hourly.ratePeriodShort, '/ hr');
      expect(hourly.payTypeLabel, 'Hourly Rate');
      expect(hourly.payCardHeader, 'HOURLY RATE');

      final monthly = Employee(employmentType: 'FULL_TIME', salary: 5000.0);
      expect(monthly.isHourly, isFalse);
      expect(monthly.isMonthly, isTrue);
      expect(monthly.ratePeriodLabel, '/ month');
      expect(monthly.ratePeriodShort, '/ mo');
      expect(monthly.payTypeLabel, 'Monthly Salary');
      expect(monthly.payCardHeader, 'MONTHLY BASE PAY');

      final daily = Employee(
        employmentType: 'CONTRACT',
        salary: 300.0,
        activeCompensation: Compensation(payType: 'daily', rateMinor: 30000),
      );
      expect(daily.isDaily, isTrue);
      expect(daily.ratePeriodLabel, '/ day');
      expect(daily.ratePeriodShort, '/ day');
      expect(daily.payTypeLabel, 'Daily Rate');
      expect(daily.payCardHeader, 'DAILY RATE');

      final annual = Employee(
        employmentType: 'FULL_TIME',
        salary: 120000.0,
        activeCompensation: Compensation(payType: 'annual_salary', rateMinor: 12000000),
      );
      expect(annual.isAnnual, isTrue);
      expect(annual.ratePeriodLabel, '/ year');
      expect(annual.ratePeriodShort, '/ yr');
      expect(annual.payTypeLabel, 'Annual Salary');
      expect(annual.payCardHeader, 'ANNUAL BASE PAY');
    });

    testWidgets('EmployeeCard renders HOURLY RATE and compact rate period / hr', (tester) async {
      final hourlyEmp = Employee(
        id: 77,
        name: 'Bob Worker',
        role: 'Site Electrician',
        department: 'Operations',
        employmentType: 'HOURLY',
        salary: 40.0,
      );

      await _pump(
        tester,
        EmployeeCard(
          employee: hourlyEmp,
          currencySymbol: 'AED',
          canDelete: false,
          onView: () {},
          onQuickView: () {},
          onEdit: () {},
          onDelete: () {},
          onTimesheets: () {},
          onFinancials: () {},
          onTerminate: () {},
          onArchive: () {},
          onRestore: () {},
        ),
      );

      expect(find.text('HOURLY RATE'), findsOneWidget);
      expect(find.text('AED 40.00 / hr'), findsOneWidget);
      expect(find.text('MONTHLY BASE PAY'), findsNothing);
    });

    testWidgets('EmployeeKpiStrip correctly handles pure hourly and mixed workforce', (tester) async {
      // 1. Pure hourly workforce: no fixed monthly obligations
      await _pump(
        tester,
        const EmployeeKpiStrip(
          totalCount: 1,
          activeCount: 1,
          directStaffCount: 1,
          activeDirectCount: 1,
          contractorCount: 0,
          activeContractorCount: 0,
          salaryByCurrency: {},
          hourlyWorkerCount: 1,
          primaryCurrency: 'AED',
        ),
      );

      expect(find.text('Timesheet Based'), findsOneWidget);
      expect(find.text('1 Hourly / variable worker'), findsOneWidget);

      // 2. Mixed workforce: salaried base + hourly timesheets
      await _pump(
        tester,
        const EmployeeKpiStrip(
          totalCount: 3,
          activeCount: 3,
          directStaffCount: 2,
          activeDirectCount: 2,
          contractorCount: 1,
          activeContractorCount: 1,
          salaryByCurrency: {'AED': 10000.0},
          hourlyWorkerCount: 1,
          primaryCurrency: 'AED',
        ),
      );

      expect(find.text('AED 10,000.00'), findsOneWidget);
      expect(find.text('Monthly base · +1 hourly (timesheets)'), findsOneWidget);
    });
  });
}

