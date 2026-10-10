import 'package:flutter/material.dart';
import 'package:intl/intl.dart';
import 'package:lucide_icons_flutter/lucide_icons.dart';

import '../models/models.dart';
import '../services/database.dart';
import '../services/formatters.dart';
import '../services/session.dart';
import '../theme/app_theme.dart';
import '../theme/tokens.dart';
import '../utils/error_sanitizer.dart';
import '../widgets/common.dart';
import '../widgets/workspace.dart';

class TimesheetsScreen extends StatefulWidget {
  final int? initialEmployeeId;
  final int? initialProjectId;
  final VoidCallback? onBack;

  const TimesheetsScreen({
    super.key,
    this.initialEmployeeId,
    this.initialProjectId,
    this.onBack,
  });

  @override
  State<TimesheetsScreen> createState() => _TimesheetsScreenState();
}

class _TimesheetsScreenState extends State<TimesheetsScreen> {
  late DateTime _weekStart;
  late DateTime _weekEnd;

  List<TimesheetEntry> _entries = [];
  TimesheetSummary _summary = const TimesheetSummary();
  List<Employee> _employees = [];
  List<Project> _projects = [];

  int? _selectedEmployeeId;
  int? _selectedProjectId;
  String _selectedStatus = 'ALL';

  bool _loading = true;
  String? _error;

  @override
  void initState() {
    super.initState();
    _selectedEmployeeId = widget.initialEmployeeId;
    _selectedProjectId = widget.initialProjectId;

    final now = DateTime.now();
    // Monday of current week
    final mon = now.subtract(Duration(days: now.weekday - 1));
    _weekStart = DateTime(mon.year, mon.month, mon.day);
    _weekEnd = _weekStart.add(const Duration(days: 6));

    _loadData();
  }

  void _changeWeek(int deltaWeeks) {
    setState(() {
      _weekStart = _weekStart.add(Duration(days: deltaWeeks * 7));
      _weekEnd = _weekStart.add(const Duration(days: 6));
    });
    _loadData();
  }

  void _jumpToCurrentWeek() {
    final now = DateTime.now();
    final mon = now.subtract(Duration(days: now.weekday - 1));
    setState(() {
      _weekStart = DateTime(mon.year, mon.month, mon.day);
      _weekEnd = _weekStart.add(const Duration(days: 6));
    });
    _loadData();
  }

  String get _startDateStr => _weekStart.toIso8601String().substring(0, 10);
  String get _endDateStr => _weekEnd.toIso8601String().substring(0, 10);

  Future<void> _loadData() async {
    setState(() {
      _loading = true;
      _error = null;
    });

    try {
      final results = await Future.wait([
        Database.listTimesheets(
          employeeId: _selectedEmployeeId,
          projectId: _selectedProjectId,
          startDate: _startDateStr,
          endDate: _endDateStr,
          status: _selectedStatus == 'ALL' ? null : _selectedStatus,
        ),
        Database.getTimesheetsSummary(
          employeeId: _selectedEmployeeId,
          projectId: _selectedProjectId,
          startDate: _startDateStr,
          endDate: _endDateStr,
        ),
        if (_employees.isEmpty) Database.listEmployees() else Future.value(_employees),
        if (_projects.isEmpty) Database.listProjects() else Future.value(_projects),
      ]);

      if (!mounted) return;
      setState(() {
        _entries = results[0] as List<TimesheetEntry>;
        _summary = results[1] as TimesheetSummary;
        _employees = results[2] as List<Employee>;
        _projects = results[3] as List<Project>;
        _loading = false;
      });
    } catch (e, stack) {
      ErrorSanitizer.log(e, stack, 'TimesheetsScreen._loadData');
      if (!mounted) return;
      setState(() {
        _error = ErrorSanitizer.format(e);
        _loading = false;
      });
    }
  }

  List<_WeeklyWorkerRow> get _weeklyRows {
    final Map<String, List<TimesheetEntry>> grouped = {};
    for (final e in _entries) {
      final key = '${e.employeeId}_${e.projectId ?? -1}';
      grouped.putIfAbsent(key, () => []).add(e);
    }

    final rows = grouped.values.map((list) {
      final first = list.first;
      String empName = first.employeeName;
      String empCode = first.employeeCode;
      String wType = first.workerType;
      if (empName.isEmpty) {
        final match = _employees.where((emp) => emp.id == first.employeeId);
        if (match.isNotEmpty) {
          empName = match.first.name;
          empCode = match.first.employeeCode;
          wType = match.first.workerType;
        } else {
          empName = 'Worker #${first.employeeId}';
        }
      }

      String projName = first.projectName;
      if (projName.isEmpty) {
        if (first.projectId != null) {
          final match = _projects.where((p) => p.id == first.projectId);
          projName = match.isNotEmpty ? match.first.name : 'Project #${first.projectId}';
        } else {
          projName = 'General / Overhead';
        }
      }

      return _WeeklyWorkerRow(
        employeeId: first.employeeId,
        employeeName: empName,
        employeeCode: empCode,
        workerType: wType,
        projectId: first.projectId,
        projectName: projName,
        entries: list,
      );
    }).toList();

    rows.sort((a, b) {
      final comp = a.employeeName.toLowerCase().compareTo(b.employeeName.toLowerCase());
      if (comp != 0) return comp;
      return a.projectName.toLowerCase().compareTo(b.projectName.toLowerCase());
    });

    return rows;
  }

  Future<void> _openWeeklyDialog({
    int? employeeId,
    int? projectId,
  }) async {
    final empId = employeeId ?? _selectedEmployeeId ?? (_employees.isNotEmpty ? _employees.first.id : null);

    // Gathers ALL entries for this employee across all projects in the selected week
    final workerEntries = empId != null
        ? _entries.where((e) => e.employeeId == empId).toList()
        : <TimesheetEntry>[];

    final saved = await showWeeklyTimesheetDialog<bool>(
      context,
      (_) => _WeeklyTimesheetDialog(
        weekStart: _weekStart,
        employees: _employees,
        projects: _projects,
        defaultEmployeeId: empId,
        defaultProjectId: projectId ?? _selectedProjectId,
        existingEntries: workerEntries,
        allWeekEntries: _entries,
      ),
    );

    if (saved == true) {
      await _loadData();
      if (mounted) {
        showSnack(context, 'Weekly timesheet saved');
      }
    }
  }

  Future<void> _deleteWeeklyRow(_WeeklyWorkerRow row) async {
    final ok = await showDialog<bool>(
      context: context,
      builder: (_) => AlertDialog(
        title: const Text('Delete weekly timesheet?'),
        content: Text(
          'Delete all ${row.entries.length} logged shifts for ${row.employeeName} on ${row.projectName} (${row.totalHours.toStringAsFixed(1)} hrs)?',
        ),
        actions: [
          TextButton(onPressed: () => Navigator.pop(context, false), child: const Text('Cancel')),
          ElevatedButton(
            style: ElevatedButton.styleFrom(backgroundColor: AppTheme.danger),
            onPressed: () => Navigator.pop(context, true),
            child: const Text('Delete All'),
          ),
        ],
      ),
    );

    if (ok == true) {
      try {
        final idsToDelete = row.entries.where((e) => e.id != null).map((e) => e.id!).toList();
        await Future.wait(idsToDelete.map((id) => Database.deleteTimesheet(id)));
        await _loadData();
        if (mounted) showSnack(context, 'Weekly entries deleted');
      } catch (e) {
        if (mounted) showSnack(context, 'Delete failed: $e');
      }
    }
  }

  Future<void> _updateStatus(List<int> ids, String status, {String rejectionReason = ''}) async {
    try {
      final res = await Database.updateTimesheetStatus(ids, status, rejectionReason: rejectionReason);
      await _loadData();
      if (mounted) {
        final count = res['updated'] ?? ids.length;
        showSnack(context, '$count entries updated to $status');
      }
    } catch (e) {
      if (mounted) showSnack(context, 'Failed to update status: $e');
    }
  }

  Future<void> _promptReject(List<int> ids) async {
    final reasonController = TextEditingController();
    final ok = await showDialog<bool>(
      context: context,
      builder: (_) => AlertDialog(
        title: const Text('Reject timesheet entries'),
        content: TextField(
          controller: reasonController,
          decoration: const InputDecoration(
            labelText: 'Reason for rejection',
            hintText: 'e.g. Incomplete description, hours exceed budget',
          ),
          autofocus: true,
        ),
        actions: [
          TextButton(onPressed: () => Navigator.pop(context, false), child: const Text('Cancel')),
          ElevatedButton(
            style: ElevatedButton.styleFrom(backgroundColor: AppTheme.danger),
            onPressed: () => Navigator.pop(context, true),
            child: const Text('Reject'),
          ),
        ],
      ),
    );
    if (ok == true) {
      final reason = reasonController.text.trim();
      if (reason.isEmpty) {
        if (mounted) showSnack(context, 'Rejection reason is required');
        return;
      }
      await _updateStatus(ids, 'REJECTED', rejectionReason: reason);
    }
  }

