import 'package:flutter/material.dart';

import '../models/models.dart';
import '../services/database.dart';
import '../theme/app_theme.dart';
import '../utils/money.dart';

class ContractBillingTab extends StatefulWidget {
  final Project project;
  final String currencySymbol;
  final VoidCallback onRefresh;

  const ContractBillingTab({
    super.key,
    required this.project,
    required this.currencySymbol,
    required this.onRefresh,
  });

  @override
  State<ContractBillingTab> createState() => _ContractBillingTabState();
}

class _ContractBillingTabState extends State<ContractBillingTab> {
  bool _loading = true;
  List<Contract> _contracts = [];
  final Map<int, List<ContractItem>> _contractItems = {};
  final Map<int, List<ContractChangeOrder>> _changeOrders = {};
  final Set<int> _expandedContracts = {};
  final Map<int, int> _selectedContractSubTab = {}; // 0 = SOV, 1 = Variations

  @override
  void initState() {
    super.initState();
    _loadContracts();
  }

  Future<void> _loadContracts() async {
    setState(() => _loading = true);
    try {
      final list = await Database.listContracts(projectId: widget.project.id);
      _contracts = list;
      for (final c in list) {
        if (c.id != null) {
          _expandedContracts.add(c.id!);
          final items = await Database.listContractItems(c.id!);
          final cos = await Database.listChangeOrders(c.id!);
          _contractItems[c.id!] = items;
          _changeOrders[c.id!] = cos;
        }
      }
    } catch (e) {
      if (mounted) {
        ScaffoldMessenger.of(context).showSnackBar(
          SnackBar(content: Text('Failed to load contracts: $e'), backgroundColor: AppTheme.danger),
        );
      }
    } finally {
      if (mounted) setState(() => _loading = false);
    }
  }

  Future<void> _addContract() async {
    final created = await showDialog<Contract>(
      context: context,
      builder: (_) => ContractDialog(
        projectId: widget.project.id!,
        currencySymbol: widget.currencySymbol,
      ),
    );
    if (created != null) {
      await _loadContracts();
      widget.onRefresh();
    }
  }

  Future<void> _editContract(Contract contract) async {
    final updated = await showDialog<Contract>(
      context: context,
      builder: (_) => ContractDialog(
        projectId: widget.project.id!,
        currencySymbol: widget.currencySymbol,
        existing: contract,
      ),
    );
    if (updated != null) {
      await _loadContracts();
      widget.onRefresh();
    }
  }

  Future<void> _deleteContract(Contract contract) async {
    final confirm = await showDialog<bool>(
      context: context,
      builder: (_) => AlertDialog(
        title: const Text('Delete Contract'),
        content: Text('Are you sure you want to delete contract "${contract.title}" (${contract.contractNumber})? All SOV items and change orders will also be deleted.'),
        actions: [
          TextButton(onPressed: () => Navigator.pop(context, false), child: const Text('Cancel')),
          ElevatedButton(
            style: ElevatedButton.styleFrom(backgroundColor: AppTheme.danger, foregroundColor: Colors.white),
            onPressed: () => Navigator.pop(context, true),
            child: const Text('Delete'),
          ),
        ],
      ),
    );
    if (confirm == true && contract.id != null) {
      try {
        await Database.deleteContract(contract.id!);
        await _loadContracts();
        widget.onRefresh();
      } catch (e) {
        if (mounted) {
          ScaffoldMessenger.of(context).showSnackBar(
            SnackBar(content: Text('Failed to delete contract: $e'), backgroundColor: AppTheme.danger),
          );
        }
      }
    }
  }

  Future<void> _addContractItem(Contract contract) async {
    final item = await showDialog<ContractItem>(
      context: context,
      builder: (_) => ContractItemDialog(
        contractId: contract.id!,
        currencySymbol: contract.currency,
      ),
    );
    if (item != null) {
      final items = await Database.listContractItems(contract.id!);
      setState(() => _contractItems[contract.id!] = items);
    }
  }

  Future<void> _editContractItem(Contract contract, ContractItem item) async {
    final updated = await showDialog<ContractItem>(
      context: context,
      builder: (_) => ContractItemDialog(
        contractId: contract.id!,
        currencySymbol: contract.currency,
        existing: item,
      ),
    );
    if (updated != null) {
      final items = await Database.listContractItems(contract.id!);
      setState(() => _contractItems[contract.id!] = items);
    }
  }

  Future<void> _deleteContractItem(Contract contract, ContractItem item) async {
    if (item.id == null || contract.id == null) return;
    try {
      await Database.deleteContractItem(contract.id!, item.id!);
      final items = await Database.listContractItems(contract.id!);
      setState(() => _contractItems[contract.id!] = items);
    } catch (e) {
      if (mounted) {
        ScaffoldMessenger.of(context).showSnackBar(
          SnackBar(content: Text('Failed to delete item: $e'), backgroundColor: AppTheme.danger),
        );
      }
    }
  }

  Future<void> _addChangeOrder(Contract contract) async {
    final co = await showDialog<ContractChangeOrder>(
      context: context,
      builder: (_) => ChangeOrderDialog(
        contractId: contract.id!,
        currencySymbol: contract.currency,
      ),
    );
    if (co != null) {
      await _loadContracts();
      widget.onRefresh();
    }
  }

  Future<void> _updateChangeOrderStatus(Contract contract, ContractChangeOrder co, String newStatus) async {
    if (co.id == null || contract.id == null) return;
    try {
      await Database.updateChangeOrderStatus(contract.id!, co.id!, newStatus);
      await _loadContracts();
      widget.onRefresh();
    } catch (e) {
      if (mounted) {
        ScaffoldMessenger.of(context).showSnackBar(
          SnackBar(content: Text('Failed to update variation: $e'), backgroundColor: AppTheme.danger),
        );
      }
    }
  }

  Future<void> _deleteChangeOrder(Contract contract, ContractChangeOrder co) async {
    if (co.id == null || contract.id == null) return;
    try {
      await Database.deleteChangeOrder(contract.id!, co.id!);
      await _loadContracts();
      widget.onRefresh();
    } catch (e) {
      if (mounted) {
        ScaffoldMessenger.of(context).showSnackBar(
          SnackBar(content: Text('Failed to delete variation: $e'), backgroundColor: AppTheme.danger),
        );
      }
    }
  }

  Future<void> _openGenerateInvoiceDialog(Contract contract) async {
    final generated = await showDialog<bool>(
      context: context,
      builder: (_) => GenerateContractInvoiceDialog(
        contract: contract,
        currencySymbol: contract.currency,
      ),
    );
    if (generated == true) {
      await _loadContracts();
      widget.onRefresh();
    }
  }

