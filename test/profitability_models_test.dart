import 'package:flutter_test/flutter_test.dart';
import 'package:business_saas/models/models.dart';

void main() {
  group('Phase 6: Project Profitability & Cost Breakdown Models', () {
    test('CostBreakdown deserialization handles all multi-source categories', () {
      final json = {
        'labor_minor': 120000,
        'labor': 1200.0,
        'timesheet_labor_minor': 80000,
        'timesheet_labor': 800.0,
        'direct_labor_expense_minor': 40000,
        'direct_labor_expense': 400.0,
        'materials_minor': 50000,
        'materials': 500.0,
        'equipment_minor': 30000,
        'equipment': 300.0,
        'subcontractor_minor': 60000,
        'subcontractor': 600.0,
        'reimbursements_minor': 15000,
        'reimbursements': 150.0,
        'travel_minor': 10000,
        'travel': 100.0,
        'overhead_minor': 25000,
        'overhead': 250.0,
        'other_minor': 5000,
        'other': 50.0,
        'total_minor': 315000,
        'total': 3150.0,
      };

      final cb = CostBreakdown.fromMap(json);

      expect(cb.laborMinor, 120000);
      expect(cb.labor, 1200.0);
      expect(cb.timesheetLaborMinor, 80000);
      expect(cb.directLaborExpenseMinor, 40000);
      expect(cb.materialsMinor, 50000);
      expect(cb.equipmentMinor, 30000);
      expect(cb.subcontractorMinor, 60000);
      expect(cb.reimbursementsMinor, 15000);
      expect(cb.travelMinor, 10000);
      expect(cb.overheadMinor, 25000);
      expect(cb.otherMinor, 5000);
      expect(cb.totalMinor, 315000);
      expect(cb.total, 3150.0);
    });

    test('LaborHoursSummary parses regular and overtime hours accurately', () {
      final json = {
        'regular_hours': 40.5,
        'overtime_hours': 7.5,
        'total_hours': 48.0,
      };

      final lh = LaborHoursSummary.fromMap(json);

      expect(lh.regularHours, 40.5);
      expect(lh.overtimeHours, 7.5);
      expect(lh.totalHours, 48.0);
    });

    test('ProjectProfitability parses full financial realization & margins', () {
      final json = {
        'project_id': 42,
        'project_name': 'Skyline Commercial',
        'currency': '₹',
        'contract_value': 100000.0,
        'contract_value_minor': 10000000,
        'revised_contract_value': 120000.0,
        'revised_contract_value_minor': 12000000,
        'revenue': 80000.0,
        'revenue_minor': 8000000,
        'cash_collected': 60000.0,
        'cash_collected_minor': 6000000,
        'outstanding_receivable': 20000.0,
        'outstanding_receivable_minor': 2000000,
        'retention_held': 8000.0,
        'retention_held_minor': 800000,
        'unbilled_work': 15000.0,
        'unbilled_work_minor': 1500000,
        'cost': 50000.0,
        'cost_minor': 5000000,
        'cost_breakdown': {
          'labor': 25000.0,
          'materials': 15000.0,
          'equipment': 5000.0,
          'subcontractor': 5000.0,
          'total': 50000.0,
        },
        'labor_hours': {
          'regular_hours': 120.0,
          'overtime_hours': 15.0,
          'total_hours': 135.0,
        },
        'subcontractor_commitments': 20000.0,
        'subcontractor_commitments_minor': 2000000,
        'profit': 30000.0,
        'profit_minor': 3000000,
        'gross_margin_percent': 37.5,
        'projected_profit': 70000.0,
        'projected_profit_minor': 7000000,
        'projected_margin_percent': 58.33,
        'cost_burn_rate_percent': 41.67,
        'invoiced_progress_percent': 66.67,
        'cash_realization_percent': 75.0,
        'is_over_budget': false,
        'is_at_risk': false,
        'invoices_count': 4,
        'expenses_count': 12,
        'timesheets_count': 25,
        'reimbursements_count': 3,
      };

      final p = ProjectProfitability.fromMap(json);

      expect(p.projectId, 42);
      expect(p.projectName, 'Skyline Commercial');
      expect(p.revisedContractValue, 120000.0);
      expect(p.revenue, 80000.0);
      expect(p.cost, 50000.0);
      expect(p.profit, 30000.0);
      expect(p.grossMarginPercent, 37.5);
      expect(p.projectedProfit, 70000.0);
      expect(p.costBurnRatePercent, 41.67);
      expect(p.isOverBudget, isFalse);
      expect(p.isAtRisk, isFalse);
      expect(p.invoicesCount, 4);
      expect(p.timesheetsCount, 25);
    });

    test('PortfolioProfitabilitySummary aggregates projects ledger correctly', () {
      final json = {
        'currency': '₹',
        'total_projects': 3,
        'active_projects': 3,
        'at_risk_projects_count': 1,
        'over_budget_projects_count': 1,
        'portfolio_contract_value': 300000.0,
        'portfolio_contract_value_minor': 30000000,
        'portfolio_revised_contract_value': 320000.0,
        'portfolio_revised_contract_value_minor': 32000000,
        'portfolio_revenue': 200000.0,
        'portfolio_revenue_minor': 20000000,
        'portfolio_cost': 150000.0,
        'portfolio_cost_minor': 15000000,
        'portfolio_profit': 50000.0,
        'portfolio_profit_minor': 5000000,
        'portfolio_margin_percent': 25.0,
        'portfolio_cash_collected': 175000.0,
        'portfolio_cash_collected_minor': 17500000,
        'portfolio_burn_rate_percent': 46.88,
        'projects': [
          {
            'id': 1,
            'name': 'Project Alpha',
            'status': 'Active',
            'currency': '₹',
            'contract_value': 100000.0,
            'contract_value_minor': 10000000,
            'revised_contract_value': 100000.0,
            'revised_contract_value_minor': 10000000,
            'revenue': 80000.0,
            'revenue_minor': 8000000,
            'cost': 40000.0,
            'cost_minor': 4000000,
            'profit': 40000.0,
            'profit_minor': 4000000,
            'gross_margin_percent': 50.0,
            'cost_burn_rate_percent': 40.0,
            'invoiced_progress_percent': 80.0,
            'cash_collected': 70000.0,
            'cash_collected_minor': 7000000,
            'is_over_budget': false,
            'is_at_risk': false,
          },
          {
            'id': 2,
            'name': 'Project Beta',
            'status': 'Active',
            'currency': '₹',
            'contract_value': 100000.0,
            'contract_value_minor': 10000000,
            'revised_contract_value': 100000.0,
            'revised_contract_value_minor': 10000000,
            'revenue': 60000.0,
            'revenue_minor': 6000000,
            'cost': 110000.0,
            'cost_minor': 11000000,
            'profit': -50000.0,
            'profit_minor': -5000000,
            'gross_margin_percent': -83.33,
            'cost_burn_rate_percent': 110.0,
            'invoiced_progress_percent': 60.0,
            'cash_collected': 50000.0,
            'cash_collected_minor': 5000000,
            'is_over_budget': true,
            'is_at_risk': true,
          }
        ],
      };

      final summary = PortfolioProfitabilitySummary.fromMap(json);

      expect(summary.totalProjects, 3);
      expect(summary.atRiskProjectsCount, 1);
      expect(summary.overBudgetProjectsCount, 1);
      expect(summary.portfolioRevenue, 200000.0);
      expect(summary.portfolioProfit, 50000.0);
      expect(summary.projects.length, 2);
      expect(summary.projects[0].name, 'Project Alpha');
      expect(summary.projects[0].isOverBudget, isFalse);
      expect(summary.projects[1].name, 'Project Beta');
      expect(summary.projects[1].isOverBudget, isTrue);
    });
  });
}