  @override
  Widget build(BuildContext context) {
    final dfHeader = DateFormat('MMM d');
    final dfYear = DateFormat('yyyy');
    final weekLabel = '${dfHeader.format(_weekStart)} – ${dfHeader.format(_weekEnd)}, ${dfYear.format(_weekEnd)}';

    return Scaffold(
      backgroundColor: AppTheme.bg,
      body: SafeArea(
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            // Header Bar
            _buildTopBar(),

            // Week Navigation & KPI Strip
            _buildWeekNavAndMetrics(weekLabel),

            // Filter Toolbar
            _buildFilterToolbar(),

            // Main Content Area
            Expanded(
              child: _loading
                  ? const SkeletonRows()
                  : _error != null
                      ? StateMessage(
                          icon: LucideIcons.alertCircle,
                          title: 'Error loading timesheets',
                          message: _error!,
                          tone: AppTone.danger,
                          actions: [
                            FilledButton.icon(
                              onPressed: _loadData,
                              icon: const Icon(Icons.refresh, size: 16),
                              label: const Text('Retry'),
                            ),
                          ],
                        )
                      : LayoutBuilder(
                          builder: (context, constraints) {
                            if (constraints.maxWidth > 950) {
                              return _buildDesktopLayout();
                            }
                            return _buildMobileLayout();
                          },
                        ),
            ),
          ],
        ),
      ),
    );
  }

  Widget _buildTopBar() {
    final canPop = Navigator.canPop(context);
    final handleBack = widget.onBack ?? (canPop ? () => Navigator.pop(context) : null);

    return Padding(
      padding: const EdgeInsets.fromLTRB(AppSpace.xl, AppSpace.xl, AppSpace.xl, AppSpace.md),
      child: PageHeader(
        title: 'Workforce Timesheets',
        description: 'Track weekly work hours across projects, overtime, and labor costs.',
        onBack: handleBack,
        actions: [
          FilledButton.icon(
            onPressed: () => _openWeeklyDialog(),
            icon: const Icon(Icons.add_rounded, size: 18),
            label: const Text('Log Week Timesheet'),
          ),
        ],
      ),
    );
  }

  Widget _buildWeekNavAndMetrics(String weekLabel) {
    return Padding(
      padding: const EdgeInsets.symmetric(horizontal: AppSpace.xl),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          SingleChildScrollView(
            scrollDirection: Axis.horizontal,
            child: Row(
              mainAxisSize: MainAxisSize.min,
              children: [
                IconButton(
                  icon: const Icon(Icons.chevron_left_rounded),
                  onPressed: () => _changeWeek(-1),
                  tooltip: 'Previous week',
                ),
                Container(
                  padding: const EdgeInsets.symmetric(horizontal: AppSpace.md, vertical: 6),
                  decoration: BoxDecoration(
                    color: AppTheme.surface,
                    borderRadius: BorderRadius.circular(AppRadius.control),
                    border: Border.all(color: AppTheme.border),
                  ),
                  child: Text(
                    weekLabel,
                    style: const TextStyle(fontSize: 13, fontWeight: FontWeight.w600),
                  ),
                ),
                IconButton(
                  icon: const Icon(Icons.chevron_right_rounded),
                  onPressed: () => _changeWeek(1),
                  tooltip: 'Next week',
                ),
                TextButton(
                  onPressed: _jumpToCurrentWeek,
                  child: const Text('Current Week'),
                ),
              ],
            ),
          ),
          const SizedBox(height: AppSpace.md),
          MetricStrip(
            minCellWidth: 140,
            items: [
              MetricItem(
                label: 'TOTAL',
                value: _summary.totalHours.toStringAsFixed(1),
                unit: 'h',
                tone: AppTone.neutral,
              ),
              MetricItem(
                label: 'REGULAR',
                value: _summary.regularHours.toStringAsFixed(1),
                unit: 'h',
                tone: AppTone.neutral,
              ),
              MetricItem(
                label: 'OVERTIME',
                value: _summary.overtimeHours.toStringAsFixed(1),
                unit: 'h',
                tone: AppTone.warning,
              ),
              MetricItem(
                label: 'BILLABLE',
                value: _summary.billableHours.toStringAsFixed(1),
                unit: 'h',
                tone: AppTone.success,
              ),
              if (_summary.billableAmount > 0)
                MetricItem(
                  label: 'BILLABLE VALUE',
                  value: '${Session.currency}${Formatters.formatNumber(_summary.billableAmount)}',
                  tone: AppTone.success,
                ),
              if (Session.canManage && _summary.costAmount != null && _summary.costAmount! > 0)
                MetricItem(
                  label: 'LABOR COST',
                  value: '${Session.currency}${Formatters.formatNumber(_summary.costAmount!)}',
                  tone: AppTone.info,
                ),
            ],
          ),
        ],
      ),
    );
  }

  Widget _buildFilterToolbar() {
    return Padding(
      padding: const EdgeInsets.symmetric(horizontal: AppSpace.xl, vertical: AppSpace.lg),
      child: LayoutBuilder(
        builder: (context, constraints) {
          final isCompact = constraints.maxWidth < 720;
          final filterItems = [
            SizedBox(
              width: isCompact ? constraints.maxWidth : 200,
              child: DropdownButtonFormField<int?>(
                initialValue: _selectedEmployeeId,
                isExpanded: true,
                decoration: const InputDecoration(labelText: 'Worker'),
                items: [
                  const DropdownMenuItem(value: null, child: Text('All Workers')),
                  for (final e in _employees)
                    DropdownMenuItem(
                      value: e.id,
                      child: Text(e.name, overflow: TextOverflow.ellipsis),
                    ),
                ],
                onChanged: (v) {
                  setState(() => _selectedEmployeeId = v);
                  _loadData();
                },
              ),
            ),
            SizedBox(
              width: isCompact ? constraints.maxWidth : 200,
              child: DropdownButtonFormField<int?>(
                initialValue: _selectedProjectId,
                isExpanded: true,
                decoration: const InputDecoration(labelText: 'Project'),
                items: [
                  const DropdownMenuItem(value: null, child: Text('All Projects')),
                  for (final p in _projects)
                    DropdownMenuItem(
                      value: p.id,
                      child: Text(p.name, overflow: TextOverflow.ellipsis),
                    ),
                ],
                onChanged: (v) {
                  setState(() => _selectedProjectId = v);
                  _loadData();
                },
              ),
            ),
            SingleChildScrollView(
              scrollDirection: Axis.horizontal,
              child: SegmentedFilter<String>(
                semanticLabel: 'Status Filter',
                options: [
                  FilterOption(value: 'ALL', label: 'All', count: _summary.entriesCount > 0 ? _summary.entriesCount : null),
                  if (_summary.statusBreakdown['DRAFT'] != null && _summary.statusBreakdown['DRAFT']! > 0)
                    FilterOption(value: 'DRAFT', label: 'Draft', count: _summary.statusBreakdown['DRAFT']),
                  if (_summary.statusBreakdown['SUBMITTED'] != null && _summary.statusBreakdown['SUBMITTED']! > 0)
                    FilterOption(value: 'SUBMITTED', label: 'Submitted', count: _summary.statusBreakdown['SUBMITTED']),
                  if (_summary.statusBreakdown['APPROVED'] != null && _summary.statusBreakdown['APPROVED']! > 0)
                    FilterOption(value: 'APPROVED', label: 'Approved', count: _summary.statusBreakdown['APPROVED']),
                  if (_summary.statusBreakdown['REJECTED'] != null && _summary.statusBreakdown['REJECTED']! > 0)
                    FilterOption(value: 'REJECTED', label: 'Rejected', count: _summary.statusBreakdown['REJECTED']),
                  if (_summary.statusBreakdown['LOCKED'] != null && _summary.statusBreakdown['LOCKED']! > 0)
                    FilterOption(value: 'LOCKED', label: 'Locked', count: _summary.statusBreakdown['LOCKED']),
                ],
                selected: _selectedStatus,
                onChanged: (v) {
                  setState(() => _selectedStatus = v);
                  _loadData();
                },
              ),
            ),
          ];

          final actionButtons = [
            if (_entries.any((e) => e.status == 'DRAFT' || e.status == 'REJECTED'))
              OutlinedButton.icon(
                onPressed: () {
                  final ids = _entries.where((e) => e.status == 'DRAFT' || e.status == 'REJECTED').map((e) => e.id!).toList();
                  if (ids.isNotEmpty) _updateStatus(ids, 'SUBMITTED');
                },
                icon: const Icon(Icons.send_rounded, size: 16),
                label: const Text('Submit Drafts'),
              ),
            if (Session.canManage && _entries.any((e) => e.status == 'SUBMITTED'))
              FilledButton.icon(
                onPressed: () {
                  final ids = _entries.where((e) => e.status == 'SUBMITTED').map((e) => e.id!).toList();
                  if (ids.isNotEmpty) _updateStatus(ids, 'APPROVED');
                },
                icon: const Icon(Icons.check_circle_outline_rounded, size: 16),
                label: const Text('Approve All'),
              ),
          ];

          if (isCompact) {
            return Column(
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                Wrap(
                  spacing: AppSpace.lg,
                  runSpacing: AppSpace.md,
                  crossAxisAlignment: WrapCrossAlignment.end,
                  children: filterItems,
                ),
                if (actionButtons.isNotEmpty) ...[
                  const SizedBox(height: AppSpace.md),
                  Wrap(
                    spacing: AppSpace.md,
                    runSpacing: AppSpace.sm,
                    children: actionButtons,
                  ),
                ],
              ],
            );
          }

          return Row(
            crossAxisAlignment: CrossAxisAlignment.end,
            children: [
              Expanded(
                child: Wrap(
                  spacing: AppSpace.lg,
                  runSpacing: AppSpace.md,
                  crossAxisAlignment: WrapCrossAlignment.end,
                  children: filterItems,
                ),
              ),
              if (actionButtons.isNotEmpty) ...[
                const SizedBox(width: AppSpace.md),
                Wrap(
                  spacing: AppSpace.md,
                  runSpacing: AppSpace.sm,
                  children: actionButtons,
                ),
              ],
            ],
          );
        },
      ),
    );
  }

  // --- Desktop Weekly Matrix Layout ---
  Widget _buildDesktopLayout() {
    final rows = _weeklyRows;

    if (rows.isEmpty) {
      return _buildEmptyState();
    }

    final dayNames = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
    final days = List.generate(7, (i) => _weekStart.add(Duration(days: i)));

    return Column(
      children: [
        // Daily company load banner
        Container(
          color: AppTheme.surface,
          padding: const EdgeInsets.symmetric(horizontal: 20, vertical: 10),
          child: Row(
            children: [
              for (int i = 0; i < 7; i++) ...[
                Expanded(
                  child: Builder(builder: (context) {
                    final dStr = days[i].toIso8601String().substring(0, 10);
                    final dayItems = _entries.where((e) => e.workDate == dStr).toList();
                    final totalH = dayItems.fold<double>(0, (sum, e) => sum + e.totalHours);

                    return Container(
                      margin: const EdgeInsets.symmetric(horizontal: 3),
                      padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 6),
                      decoration: BoxDecoration(
                        color: totalH > 0 ? AppTheme.subtle : Colors.transparent,
                        borderRadius: BorderRadius.circular(6),
                        border: Border.all(color: totalH > 0 ? AppTheme.border : Colors.transparent),
                      ),
                      child: Row(
                        mainAxisAlignment: MainAxisAlignment.spaceBetween,
                        children: [
                          Flexible(
                            child: Text(
                              '${dayNames[i]} ${days[i].day}',
                              style: TextStyle(fontSize: 11, fontWeight: FontWeight.w600, color: AppTheme.muted),
                              overflow: TextOverflow.ellipsis,
                            ),
                          ),
                          const SizedBox(width: 4),
                          FittedBox(
                            fit: BoxFit.scaleDown,
                            child: Text(
                              totalH > 0 ? '${totalH.toStringAsFixed(1)}h' : '—',
                              style: TextStyle(
                                fontSize: 11.5,
                                fontWeight: FontWeight.bold,
                                color: totalH > 0 ? AppTheme.accent : AppTheme.muted,
                              ),
                            ),
                          ),
                        ],
                      ),
                    );
                  }),
                ),
              ],
            ],
          ),
        ),
        const Divider(height: 1),

        // Table Header
        Container(
          color: AppTheme.subtle,
          padding: const EdgeInsets.symmetric(horizontal: 20, vertical: 10),
          child: Row(
            children: [
              const Expanded(
                flex: 4,
                child: Text('WORKER & PROJECT',
                    style: TextStyle(fontSize: 11, fontWeight: FontWeight.bold, color: Colors.grey)),
              ),
              for (int i = 0; i < 7; i++)
                Expanded(
                  flex: 1,
                  child: Center(
                    child: FittedBox(
                      fit: BoxFit.scaleDown,
                      child: Text(
                        '${dayNames[i]} ${days[i].day}',
                        style: const TextStyle(fontSize: 11, fontWeight: FontWeight.bold, color: Colors.grey),
                      ),
                    ),
                  ),
                ),
              const Expanded(
                flex: 1,
                child: Center(
                  child: FittedBox(
                    fit: BoxFit.scaleDown,
                    child: Text('TOTAL',
                        style: TextStyle(fontSize: 11, fontWeight: FontWeight.bold, color: Colors.grey)),
                  ),
                ),
              ),
              const Expanded(
                flex: 2,
                child: Center(
                  child: FittedBox(
                    fit: BoxFit.scaleDown,
                    child: Text('STATUS',
                        style: TextStyle(fontSize: 11, fontWeight: FontWeight.bold, color: Colors.grey)),
                  ),
                ),
              ),
              const SizedBox(
                width: 76,
                child: Center(
                  child: FittedBox(
                    fit: BoxFit.scaleDown,
                    child: Text('ACTIONS',
                        style: TextStyle(fontSize: 11, fontWeight: FontWeight.bold, color: Colors.grey)),
                  ),
                ),
              ),
            ],
          ),
        ),
        const Divider(height: 1),

        // Weekly Matrix Rows
        Expanded(
          child: ListView.separated(
            padding: const EdgeInsets.symmetric(horizontal: 20, vertical: 8),
            itemCount: rows.length,
            separatorBuilder: (_, __) => const SizedBox(height: 6),
            itemBuilder: (_, i) => _buildDesktopWeeklyRow(rows[i], days),
          ),
        ),

        // Pinned Table Footer Summary Row
        Container(
          decoration: BoxDecoration(
            color: AppTheme.surface,
            border: Border(top: BorderSide(color: AppTheme.border)),
          ),
          padding: const EdgeInsets.symmetric(horizontal: 20, vertical: 10),
          child: Row(
            children: [
              Expanded(
                flex: 4,
                child: Row(
                  children: [
                    Icon(LucideIcons.sigma, size: 14, color: AppTheme.accent),
                    const SizedBox(width: 8),
                    Flexible(
                      child: Column(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        mainAxisSize: MainAxisSize.min,
                        children: [
                          Text(
                            'WEEK TOTALS · ${rows.length} ${rows.length == 1 ? 'WORKER' : 'WORKERS'}',
                            style: const TextStyle(fontSize: 11, fontWeight: FontWeight.bold, letterSpacing: 0.5),
                            overflow: TextOverflow.ellipsis,
                          ),
                          if (_summary.billableAmount > 0)
                            Text(
                              'Billable: ${Session.currency}${Formatters.formatNumber(_summary.billableAmount)} (${_summary.billableHours.toStringAsFixed(1)}h)',
                              style: TextStyle(fontSize: 10.5, fontWeight: FontWeight.w600, color: AppTheme.success),
                              overflow: TextOverflow.ellipsis,
                            ),
                        ],
                      ),
                    ),
                  ],
                ),
              ),
              for (int i = 0; i < 7; i++)
                Expanded(
                  flex: 1,
                  child: Builder(builder: (context) {
                    final dStr = days[i].toIso8601String().substring(0, 10);
                    final dayItems = _entries.where((e) => e.workDate == dStr).toList();
                    final totalH = dayItems.fold<double>(0, (sum, e) => sum + e.totalHours);

                    return Center(
                      child: totalH > 0
                          ? FittedBox(
                              fit: BoxFit.scaleDown,
                              child: Text(
                                '${totalH.toStringAsFixed(1)}h',
                                style: TextStyle(
                                  fontSize: 11.5,
                                  fontWeight: FontWeight.bold,
                                  color: AppTheme.text,
                                ),
                              ),
                            )
                          : Text('—', style: TextStyle(fontSize: 12, color: AppTheme.muted)),
                    );
                  }),
                ),
              Expanded(
                flex: 1,
                child: Center(
                  child: FittedBox(
                    fit: BoxFit.scaleDown,
                    child: Text(
                      '${_summary.totalHours.toStringAsFixed(1)}h',
                      style: TextStyle(fontSize: 13, fontWeight: FontWeight.bold, color: AppTheme.accent),
                    ),
                  ),
                ),
              ),
              Expanded(
                flex: 2,
                child: Center(
                  child: FittedBox(
                    fit: BoxFit.scaleDown,
                    child: Text(
                      '${_summary.entriesCount} ${_summary.entriesCount == 1 ? 'shift' : 'shifts'}',
                      style: TextStyle(fontSize: 11, fontWeight: FontWeight.w600, color: AppTheme.muted),
                    ),
                  ),
                ),
              ),
              const SizedBox(width: 76),
            ],
          ),
        ),
      ],
    );
  }

  Widget _buildDesktopWeeklyRow(_WeeklyWorkerRow row, List<DateTime> days) {
    final tone = _statusTone(row.status);
    final isEditable = row.status == 'DRAFT' || row.status == 'REJECTED' || Session.canManage;

    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 10),
      decoration: BoxDecoration(
        color: AppTheme.surface,
        borderRadius: BorderRadius.circular(AppRadius.panel),
        border: Border.all(color: AppTheme.border),
      ),
      child: Row(
        children: [
          // Worker & Project
          Expanded(
            flex: 4,
            child: Row(
              children: [
                CircleAvatar(
                  radius: 16,
                  backgroundColor: AppTheme.accent.withValues(alpha: 0.12),
                  child: Text(
                    row.employeeName.isNotEmpty ? row.employeeName[0].toUpperCase() : 'W',
                    style: TextStyle(fontSize: 12, fontWeight: FontWeight.bold, color: AppTheme.accent),
                  ),
                ),
                const SizedBox(width: 10),
                Expanded(
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    mainAxisSize: MainAxisSize.min,
                    children: [
                      Row(
                        children: [
                          Flexible(
                            child: Text(
                              row.employeeName,
                              style: const TextStyle(fontSize: 13, fontWeight: FontWeight.bold),
                              overflow: TextOverflow.ellipsis,
                            ),
                          ),
                          if (row.workerType == 'subcontractor') ...[
                            const SizedBox(width: 6),
                            Container(
                              padding: const EdgeInsets.symmetric(horizontal: 4, vertical: 1),
                              decoration: BoxDecoration(
                                color: const Color(0xFFFEF3C7),
                                borderRadius: BorderRadius.circular(4),
                                border: Border.all(color: const Color(0xFFFDE68A)),
                              ),
                              child: const Text('SUB',
                                  style: TextStyle(fontSize: 9, fontWeight: FontWeight.bold, color: Color(0xFF92400E))),
                            ),
                          ],
                        ],
                      ),
                      const SizedBox(height: 2),
                      Row(
                        children: [
                          Icon(LucideIcons.folder, size: 11, color: AppTheme.muted),
                          const SizedBox(width: 4),
                          Expanded(
                            child: Text(
                              row.projectName,
                              style: TextStyle(fontSize: 11, color: AppTheme.muted),
                              overflow: TextOverflow.ellipsis,
                            ),
                          ),
                        ],
                      ),
                      if (row.billableAmount > 0) ...[
                        const SizedBox(height: 2),
                        Row(
                          children: [
                            Icon(LucideIcons.badgeCheck, size: 11, color: AppTheme.success),
                            const SizedBox(width: 4),
                            Expanded(
                              child: Text(
                                'Billable: ${Session.currency}${Formatters.formatNumber(row.billableAmount)} (${row.billableHours.toStringAsFixed(1)}h)',
                                style: TextStyle(fontSize: 10.5, fontWeight: FontWeight.w600, color: AppTheme.success),
                                overflow: TextOverflow.ellipsis,
                              ),
                            ),
                          ],
                        ),
                      ],
                    ],
                  ),
                ),
              ],
            ),
          ),

          // 7 Day Cells
          for (int i = 0; i < 7; i++) ...[
            Expanded(
              flex: 1,
              child: Builder(builder: (context) {
                final dStr = days[i].toIso8601String().substring(0, 10);
                final hours = row.hoursForDate(dStr);
                final entry = row.entryForDate(dStr);
                final hasOt = entry != null && entry.overtimeHours > 0;
                final dayName = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'][i];

                return Center(
                  child: hours > 0
                      ? Tooltip(
                          message: hasOt
                              ? '$dayName ${days[i].day}: ${hours.toStringAsFixed(1)}h (${entry.regularHours.toStringAsFixed(1)}h reg + ${entry.overtimeHours.toStringAsFixed(1)}h OT)'
                              : '$dayName ${days[i].day}: ${hours.toStringAsFixed(1)}h',
                          child: Container(
                            padding: const EdgeInsets.symmetric(horizontal: 5, vertical: 3),
                            decoration: BoxDecoration(
                              color: hasOt ? const Color(0xFFFEF3C7) : AppTheme.subtle,
                              borderRadius: BorderRadius.circular(5),
                              border: Border.all(color: hasOt ? const Color(0xFFFDE68A) : AppTheme.border),
                            ),
                            child: FittedBox(
                              fit: BoxFit.scaleDown,
                              child: Text(
                                '${hours.toStringAsFixed(1)}h',
                                style: TextStyle(
                                  fontSize: 11.5,
                                  fontWeight: FontWeight.bold,
                                  color: hasOt ? const Color(0xFF92400E) : AppTheme.text,
                                ),
                              ),
                            ),
                          ),
                        )
                      : Text('—', style: TextStyle(fontSize: 12, color: AppTheme.muted)),
                );
              }),
            ),
          ],

          // Total Hours
          Expanded(
            flex: 1,
            child: Center(
              child: FittedBox(
                fit: BoxFit.scaleDown,
                child: Text(
                  '${row.totalHours.toStringAsFixed(1)}h',
                  style: TextStyle(fontSize: 13, fontWeight: FontWeight.bold, color: AppTheme.accent),
                ),
              ),
            ),
          ),

          // Status Badge
          Expanded(
            flex: 2,
            child: Center(
              child: FittedBox(
                fit: BoxFit.scaleDown,
                child: ToneBadge(
                  label: row.status,
                  tone: tone,
                ),
              ),
            ),
          ),

          // Action Menu
          SizedBox(
            width: 76,
            child: Row(
              mainAxisAlignment: MainAxisAlignment.end,
              children: [
                if (isEditable)
                  IconButton(
                    constraints: const BoxConstraints(),
                    padding: const EdgeInsets.all(4),
                    icon: const Icon(Icons.edit_outlined, size: 17),
                    tooltip: 'Edit worker week (multi-project)',
                    onPressed: () => _openWeeklyDialog(
                      employeeId: row.employeeId,
                      projectId: row.projectId,
                    ),
                  ),
                PopupMenuButton<String>(
                  constraints: const BoxConstraints(),
                  padding: const EdgeInsets.all(4),
                  icon: const Icon(Icons.more_vert, size: 18),
                  onSelected: (val) {
                    final ids = row.entries.where((e) => e.id != null).map((e) => e.id!).toList();
                    if (val == 'edit') {
                      _openWeeklyDialog(
                        employeeId: row.employeeId,
                        projectId: row.projectId,
                      );
                    } else if (val == 'submit') {
                      _updateStatus(ids, 'SUBMITTED');
                    } else if (val == 'approve') {
                      _updateStatus(ids, 'APPROVED');
                    } else if (val == 'reject') {
                      _promptReject(ids);
                    } else if (val == 'delete') {
                      _deleteWeeklyRow(row);
                    }
                  },
                  itemBuilder: (_) => [
                    if (isEditable)
                      const PopupMenuItem(
                        value: 'edit',
                        child: Row(children: [Icon(Icons.edit_outlined, size: 16), SizedBox(width: 8), Text('Edit Week')]),
                      ),
                    if (row.status == 'DRAFT' || row.status == 'REJECTED')
                      const PopupMenuItem(
                        value: 'submit',
                        child: Row(children: [Icon(Icons.send_outlined, size: 16), SizedBox(width: 8), Text('Submit Week')]),
                      ),
                    if (Session.canManage && row.status == 'SUBMITTED') ...[
                      const PopupMenuItem(
                        value: 'approve',
                        child: Row(children: [Icon(Icons.check_circle_outline, size: 16, color: Colors.green), SizedBox(width: 8), Text('Approve Week')]),
                      ),
                      const PopupMenuItem(
                        value: 'reject',
                        child: Row(children: [Icon(Icons.cancel_outlined, size: 16, color: Colors.red), SizedBox(width: 8), Text('Reject Week')]),
                      ),
                    ],
                    if (row.status != 'LOCKED')
                      const PopupMenuItem(
                        value: 'delete',
                        child: Row(children: [Icon(Icons.delete_outline, size: 16, color: Colors.red), SizedBox(width: 8), Text('Delete Week')]),
                      ),
                  ],
                ),
              ],
            ),
          ),
        ],
      ),
    );
  }

  // --- Mobile Weekly Cards Layout ---
  Widget _buildMobileLayout() {
    final rows = _weeklyRows;

    if (rows.isEmpty) {
      return _buildEmptyState();
    }

    final dayNames = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
    final days = List.generate(7, (i) => _weekStart.add(Duration(days: i)));

    return ListView.separated(
      padding: const EdgeInsets.all(12),
      itemCount: rows.length,
      separatorBuilder: (_, __) => const SizedBox(height: 10),
      itemBuilder: (_, i) => _buildMobileWeeklyCard(rows[i], days, dayNames),
    );
  }

  Widget _buildMobileWeeklyCard(_WeeklyWorkerRow row, List<DateTime> days, List<String> dayNames) {
    final tone = _statusTone(row.status);

    return InkWell(
      borderRadius: BorderRadius.circular(AppRadius.panel),
      onTap: () => _openWeeklyDialog(
        employeeId: row.employeeId,
        projectId: row.projectId,
      ),
      child: Container(
        padding: const EdgeInsets.all(14),
        decoration: BoxDecoration(
          color: AppTheme.surface,
          borderRadius: BorderRadius.circular(AppRadius.panel),
          border: Border.all(color: AppTheme.border),
        ),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            // Top Row: Worker, Status & Total
            Row(
              mainAxisAlignment: MainAxisAlignment.spaceBetween,
              children: [
                Expanded(
                  child: Row(
                    children: [
                      CircleAvatar(
                        radius: 14,
                        backgroundColor: AppTheme.accent.withValues(alpha: 0.12),
                        child: Text(
                          row.employeeName.isNotEmpty ? row.employeeName[0].toUpperCase() : 'W',
                          style: TextStyle(fontSize: 11, fontWeight: FontWeight.bold, color: AppTheme.accent),
                        ),
                      ),
                      const SizedBox(width: 8),
                      Flexible(
                        child: Text(
                          row.employeeName,
                          style: const TextStyle(fontSize: 14, fontWeight: FontWeight.bold),
                          overflow: TextOverflow.ellipsis,
                        ),
                      ),
                      if (row.workerType == 'subcontractor') ...[
                        const SizedBox(width: 6),
                        Container(
                          padding: const EdgeInsets.symmetric(horizontal: 4, vertical: 1),
                          decoration: BoxDecoration(
                            color: const Color(0xFFFEF3C7),
                            borderRadius: BorderRadius.circular(4),
                            border: Border.all(color: const Color(0xFFFDE68A)),
                          ),
                          child: const Text('SUB',
                              style: TextStyle(fontSize: 9, fontWeight: FontWeight.bold, color: Color(0xFF92400E))),
                        ),
                      ],
                    ],
                  ),
                ),
                ToneBadge(
                  label: row.status,
                  tone: tone,
                ),
              ],
            ),
            const SizedBox(height: 6),

            // Project subline
            Row(
              children: [
                Icon(LucideIcons.folder, size: 12, color: AppTheme.muted),
                const SizedBox(width: 5),
                Expanded(
                  child: Text(
                    row.projectName,
                    style: TextStyle(fontSize: 12, color: AppTheme.muted),
                    overflow: TextOverflow.ellipsis,
                  ),
                ),
                Text(
                  '${row.totalHours.toStringAsFixed(1)} hrs',
                  style: TextStyle(fontSize: 14, fontWeight: FontWeight.bold, color: AppTheme.accent),
                ),
              ],
            ),
            if (row.billableAmount > 0) ...[
              const SizedBox(height: 4),
              Row(
                children: [
                  Icon(LucideIcons.badgeCheck, size: 12, color: AppTheme.success),
                  const SizedBox(width: 5),
                  Expanded(
                    child: Text(
                      'Billable: ${Session.currency}${Formatters.formatNumber(row.billableAmount)} (${row.billableHours.toStringAsFixed(1)} hrs)',
                      style: TextStyle(fontSize: 11.5, fontWeight: FontWeight.w600, color: AppTheme.success),
                      overflow: TextOverflow.ellipsis,
                    ),
                  ),
                ],
              ),
            ],
            const SizedBox(height: 10),
            const Divider(height: 1),
            const SizedBox(height: 8),

            // 7-day pill strip
            Row(
              mainAxisAlignment: MainAxisAlignment.spaceBetween,
              children: [
                for (int i = 0; i < 7; i++) ...[
                  Builder(builder: (context) {
                    final dStr = days[i].toIso8601String().substring(0, 10);
                    final hours = row.hoursForDate(dStr);
                    final entry = row.entryForDate(dStr);
                    final hasOt = entry != null && entry.overtimeHours > 0;

                    return Column(
                      children: [
                        Text(
                          dayNames[i],
                          style: TextStyle(fontSize: 10, fontWeight: FontWeight.w600, color: AppTheme.muted),
                        ),
                        const SizedBox(height: 2),
                        Container(
                          padding: const EdgeInsets.symmetric(horizontal: 5, vertical: 2),
                          decoration: BoxDecoration(
                            color: hours > 0
                                ? (hasOt ? const Color(0xFFFEF3C7) : AppTheme.subtle)
                                : Colors.transparent,
                            borderRadius: BorderRadius.circular(4),
                          ),
                          child: Text(
                            hours > 0 ? '${hours.toStringAsFixed(0)}h' : '—',
                            style: TextStyle(
                              fontSize: 11,
                              fontWeight: FontWeight.bold,
                              color: hours > 0
                                  ? (hasOt ? const Color(0xFF92400E) : AppTheme.text)
                                  : AppTheme.muted,
                            ),
                          ),
                        ),
                      ],
                    );
                  }),
                ],
              ],
            ),
          ],
        ),
      ),
    );
  }

  Widget _buildEmptyState() {
    return StateMessage(
      icon: LucideIcons.calendarCheck,
      title: 'No timesheet entries found for this week',
      message: 'Click "Log Week Timesheet" to enter weekly hours across projects.',
      actions: [
        FilledButton.icon(
          onPressed: () => _openWeeklyDialog(),
          icon: const Icon(Icons.add, size: 16),
          label: const Text('Log Week Timesheet'),
        ),
      ],
    );
  }

  AppTone _statusTone(String status) {
    switch (status) {
      case 'SUBMITTED':
        return AppTone.info;
      case 'APPROVED':
        return AppTone.success;
      case 'REJECTED':
        return AppTone.danger;
      case 'LOCKED':
        return AppTone.warning; // or neutral if we don't have a distinct one
      default:
        return AppTone.neutral; // DRAFT
    }
  }
}