  @override
  Widget build(BuildContext context) {
    if (_loading) {
      return const Center(child: CircularProgressIndicator());
    }

    if (_contracts.isEmpty) {
      return _buildEmptyState();
    }

    double totalOriginal = 0;
    double totalApprovedCO = 0;
    double totalRevised = 0;
    for (final c in _contracts) {
      totalOriginal += c.originalValue;
      totalApprovedCO += c.approvedChangeOrders;
      totalRevised += c.revisedValue;
    }

    return ListView(
      padding: const EdgeInsets.symmetric(horizontal: 24, vertical: 16),
      children: [
        // Top Summary Bar
        Container(
          padding: const EdgeInsets.all(16),
          decoration: BoxDecoration(
            color: AppTheme.surface,
            borderRadius: BorderRadius.circular(12),
            border: Border.all(color: AppTheme.border),
          ),
          child: Row(
            children: [
              _buildStatMetric('Contracts', '${_contracts.length}', Icons.assignment_outlined),
              const SizedBox(width: 24),
              _buildStatMetric('Original Value', '${widget.currencySymbol}${totalOriginal.toStringAsFixed(2)}', Icons.account_balance_wallet_outlined),
              const SizedBox(width: 24),
              _buildStatMetric('Approved Variations', '+${widget.currencySymbol}${totalApprovedCO.toStringAsFixed(2)}', Icons.trending_up_rounded, color: AppTheme.success),
              const SizedBox(width: 24),
              _buildStatMetric('Revised Contract Value', '${widget.currencySymbol}${totalRevised.toStringAsFixed(2)}', Icons.verified_outlined, color: AppTheme.accent),
              const Spacer(),
              ElevatedButton.icon(
                onPressed: _addContract,
                icon: const Icon(Icons.add_rounded, size: 18),
                label: const Text('New Contract'),
                style: ElevatedButton.styleFrom(
                  backgroundColor: AppTheme.accent,
                  foregroundColor: Colors.white,
                  padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 12),
                ),
              ),
            ],
          ),
        ),
        const SizedBox(height: 20),

        // Contract Cards
        for (final contract in _contracts) ...[
          _buildContractCard(contract),
          const SizedBox(height: 20),
        ],
      ],
    );
  }

  Widget _buildStatMetric(String label, String value, IconData icon, {Color? color}) {
    return Row(
      mainAxisSize: MainAxisSize.min,
      children: [
        Icon(icon, size: 20, color: color ?? AppTheme.muted),
        const SizedBox(width: 8),
        Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          mainAxisSize: MainAxisSize.min,
          children: [
            Text(label, style: TextStyle(fontSize: 11, color: AppTheme.muted, fontWeight: FontWeight.w500)),
            Text(value, style: TextStyle(fontSize: 14, fontWeight: FontWeight.bold, color: color ?? AppTheme.text)),
          ],
        ),
      ],
    );
  }

  Widget _buildEmptyState() {
    return Center(
      child: Padding(
        padding: const EdgeInsets.all(32),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            Container(
              padding: const EdgeInsets.all(20),
              decoration: BoxDecoration(
                color: AppTheme.accentSoft.withValues(alpha: 0.2),
                shape: BoxShape.circle,
              ),
              child: Icon(Icons.assignment_outlined, size: 48, color: AppTheme.accent),
            ),
            const SizedBox(height: 16),
            Text(
              'No Contracts Configured',
              style: TextStyle(fontSize: 18, fontWeight: FontWeight.bold, color: AppTheme.text),
            ),
            const SizedBox(height: 8),
            ConstrainedBox(
              constraints: const BoxConstraints(maxWidth: 480),
              child: Text(
                'Create a contract to manage Schedule of Values (SOV), approved change orders, retention withholding, and automated progress claims.',
                textAlign: TextAlign.center,
                style: TextStyle(fontSize: 13, color: AppTheme.muted, height: 1.4),
              ),
            ),
            const SizedBox(height: 24),
            ElevatedButton.icon(
              onPressed: _addContract,
              icon: const Icon(Icons.add_rounded, size: 18),
              label: const Text('Add Project Contract'),
              style: ElevatedButton.styleFrom(
                backgroundColor: AppTheme.accent,
                foregroundColor: Colors.white,
                padding: const EdgeInsets.symmetric(horizontal: 20, vertical: 14),
              ),
            ),
          ],
        ),
      ),
    );
  }

  Widget _buildContractCard(Contract c) {
    final cId = c.id ?? 0;
    final isExpanded = _expandedContracts.contains(cId);
    final activeTab = _selectedContractSubTab[cId] ?? 0;
    final items = _contractItems[cId] ?? [];
    final changeOrders = _changeOrders[cId] ?? [];

    return Container(
      decoration: BoxDecoration(
        color: AppTheme.surface,
        borderRadius: BorderRadius.circular(12),
        border: Border.all(color: AppTheme.border),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          // Header
          Padding(
            padding: const EdgeInsets.all(16),
            child: Row(
              children: [
                Expanded(
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Row(
                        children: [
                          Text(c.title, style: TextStyle(fontSize: 16, fontWeight: FontWeight.bold, color: AppTheme.text)),
                          const SizedBox(width: 8),
                          _badge(c.contractNumber, AppTheme.surface, AppTheme.text),
                          const SizedBox(width: 6),
                          _badge(c.billingModel.replaceAll('_', ' '), AppTheme.accentSoft.withValues(alpha: 0.3), AppTheme.accent),
                          const SizedBox(width: 6),
                          _badge(c.status, c.status == 'ACTIVE' ? AppTheme.successSoft : AppTheme.border, c.status == 'ACTIVE' ? AppTheme.success : AppTheme.muted),
                        ],
                      ),
                      const SizedBox(height: 6),
                      Text(
                        'Start: ${c.startDate}${c.endDate != null ? ' · End: ${c.endDate}' : ''} · Terms: ${c.paymentTerms.isNotEmpty ? c.paymentTerms : 'Standard Net 30'} · Retention: ${c.retentionPercent.toStringAsFixed(1)}%',
                        style: TextStyle(fontSize: 12, color: AppTheme.muted),
                      ),
                    ],
                  ),
                ),
                // Actions
                ElevatedButton.icon(
                  onPressed: () => _openGenerateInvoiceDialog(c),
                  icon: const Icon(Icons.receipt_long_rounded, size: 16),
                  label: const Text('Progress Claim / Invoice'),
                  style: ElevatedButton.styleFrom(
                    backgroundColor: AppTheme.accent,
                    foregroundColor: Colors.white,
                    padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 10),
                  ),
                ),
                const SizedBox(width: 8),
                OutlinedButton.icon(
                  onPressed: () => _addContractItem(c),
                  icon: const Icon(Icons.add_task_rounded, size: 16),
                  label: const Text('Add SOV Item'),
                  style: OutlinedButton.styleFrom(
                    padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 10),
                  ),
                ),
                const SizedBox(width: 8),
                OutlinedButton.icon(
                  onPressed: () => _addChangeOrder(c),
                  icon: const Icon(Icons.trending_up_rounded, size: 16),
                  label: const Text('Add Variation'),
                  style: OutlinedButton.styleFrom(
                    padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 10),
                  ),
                ),
                const SizedBox(width: 4),
                PopupMenuButton<String>(
                  onSelected: (val) {
                    if (val == 'edit') _editContract(c);
                    if (val == 'delete') _deleteContract(c);
                  },
                  itemBuilder: (_) => [
                    const PopupMenuItem(value: 'edit', child: Text('Edit Contract Details')),
                    const PopupMenuItem(value: 'delete', child: Text('Delete Contract', style: TextStyle(color: Colors.red))),
                  ],
                ),
                IconButton(
                  icon: Icon(isExpanded ? Icons.keyboard_arrow_up_rounded : Icons.keyboard_arrow_down_rounded),
                  onPressed: () {
                    setState(() {
                      if (isExpanded) {
                        _expandedContracts.remove(cId);
                      } else {
                        _expandedContracts.add(cId);
                      }
                    });
                  },
                ),
              ],
            ),
          ),

          // Financial Breakdown Strip
          Container(
            padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 10),
            color: AppTheme.bg.withValues(alpha: 0.6),
            child: Row(
              children: [
                _financialItem('Original Value', '${c.currency}${c.originalValue.toStringAsFixed(2)}'),
                const SizedBox(width: 24),
                _financialItem('Approved Variations', '+${c.currency}${c.approvedChangeOrders.toStringAsFixed(2)}', isAccent: c.approvedChangeOrders > 0),
                const SizedBox(width: 24),
                _financialItem('Revised Value', '${c.currency}${c.revisedValue.toStringAsFixed(2)}', isBold: true),
                const SizedBox(width: 24),
                _financialItem('Retention Rate', '${c.retentionPercent.toStringAsFixed(1)}% Held'),
                const Spacer(),
                // Sub-tabs toggle
                SegmentedButton<int>(
                  segments: [
                    ButtonSegment(value: 0, label: Text('Schedule of Values (${items.length})')),
                    ButtonSegment(value: 1, label: Text('Variations / CO (${changeOrders.length})')),
                  ],
                  selected: {activeTab},
                  onSelectionChanged: (s) => setState(() => _selectedContractSubTab[cId] = s.first),
                ),
              ],
            ),
          ),

          // Expandable Body
          if (isExpanded) ...[
            const Divider(height: 1, color: Color(0xFFE2E8F0)),
            if (activeTab == 0)
              _buildSovItemsSection(c, items)
            else
              _buildChangeOrdersSection(c, changeOrders),
          ],
        ],
      ),
    );
  }

  Widget _financialItem(String label, String value, {bool isAccent = false, bool isBold = false}) {
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Text(label, style: TextStyle(fontSize: 10, color: AppTheme.muted)),
        Text(
          value,
          style: TextStyle(
            fontSize: 13,
            fontWeight: isBold ? FontWeight.bold : FontWeight.w600,
            color: isAccent ? AppTheme.success : AppTheme.text,
          ),
        ),
      ],
    );
  }

  Widget _badge(String text, Color bg, Color fg) {
    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 3),
      decoration: BoxDecoration(
        color: bg,
        borderRadius: BorderRadius.circular(6),
        border: Border.all(color: fg.withValues(alpha: 0.2)),
      ),
      child: Text(text, style: TextStyle(fontSize: 10.5, fontWeight: FontWeight.bold, color: fg)),
    );
  }

  Widget _buildSovItemsSection(Contract contract, List<ContractItem> items) {
    if (items.isEmpty) {
      return Padding(
        padding: const EdgeInsets.all(24),
        child: Center(
          child: Column(
            children: [
              Text('No Schedule of Values (SOV) items added yet.', style: TextStyle(color: AppTheme.muted, fontSize: 13)),
              const SizedBox(height: 8),
              OutlinedButton.icon(
                onPressed: () => _addContractItem(contract),
                icon: const Icon(Icons.add, size: 16),
                label: const Text('Add First SOV Item'),
              ),
            ],
          ),
        ),
      );
    }

    double totalSov = 0;
    double totalBilled = 0;
    for (final item in items) {
      totalSov += item.totalAmount;
      totalBilled += item.billedAmount;
    }

    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        SingleChildScrollView(
          scrollDirection: Axis.horizontal,
          child: DataTable(
            headingRowHeight: 38,
            dataRowMinHeight: 46,
            dataRowMaxHeight: 52,
            columns: const [
              DataColumn(label: Text('Item #', style: TextStyle(fontWeight: FontWeight.bold, fontSize: 12))),
              DataColumn(label: Text('Description', style: TextStyle(fontWeight: FontWeight.bold, fontSize: 12))),
              DataColumn(label: Text('Unit', style: TextStyle(fontWeight: FontWeight.bold, fontSize: 12))),
              DataColumn(label: Text('Qty', style: TextStyle(fontWeight: FontWeight.bold, fontSize: 12))),
              DataColumn(label: Text('Unit Rate', style: TextStyle(fontWeight: FontWeight.bold, fontSize: 12))),
              DataColumn(label: Text('Total Amount', style: TextStyle(fontWeight: FontWeight.bold, fontSize: 12))),
              DataColumn(label: Text('Progress', style: TextStyle(fontWeight: FontWeight.bold, fontSize: 12))),
              DataColumn(label: Text('Billed', style: TextStyle(fontWeight: FontWeight.bold, fontSize: 12))),
              DataColumn(label: Text('Actions', style: TextStyle(fontWeight: FontWeight.bold, fontSize: 12))),
            ],
            rows: [
              for (final item in items)
                DataRow(cells: [
                  DataCell(Text(item.itemNumber.isNotEmpty ? item.itemNumber : '—', style: const TextStyle(fontWeight: FontWeight.w600, fontSize: 12))),
                  DataCell(Text(item.description, style: const TextStyle(fontSize: 12))),
                  DataCell(Text(item.unitOfMeasure, style: TextStyle(fontSize: 11, color: AppTheme.muted))),
                  DataCell(Text(item.quantity.toStringAsFixed(1), style: const TextStyle(fontSize: 12))),
                  DataCell(Text('${contract.currency}${item.unitRate.toStringAsFixed(2)}', style: const TextStyle(fontSize: 12))),
                  DataCell(Text('${contract.currency}${item.totalAmount.toStringAsFixed(2)}', style: const TextStyle(fontWeight: FontWeight.w600, fontSize: 12))),
                  DataCell(
                    Row(
                      mainAxisSize: MainAxisSize.min,
                      children: [
                        SizedBox(
                          width: 60,
                          child: ClipRRect(
                            borderRadius: BorderRadius.circular(4),
                            child: LinearProgressIndicator(
                              value: (item.progressPercent / 100.0).clamp(0.0, 1.0),
                              backgroundColor: AppTheme.border,
                              color: item.progressPercent >= 100 ? AppTheme.success : AppTheme.accent,
                              minHeight: 6,
                            ),
                          ),
                        ),
                        const SizedBox(width: 6),
                        Text('${item.progressPercent.toStringAsFixed(0)}%', style: const TextStyle(fontSize: 11)),
                      ],
                    ),
                  ),
                  DataCell(Text('${contract.currency}${item.billedAmount.toStringAsFixed(2)}', style: const TextStyle(fontSize: 12))),
                  DataCell(
                    Row(
                      mainAxisSize: MainAxisSize.min,
                      children: [
                        IconButton(
                          icon: const Icon(Icons.edit_outlined, size: 16),
                          onPressed: () => _editContractItem(contract, item),
                          tooltip: 'Edit Item',
                        ),
                        IconButton(
                          icon: const Icon(Icons.delete_outline_rounded, size: 16, color: Colors.red),
                          onPressed: () => _deleteContractItem(contract, item),
                          tooltip: 'Delete Item',
                        ),
                      ],
                    ),
                  ),
                ]),
            ],
          ),
        ),
        // SOV Footer
        Container(
          padding: const EdgeInsets.symmetric(horizontal: 20, vertical: 10),
          decoration: BoxDecoration(
            color: AppTheme.surface,
            border: Border(top: BorderSide(color: AppTheme.border)),
          ),
          child: Row(
            mainAxisAlignment: MainAxisAlignment.spaceBetween,
            children: [
              Text('Total SOV Allocated: ${contract.currency}${totalSov.toStringAsFixed(2)}', style: const TextStyle(fontWeight: FontWeight.bold, fontSize: 12)),
              Text('Total Billed to Date: ${contract.currency}${totalBilled.toStringAsFixed(2)}', style: TextStyle(fontWeight: FontWeight.bold, fontSize: 12, color: AppTheme.accent)),
            ],
          ),
        ),
      ],
    );
  }

  Widget _buildChangeOrdersSection(Contract contract, List<ContractChangeOrder> changeOrders) {
    if (changeOrders.isEmpty) {
      return Padding(
        padding: const EdgeInsets.all(24),
        child: Center(
          child: Column(
            children: [
              Text('No change orders or variations logged yet.', style: TextStyle(color: AppTheme.muted, fontSize: 13)),
              const SizedBox(height: 8),
              OutlinedButton.icon(
                onPressed: () => _addChangeOrder(contract),
                icon: const Icon(Icons.add, size: 16),
                label: const Text('Add Variation / Change Order'),
              ),
            ],
          ),
        ),
      );
    }

    return SingleChildScrollView(
      scrollDirection: Axis.horizontal,
      child: DataTable(
        headingRowHeight: 38,
        dataRowMinHeight: 46,
        dataRowMaxHeight: 52,
        columns: const [
          DataColumn(label: Text('CO #', style: TextStyle(fontWeight: FontWeight.bold, fontSize: 12))),
          DataColumn(label: Text('Title', style: TextStyle(fontWeight: FontWeight.bold, fontSize: 12))),
          DataColumn(label: Text('Amount', style: TextStyle(fontWeight: FontWeight.bold, fontSize: 12))),
          DataColumn(label: Text('Time Ext.', style: TextStyle(fontWeight: FontWeight.bold, fontSize: 12))),
          DataColumn(label: Text('Status', style: TextStyle(fontWeight: FontWeight.bold, fontSize: 12))),
          DataColumn(label: Text('Date', style: TextStyle(fontWeight: FontWeight.bold, fontSize: 12))),
          DataColumn(label: Text('Actions', style: TextStyle(fontWeight: FontWeight.bold, fontSize: 12))),
        ],
        rows: [
          for (final co in changeOrders)
            DataRow(cells: [
              DataCell(Text(co.changeOrderNumber, style: const TextStyle(fontWeight: FontWeight.bold, fontSize: 12))),
              DataCell(Text(co.title, style: const TextStyle(fontSize: 12))),
              DataCell(Text(
                '${co.amount >= 0 ? '+' : ''}${contract.currency}${co.amount.toStringAsFixed(2)}',
                style: TextStyle(
                  fontWeight: FontWeight.w600,
                  fontSize: 12,
                  color: co.amount >= 0 ? AppTheme.success : AppTheme.danger,
                ),
              )),
              DataCell(Text('${co.timeExtensionDays} days', style: const TextStyle(fontSize: 12))),
              DataCell(_badge(
                co.status,
                co.status == 'APPROVED'
                    ? AppTheme.successSoft
                    : (co.status == 'REJECTED' ? AppTheme.dangerSoft : AppTheme.border),
                co.status == 'APPROVED'
                    ? AppTheme.success
                    : (co.status == 'REJECTED' ? AppTheme.danger : AppTheme.muted),
              )),
              DataCell(Text(co.approvedDate ?? co.requestedDate ?? '—', style: TextStyle(fontSize: 11, color: AppTheme.muted))),
              DataCell(
                Row(
                  mainAxisSize: MainAxisSize.min,
                  children: [
                    if (co.status == 'DRAFT')
                      TextButton(
                        onPressed: () => _updateChangeOrderStatus(contract, co, 'SUBMITTED'),
                        child: const Text('Submit', style: TextStyle(fontSize: 11)),
                      ),
                    if (co.status == 'SUBMITTED') ...[
                      ElevatedButton(
                        style: ElevatedButton.styleFrom(
                          backgroundColor: AppTheme.success,
                          foregroundColor: Colors.white,
                          padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 4),
                          minimumSize: Size.zero,
                        ),
                        onPressed: () => _updateChangeOrderStatus(contract, co, 'APPROVED'),
                        child: const Text('Approve', style: TextStyle(fontSize: 11)),
                      ),
                      const SizedBox(width: 4),
                      OutlinedButton(
                        style: OutlinedButton.styleFrom(
                          foregroundColor: AppTheme.danger,
                          padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 4),
                          minimumSize: Size.zero,
                        ),
                        onPressed: () => _updateChangeOrderStatus(contract, co, 'REJECTED'),
                        child: const Text('Reject', style: TextStyle(fontSize: 11)),
                      ),
                    ],
                    if (co.status != 'APPROVED')
                      IconButton(
                        icon: const Icon(Icons.delete_outline_rounded, size: 16, color: Colors.red),
                        onPressed: () => _deleteChangeOrder(contract, co),
                        tooltip: 'Delete Draft',
                      ),
                  ],
                ),
              ),
            ]),
        ],
      ),
    );
  }
}

