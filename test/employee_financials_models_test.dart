import 'dart:convert';
import 'package:flutter_test/flutter_test.dart';
import 'package:business_saas/models/models.dart';

void main() {
  group('Employee Financials Models & Payload Tests', () {
    test('EmployeeAdvance toPayload and fromRow with metadata roundtrip', () {
      final advance = EmployeeAdvance(
        employeeId: 42,
        advanceType: 'SITE_DISBURSEMENT',
        amountMinor: 1500000,
        currency: '₹',
        requestDate: '2025-03-01',
        neededByDate: '2025-03-05',
        recoveryMethod: 'INSTALLMENTS',
        installmentsCount: 3,
        purpose: 'Site material advance',
        notes: 'Urgent cement procurement',
      );

      final payload = advance.toPayload();
      expect(payload['employee_id'], 42);
      expect(payload['advance_type'], 'SITE_DISBURSEMENT');
      expect(payload['amount_minor'], 1500000);
      expect(payload['needed_by_date'], '2025-03-05');
      expect(payload['recovery_method'], 'INSTALLMENTS');
      expect(payload['installments_count'], 3);
      expect(payload['purpose'], 'Site material advance');

      final serverRow = <String, dynamic>{
        'id': 101,
        'org_id': 1,
        'employee_id': 42,
        'advance_number': 'ADV-1001',
        'advance_type': 'SITE_DISBURSEMENT',
        'amount_minor': 1500000,
        'disbursed_amount_minor': 1500000,
        'repaid_amount_minor': 500000,
        'disbursed_date': '2025-03-02',
        'status': 'DISBURSED',
        'recovery_method': 'INSTALLMENTS',
        'notes': 'Urgent cement procurement',
        'meta_json': jsonEncode({
          'currency': '₹',
          'request_date': '2025-03-01',
          'needed_by_date': '2025-03-05',
          'installments_count': 3,
          'purpose': 'Site material advance',
        }),
        'employee_name': 'Ananya Sharma',
        'employee_code': 'EMP-0042',
      };

      final parsed = EmployeeAdvance.fromRow(serverRow);
      expect(parsed.id, 101);
      expect(parsed.employeeId, 42);
      expect(parsed.advanceNumber, 'ADV-1001');
      expect(parsed.advanceType, 'SITE_DISBURSEMENT');
      expect(parsed.amountMinor, 1500000);
      expect(parsed.currency, '₹');
      expect(parsed.requestDate, '2025-03-01');
      expect(parsed.neededByDate, '2025-03-05');
      expect(parsed.installmentsCount, 3);
      expect(parsed.purpose, 'Site material advance');
      expect(parsed.employeeName, 'Ananya Sharma');
      expect(parsed.employeeCode, 'EMP-0042');
      expect(parsed.remainingAmountMinor, 1000000);
    });

    test('EmployeeLoan toPayload and fromRow with principal and interest normalization', () {
      final loan = EmployeeLoan(
        employeeId: 42,
        loanType: 'HOUSING',
        principalAmountMinor: 5000000,
        interestRatePercent: 7.5,
        termMonths: 24,
        currency: '₹',
        requestDate: '2025-03-01',
        startDeductionDate: '2025-04-01',
        purpose: 'House repairs',
        notes: 'Management approved',
      );

      final payload = loan.toPayload();
      expect(payload['employee_id'], 42);
      expect(payload['loan_type'], 'HOUSING');
      expect(payload['principal_minor'], 5000000);
      expect(payload['principal_amount_minor'], 5000000);
      expect(payload['interest_rate'], 7.5);
      expect(payload['interest_rate_percent'], 7.5);
      expect(payload['term_months'], 24);
      expect(payload['start_deduction_date'], '2025-04-01');

      final serverRow = <String, dynamic>{
        'id': 202,
        'org_id': 1,
        'employee_id': 42,
        'loan_number': 'LN-1001',
        'principal_minor': 5000000,
        'interest_rate': 7.5,
        'term_months': 24,
        'monthly_installment_minor': 225000,
        'total_repayable_minor': 5400000,
        'total_repaid_minor': 1000000,
        'balance_minor': 4000000,
        'status': 'ACTIVE',
        'notes': 'Management approved',
        'meta_json': jsonEncode({
          'loan_type': 'HOUSING',
          'currency': '₹',
          'request_date': '2025-03-01',
          'start_deduction_date': '2025-04-01',
          'purpose': 'House repairs',
        }),
        'employee_name': 'Ananya Sharma',
        'employee_code': 'EMP-0042',
      };

      final parsed = EmployeeLoan.fromRow(serverRow);
      expect(parsed.id, 202);
      expect(parsed.loanNumber, 'LN-1001');
      expect(parsed.loanType, 'HOUSING');
      expect(parsed.principalAmountMinor, 5000000);
      expect(parsed.interestRatePercent, 7.5);
      expect(parsed.termMonths, 24);
      expect(parsed.currency, '₹');
      expect(parsed.startDeductionDate, '2025-04-01');
      expect(parsed.purpose, 'House repairs');
      expect(parsed.employeeName, 'Ananya Sharma');
      expect(parsed.balanceMinor, 4000000);
    });

    test('EmployeeReimbursement toPayload falls back to title if description empty', () {
      final claim = EmployeeReimbursement(
        employeeId: 42,
        category: 'TOOLS_MATERIALS',
        title: 'Hardware drill set',
        description: '', // left blank by user
        amountMinor: 250000,
        currency: '₹',
        expenseDate: '2025-03-01',
        isBillable: true,
      );

      final payload = claim.toPayload();
      expect(payload['employee_id'], 42);
      expect(payload['category'], 'TOOLS_MATERIALS');
      expect(payload['title'], 'Hardware drill set');
      // Description is guaranteed non-empty for backend validation
      expect(payload['description'], 'Hardware drill set');
      expect(payload['amount_minor'], 250000);
      expect(payload['is_billable'], true);

      final serverRow = <String, dynamic>{
        'id': 303,
        'org_id': 1,
        'employee_id': 42,
        'claim_number': 'EXP-1001',
        'category': 'TOOLS_MATERIALS',
        'amount_minor': 250000,
        'description': 'Hardware drill set',
        'expense_date': '2025-03-01',
        'is_billable': 1,
        'status': 'APPROVED',
        'meta_json': jsonEncode({
          'title': 'Hardware drill set',
          'currency': '₹',
        }),
        'employee_name': 'Ananya Sharma',
        'employee_code': 'EMP-0042',
        'project_name': 'Highway Flyover',
      };

      final parsed = EmployeeReimbursement.fromRow(serverRow);
      expect(parsed.id, 303);
      expect(parsed.claimNumber, 'EXP-1001');
      expect(parsed.title, 'Hardware drill set');
      expect(parsed.category, 'TOOLS_MATERIALS');
      expect(parsed.amountMinor, 250000);
      expect(parsed.isBillable, true);
      expect(parsed.employeeName, 'Ananya Sharma');
      expect(parsed.projectName, 'Highway Flyover');
    });

    test('EmployeeLedgerEntry fromRow preserves currency (AED) and handles PAYOUT direction', () {
      final serverRow = <String, dynamic>{
        'id': 404,
        'org_id': 1,
        'employee_id': 42,
        'entry_type': 'PAYROLL_NET_PAY',
        'direction': 'PAYOUT',
        'amount_minor': 415000,
        'balance_after_minor': 168000,
        'currency': 'AED',
        'entry_date': '2026-02-01',
        'description': 'Net salary payout for Jan 2026',
        'employee_name': 'Zaid Khan',
      };

      final parsed = EmployeeLedgerEntry.fromRow(serverRow);
      expect(parsed.id, 404);
      expect(parsed.employeeId, 42);
      expect(parsed.entryType, 'PAYROLL_NET_PAY');
      expect(parsed.direction, 'PAYOUT');
      expect(parsed.amountMinor, 415000);
      expect(parsed.balanceAfterMinor, 168000);
      expect(parsed.currency, 'AED');
      expect(parsed.entryDate, '2026-02-01');
    });
  });
}