class _WeeklyWorkerRow {
  final int employeeId;
  final String employeeName;
  final String employeeCode;
  final String workerType;
  final int? projectId;
  final String projectName;
  final List<TimesheetEntry> entries;

  _WeeklyWorkerRow({
    required this.employeeId,
    required this.employeeName,
    required this.employeeCode,
    required this.workerType,
    required this.projectId,
    required this.projectName,
    required this.entries,
  });

  double get totalHours => entries.fold(0.0, (sum, e) => sum + e.totalHours);
  double get overtimeHours => entries.fold(0.0, (sum, e) => sum + e.overtimeHours);
  double get billableHours => entries.where((e) => e.isBillable).fold(0.0, (sum, e) => sum + e.totalHours);
  int get billableAmountMinor => entries.fold(0, (sum, e) => sum + e.billableAmountMinor);
  double get billableAmount => billableAmountMinor / 100.0;

  String get status {
    if (entries.isEmpty) return 'DRAFT';
    if (entries.any((e) => e.status == 'REJECTED')) return 'REJECTED';
    if (entries.any((e) => e.status == 'DRAFT')) return 'DRAFT';
    if (entries.any((e) => e.status == 'SUBMITTED')) return 'SUBMITTED';
    if (entries.every((e) => e.status == 'APPROVED')) return 'APPROVED';
    if (entries.every((e) => e.status == 'LOCKED')) return 'LOCKED';
    return entries.first.status;
  }