// ─────────────────────────────────────────────────────────
//  Contract Dialog
// ─────────────────────────────────────────────────────────

class ContractDialog extends StatefulWidget {
  final int projectId;
  final String currencySymbol;
  final Contract? existing;

  const ContractDialog({
    super.key,
    required this.projectId,
    required this.currencySymbol,
    this.existing,
  });

  @override
  State<ContractDialog> createState() => _ContractDialogState();
}

class _ContractDialogState extends State<ContractDialog> {
  final _formKey = GlobalKey<FormState>();
  late final _numberController = TextEditingController(text: widget.existing?.contractNumber ?? 'CNT-01');
  late final _titleController = TextEditingController(text: widget.existing?.title ?? 'Primary Contract');
  late String _billingModel = widget.existing?.billingModel ?? 'PROGRESS_SOV';
  late String _status = widget.existing?.status ?? 'ACTIVE';
  late final _originalValueController = TextEditingController(
      text: widget.existing != null ? widget.existing!.originalValue.toStringAsFixed(2) : '100000.00');
  late final _retentionController = TextEditingController(
      text: (widget.existing?.retentionPercent ?? 10.0).toStringAsFixed(1));
  late final _startDateController = TextEditingController(
      text: widget.existing?.startDate ?? DateTime.now().toIso8601String().substring(0, 10));
  late final _endDateController = TextEditingController(text: widget.existing?.endDate ?? '');
  late final _termsController = TextEditingController(text: widget.existing?.paymentTerms ?? 'Net 30');
  late final _notesController = TextEditingController(text: widget.existing?.notes ?? '');

