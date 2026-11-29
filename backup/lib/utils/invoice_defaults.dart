import '../models/models.dart';

/// What a new invoice should start with, taken from the organization's own settings (due days, payment terms and the
/// retention its business preset asks for) instead of values hard-coded in the form.
class InvoiceDefaults {
  final int dueDays;
  final String paymentTerms;
  final double retentionPercent;
  final String bankDetails;

  const InvoiceDefaults({
    required this.dueDays,
    required this.paymentTerms,
    required this.retentionPercent,
    required this.bankDetails,
  });

  factory InvoiceDefaults.fromOrganization(Organization org) {
    final rawRetention = org.metaJson['default_retention_percent'];
    final retention = rawRetention is num ? rawRetention.toDouble() : 0.0;
    final days = org.defaultDueDays < 0 ? 0 : org.defaultDueDays;
    final configured = org.defaultPaymentTerms.trim();
    return InvoiceDefaults(
      dueDays: days,
      retentionPercent: retention < 0 ? 0 : retention,
      // The organization's own wording wins; otherwise describe the days and retention that apply.
      paymentTerms: configured.isNotEmpty ? configured : suggestedPaymentTerms(days: days, retention: retention),
      bankDetails: org.bankDetails,
    );
  }
}

/// Plain-language payment terms for a due period and an optional retention percentage.
String suggestedPaymentTerms({required int days, double retention = 0}) {
  final onReceipt = days == 0;
  if (retention > 0) {
    final progress = (100 - retention).toStringAsFixed(0);
    final held = retention.toStringAsFixed(0);
    return '$progress% Progress payment due ${onReceipt ? 'on receipt' : 'within $days days'}.\n'
        '$held% Retention upon final inspection & handover.';
  }
  return onReceipt ? 'Payment due on receipt.' : 'Payment due within $days days from invoice date.';
}

/// The status "Save & issue" moves an invoice to: owners and admins issue it, everyone else sends it for approval.
DocumentStatus issueTargetStatus({required bool isAdmin}) =>
    isAdmin ? DocumentStatus.approved : DocumentStatus.pendingApproval;

/// Statuses in which an invoice can still be edited freely and has not been issued.
bool isPreIssueStatus(DocumentStatus status) =>
    status == DocumentStatus.draft || status == DocumentStatus.open || status == DocumentStatus.pendingApproval;