  TimesheetEntry? entryForDate(String dateStr) {
    for (final e in entries) {
      if (e.workDate == dateStr) return e;
    }
    return null;
  }

  double hoursForDate(String dateStr) {
    return entryForDate(dateStr)?.totalHours ?? 0.0;
  }
}

/// Helper function to display the Multi-Project Weekly Timesheet dialog
Future<T?> showWeeklyTimesheetDialog<T>(BuildContext context, WidgetBuilder builder) {
  final isWide = MediaQuery.of(context).size.width >= 768;
  if (isWide) {
    return showDialog<T>(
      context: context,
      barrierDismissible: false,
      builder: builder,
    );
  }
  return Navigator.push<T>(
    context,
    MaterialPageRoute(fullscreenDialog: true, builder: builder),
  );
}

/// Represents one project row in the multi-project weekly timesheet matrix
class _ProjectRowData {
  int? projectId;
  final List<TextEditingController> controllers;
  final Map<int, TimesheetEntry?> existingByDay;

  _ProjectRowData({
    this.projectId,
    required this.controllers,
    required this.existingByDay,
  });

  double get totalHours {
    double sum = 0.0;
    for (final c in controllers) {
      sum += double.tryParse(c.text.trim()) ?? 0.0;
    }
    return sum;
  }

  void dispose() {
    for (final c in controllers) {
      c.dispose();
    }
  }
}