  @override
  void dispose() {
    _numberController.dispose();
    _titleController.dispose();
    _originalValueController.dispose();
    _retentionController.dispose();
    _startDateController.dispose();
    _endDateController.dispose();
    _termsController.dispose();
    _notesController.dispose();
    super.dispose();
  }

  Future<void> _save() async {
    if (!_formKey.currentState!.validate()) return;

    final origVal = double.tryParse(_originalValueController.text.trim()) ?? 0.0;
    final exp = exponentForCurrency(widget.currencySymbol);
    final origMinor = toMinor(origVal, exp);
    final retPct = double.tryParse(_retentionController.text.trim()) ?? 0.0;

    final contract = Contract(
      id: widget.existing?.id,
      projectId: widget.projectId,
      clientId: widget.existing?.clientId,
      contractNumber: _numberController.text.trim(),
      title: _titleController.text.trim(),
      billingModel: _billingModel,
      originalValueMinor: origMinor,
      currency: widget.currencySymbol,
      retentionPercent: retPct,
      status: _status,
      startDate: _startDateController.text.trim(),
      endDate: _endDateController.text.trim().isNotEmpty ? _endDateController.text.trim() : null,
      paymentTerms: _termsController.text.trim(),
      notes: _notesController.text.trim(),
    );

    try {
      final saved = await Database.saveContract(contract);
      if (mounted) Navigator.pop(context, saved);
    } catch (e) {
      if (mounted) {
        ScaffoldMessenger.of(context).showSnackBar(
          SnackBar(content: Text('Failed to save contract: $e'), backgroundColor: AppTheme.danger),
        );
      }
    }
  }