/// Multi-Project Weekly Timesheet Dialog (Harvest / QuickBooks style grid)
/// Allows logging 2-3+ projects across 5-7 days in a single clean matrix.
class _WeeklyTimesheetDialog extends StatefulWidget {
  final DateTime weekStart;
  final List<Employee> employees;
  final List<Project> projects;
  final int? defaultEmployeeId;
  final int? defaultProjectId;
  final List<TimesheetEntry>? existingEntries;
  final List<TimesheetEntry>? allWeekEntries;

  const _WeeklyTimesheetDialog({
    required this.weekStart,
    required this.employees,
    required this.projects,
    this.defaultEmployeeId,
    this.defaultProjectId,
    this.existingEntries,
    this.allWeekEntries,
  });

  @override
  State<_WeeklyTimesheetDialog> createState() => _WeeklyTimesheetDialogState();
}

class _WeeklyTimesheetDialogState extends State<_WeeklyTimesheetDialog> {
  late int? _employeeId;
  final List<_ProjectRowData> _rows = [];
  final Set<int> _deletedEntryIds = {};
  final TextEditingController _notesController = TextEditingController();

  bool _isSaving = false;

  @override
  void initState() {
    super.initState();
    _employeeId = widget.defaultEmployeeId ??
        (widget.existingEntries?.isNotEmpty == true
            ? widget.existingEntries!.first.employeeId
            : (widget.employees.isNotEmpty ? widget.employees.first.id : null));

    _buildRowsForWorker(_employeeId);

    final entriesForWorker = _entriesForWorker(_employeeId);
    if (entriesForWorker.isNotEmpty) {
      final n = entriesForWorker.first.notes;
      if (n.isNotEmpty) _notesController.text = n;
    }
  }

  List<TimesheetEntry> _entriesForWorker(int? empId) {
    if (empId == null) return const [];
    if (widget.allWeekEntries != null) {
      return widget.allWeekEntries!.where((e) => e.employeeId == empId).toList();
    }
    return widget.existingEntries?.where((e) => e.employeeId == empId).toList() ??
        widget.existingEntries ??
        const [];
  }

  void _onEmployeeChanged(int? newId) {
    if (newId == _employeeId) return;
    setState(() {
      _employeeId = newId;
      for (final r in _rows) {
        r.dispose();
      }
      _rows.clear();
      _deletedEntryIds.clear();
      _notesController.text = '';

      _buildRowsForWorker(newId);

      final entriesForWorker = _entriesForWorker(newId);
      if (entriesForWorker.isNotEmpty) {
        final n = entriesForWorker.first.notes;
        if (n.isNotEmpty) _notesController.text = n;
      }
    });
  }

  void _buildRowsForWorker(int? empId) {
    final workerEntries = _entriesForWorker(empId);
    if (workerEntries.isNotEmpty) {
      final Map<int?, List<TimesheetEntry>> grouped = {};
      for (final e in workerEntries) {
        grouped.putIfAbsent(e.projectId, () => []).add(e);
      }

      for (final entryGroup in grouped.entries) {
        final projId = entryGroup.key;
        final entriesList = entryGroup.value;

        final controllers = <TextEditingController>[];
        final existingByDay = <int, TimesheetEntry?>{};

        for (int i = 0; i < 7; i++) {
          final dayDate = widget.weekStart.add(Duration(days: i));
          final dayStr = dayDate.toIso8601String().substring(0, 10);

          TimesheetEntry? matched;
          for (final e in entriesList) {
            if (e.workDate == dayStr) {
              matched = e;
              break;
            }
          }
          existingByDay[i] = matched;

          final hours = matched?.totalHours ?? 0.0;
          final txt = hours > 0
              ? (hours % 1 == 0 ? hours.toInt().toString() : hours.toString())
              : '';
          final c = TextEditingController(text: txt);
          c.addListener(_recalcTotals);
          controllers.add(c);
        }

        _rows.add(_ProjectRowData(
          projectId: projId,
          controllers: controllers,
          existingByDay: existingByDay,
        ));
      }
    }

    // If no existing rows, add one initial row
    if (_rows.isEmpty) {
      _addProjectRow(widget.defaultProjectId);
    }
  }

  void _addProjectRow([int? projId]) {
    final controllers = <TextEditingController>[];
    for (int i = 0; i < 7; i++) {
      final c = TextEditingController(text: '');
      c.addListener(_recalcTotals);
      controllers.add(c);
    }
    setState(() {
      _rows.add(_ProjectRowData(
        projectId: projId,
        controllers: controllers,
        existingByDay: {},
      ));
    });
  }

  void _removeProjectRow(int index) {
    if (_rows.length <= 1) {
      // If only 1 row, just clear hours
      for (final c in _rows[0].controllers) {
        c.text = '';
      }
      _recalcTotals();
      return;
    }

    final row = _rows[index];
    for (final entry in row.existingByDay.values) {
      if (entry?.id != null) {
        _deletedEntryIds.add(entry!.id!);
      }
    }
    row.dispose();

    setState(() {
      _rows.removeAt(index);
    });
  }

  @override
  void dispose() {
    for (final r in _rows) {
      r.dispose();
    }
    _notesController.dispose();
    super.dispose();
  }

  void _recalcTotals() {
    setState(() {});
  }

  double _dayTotal(int dayIndex) {
    double sum = 0.0;
    for (final r in _rows) {
      sum += double.tryParse(r.controllers[dayIndex].text.trim()) ?? 0.0;
    }
    return sum;
  }

  double get _totalWeekHours {
    double sum = 0.0;
    for (int i = 0; i < 7; i++) {
      sum += _dayTotal(i);
    }
    return sum;
  }

  double get _effectiveStandardHoursPerDay {
    if (_employeeId != null) {
      for (final emp in widget.employees) {
        if (emp.id == _employeeId && emp.activeCompensation != null) {
          final compStd = emp.activeCompensation!.standardHoursPerDay;
          if (compStd > 0) return compStd;
        }
      }
    }
    return Session.standardHoursPerDay;
  }

  double get _effectiveStandardHoursPerWeek {
    if (_employeeId != null) {
      for (final emp in widget.employees) {
        if (emp.id == _employeeId && emp.activeCompensation != null) {
          final compStd = emp.activeCompensation!.standardHoursPerWeek;
          if (compStd > 0) return compStd;
        }
      }
    }
    return Session.standardHoursPerWeek;
  }

  int get _standardWorkingDaysCount {
    final dayHours = _effectiveStandardHoursPerDay;
    final weekHours = _effectiveStandardHoursPerWeek;
    if (dayHours <= 0) return 5;
    final days = (weekHours / dayHours).round();
    return days.clamp(1, 7);
  }

  bool _isNonWorkingDay(int dayIndex) => dayIndex >= _standardWorkingDaysCount;

  String get _quickFillLabel {
    final dayNames = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
    final hours = _effectiveStandardHoursPerDay;
    final hoursStr = hours % 1 == 0 ? hours.toInt().toString() : hours.toString();
    final count = _standardWorkingDaysCount;
    if (count == 1) return '${hoursStr}h Mon';
    final endDay = dayNames[count - 1];
    return '${hoursStr}h Mon–$endDay';
  }

  double get _totalOvertimeHours {
    final dailyThreshold = _effectiveStandardHoursPerDay;
    double dailyOt = 0.0;
    for (int i = 0; i < 7; i++) {
      final dTot = _dayTotal(i);
      if (_isNonWorkingDay(i)) {
        dailyOt += dTot;
      } else if (dTot > dailyThreshold) {
        dailyOt += (dTot - dailyThreshold);
      }
    }
    final weekThreshold = _effectiveStandardHoursPerWeek;
    final regularFromDaily = _totalWeekHours - dailyOt;
    if (weekThreshold > 0 && regularFromDaily > weekThreshold) {
      final weeklyExcess = regularFromDaily - weekThreshold;
      return dailyOt + weeklyExcess;
    }
    return dailyOt;
  }

  double get _totalRegularHours => _totalWeekHours - _totalOvertimeHours;

  void _fillStandardWeekOnRow(int rowIndex, double hours) {
    if (rowIndex >= _rows.length) return;
    final row = _rows[rowIndex];
    final count = _standardWorkingDaysCount;
    final hoursStr = hours % 1 == 0 ? hours.toInt().toString() : hours.toString();
    for (int i = 0; i < 7; i++) {
      if (i < count) {
        row.controllers[i].text = hoursStr;
      } else {
        row.controllers[i].text = '';
      }
    }
    _recalcTotals();
  }

  void _clearAll() {
    for (final r in _rows) {
      for (final c in r.controllers) {
        c.text = '';
      }
    }
    _recalcTotals();
  }

  Future<void> _handleSave() async {
    if (_employeeId == null) {
      showSnack(context, 'Please select a worker');
      return;
    }

    setState(() => _isSaving = true);

    try {
      final futures = <Future>[];

      // 1. Delete rows explicitly removed by the user
      for (final delId in _deletedEntryIds) {
        futures.add(Database.deleteTimesheet(delId));
      }

      // 2. Process all days and rows with daily and weekly thresholds
      final dailyThreshold = _effectiveStandardHoursPerDay;
      final weeklyThreshold = _effectiveStandardHoursPerWeek;
      double remainingWeeklyRegular = weeklyThreshold;

      for (int i = 0; i < 7; i++) {
        final dayDate = widget.weekStart.add(Duration(days: i));
        final dayStr = dayDate.toIso8601String().substring(0, 10);
        final isRestDay = _isNonWorkingDay(i);
        double remainingDailyRegular = isRestDay ? 0.0 : dailyThreshold;

        for (final row in _rows) {
          final rawText = row.controllers[i].text.trim();
          final hours = double.tryParse(rawText) ?? 0.0;
          final existing = row.existingByDay[i];

          if (hours > 0) {
            final dailyReg = hours <= remainingDailyRegular ? hours : remainingDailyRegular;
            remainingDailyRegular = (remainingDailyRegular - dailyReg).clamp(0.0, dailyThreshold);

            final reg = dailyReg <= remainingWeeklyRegular ? dailyReg : remainingWeeklyRegular;
            remainingWeeklyRegular = (remainingWeeklyRegular - reg).clamp(0.0, weeklyThreshold);
            final ot = hours - reg;

            final entry = TimesheetEntry(
              id: existing?.id,
              employeeId: _employeeId!,
              projectId: row.projectId,
              workDate: dayStr,
              totalHours: hours,
              regularHours: reg,
              overtimeHours: ot,
              isBillable: row.projectId != null,
              billingCategory: 'standard',
              notes: _notesController.text.trim(),
              status: existing?.status ?? 'DRAFT',
            );
            futures.add(Database.saveTimesheet(entry));
          } else {
            final existingId = existing?.id;
            if (existingId != null) {
              futures.add(Database.deleteTimesheet(existingId));
            }
          }
        }
      }

      await Future.wait(futures);
      if (mounted) {
        Navigator.pop(context, true);
      }
    } catch (e) {
      if (mounted) {
        setState(() => _isSaving = false);
        showSnack(context, 'Error saving timesheets: $e');
      }
    }
  }