  @override
  Widget build(BuildContext context) {
    return AlertDialog(
      title: Text(widget.existing == null ? 'New Project Contract' : 'Edit Contract'),
      content: ConstrainedBox(
        constraints: const BoxConstraints(maxWidth: 520, maxHeight: 600),
        child: SingleChildScrollView(
          child: Form(
            key: _formKey,
            child: Column(
              mainAxisSize: MainAxisSize.min,
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                Row(
                  children: [
                    Expanded(
                      flex: 2,
                      child: TextFormField(
                        controller: _numberController,
                        decoration: const InputDecoration(labelText: 'Contract Number *'),
                        validator: (v) => (v == null || v.trim().isEmpty) ? 'Required' : null,
                      ),
                    ),
                    const SizedBox(width: 12),
                    Expanded(
                      flex: 3,
                      child: DropdownButtonFormField<String>(
                        value: _billingModel,
                        decoration: const InputDecoration(labelText: 'Billing Model'),
                        items: const [
                          DropdownMenuItem(value: 'PROGRESS_SOV', child: Text('Progress / SOV')),
                          DropdownMenuItem(value: 'FIXED_PRICE', child: Text('Fixed Price')),
                          DropdownMenuItem(value: 'TIME_AND_MATERIALS', child: Text('Time & Materials')),
                          DropdownMenuItem(value: 'UNIT_PRICE', child: Text('Unit Price')),
                          DropdownMenuItem(value: 'MILESTONE', child: Text('Milestone Billing')),
                          DropdownMenuItem(value: 'HYBRID', child: Text('Hybrid Model')),
                        ],
                        onChanged: (v) => setState(() => _billingModel = v ?? 'PROGRESS_SOV'),
                      ),
                    ),
                  ],
                ),
                const SizedBox(height: 12),
                TextFormField(
                  controller: _titleController,
                  decoration: const InputDecoration(labelText: 'Contract Title *'),
                  validator: (v) => (v == null || v.trim().isEmpty) ? 'Required' : null,
                ),
                const SizedBox(height: 12),
                Row(
                  children: [
                    Expanded(
                      child: TextFormField(
                        controller: _originalValueController,
                        decoration: InputDecoration(
                          labelText: 'Original Value *',
                          prefixText: widget.currencySymbol,
                        ),
                        keyboardType: const TextInputType.numberWithOptions(decimal: true),
                        validator: (v) => (double.tryParse(v ?? '') == null) ? 'Invalid number' : null,
                      ),
                    ),
                    const SizedBox(width: 12),
                    Expanded(
                      child: TextFormField(
                        controller: _retentionController,
                        decoration: const InputDecoration(
                          labelText: 'Retention %',
                          suffixText: '%',
                        ),
                        keyboardType: const TextInputType.numberWithOptions(decimal: true),
                      ),
                    ),
                  ],
                ),
                const SizedBox(height: 12),
                Row(
                  children: [
                    Expanded(
                      child: TextFormField(
                        controller: _startDateController,
                        decoration: const InputDecoration(labelText: 'Start Date (YYYY-MM-DD) *'),
                        validator: (v) => (v == null || v.length != 10) ? 'YYYY-MM-DD required' : null,
                      ),
                    ),
                    const SizedBox(width: 12),
                    Expanded(
                      child: TextFormField(
                        controller: _endDateController,
                        decoration: const InputDecoration(labelText: 'End Date (Optional)'),
                      ),
                    ),
                  ],
                ),
                const SizedBox(height: 12),
                TextFormField(
                  controller: _termsController,
                  decoration: const InputDecoration(labelText: 'Payment Terms'),
                ),
                const SizedBox(height: 12),
                TextFormField(
                  controller: _notesController,
                  decoration: const InputDecoration(labelText: 'Notes'),
                  maxLines: 2,
                ),
              ],
            ),
          ),
        ),
      ),
      actions: [
        TextButton(onPressed: () => Navigator.pop(context), child: const Text('Cancel')),
        ElevatedButton(
          style: ElevatedButton.styleFrom(backgroundColor: AppTheme.accent, foregroundColor: Colors.white),
          onPressed: _save,
          child: const Text('Save Contract'),
        ),
      ],
    );
  }
}

// ─────────────────────────────────────────────────────────
//  Contract Item (SOV) Dialog
// ─────────────────────────────────────────────────────────

class ContractItemDialog extends StatefulWidget {
  final int contractId;
  final String currencySymbol;
  final ContractItem? existing;

  const ContractItemDialog({
    super.key,
    required this.contractId,
    required this.currencySymbol,
    this.existing,
  });

  @override
  State<ContractItemDialog> createState() => _ContractItemDialogState();
}

class _ContractItemDialogState extends State<ContractItemDialog> {
  final _formKey = GlobalKey<FormState>();
  late final _numberController = TextEditingController(text: widget.existing?.itemNumber ?? '01.01');
  late final _descController = TextEditingController(text: widget.existing?.description ?? '');
  late String _unitOfMeasure = widget.existing?.unitOfMeasure ?? 'UNITS';
  late final _qtyController = TextEditingController(text: (widget.existing?.quantity ?? 1.0).toStringAsFixed(1));
  late final _rateController = TextEditingController(
      text: widget.existing != null ? widget.existing!.unitRate.toStringAsFixed(2) : '1000.00');
  late final _progressController = TextEditingController(
      text: (widget.existing?.progressPercent ?? 0.0).toStringAsFixed(1));

  @override
  void dispose() {
    _numberController.dispose();
    _descController.dispose();
    _qtyController.dispose();
    _rateController.dispose();
    _progressController.dispose();
    super.dispose();
  }

  Future<void> _save() async {
    if (!_formKey.currentState!.validate()) return;

    final qty = double.tryParse(_qtyController.text.trim()) ?? 1.0;
    final rate = double.tryParse(_rateController.text.trim()) ?? 0.0;
    final exp = exponentForCurrency(widget.currencySymbol);
    final rateMinor = toMinor(rate, exp);
    final totalMinor = (qty * rateMinor).round();
    final prog = double.tryParse(_progressController.text.trim()) ?? 0.0;

    final item = ContractItem(
      id: widget.existing?.id,
      contractId: widget.contractId,
      itemNumber: _numberController.text.trim(),
      description: _descController.text.trim(),
      itemType: 'SOV',
      unitOfMeasure: _unitOfMeasure,
      quantity: qty,
      unitRateMinor: rateMinor,
      totalAmountMinor: totalMinor,
      progressPercent: prog,
      retentionApplicable: true,
      status: prog >= 100.0 ? 'COMPLETED' : (prog > 0 ? 'IN_PROGRESS' : 'PENDING'),
    );

    try {
      final saved = await Database.saveContractItem(widget.contractId, item);
      if (mounted) Navigator.pop(context, saved);
    } catch (e) {
      if (mounted) {
        ScaffoldMessenger.of(context).showSnackBar(
          SnackBar(content: Text('Failed to save SOV item: $e'), backgroundColor: AppTheme.danger),
        );
      }
    }
  }

  @override
  Widget build(BuildContext context) {
    return AlertDialog(
      title: Text(widget.existing == null ? 'Add SOV Item' : 'Edit SOV Item'),
      content: ConstrainedBox(
        constraints: const BoxConstraints(maxWidth: 480, maxHeight: 480),
        child: SingleChildScrollView(
          child: Form(
            key: _formKey,
            child: Column(
              mainAxisSize: MainAxisSize.min,
              children: [
                Row(
                  children: [
                    Expanded(
                      flex: 2,
                      child: TextFormField(
                        controller: _numberController,
                        decoration: const InputDecoration(labelText: 'Item Number'),
                      ),
                    ),
                    const SizedBox(width: 12),
                    Expanded(
                      flex: 3,
                      child: DropdownButtonFormField<String>(
                        value: _unitOfMeasure,
                        decoration: const InputDecoration(labelText: 'Unit of Measure'),
                        items: const [
                          DropdownMenuItem(value: 'UNITS', child: Text('Units (Nos)')),
                          DropdownMenuItem(value: 'LS', child: Text('Lump Sum (LS)')),
                          DropdownMenuItem(value: 'SQM', child: Text('Square Meter (SQM)')),
                          DropdownMenuItem(value: 'SQFT', child: Text('Square Feet (SQFT)')),
                          DropdownMenuItem(value: 'HRS', child: Text('Hours (HRS)')),
                          DropdownMenuItem(value: 'DAYS', child: Text('Days')),
                          DropdownMenuItem(value: 'MTR', child: Text('Meter (MTR)')),
                          DropdownMenuItem(value: 'KG', child: Text('Kilogram (KG)')),
                          DropdownMenuItem(value: 'TON', child: Text('Ton')),
                        ],
                        onChanged: (v) => setState(() => _unitOfMeasure = v ?? 'UNITS'),
                      ),
                    ),
                  ],
                ),
                const SizedBox(height: 12),
                TextFormField(
                  controller: _descController,
                  decoration: const InputDecoration(labelText: 'Scope / Description *'),
                  validator: (v) => (v == null || v.trim().isEmpty) ? 'Required' : null,
                ),
                const SizedBox(height: 12),
                Row(
                  children: [
                    Expanded(
                      child: TextFormField(
                        controller: _qtyController,
                        decoration: const InputDecoration(labelText: 'Quantity *'),
                        keyboardType: const TextInputType.numberWithOptions(decimal: true),
                        validator: (v) => (double.tryParse(v ?? '') == null) ? 'Invalid' : null,
                      ),
                    ),
                    const SizedBox(width: 12),
                    Expanded(
                      child: TextFormField(
                        controller: _rateController,
                        decoration: InputDecoration(
                          labelText: 'Unit Rate *',
                          prefixText: widget.currencySymbol,
                        ),
                        keyboardType: const TextInputType.numberWithOptions(decimal: true),
                        validator: (v) => (double.tryParse(v ?? '') == null) ? 'Invalid' : null,
                      ),
                    ),
                  ],
                ),
                const SizedBox(height: 12),
                TextFormField(
                  controller: _progressController,
                  decoration: const InputDecoration(
                    labelText: 'Completed Progress %',
                    suffixText: '%',
                  ),
                  keyboardType: const TextInputType.numberWithOptions(decimal: true),
                ),
              ],
            ),
          ),
        ),
      ),
      actions: [
        TextButton(onPressed: () => Navigator.pop(context), child: const Text('Cancel')),
        ElevatedButton(
          style: ElevatedButton.styleFrom(backgroundColor: AppTheme.accent, foregroundColor: Colors.white),
          onPressed: _save,
          child: const Text('Save Item'),
        ),
      ],
    );
  }
}

// ─────────────────────────────────────────────────────────
//  Change Order / Variation Dialog
// ─────────────────────────────────────────────────────────

class ChangeOrderDialog extends StatefulWidget {
  final int contractId;
  final String currencySymbol;
  final ContractChangeOrder? existing;

  const ChangeOrderDialog({
    super.key,
    required this.contractId,
    required this.currencySymbol,
    this.existing,
  });

  @override
  State<ChangeOrderDialog> createState() => _ChangeOrderDialogState();
}

class _ChangeOrderDialogState extends State<ChangeOrderDialog> {
  final _formKey = GlobalKey<FormState>();
  late final _numberController = TextEditingController(text: widget.existing?.changeOrderNumber ?? 'CO-01');
  late final _titleController = TextEditingController(text: widget.existing?.title ?? '');
  late final _descController = TextEditingController(text: widget.existing?.description ?? '');
  late final _amountController = TextEditingController(
      text: widget.existing != null ? widget.existing!.amount.toStringAsFixed(2) : '5000.00');
  late final _daysController = TextEditingController(
      text: (widget.existing?.timeExtensionDays ?? 0).toString());

  @override
  void dispose() {
    _numberController.dispose();
    _titleController.dispose();
    _descController.dispose();
    _amountController.dispose();
    _daysController.dispose();
    super.dispose();
  }

  Future<void> _save() async {
    if (!_formKey.currentState!.validate()) return;

    final amt = double.tryParse(_amountController.text.trim()) ?? 0.0;
    final exp = exponentForCurrency(widget.currencySymbol);
    final amtMinor = toMinor(amt, exp);
    final days = int.tryParse(_daysController.text.trim()) ?? 0;

    final co = ContractChangeOrder(
      id: widget.existing?.id,
      contractId: widget.contractId,
      changeOrderNumber: _numberController.text.trim(),
      title: _titleController.text.trim(),
      description: _descController.text.trim(),
      amountMinor: amtMinor,
      timeExtensionDays: days,
      status: widget.existing?.status ?? 'DRAFT',
    );

    try {
      final saved = await Database.saveChangeOrder(widget.contractId, co);
      if (mounted) Navigator.pop(context, saved);
    } catch (e) {
      if (mounted) {
        ScaffoldMessenger.of(context).showSnackBar(
          SnackBar(content: Text('Failed to save change order: $e'), backgroundColor: AppTheme.danger),
        );
      }
    }
  }

  @override
  Widget build(BuildContext context) {
    return AlertDialog(
      title: Text(widget.existing == null ? 'Add Variation / Change Order' : 'Edit Change Order'),
      content: ConstrainedBox(
        constraints: const BoxConstraints(maxWidth: 480, maxHeight: 480),
        child: SingleChildScrollView(
          child: Form(
            key: _formKey,
            child: Column(
              mainAxisSize: MainAxisSize.min,
              children: [
                Row(
                  children: [
                    Expanded(
                      flex: 2,
                      child: TextFormField(
                        controller: _numberController,
                        decoration: const InputDecoration(labelText: 'Change Order # *'),
                        validator: (v) => (v == null || v.trim().isEmpty) ? 'Required' : null,
                      ),
                    ),
                    const SizedBox(width: 12),
                    Expanded(
                      flex: 3,
                      child: TextFormField(
                        controller: _amountController,
                        decoration: InputDecoration(
                          labelText: 'Amount (+/-) *',
                          prefixText: widget.currencySymbol,
                        ),
                        keyboardType: const TextInputType.numberWithOptions(decimal: true, signed: true),
                        validator: (v) => (double.tryParse(v ?? '') == null) ? 'Invalid number' : null,
                      ),
                    ),
                  ],
                ),
                const SizedBox(height: 12),
                TextFormField(
                  controller: _titleController,
                  decoration: const InputDecoration(labelText: 'Title / Scope Summary *'),
                  validator: (v) => (v == null || v.trim().isEmpty) ? 'Required' : null,
                ),
                const SizedBox(height: 12),
                TextFormField(
                  controller: _daysController,
                  decoration: const InputDecoration(labelText: 'Time Extension (Days)'),
                  keyboardType: TextInputType.number,
                ),
                const SizedBox(height: 12),
                TextFormField(
                  controller: _descController,
                  decoration: const InputDecoration(labelText: 'Detailed Rationale & Justification'),
                  maxLines: 3,
                ),
              ],
            ),
          ),
        ),
      ),
      actions: [
        TextButton(onPressed: () => Navigator.pop(context), child: const Text('Cancel')),
        ElevatedButton(
          style: ElevatedButton.styleFrom(backgroundColor: AppTheme.accent, foregroundColor: Colors.white),
          onPressed: _save,
          child: const Text('Save Change Order'),
        ),
      ],
    );
  }
}