  @override
  Widget build(BuildContext context) {
    final isWide = MediaQuery.of(context).size.width >= 768;

    if (isWide) {
      return Dialog(
        shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(12)),
        backgroundColor: AppTheme.surface,
        insetPadding: const EdgeInsets.symmetric(horizontal: 24, vertical: 24),
        child: ConstrainedBox(
          constraints: const BoxConstraints(maxWidth: 980, maxHeight: 820),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              _buildHeader(),
              Divider(height: 1, color: AppTheme.border),
              Flexible(
                child: SingleChildScrollView(
                  padding: const EdgeInsets.all(24),
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.stretch,
                    children: [
                      _buildWorkerAndQuickBar(),
                      const SizedBox(height: 20),
                      _buildDesktopGrid(),
                      const SizedBox(height: 20),
                      TField(
                        label: 'Work Description / Notes (Optional)',
                        controller: _notesController,
                        hint: 'e.g. Electrical wiring, foundation inspection, sprint tasks...',
                      ),
                    ],
                  ),
                ),
              ),
              Divider(height: 1, color: AppTheme.border),
              _buildFooter(),
            ],
          ),
        ),
      );
    }

    // Mobile fullscreen layout
    return Scaffold(
      backgroundColor: AppTheme.bg,
      appBar: AppBar(
        leading: IconButton(
          icon: const Icon(LucideIcons.x, size: 20),
          onPressed: () => Navigator.pop(context, false),
        ),
        title: const Text('Weekly Timesheet', style: TextStyle(fontSize: 16, fontWeight: FontWeight.bold)),
      ),
      body: SingleChildScrollView(
        padding: const EdgeInsets.all(16),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            _buildWorkerAndQuickBar(isMobile: true),
            const SizedBox(height: 16),
            _buildMobileCards(),
            const SizedBox(height: 16),
            TField(
              label: 'Work Description / Notes (Optional)',
              controller: _notesController,
              hint: 'e.g. Electrical wiring, foundation inspection...',
            ),
          ],
        ),
      ),
      bottomNavigationBar: Container(
        decoration: BoxDecoration(
          color: AppTheme.surface,
          border: Border(top: BorderSide(color: AppTheme.border)),
        ),
        padding: const EdgeInsets.all(16),
        child: SafeArea(
          child: _buildFooter(isMobile: true),
        ),
      ),
    );
  }

  Widget _buildHeader() {
    final df = DateFormat('MMM d');
    final weekRange = '${df.format(widget.weekStart)} – ${df.format(widget.weekStart.add(const Duration(days: 6)))}';

    return Padding(
      padding: const EdgeInsets.fromLTRB(24, 18, 20, 16),
      child: Row(
        mainAxisAlignment: MainAxisAlignment.spaceBetween,
        children: [
          Row(
            children: [
              Container(
                width: 38,
                height: 38,
                decoration: BoxDecoration(
                  color: AppTheme.subtle,
                  borderRadius: BorderRadius.circular(8),
                  border: Border.all(color: AppTheme.border),
                ),
                child: Icon(LucideIcons.calendarClock, size: 18, color: AppTheme.accent),
              ),
              const SizedBox(width: 12),
              Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                mainAxisSize: MainAxisSize.min,
                children: [
                  const Text('Weekly Timesheet', style: TextStyle(fontSize: 16, fontWeight: FontWeight.bold)),
                  const SizedBox(height: 2),
                  Text('$weekRange · 7-Day Matrix', style: TextStyle(fontSize: 12, color: AppTheme.muted)),
                ],
              ),
            ],
          ),
          IconButton(
            onPressed: () => Navigator.pop(context, false),
            icon: const Icon(LucideIcons.x, size: 18),
            color: AppTheme.muted,
            tooltip: 'Close',
          ),
        ],
      ),
    );
  }

  Widget _buildWorkerAndQuickBar({bool isMobile = false}) {
    final workerField = Labeled(
      label: 'Worker *',
      child: DropdownButtonFormField<int>(
        value: _employeeId,
        isExpanded: true,
        decoration: InputDecoration(
          isDense: true,
          prefixIcon: Icon(LucideIcons.user, size: 15, color: AppTheme.muted),
          prefixIconConstraints: const BoxConstraints(minWidth: 36, minHeight: 36),
          contentPadding: const EdgeInsets.symmetric(horizontal: 10, vertical: 8.5),
          filled: true,
          fillColor: AppTheme.surface,
          border: OutlineInputBorder(borderRadius: BorderRadius.circular(6), borderSide: BorderSide(color: AppTheme.border)),
          enabledBorder: OutlineInputBorder(borderRadius: BorderRadius.circular(6), borderSide: BorderSide(color: AppTheme.border)),
          focusedBorder: OutlineInputBorder(borderRadius: BorderRadius.circular(6), borderSide: BorderSide(color: AppTheme.accent)),
        ),
        items: [
          for (final e in widget.employees)
            DropdownMenuItem(
              value: e.id,
              child: Text(
                '${e.name}${e.workerType == 'subcontractor' ? ' (SUB)' : ''}',
                overflow: TextOverflow.ellipsis,
                style: const TextStyle(fontSize: 13, fontWeight: FontWeight.w500),
              ),
            ),
        ],
        onChanged: _onEmployeeChanged,
      ),
    );

    final quickActions = isMobile
        ? Wrap(
            spacing: 8,
            runSpacing: 8,
            crossAxisAlignment: WrapCrossAlignment.center,
            children: [
              Container(
                padding: const EdgeInsets.symmetric(horizontal: 9, vertical: 8),
                decoration: BoxDecoration(
                  color: AppTheme.subtle,
                  borderRadius: BorderRadius.circular(6),
                  border: Border.all(color: AppTheme.border),
                ),
                child: Row(
                  mainAxisSize: MainAxisSize.min,
                  children: [
                    Icon(LucideIcons.calendarDays, size: 13, color: AppTheme.muted),
                    const SizedBox(width: 5),
                    Text(
                      '${_effectiveStandardHoursPerWeek % 1 == 0 ? _effectiveStandardHoursPerWeek.toInt() : _effectiveStandardHoursPerWeek}h/wk',
                      style: TextStyle(fontSize: 11.5, fontWeight: FontWeight.w600, color: AppTheme.muted),
                    ),
                  ],
                ),
              ),
              Tooltip(
                message: 'Auto-fill $_quickFillLabel (${_effectiveStandardHoursPerDay % 1 == 0 ? _effectiveStandardHoursPerDay.toInt() : _effectiveStandardHoursPerDay}h/day × $_standardWorkingDaysCount standard working days)',
                child: OutlinedButton.icon(
                  onPressed: () => _fillStandardWeekOnRow(0, _effectiveStandardHoursPerDay),
                  icon: Icon(LucideIcons.zap, size: 13, color: AppTheme.accent),
                  label: Text(
                    _quickFillLabel,
                    style: TextStyle(fontSize: 12, fontWeight: FontWeight.w600, color: AppTheme.text),
                  ),
                  style: OutlinedButton.styleFrom(
                    backgroundColor: AppTheme.subtle,
                    side: BorderSide(color: AppTheme.border),
                    shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(6)),
                    padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 9),
                  ),
                ),
              ),
              OutlinedButton.icon(
                onPressed: _clearAll,
                icon: Icon(LucideIcons.rotateCcw, size: 13, color: AppTheme.muted),
                label: Text('Clear', style: TextStyle(fontSize: 12, color: AppTheme.muted)),
                style: OutlinedButton.styleFrom(
                  side: BorderSide(color: AppTheme.border),
                  shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(6)),
                  padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 9),
                ),
              ),
            ],
          )
        : Row(
            mainAxisSize: MainAxisSize.min,
            children: [
              Container(
                padding: const EdgeInsets.symmetric(horizontal: 9, vertical: 8),
                decoration: BoxDecoration(
                  color: AppTheme.subtle,
                  borderRadius: BorderRadius.circular(6),
                  border: Border.all(color: AppTheme.border),
                ),
                child: Row(
                  mainAxisSize: MainAxisSize.min,
                  children: [
                    Icon(LucideIcons.calendarDays, size: 13, color: AppTheme.muted),
                    const SizedBox(width: 5),
                    Text(
                      '${_effectiveStandardHoursPerWeek % 1 == 0 ? _effectiveStandardHoursPerWeek.toInt() : _effectiveStandardHoursPerWeek}h/wk',
                      style: TextStyle(fontSize: 11.5, fontWeight: FontWeight.w600, color: AppTheme.muted),
                    ),
                  ],
                ),
              ),
              const SizedBox(width: 8),
              Tooltip(
                message: 'Auto-fill $_quickFillLabel (${_effectiveStandardHoursPerDay % 1 == 0 ? _effectiveStandardHoursPerDay.toInt() : _effectiveStandardHoursPerDay}h/day × $_standardWorkingDaysCount standard working days)',
                child: OutlinedButton.icon(
                  onPressed: () => _fillStandardWeekOnRow(0, _effectiveStandardHoursPerDay),
                  icon: Icon(LucideIcons.zap, size: 13, color: AppTheme.accent),
                  label: Text(
                    _quickFillLabel,
                    style: TextStyle(fontSize: 12, fontWeight: FontWeight.w600, color: AppTheme.text),
                  ),
                  style: OutlinedButton.styleFrom(
                    backgroundColor: AppTheme.subtle,
                    side: BorderSide(color: AppTheme.border),
                    shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(6)),
                    padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 9),
                  ),
                ),
              ),
              const SizedBox(width: 8),
              OutlinedButton.icon(
                onPressed: _clearAll,
                icon: Icon(LucideIcons.rotateCcw, size: 13, color: AppTheme.muted),
                label: Text('Clear', style: TextStyle(fontSize: 12, color: AppTheme.muted)),
                style: OutlinedButton.styleFrom(
                  side: BorderSide(color: AppTheme.border),
                  shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(6)),
                  padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 9),
                ),
              ),
            ],
          );

    if (isMobile) {
      return Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          workerField,
          const SizedBox(height: 10),
          quickActions,
        ],
      );
    }

    return Row(
      mainAxisAlignment: MainAxisAlignment.spaceBetween,
      crossAxisAlignment: CrossAxisAlignment.end,
      children: [
        Expanded(flex: 5, child: workerField),
        const SizedBox(width: 16),
        quickActions,
      ],
    );
  }

  // --- Multi-Project Grid for Desktop ---
  Widget _buildDesktopGrid() {
    final dayNames = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
    final days = List.generate(7, (i) => widget.weekStart.add(Duration(days: i)));
    final now = DateTime.now();

    return Container(
      decoration: BoxDecoration(
        color: AppTheme.surface,
        borderRadius: BorderRadius.circular(8),
        border: Border.all(color: AppTheme.border),
      ),
      child: Column(
        children: [
          // 1. Grid Header
          Container(
            padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 10),
            decoration: BoxDecoration(
              color: AppTheme.subtle,
              borderRadius: const BorderRadius.vertical(top: Radius.circular(7)),
            ),
            child: Row(
              children: [
                Expanded(
                  flex: 6,
                  child: Text(
                    'PROJECT',
                    style: TextStyle(fontSize: 10.5, fontWeight: FontWeight.w700, letterSpacing: 0.6, color: AppTheme.muted),
                  ),
                ),
                for (int i = 0; i < 7; i++) ...[
                  Expanded(
                    flex: 2,
                    child: Center(
                      child: _buildDayHeaderCell(dayNames[i], days[i], now, _isNonWorkingDay(i)),
                    ),
                  ),
                ],
                Expanded(
                  flex: 2,
                  child: Center(
                    child: Text(
                      'TOTAL',
                      style: TextStyle(fontSize: 10.5, fontWeight: FontWeight.w700, letterSpacing: 0.6, color: AppTheme.muted),
                    ),
                  ),
                ),
                const SizedBox(width: 36),
              ],
            ),
          ),
          Divider(height: 1, color: AppTheme.border),

          // 2. Project Rows
          for (int r = 0; r < _rows.length; r++) ...[
            _buildDesktopProjectRow(r, days, now),
            if (r < _rows.length - 1) Divider(height: 1, color: AppTheme.border.withValues(alpha: 0.6)),
          ],

          Divider(height: 1, color: AppTheme.border),

          // 3. Add Project Row action
          Container(
            padding: const EdgeInsets.fromLTRB(16, 6, 16, 6),
            alignment: Alignment.centerLeft,
            child: InkWell(
              borderRadius: BorderRadius.circular(6),
              onTap: () => _addProjectRow(),
              child: Padding(
                padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 5),
                child: Row(
                  mainAxisSize: MainAxisSize.min,
                  children: [
                    Icon(LucideIcons.plus, size: 14, color: AppTheme.accent),
                    const SizedBox(width: 6),
                    Text(
                      'Add Project Row',
                      style: TextStyle(fontSize: 12, fontWeight: FontWeight.w600, color: AppTheme.accent),
                    ),
                  ],
                ),
              ),
            ),
          ),

          Divider(height: 1, color: AppTheme.border),

          // 4. Daily Column Totals Footer
          Container(
            padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 10),
            decoration: BoxDecoration(
              color: AppTheme.subtle.withValues(alpha: 0.7),
              borderRadius: const BorderRadius.vertical(bottom: Radius.circular(7)),
            ),
            child: Row(
              children: [
                Expanded(
                  flex: 6,
                  child: Row(
                    children: [
                      Icon(LucideIcons.calculator, size: 14, color: AppTheme.muted),
                      const SizedBox(width: 6),
                      Text(
                        'DAILY TOTALS',
                        style: TextStyle(fontSize: 10.5, fontWeight: FontWeight.w700, letterSpacing: 0.6, color: AppTheme.muted),
                      ),
                    ],
                  ),
                ),
                for (int i = 0; i < 7; i++) ...[
                  Expanded(
                    flex: 2,
                    child: Builder(builder: (context) {
                      final tot = _dayTotal(i);
                      final threshold = _effectiveStandardHoursPerDay;
                      final isOt = tot > threshold;
                      final otHours = isOt ? (tot - threshold) : 0.0;

                      if (tot == 0) {
                        return Center(
                          child: Text('—', style: TextStyle(fontSize: 12, color: AppTheme.faint)),
                        );
                      }

                      return Center(
                        child: FittedBox(
                          fit: BoxFit.scaleDown,
                          child: Column(
                            mainAxisSize: MainAxisSize.min,
                            children: [
                              Text(
                                '${tot % 1 == 0 ? tot.toInt() : tot.toStringAsFixed(1)}h',
                                style: TextStyle(
                                  fontSize: 12,
                                  fontWeight: FontWeight.w700,
                                  color: isOt ? AppTheme.warning : AppTheme.text,
                                  fontFeatures: const [FontFeature.tabularFigures()],
                                ),
                              ),
                              if (isOt)
                                Text(
                                  '+${otHours % 1 == 0 ? otHours.toInt() : otHours.toStringAsFixed(1)}h OT',
                                  style: TextStyle(
                                    fontSize: 9.5,
                                    fontWeight: FontWeight.w700,
                                    color: AppTheme.warning,
                                  ),
                                ),
                            ],
                          ),
                        ),
                      );
                    }),
                  ),
                ],
                Expanded(
                  flex: 2,
                  child: Center(
                    child: Container(
                      padding: const EdgeInsets.symmetric(horizontal: 7, vertical: 3),
                      decoration: BoxDecoration(
                        color: _totalWeekHours > 0 ? AppTheme.accentSoft : Colors.transparent,
                        borderRadius: BorderRadius.circular(4),
                      ),
                      child: Text(
                        '${_totalWeekHours % 1 == 0 ? _totalWeekHours.toInt() : _totalWeekHours.toStringAsFixed(1)}h',
                        style: TextStyle(
                          fontSize: 12.5,
                          fontWeight: FontWeight.w700,
                          color: _totalWeekHours > 0 ? AppTheme.accent : AppTheme.muted,
                          fontFeatures: const [FontFeature.tabularFigures()],
                        ),
                      ),
                    ),
                  ),
                ),
                const SizedBox(width: 36),
              ],
            ),
          ),
        ],
      ),
    );
  }

  Widget _buildDayHeaderCell(String dayName, DateTime date, DateTime now, bool isWeekend) {
    final isToday = _isSameDay(date, now);

    if (isToday) {
      return Container(
        padding: const EdgeInsets.symmetric(horizontal: 7, vertical: 2.5),
        decoration: BoxDecoration(
          color: AppTheme.accentSoft,
          borderRadius: BorderRadius.circular(5),
          border: Border.all(color: AppTheme.accent.withValues(alpha: 0.3)),
        ),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            Text(
              dayName.toUpperCase(),
              style: TextStyle(
                fontSize: 9.5,
                fontWeight: FontWeight.w700,
                letterSpacing: 0.5,
                color: AppTheme.accent,
              ),
            ),
            Text(
              '${date.day}',
              style: TextStyle(
                fontSize: 11.5,
                fontWeight: FontWeight.w800,
                color: AppTheme.accent,
              ),
            ),
          ],
        ),
      );
    }

    return Column(
      mainAxisSize: MainAxisSize.min,
      children: [
        Text(
          dayName.toUpperCase(),
          style: TextStyle(
            fontSize: 9.5,
            fontWeight: FontWeight.w600,
            letterSpacing: 0.5,
            color: isWeekend ? AppTheme.muted.withValues(alpha: 0.6) : AppTheme.muted,
          ),
        ),
        const SizedBox(height: 1),
        Text(
          '${date.day}',
          style: TextStyle(
            fontSize: 11.5,
            fontWeight: FontWeight.w600,
            color: isWeekend ? AppTheme.muted.withValues(alpha: 0.7) : AppTheme.text,
          ),
        ),
      ],
    );
  }

  Widget _buildDesktopProjectRow(int rowIndex, List<DateTime> days, DateTime now) {
    final row = _rows[rowIndex];

    return Padding(
      padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 7),
      child: Row(
        children: [
          // Project Dropdown
          Expanded(
            flex: 6,
            child: DropdownButtonFormField<int?>(
              value: row.projectId,
              isExpanded: true,
              decoration: InputDecoration(
                isDense: true,
                prefixIcon: Icon(LucideIcons.folder, size: 14, color: AppTheme.muted),
                prefixIconConstraints: const BoxConstraints(minWidth: 32, minHeight: 32),
                contentPadding: const EdgeInsets.symmetric(horizontal: 10, vertical: 7.5),
                hintText: 'Select project (or general)...',
                hintStyle: TextStyle(fontSize: 12, color: AppTheme.muted),
                filled: true,
                fillColor: AppTheme.surface,
                border: OutlineInputBorder(borderRadius: BorderRadius.circular(6), borderSide: BorderSide(color: AppTheme.border)),
                enabledBorder: OutlineInputBorder(borderRadius: BorderRadius.circular(6), borderSide: BorderSide(color: AppTheme.border)),
                focusedBorder: OutlineInputBorder(borderRadius: BorderRadius.circular(6), borderSide: BorderSide(color: AppTheme.accent)),
              ),
              items: [
                DropdownMenuItem(
                  value: null,
                  child: Text('General / Overhead (None)', style: TextStyle(fontSize: 12, color: AppTheme.muted)),
                ),
                for (final p in widget.projects)
                  DropdownMenuItem(
                    value: p.id,
                    child: Text(
                      p.name,
                      style: const TextStyle(fontSize: 12.5, fontWeight: FontWeight.w500),
                      overflow: TextOverflow.ellipsis,
                    ),
                  ),
              ],
              onChanged: (v) {
                setState(() => row.projectId = v);
              },
            ),
          ),

          // 7 Day Inputs
          for (int i = 0; i < 7; i++) ...[
            Expanded(
              flex: 2,
              child: Container(
                margin: const EdgeInsets.symmetric(horizontal: 3),
                height: 36,
                child: TextField(
                  controller: row.controllers[i],
                  keyboardType: const TextInputType.numberWithOptions(decimal: true),
                  textAlign: TextAlign.center,
                  style: TextStyle(
                    fontSize: 13,
                    fontWeight: FontWeight.w600,
                    color: AppTheme.text,
                    fontFeatures: const [FontFeature.tabularFigures()],
                  ),
                  decoration: InputDecoration(
                    isDense: true,
                    hintText: '', // Clean blank canvas! No zero clutter
                    contentPadding: const EdgeInsets.symmetric(vertical: 8),
                    filled: true,
                    fillColor: _isNonWorkingDay(i) ? AppTheme.subtle.withValues(alpha: 0.35) : AppTheme.surface,
                    border: OutlineInputBorder(
                      borderRadius: BorderRadius.circular(6),
                      borderSide: BorderSide(color: AppTheme.border),
                    ),
                    enabledBorder: OutlineInputBorder(
                      borderRadius: BorderRadius.circular(6),
                      borderSide: BorderSide(color: AppTheme.border),
                    ),
                    focusedBorder: OutlineInputBorder(
                      borderRadius: BorderRadius.circular(6),
                      borderSide: BorderSide(color: AppTheme.accent, width: 1.5),
                    ),
                  ),
                ),
              ),
            ),
          ],

          // Row Total
          Expanded(
            flex: 2,
            child: Center(
              child: row.totalHours > 0
                  ? Container(
                      padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 3),
                      decoration: BoxDecoration(
                        color: AppTheme.subtle,
                        borderRadius: BorderRadius.circular(4),
                        border: Border.all(color: AppTheme.border),
                      ),
                      child: Text(
                        '${row.totalHours % 1 == 0 ? row.totalHours.toInt() : row.totalHours.toStringAsFixed(1)}h',
                        style: TextStyle(
                          fontSize: 11.5,
                          fontWeight: FontWeight.w700,
                          color: AppTheme.text,
                          fontFeatures: const [FontFeature.tabularFigures()],
                        ),
                      ),
                    )
                  : Text('—', style: TextStyle(fontSize: 12, color: AppTheme.faint)),
            ),
          ),

          // Remove Row Button
          SizedBox(
            width: 36,
            child: Center(
              child: IconButton(
                icon: Icon(LucideIcons.trash2, size: 15, color: _rows.length > 1 ? AppTheme.muted : Colors.transparent),
                tooltip: _rows.length > 1 ? 'Remove project row' : null,
                splashRadius: 16,
                onPressed: _rows.length > 1 ? () => _removeProjectRow(rowIndex) : null,
              ),
            ),
          ),
        ],
      ),
    );
  }

  // --- Mobile Multi-Project Cards ---
  Widget _buildMobileCards() {
    final dayNames = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
    final days = List.generate(7, (i) => widget.weekStart.add(Duration(days: i)));

    return Column(
      children: [
        for (int r = 0; r < _rows.length; r++) ...[
          _buildMobileProjectCard(r, days, dayNames),
          const SizedBox(height: 12),
        ],
        OutlinedButton.icon(
          onPressed: () => _addProjectRow(),
          icon: const Icon(LucideIcons.plus, size: 15),
          label: const Text('Add Another Project'),
          style: OutlinedButton.styleFrom(
            side: BorderSide(color: AppTheme.border),
            shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(6)),
          ),
        ),
      ],
    );
  }

  Widget _buildMobileProjectCard(int rowIndex, List<DateTime> days, List<String> dayNames) {
    final row = _rows[rowIndex];

    return Container(
      padding: const EdgeInsets.all(14),
      decoration: BoxDecoration(
        color: AppTheme.surface,
        borderRadius: BorderRadius.circular(8),
        border: Border.all(color: AppTheme.border),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Row(
            mainAxisAlignment: MainAxisAlignment.spaceBetween,
            children: [
              Expanded(
                child: DropdownButtonFormField<int?>(
                  value: row.projectId,
                  isExpanded: true,
                  decoration: InputDecoration(
                    isDense: true,
                    prefixIcon: Icon(LucideIcons.folder, size: 14, color: AppTheme.muted),
                    prefixIconConstraints: const BoxConstraints(minWidth: 30, minHeight: 30),
                    contentPadding: const EdgeInsets.symmetric(horizontal: 10, vertical: 7),
                    border: OutlineInputBorder(borderRadius: BorderRadius.circular(6), borderSide: BorderSide(color: AppTheme.border)),
                  ),
                  items: [
                    DropdownMenuItem(value: null, child: Text('General / Overhead', style: TextStyle(fontSize: 12, color: AppTheme.muted))),
                    for (final p in widget.projects)
                      DropdownMenuItem(
                        value: p.id,
                        child: Text(p.name, style: const TextStyle(fontSize: 12), overflow: TextOverflow.ellipsis),
                      ),
                  ],
                  onChanged: (v) => setState(() => row.projectId = v),
                ),
              ),
              if (_rows.length > 1) ...[
                const SizedBox(width: 8),
                IconButton(
                  icon: const Icon(LucideIcons.trash2, size: 16, color: Colors.red),
                  onPressed: () => _removeProjectRow(rowIndex),
                ),
              ],
            ],
          ),
          const SizedBox(height: 10),
          Divider(height: 1, color: AppTheme.border),
          const SizedBox(height: 8),

          // 7 Day inputs
          for (int i = 0; i < 7; i++) ...[
            Padding(
              padding: const EdgeInsets.symmetric(vertical: 3),
              child: Row(
                children: [
                  SizedBox(
                    width: 90,
                    child: Text(
                      '${dayNames[i]} ${days[i].day}',
                      style: TextStyle(
                        fontSize: 12,
                        fontWeight: FontWeight.w600,
                        color: _isNonWorkingDay(i) ? AppTheme.muted : AppTheme.text,
                      ),
                    ),
                  ),
                  const Spacer(),
                  SizedBox(
                    width: 76,
                    height: 34,
                    child: TextField(
                      controller: row.controllers[i],
                      keyboardType: const TextInputType.numberWithOptions(decimal: true),
                      textAlign: TextAlign.center,
                      style: TextStyle(
                        fontSize: 13,
                        fontWeight: FontWeight.w600,
                        fontFeatures: const [FontFeature.tabularFigures()],
                      ),
                      decoration: InputDecoration(
                        isDense: true,
                        hintText: '',
                        suffixText: 'h',
                        contentPadding: const EdgeInsets.symmetric(horizontal: 6, vertical: 6),
                        border: OutlineInputBorder(borderRadius: BorderRadius.circular(6), borderSide: BorderSide(color: AppTheme.border)),
                        enabledBorder: OutlineInputBorder(borderRadius: BorderRadius.circular(6), borderSide: BorderSide(color: AppTheme.border)),
                        focusedBorder: OutlineInputBorder(borderRadius: BorderRadius.circular(6), borderSide: BorderSide(color: AppTheme.accent)),
                      ),
                    ),
                  ),
                ],
              ),
            ),
          ],
          const SizedBox(height: 8),
          Divider(height: 1, color: AppTheme.border),
          const SizedBox(height: 8),
          Row(
            mainAxisAlignment: MainAxisAlignment.spaceBetween,
            children: [
              Text('Project Total', style: TextStyle(fontSize: 12, color: AppTheme.muted)),
              Text(
                '${row.totalHours % 1 == 0 ? row.totalHours.toInt() : row.totalHours.toStringAsFixed(1)} hrs',
                style: TextStyle(
                  fontSize: 13,
                  fontWeight: FontWeight.w700,
                  color: AppTheme.accent,
                  fontFeatures: const [FontFeature.tabularFigures()],
                ),
              ),
            ],
          ),
        ],
      ),
    );
  }

  Widget _buildFooter({bool isMobile = false}) {
    final summaryWidget = Wrap(
      spacing: 8,
      runSpacing: 6,
      crossAxisAlignment: WrapCrossAlignment.center,
      children: [
        Container(
          padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 6),
          decoration: BoxDecoration(
            color: AppTheme.subtle,
            borderRadius: BorderRadius.circular(6),
            border: Border.all(color: AppTheme.border),
          ),
          child: Row(
            mainAxisSize: MainAxisSize.min,
            children: [
              Text('Total: ', style: TextStyle(fontSize: 12.5, color: AppTheme.muted)),
              Text(
                '${_totalWeekHours % 1 == 0 ? _totalWeekHours.toInt() : _totalWeekHours.toStringAsFixed(1)} hrs',
                style: TextStyle(
                  fontSize: 14,
                  fontWeight: FontWeight.w700,
                  color: AppTheme.accent,
                  fontFeatures: const [FontFeature.tabularFigures()],
                ),
              ),
            ],
          ),
        ),
        if (_totalOvertimeHours > 0)
          Container(
            padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 5),
            decoration: BoxDecoration(
              color: AppTheme.warningSoft,
              borderRadius: BorderRadius.circular(6),
              border: Border.all(color: AppTheme.warning.withValues(alpha: 0.3)),
            ),
            child: Text(
              'Reg: ${_totalRegularHours % 1 == 0 ? _totalRegularHours.toInt() : _totalRegularHours.toStringAsFixed(1)}h · OT: ${_totalOvertimeHours % 1 == 0 ? _totalOvertimeHours.toInt() : _totalOvertimeHours.toStringAsFixed(1)}h',
              style: TextStyle(
                fontSize: 11,
                fontWeight: FontWeight.w600,
                color: AppTheme.warning,
                fontFeatures: const [FontFeature.tabularFigures()],
              ),
            ),
          ),
      ],
    );

    final actionsWidget = Row(
      mainAxisSize: isMobile ? MainAxisSize.max : MainAxisSize.min,
      children: [
        if (isMobile)
          Expanded(
            child: OutlinedButton(
              onPressed: _isSaving ? null : () => Navigator.pop(context, false),
              style: OutlinedButton.styleFrom(
                padding: const EdgeInsets.symmetric(vertical: 10),
                side: BorderSide(color: AppTheme.border),
                shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(6)),
              ),
              child: const Text('Cancel'),
            ),
          )
        else
          OutlinedButton(
            onPressed: _isSaving ? null : () => Navigator.pop(context, false),
            style: OutlinedButton.styleFrom(
              padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 10),
              side: BorderSide(color: AppTheme.border),
              shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(6)),
            ),
            child: const Text('Cancel'),
          ),
        const SizedBox(width: 10),
        if (isMobile)
          Expanded(
            child: ElevatedButton.icon(
              onPressed: _isSaving ? null : _handleSave,
              icon: _isSaving
                  ? const SizedBox(width: 14, height: 14, child: CircularProgressIndicator(strokeWidth: 2, color: Colors.white))
                  : const Icon(LucideIcons.check, size: 14),
              label: Text(
                _totalWeekHours > 0
                    ? 'Save (${_totalWeekHours % 1 == 0 ? _totalWeekHours.toInt() : _totalWeekHours.toStringAsFixed(1)}h)'
                    : 'Save',
                style: const TextStyle(fontWeight: FontWeight.w600, fontSize: 13),
              ),
              style: ElevatedButton.styleFrom(
                backgroundColor: AppTheme.accent,
                foregroundColor: Colors.white,
                padding: const EdgeInsets.symmetric(vertical: 10),
                shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(6)),
              ),
            ),
          )
        else
          ElevatedButton.icon(
            onPressed: _isSaving ? null : _handleSave,
            icon: _isSaving
                ? const SizedBox(width: 14, height: 14, child: CircularProgressIndicator(strokeWidth: 2, color: Colors.white))
                : const Icon(LucideIcons.check, size: 14),
            label: Text(
              _totalWeekHours > 0
                  ? 'Save Timesheet (${_totalWeekHours % 1 == 0 ? _totalWeekHours.toInt() : _totalWeekHours.toStringAsFixed(1)}h)'
                  : 'Save Timesheet',
              style: const TextStyle(fontWeight: FontWeight.w600),
            ),
            style: ElevatedButton.styleFrom(
              backgroundColor: AppTheme.accent,
              foregroundColor: Colors.white,
              padding: const EdgeInsets.symmetric(horizontal: 18, vertical: 10),
              shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(6)),
            ),
          ),
      ],
    );

    if (isMobile) {
      return Column(
        mainAxisSize: MainAxisSize.min,
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          summaryWidget,
          const SizedBox(height: 12),
          actionsWidget,
        ],
      );
    }

    return Padding(
      padding: const EdgeInsets.fromLTRB(24, 14, 24, 16),
      child: Row(
        mainAxisAlignment: MainAxisAlignment.spaceBetween,
        children: [
          Flexible(child: summaryWidget),
          const SizedBox(width: 12),
          actionsWidget,
        ],
      ),
    );
  }

  bool _isSameDay(DateTime a, DateTime b) {
    return a.year == b.year && a.month == b.month && a.day == b.day;
  }
}