// ─────────────────────────────────────────────────────────
//  Generate Contract Invoice Dialog (Progress Claim)
// ─────────────────────────────────────────────────────────

class GenerateContractInvoiceDialog extends StatefulWidget {
  final Contract contract;
  final String currencySymbol;

  const GenerateContractInvoiceDialog({
    super.key,
    required this.contract,
    required this.currencySymbol,
  });

  @override
  State<GenerateContractInvoiceDialog> createState() => _GenerateContractInvoiceDialogState();
}

class _GenerateContractInvoiceDialogState extends State<GenerateContractInvoiceDialog> {
  bool _loading = true;
  ContractUnbilledWork? _unbilled;

  final Set<int> _selectedTimesheetIds = {};
  final Set<int> _selectedMilestoneIds = {};
  final Set<int> _selectedSovItemIds = {};
  final Map<int, double> _sovProgressOverrides = {};

  bool _applyRetention = true;
  bool _submitting = false;

  @override
  void initState() {
    super.initState();
    _loadUnbilledWork();
  }

  Future<void> _loadUnbilledWork() async {
    try {
      final data = await Database.getContractUnbilledWork(widget.contract.id!);
      _unbilled = data;
      // Pre-select all unbilled timesheets and milestones by default
      for (final ts in data.unbilledTimesheets) {
        if (ts.id != null) _selectedTimesheetIds.add(ts.id!);
      }
      for (final ms in data.unbilledMilestones) {
        if (ms.id != null) _selectedMilestoneIds.add(ms.id!);
      }
      for (final sov in data.unbilledSovItems) {
        if (sov.id != null) {
          _selectedSovItemIds.add(sov.id!);
          _sovProgressOverrides[sov.id!] = sov.progressPercent;
        }
      }
    } catch (e) {
      if (mounted) {
        ScaffoldMessenger.of(context).showSnackBar(
          SnackBar(content: Text('Failed to load unbilled work: $e'), backgroundColor: AppTheme.danger),
        );
      }
    } finally {
      if (mounted) setState(() => _loading = false);
    }
  }

  double _calculateSubtotal() {
    if (_unbilled == null) return 0;
    double sum = 0;

    for (final ts in _unbilled!.unbilledTimesheets) {
      if (ts.id != null && _selectedTimesheetIds.contains(ts.id!)) {
        sum += ts.billableAmount;
      }
    }

    for (final ms in _unbilled!.unbilledMilestones) {
      if (ms.id != null && _selectedMilestoneIds.contains(ms.id!)) {
        sum += ms.amount;
      }
    }

    for (final sov in _unbilled!.unbilledSovItems) {
      if (sov.id != null && _selectedSovItemIds.contains(sov.id!)) {
        final prog = _sovProgressOverrides[sov.id!] ?? sov.progressPercent;
        final earned = sov.totalAmount * (prog / 100.0);
        final available = (earned - sov.billedAmount).clamp(0.0, sov.totalAmount);
        sum += available;
      }
    }

    return sum;
  }

  Future<void> _generateInvoice() async {
    final subtotal = _calculateSubtotal();
    if (subtotal <= 0) {
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(content: const Text('No billable work selected or billable amount is 0'), backgroundColor: AppTheme.danger),
      );
      return;
    }

    setState(() => _submitting = true);
    try {
      final progMap = <String, double>{};
      for (final id in _selectedSovItemIds) {
        progMap[id.toString()] = _sovProgressOverrides[id] ?? 0.0;
      }

      await Database.generateContractInvoice(
        contractId: widget.contract.id!,
        timesheetIds: _selectedTimesheetIds.toList(),
        milestoneIds: _selectedMilestoneIds.toList(),
        contractItemIds: _selectedSovItemIds.toList(),
        itemProgressPercentages: progMap,
        applyRetention: _applyRetention,
      );

      if (mounted) {
        ScaffoldMessenger.of(context).showSnackBar(
          SnackBar(content: const Text('Contract progress claim invoice generated successfully!'), backgroundColor: AppTheme.success),
        );
        Navigator.pop(context, true);
      }
    } catch (e) {
      if (mounted) {
        ScaffoldMessenger.of(context).showSnackBar(
          SnackBar(content: Text('Failed to generate invoice: $e'), backgroundColor: AppTheme.danger),
        );
      }
    } finally {
      if (mounted) setState(() => _submitting = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    if (_loading) {
      return const AlertDialog(
        content: SizedBox(
          height: 120,
          child: Center(child: CircularProgressIndicator()),
        ),
      );
    }

    final data = _unbilled!;
    final hasWork = data.unbilledTimesheets.isNotEmpty ||
        data.unbilledMilestones.isNotEmpty ||
        data.unbilledSovItems.isNotEmpty;

    final subtotal = _calculateSubtotal();
    final retentionAmt = _applyRetention ? subtotal * (widget.contract.retentionPercent / 100.0) : 0.0;
    final netDue = subtotal - retentionAmt;

    return AlertDialog(
      title: Row(
        children: [
          Icon(Icons.receipt_long_rounded, color: AppTheme.accent),
          const SizedBox(width: 8),
          const Text('Bill Unbilled Work / Progress Claim'),
        ],
      ),
      content: ConstrainedBox(
        constraints: const BoxConstraints(maxWidth: 620, maxHeight: 650),
        child: SingleChildScrollView(
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            mainAxisSize: MainAxisSize.min,
            children: [
              Text(
                'Select approved work records, delivery milestones, and earned SOV progress to generate a clean client invoice.',
                style: TextStyle(fontSize: 12.5, color: AppTheme.muted),
              ),
              const SizedBox(height: 16),

              if (!hasWork)
                Container(
                  padding: const EdgeInsets.all(24),
                  decoration: BoxDecoration(
                    color: AppTheme.bg,
                    borderRadius: BorderRadius.circular(8),
                    border: Border.all(color: AppTheme.border),
                  ),
                  child: Center(
                    child: Text(
                      'No unbilled approved work or earned progress available for this contract.',
                      style: TextStyle(color: AppTheme.muted, fontSize: 13),
                    ),
                  ),
                ),

              // 1. Approved Timesheets
              if (data.unbilledTimesheets.isNotEmpty) ...[
                _sectionHeader(
                  'Approved Timesheets (${data.unbilledTimesheets.length})',
                  Icons.access_time_rounded,
                  onSelectAll: () => setState(() {
                    for (final t in data.unbilledTimesheets) {
                      if (t.id != null) _selectedTimesheetIds.add(t.id!);
                    }
                  }),
                  onDeselectAll: () => setState(() => _selectedTimesheetIds.clear()),
                ),
                const SizedBox(height: 6),
                for (final ts in data.unbilledTimesheets)
                  CheckboxListTile(
                    dense: true,
                    contentPadding: EdgeInsets.zero,
                    value: _selectedTimesheetIds.contains(ts.id),
                    onChanged: (v) {
                      setState(() {
                        if (v == true) {
                          _selectedTimesheetIds.add(ts.id!);
                        } else {
                          _selectedTimesheetIds.remove(ts.id!);
                        }
                      });
                    },
                    title: Text('${ts.employeeName} · ${ts.workDate}', style: const TextStyle(fontSize: 13, fontWeight: FontWeight.w600)),
                    subtitle: Text('${ts.totalHours.toStringAsFixed(1)} hrs @ ${widget.currencySymbol}${ts.billingRate.toStringAsFixed(2)}/hr', style: TextStyle(fontSize: 11, color: AppTheme.muted)),
                    secondary: Text(
                      '${widget.currencySymbol}${ts.billableAmount.toStringAsFixed(2)}',
                      style: const TextStyle(fontWeight: FontWeight.bold, fontSize: 13),
                    ),
                  ),
                const SizedBox(height: 14),
              ],

              // 2. Milestones
              if (data.unbilledMilestones.isNotEmpty) ...[
                _sectionHeader(
                  'Delivery Milestones (${data.unbilledMilestones.length})',
                  Icons.flag_rounded,
                  onSelectAll: () => setState(() {
                    for (final m in data.unbilledMilestones) {
                      if (m.id != null) _selectedMilestoneIds.add(m.id!);
                    }
                  }),
                  onDeselectAll: () => setState(() => _selectedMilestoneIds.clear()),
                ),
                const SizedBox(height: 6),
                for (final ms in data.unbilledMilestones)
                  CheckboxListTile(
                    dense: true,
                    contentPadding: EdgeInsets.zero,
                    value: _selectedMilestoneIds.contains(ms.id),
                    onChanged: (v) {
                      setState(() {
                        if (v == true) {
                          _selectedMilestoneIds.add(ms.id!);
                        } else {
                          _selectedMilestoneIds.remove(ms.id!);
                        }
                      });
                    },
                    title: Text(ms.title, style: const TextStyle(fontSize: 13, fontWeight: FontWeight.w600)),
                    subtitle: Text('${ms.billingPercentage.toStringAsFixed(1)}% of contract', style: TextStyle(fontSize: 11, color: AppTheme.muted)),
                    secondary: Text(
                      '${widget.currencySymbol}${ms.amount.toStringAsFixed(2)}',
                      style: const TextStyle(fontWeight: FontWeight.bold, fontSize: 13),
                    ),
                  ),
                const SizedBox(height: 14),
              ],

              // 3. SOV Progress Items
              if (data.unbilledSovItems.isNotEmpty) ...[
                _sectionHeader(
                  'SOV Progress Items (${data.unbilledSovItems.length})',
                  Icons.task_alt_rounded,
                  onSelectAll: () => setState(() {
                    for (final s in data.unbilledSovItems) {
                      if (s.id != null) _selectedSovItemIds.add(s.id!);
                    }
                  }),
                  onDeselectAll: () => setState(() => _selectedSovItemIds.clear()),
                ),
                const SizedBox(height: 6),
                for (final sov in data.unbilledSovItems) ...[
                  Row(
                    children: [
                      Checkbox(
                        value: _selectedSovItemIds.contains(sov.id),
                        onChanged: (v) {
                          setState(() {
                            if (v == true) {
                              _selectedSovItemIds.add(sov.id!);
                            } else {
                              _selectedSovItemIds.remove(sov.id!);
                            }
                          });
                        },
                      ),
                      Expanded(
                        child: Column(
                          crossAxisAlignment: CrossAxisAlignment.start,
                          children: [
                            Text('${sov.itemNumber.isNotEmpty ? '${sov.itemNumber} ' : ''}${sov.description}', style: const TextStyle(fontSize: 12.5, fontWeight: FontWeight.w600)),
                            Text('Total: ${widget.currencySymbol}${sov.totalAmount.toStringAsFixed(2)} · Billed: ${widget.currencySymbol}${sov.billedAmount.toStringAsFixed(2)}', style: TextStyle(fontSize: 11, color: AppTheme.muted)),
                          ],
                        ),
                      ),
                      // Progress slider
                      Row(
                        mainAxisSize: MainAxisSize.min,
                        children: [
                          Text('${(_sovProgressOverrides[sov.id] ?? sov.progressPercent).toStringAsFixed(0)}%', style: const TextStyle(fontWeight: FontWeight.bold, fontSize: 12)),
                          Slider(
                            value: _sovProgressOverrides[sov.id] ?? sov.progressPercent,
                            min: 0,
                            max: 100,
                            divisions: 20,
                            onChanged: (val) {
                              setState(() {
                                _sovProgressOverrides[sov.id!] = val;
                                _selectedSovItemIds.add(sov.id!);
                              });
                            },
                          ),
                        ],
                      ),
                    ],
                  ),
                ],
                const SizedBox(height: 14),
              ],

              const Divider(height: 20, color: Color(0xFFCBD5E1)),

              // Retention & Totals Strip
              Row(
                mainAxisAlignment: MainAxisAlignment.spaceBetween,
                children: [
                  Row(
                    mainAxisSize: MainAxisSize.min,
                    children: [
                      Checkbox(
                        value: _applyRetention,
                        onChanged: (v) => setState(() => _applyRetention = v ?? true),
                      ),
                      Text('Apply Retention (${widget.contract.retentionPercent.toStringAsFixed(1)}%)', style: const TextStyle(fontSize: 12.5)),
                    ],
                  ),
                  Column(
                    crossAxisAlignment: CrossAxisAlignment.end,
                    children: [
                      Text('Gross Subtotal: ${widget.currencySymbol}${subtotal.toStringAsFixed(2)}', style: TextStyle(fontSize: 12, color: AppTheme.muted)),
                      if (_applyRetention && retentionAmt > 0)
                        Text('Less Retention: -${widget.currencySymbol}${retentionAmt.toStringAsFixed(2)}', style: TextStyle(fontSize: 12, color: AppTheme.danger)),
                      const SizedBox(height: 2),
                      Text(
                        'Net Invoice Due: ${widget.currencySymbol}${netDue.toStringAsFixed(2)}',
                        style: TextStyle(fontSize: 15, fontWeight: FontWeight.bold, color: AppTheme.accent),
                      ),
                    ],
                  ),
                ],
              ),
            ],
          ),
        ),
      ),
      actions: [
        TextButton(onPressed: () => Navigator.pop(context), child: const Text('Cancel')),
        ElevatedButton(
          style: ElevatedButton.styleFrom(
            backgroundColor: AppTheme.accent,
            foregroundColor: Colors.white,
            padding: const EdgeInsets.symmetric(horizontal: 18, vertical: 12),
          ),
          onPressed: _submitting || subtotal <= 0 ? null : _generateInvoice,
          child: _submitting
              ? const SizedBox(width: 18, height: 18, child: CircularProgressIndicator(color: Colors.white, strokeWidth: 2))
              : const Text('Generate Draft Invoice'),
        ),
      ],
    );
  }

  Widget _sectionHeader(String title, IconData icon, {VoidCallback? onSelectAll, VoidCallback? onDeselectAll}) {
    return Row(
      children: [
        Icon(icon, size: 16, color: AppTheme.accent),
        const SizedBox(width: 6),
        Text(title, style: const TextStyle(fontWeight: FontWeight.bold, fontSize: 13)),
        const Spacer(),
        if (onSelectAll != null)
          TextButton(
            onPressed: onSelectAll,
            style: TextButton.styleFrom(padding: EdgeInsets.zero, minimumSize: Size.zero),
            child: const Text('All', style: TextStyle(fontSize: 11)),
          ),
        if (onDeselectAll != null) ...[
          const SizedBox(width: 8),
          TextButton(
            onPressed: onDeselectAll,
            style: TextButton.styleFrom(padding: EdgeInsets.zero, minimumSize: Size.zero),
            child: const Text('None', style: TextStyle(fontSize: 11)),
          ),
        ],
      ],
    );
  }
}
