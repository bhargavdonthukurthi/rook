import 'package:flutter/material.dart';
import 'package:intl/intl.dart';
import 'package:lucide_icons_flutter/lucide_icons.dart';

import '../models/models.dart';
import '../services/database.dart';
import '../services/formatters.dart';
import '../services/session.dart';
import '../theme/app_theme.dart';
import '../widgets/common.dart';

class TimesheetsScreen extends StatefulWidget {
  final int? initialEmployeeId;
  final int? initialProjectId;

  const TimesheetsScreen({
    super.key,
    this.initialEmployeeId,
    this.initialProjectId,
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
    } catch (e) {
      if (!mounted) return;
      setState(() {
        _error = e.toString();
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
            const Divider(height: 1),

            // Week Navigation & KPI Strip
            _buildWeekNavAndMetrics(weekLabel),
            const Divider(height: 1),

            // Filter Toolbar
            _buildFilterToolbar(),
            const Divider(height: 1),

            // Main Content Area
            Expanded(
              child: _loading
                  ? const Center(child: CircularProgressIndicator())
                  : _error != null
                      ? Center(
                          child: Column(
                            mainAxisSize: MainAxisSize.min,
                            children: [
                              Text('Error: $_error', style: TextStyle(color: AppTheme.danger)),
                              const SizedBox(height: 8),
                              ElevatedButton(onPressed: _loadData, child: const Text('Retry')),
                            ],
                          ),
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
    return Container(
      color: AppTheme.surface,
      padding: const EdgeInsets.symmetric(horizontal: 20, vertical: 14),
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
                child: Icon(LucideIcons.clock, size: 20, color: AppTheme.accent),
              ),
              const SizedBox(width: 14),
              Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                mainAxisSize: MainAxisSize.min,
                children: [
                  Text(
                    'Workforce Timesheets',
                    style: TextStyle(fontSize: 18, fontWeight: FontWeight.bold, color: AppTheme.text),
                  ),
                  Text(
                    'Track weekly work hours across projects, overtime, and labor costs.',
                    style: TextStyle(fontSize: 12, color: AppTheme.muted),
                  ),
                ],
              ),
            ],
          ),
          ElevatedButton.icon(
            onPressed: () => _openWeeklyDialog(),
            icon: const Icon(Icons.add_rounded, size: 18),
            label: const Text('Log Week Timesheet'),
          ),
        ],
      ),
    );
  }

  Widget _buildWeekNavAndMetrics(String weekLabel) {
    return Container(
      color: AppTheme.surface,
      padding: const EdgeInsets.symmetric(horizontal: 20, vertical: 12),
      child: Wrap(
        spacing: 16,
        runSpacing: 12,
        alignment: WrapAlignment.spaceBetween,
        crossAxisAlignment: WrapCrossAlignment.center,
        children: [
          // Week Controls
          Row(
            mainAxisSize: MainAxisSize.min,
            children: [
              IconButton(
                icon: const Icon(Icons.chevron_left_rounded),
                onPressed: () => _changeWeek(-1),
                tooltip: 'Previous week',
              ),
              Container(
                padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 6),
                decoration: BoxDecoration(
                  color: AppTheme.subtle,
                  borderRadius: BorderRadius.circular(6),
                  border: Border.all(color: AppTheme.border),
                ),
                child: Text(
                  weekLabel,
                  style: TextStyle(fontSize: 13, fontWeight: FontWeight.w600, color: AppTheme.text),
                ),
              ),
              IconButton(
                icon: const Icon(Icons.chevron_right_rounded),
                onPressed: () => _changeWeek(1),
                tooltip: 'Next week',
              ),
              TextButton(
                onPressed: _jumpToCurrentWeek,
                child: const Text('Current Week', style: TextStyle(fontSize: 12.5)),
              ),
            ],
          ),

          // KPI summary pills
          Row(
            mainAxisSize: MainAxisSize.min,
            children: [
              _kpiChip('TOTAL', '${_summary.totalHours.toStringAsFixed(1)}h', AppTheme.text),
              const SizedBox(width: 8),
              _kpiChip('REGULAR', '${_summary.regularHours.toStringAsFixed(1)}h', AppTheme.muted),
              const SizedBox(width: 8),
              _kpiChip('OVERTIME', '${_summary.overtimeHours.toStringAsFixed(1)}h', const Color(0xFFD97706)),
              const SizedBox(width: 8),
              _kpiChip('BILLABLE', '${_summary.billableHours.toStringAsFixed(1)}h', AppTheme.success),
              if (Session.canManage && _summary.costAmount != null) ...[
                const SizedBox(width: 8),
                _kpiChip('LABOR COST', '${Session.currency}${Formatters.formatNumber(_summary.costAmount!)}', AppTheme.accent),
              ],
            ],
          ),
        ],
      ),
    );
  }

  Widget _kpiChip(String label, String value, Color color) {
    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 5),
      decoration: BoxDecoration(
        color: AppTheme.subtle,
        borderRadius: BorderRadius.circular(6),
        border: Border.all(color: AppTheme.border),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        mainAxisSize: MainAxisSize.min,
        children: [
          Text(label, style: TextStyle(fontSize: 9.5, fontWeight: FontWeight.w700, color: AppTheme.muted, letterSpacing: 0.5)),
          Text(value, style: TextStyle(fontSize: 12.5, fontWeight: FontWeight.bold, color: color)),
        ],
      ),
    );
  }

  Widget _buildFilterToolbar() {
    return Container(
      color: AppTheme.bg,
      padding: const EdgeInsets.symmetric(horizontal: 20, vertical: 10),
      child: Row(
        children: [
          // Worker filter
          SizedBox(
            width: 170,
            child: DropdownButtonFormField<int?>(
              initialValue: _selectedEmployeeId,
              isExpanded: true,
              decoration: const InputDecoration(
                isDense: true,
                contentPadding: EdgeInsets.symmetric(horizontal: 10, vertical: 8),
                labelText: 'Worker',
              ),
              items: [
                const DropdownMenuItem(value: null, child: Text('All Workers', style: TextStyle(fontSize: 12))),
                for (final e in _employees)
                  DropdownMenuItem(
                    value: e.id,
                    child: Text(
                      e.name,
                      style: const TextStyle(fontSize: 12),
                      overflow: TextOverflow.ellipsis,
                    ),
                  ),
              ],
              onChanged: (v) {
                setState(() => _selectedEmployeeId = v);
                _loadData();
              },
            ),
          ),
          const SizedBox(width: 12),

          // Project filter
          SizedBox(
            width: 170,
            child: DropdownButtonFormField<int?>(
              initialValue: _selectedProjectId,
              isExpanded: true,
              decoration: const InputDecoration(
                isDense: true,
                contentPadding: EdgeInsets.symmetric(horizontal: 10, vertical: 8),
                labelText: 'Project',
              ),
              items: [
                const DropdownMenuItem(value: null, child: Text('All Projects', style: TextStyle(fontSize: 12))),
                for (final p in _projects)
                  DropdownMenuItem(
                    value: p.id,
                    child: Text(
                      p.name,
                      style: const TextStyle(fontSize: 12),
                      overflow: TextOverflow.ellipsis,
                    ),
                  ),
              ],
              onChanged: (v) {
                setState(() => _selectedProjectId = v);
                _loadData();
              },
            ),
          ),
          const SizedBox(width: 16),

          // Status filter chips
          Expanded(
            child: SingleChildScrollView(
              scrollDirection: Axis.horizontal,
              child: Row(
                children: [
                  for (final st in ['ALL', 'DRAFT', 'SUBMITTED', 'APPROVED', 'REJECTED', 'LOCKED']) ...[
                    FilterChip(
                      label: Text(st, style: const TextStyle(fontSize: 11, fontWeight: FontWeight.w600)),
                      selected: _selectedStatus == st,
                      onSelected: (_) {
                        setState(() => _selectedStatus = st);
                        _loadData();
                      },
                    ),
                    const SizedBox(width: 6),
                  ],
                ],
              ),
            ),
          ),

          // Bulk action shortcuts if drafts/submitted entries exist
          if (_entries.any((e) => e.status == 'DRAFT' || e.status == 'REJECTED')) ...[
            OutlinedButton.icon(
              onPressed: () {
                final ids = _entries.where((e) => e.status == 'DRAFT' || e.status == 'REJECTED').map((e) => e.id!).toList();
                if (ids.isNotEmpty) _updateStatus(ids, 'SUBMITTED');
              },
              icon: const Icon(Icons.send_rounded, size: 14),
              label: const Text('Submit All Drafts', style: TextStyle(fontSize: 11.5)),
            ),
            const SizedBox(width: 8),
          ],
          if (Session.canManage && _entries.any((e) => e.status == 'SUBMITTED')) ...[
            ElevatedButton.icon(
              onPressed: () {
                final ids = _entries.where((e) => e.status == 'SUBMITTED').map((e) => e.id!).toList();
                if (ids.isNotEmpty) _updateStatus(ids, 'APPROVED');
              },
              icon: const Icon(Icons.check_circle_outline_rounded, size: 14),
              label: const Text('Approve All', style: TextStyle(fontSize: 11.5)),
            ),
          ],
        ],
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
                          Text('${dayNames[i]} ${days[i].day}',
                              style: TextStyle(fontSize: 11, fontWeight: FontWeight.w600, color: AppTheme.muted)),
                          Text(
                            totalH > 0 ? '${totalH.toStringAsFixed(1)}h' : '—',
                            style: TextStyle(
                              fontSize: 11.5,
                              fontWeight: FontWeight.bold,
                              color: totalH > 0 ? AppTheme.accent : AppTheme.muted,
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
                    child: Text(
                      '${dayNames[i]} ${days[i].day}',
                      style: const TextStyle(fontSize: 11, fontWeight: FontWeight.bold, color: Colors.grey),
                    ),
                  ),
                ),
              const Expanded(
                flex: 1,
                child: Center(
                  child: Text('TOTAL',
                      style: TextStyle(fontSize: 11, fontWeight: FontWeight.bold, color: Colors.grey)),
                ),
              ),
              const Expanded(
                flex: 2,
                child: Center(
                  child: Text('STATUS',
                      style: TextStyle(fontSize: 11, fontWeight: FontWeight.bold, color: Colors.grey)),
                ),
              ),
              const SizedBox(
                width: 70,
                child: Center(
                  child: Text('ACTIONS',
                      style: TextStyle(fontSize: 11, fontWeight: FontWeight.bold, color: Colors.grey)),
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
      ],
    );
  }

  Widget _buildDesktopWeeklyRow(_WeeklyWorkerRow row, List<DateTime> days) {
    final statusColor = _statusColor(row.status);
    final isEditable = row.status == 'DRAFT' || row.status == 'REJECTED' || Session.canManage;

    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 10),
      decoration: BoxDecoration(
        color: AppTheme.surface,
        borderRadius: BorderRadius.circular(8),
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

                return Center(
                  child: hours > 0
                      ? Container(
                          padding: const EdgeInsets.symmetric(horizontal: 7, vertical: 3),
                          decoration: BoxDecoration(
                            color: hasOt ? const Color(0xFFFEF3C7) : AppTheme.subtle,
                            borderRadius: BorderRadius.circular(5),
                            border: Border.all(color: hasOt ? const Color(0xFFFDE68A) : AppTheme.border),
                          ),
                          child: Text(
                            '${hours.toStringAsFixed(1)}h',
                            style: TextStyle(
                              fontSize: 11.5,
                              fontWeight: FontWeight.bold,
                              color: hasOt ? const Color(0xFF92400E) : AppTheme.text,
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
              child: Text(
                '${row.totalHours.toStringAsFixed(1)}h',
                style: TextStyle(fontSize: 13, fontWeight: FontWeight.bold, color: AppTheme.accent),
              ),
            ),
          ),

          // Status Badge
          Expanded(
            flex: 2,
            child: Center(
              child: Container(
                padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 3),
                decoration: BoxDecoration(
                  color: statusColor.withValues(alpha: 0.12),
                  borderRadius: BorderRadius.circular(12),
                  border: Border.all(color: statusColor.withValues(alpha: 0.4)),
                ),
                child: Text(
                  row.status,
                  style: TextStyle(fontSize: 10, fontWeight: FontWeight.bold, color: statusColor),
                ),
              ),
            ),
          ),

          // Action Menu
          SizedBox(
            width: 70,
            child: Row(
              mainAxisAlignment: MainAxisAlignment.end,
              children: [
                if (isEditable)
                  IconButton(
                    icon: const Icon(Icons.edit_outlined, size: 17),
                    tooltip: 'Edit worker week (multi-project)',
                    onPressed: () => _openWeeklyDialog(
                      employeeId: row.employeeId,
                      projectId: row.projectId,
                    ),
                  ),
                PopupMenuButton<String>(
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
    final statusColor = _statusColor(row.status);

    return InkWell(
      borderRadius: BorderRadius.circular(10),
      onTap: () => _openWeeklyDialog(
        employeeId: row.employeeId,
        projectId: row.projectId,
      ),
      child: Container(
        padding: const EdgeInsets.all(14),
        decoration: BoxDecoration(
          color: AppTheme.surface,
          borderRadius: BorderRadius.circular(10),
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
                Container(
                  padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 2),
                  decoration: BoxDecoration(
                    color: statusColor.withValues(alpha: 0.12),
                    borderRadius: BorderRadius.circular(10),
                    border: Border.all(color: statusColor.withValues(alpha: 0.4)),
                  ),
                  child: Text(
                    row.status,
                    style: TextStyle(fontSize: 10, fontWeight: FontWeight.bold, color: statusColor),
                  ),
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
    return Center(
      child: Column(
        mainAxisSize: MainAxisSize.min,
        children: [
          Icon(LucideIcons.calendarCheck, size: 42, color: AppTheme.muted),
          const SizedBox(height: 12),
          Text('No timesheet entries found for this week',
              style: TextStyle(fontSize: 15, fontWeight: FontWeight.w600, color: AppTheme.text)),
          const SizedBox(height: 6),
          Text('Click "Log Week Timesheet" to enter weekly hours across projects.',
              style: TextStyle(fontSize: 12.5, color: AppTheme.muted)),
          const SizedBox(height: 16),
          ElevatedButton.icon(
            onPressed: () => _openWeeklyDialog(),
            icon: const Icon(Icons.add, size: 16),
            label: const Text('Log Week Timesheet'),
          ),
        ],
      ),
    );
  }

  Color _statusColor(String status) {
    switch (status) {
      case 'SUBMITTED':
        return AppTheme.accent;
      case 'APPROVED':
        return AppTheme.success;
      case 'REJECTED':
        return AppTheme.danger;
      case 'LOCKED':
        return const Color(0xFF6B21A8);
      default:
        return AppTheme.muted; // DRAFT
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

  const _WeeklyTimesheetDialog({
    required this.weekStart,
    required this.employees,
    required this.projects,
    this.defaultEmployeeId,
    this.defaultProjectId,
    this.existingEntries,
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

    _buildInitialRows();

    if (widget.existingEntries != null && widget.existingEntries!.isNotEmpty) {
      final n = widget.existingEntries!.first.notes;
      if (n.isNotEmpty) _notesController.text = n;
    }
  }

  void _buildInitialRows() {
    // If we have existing entries for this worker, group them by projectId
    if (widget.existingEntries != null && widget.existingEntries!.isNotEmpty) {
      final Map<int?, List<TimesheetEntry>> grouped = {};
      for (final e in widget.existingEntries!) {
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

  double get _totalOvertimeHours {
    final threshold = _effectiveStandardHoursPerDay;
    double ot = 0.0;
    for (int i = 0; i < 7; i++) {
      final dTot = _dayTotal(i);
      if (dTot > threshold) {
        ot += (dTot - threshold);
      }
    }
    return ot;
  }

  double get _totalRegularHours => _totalWeekHours - _totalOvertimeHours;

  void _fillStandardWeekOnRow(int rowIndex, double hours) {
    if (rowIndex >= _rows.length) return;
    final row = _rows[rowIndex];
    for (int i = 0; i < 5; i++) {
      row.controllers[i].text = hours % 1 == 0 ? hours.toInt().toString() : hours.toString();
    }
    row.controllers[5].text = '';
    row.controllers[6].text = '';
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

      // 2. Process all days and rows with exact threshold
      final threshold = _effectiveStandardHoursPerDay;
      for (int i = 0; i < 7; i++) {
        final dayDate = widget.weekStart.add(Duration(days: i));
        final dayStr = dayDate.toIso8601String().substring(0, 10);
        double remainingRegular = threshold;

        for (final row in _rows) {
          final rawText = row.controllers[i].text.trim();
          final hours = double.tryParse(rawText) ?? 0.0;
          final existing = row.existingByDay[i];

          if (hours > 0) {
            final reg = hours <= remainingRegular ? hours : remainingRegular;
            final ot = hours - reg;
            remainingRegular = (remainingRegular - reg).clamp(0.0, threshold);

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
        child: ConstrainedBox(
          constraints: const BoxConstraints(maxWidth: 960, maxHeight: 800),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              _buildHeader(),
              const Divider(height: 1),
              Flexible(
                child: SingleChildScrollView(
                  padding: const EdgeInsets.all(24),
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.stretch,
                    children: [
                      _buildWorkerAndQuickBar(),
                      const SizedBox(height: 16),
                      _buildDesktopGrid(),
                      const SizedBox(height: 16),
                      TField(
                        label: 'Work Description / Notes (Optional)',
                        controller: _notesController,
                        hint: 'e.g. Electrical wiring, foundation inspection, sprint tasks...',
                      ),
                    ],
                  ),
                ),
              ),
              const Divider(height: 1),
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
          icon: const Icon(Icons.close),
          onPressed: () => Navigator.pop(context, false),
        ),
        title: const Text('Weekly Timesheet', style: TextStyle(fontSize: 16, fontWeight: FontWeight.bold)),
      ),
      body: SingleChildScrollView(
        padding: const EdgeInsets.all(16),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            _buildWorkerAndQuickBar(),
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
        color: AppTheme.surface,
        padding: const EdgeInsets.all(16),
        child: SafeArea(
          child: _buildFooter(),
        ),
      ),
    );
  }

  Widget _buildHeader() {
    final df = DateFormat('MMM d');
    final weekRange = '${df.format(widget.weekStart)} – ${df.format(widget.weekStart.add(const Duration(days: 6)))}';

    return Padding(
      padding: const EdgeInsets.fromLTRB(24, 20, 24, 16),
      child: Row(
        mainAxisAlignment: MainAxisAlignment.spaceBetween,
        children: [
          Row(
            children: [
              Container(
                width: 36,
                height: 36,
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
                  const Text('Weekly Timesheet Grid', style: TextStyle(fontSize: 16, fontWeight: FontWeight.bold)),
                  Text(weekRange, style: TextStyle(fontSize: 12, color: AppTheme.muted)),
                ],
              ),
            ],
          ),
          IconButton(
            onPressed: () => Navigator.pop(context, false),
            icon: const Icon(Icons.close, size: 20),
            color: AppTheme.muted,
          ),
        ],
      ),
    );
  }

  Widget _buildWorkerAndQuickBar() {
    return Row(
      mainAxisAlignment: MainAxisAlignment.spaceBetween,
      crossAxisAlignment: CrossAxisAlignment.end,
      children: [
        // Worker dropdown
        Expanded(
          flex: 4,
          child: Labeled(
            label: 'Worker *',
            child: DropdownButtonFormField<int>(
              initialValue: _employeeId,
              isExpanded: true,
              decoration: const InputDecoration(isDense: true, contentPadding: EdgeInsets.symmetric(horizontal: 12, vertical: 10)),
              items: [
                for (final e in widget.employees)
                  DropdownMenuItem(
                    value: e.id,
                    child: Text(
                      '${e.name}${e.workerType == 'subcontractor' ? ' (SUB)' : ''}',
                      overflow: TextOverflow.ellipsis,
                    ),
                  ),
              ],
              onChanged: (v) => setState(() => _employeeId = v),
            ),
          ),
        ),
        const SizedBox(width: 16),

        // Quick action shortcuts
        Wrap(
          spacing: 8,
          runSpacing: 6,
          children: [
            OutlinedButton.icon(
              onPressed: () => _addProjectRow(),
              icon: const Icon(LucideIcons.plus, size: 14),
              label: const Text('Add Project Row', style: TextStyle(fontSize: 12)),
            ),
            InkWell(
              borderRadius: BorderRadius.circular(6),
              onTap: () => _fillStandardWeekOnRow(0, _effectiveStandardHoursPerDay),
              child: Container(
                padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 8),
                decoration: BoxDecoration(
                  color: AppTheme.subtle,
                  borderRadius: BorderRadius.circular(6),
                  border: Border.all(color: AppTheme.border),
                ),
                child: Row(
                  mainAxisSize: MainAxisSize.min,
                  children: [
                    Icon(LucideIcons.zap, size: 13, color: AppTheme.accent),
                    const SizedBox(width: 4),
                    Text(
                      '${_effectiveStandardHoursPerDay % 1 == 0 ? _effectiveStandardHoursPerDay.toInt() : _effectiveStandardHoursPerDay}h Mon–Fri',
                      style: TextStyle(fontSize: 11.5, fontWeight: FontWeight.w600, color: AppTheme.text),
                    ),
                  ],
                ),
              ),
            ),
            InkWell(
              borderRadius: BorderRadius.circular(6),
              onTap: _clearAll,
              child: Container(
                padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 8),
                decoration: BoxDecoration(
                  color: AppTheme.subtle,
                  borderRadius: BorderRadius.circular(6),
                  border: Border.all(color: AppTheme.border),
                ),
                child: Text('Clear', style: TextStyle(fontSize: 11.5, color: AppTheme.muted)),
              ),
            ),
          ],
        ),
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
          // Grid Header
          Container(
            padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 10),
            decoration: BoxDecoration(
              color: AppTheme.subtle,
              borderRadius: const BorderRadius.vertical(top: Radius.circular(7)),
            ),
            child: Row(
              children: [
                const Expanded(
                  flex: 5,
                  child: Text('PROJECT', style: TextStyle(fontSize: 11, fontWeight: FontWeight.bold, color: Colors.grey)),
                ),
                for (int i = 0; i < 7; i++) ...[
                  Expanded(
                    flex: 2,
                    child: Center(
                      child: Column(
                        mainAxisSize: MainAxisSize.min,
                        children: [
                          Text(
                            dayNames[i].toUpperCase(),
                            style: TextStyle(
                              fontSize: 10.5,
                              fontWeight: FontWeight.bold,
                              color: _isSameDay(days[i], now) ? AppTheme.accent : (i >= 5 ? AppTheme.muted : AppTheme.text),
                            ),
                          ),
                          Text('${days[i].day}', style: TextStyle(fontSize: 10, color: AppTheme.muted)),
                        ],
                      ),
                    ),
                  ),
                ],
                const Expanded(
                  flex: 2,
                  child: Center(
                    child: Text('TOTAL', style: TextStyle(fontSize: 11, fontWeight: FontWeight.bold, color: Colors.grey)),
                  ),
                ),
                const SizedBox(width: 40), // delete button space
              ],
            ),
          ),
          const Divider(height: 1),

          // Project Rows
          for (int r = 0; r < _rows.length; r++) ...[
            _buildDesktopProjectRow(r, days, now),
            if (r < _rows.length - 1) const Divider(height: 1),
          ],

          const Divider(height: 1),

          // Daily Column Totals & Add Row
          Container(
            padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 10),
            decoration: BoxDecoration(
              color: AppTheme.subtle.withValues(alpha: 0.6),
              borderRadius: const BorderRadius.vertical(bottom: Radius.circular(7)),
            ),
            child: Row(
              children: [
                Expanded(
                  flex: 5,
                  child: Row(
                    children: [
                      Text(
                        'DAILY TOTALS',
                        style: TextStyle(fontSize: 11, fontWeight: FontWeight.bold, color: AppTheme.text),
                      ),
                      const SizedBox(width: 12),
                      InkWell(
                        onTap: () => _addProjectRow(),
                        child: Text(
                          '+ Add Project',
                          style: TextStyle(fontSize: 11.5, fontWeight: FontWeight.w600, color: AppTheme.accent),
                        ),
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

                      return Center(
                        child: tot > 0
                            ? Column(
                                mainAxisSize: MainAxisSize.min,
                                children: [
                                  Text(
                                    '${tot.toStringAsFixed(1)}h',
                                    style: TextStyle(
                                      fontSize: 12,
                                      fontWeight: FontWeight.bold,
                                      color: isOt ? const Color(0xFFD97706) : AppTheme.text,
                                    ),
                                  ),
                                  if (isOt)
                                    Text(
                                      '+${otHours.toStringAsFixed(1)}h OT',
                                      style: const TextStyle(
                                        fontSize: 9.5,
                                        fontWeight: FontWeight.bold,
                                        color: Color(0xFFB45309),
                                      ),
                                    ),
                                ],
                              )
                            : Text('—', style: TextStyle(fontSize: 11, color: AppTheme.muted)),
                      );
                    }),
                  ),
                ],
                Expanded(
                  flex: 2,
                  child: Center(
                    child: Text(
                      '${_totalWeekHours.toStringAsFixed(1)}h',
                      style: TextStyle(fontSize: 13, fontWeight: FontWeight.bold, color: AppTheme.accent),
                    ),
                  ),
                ),
                const SizedBox(width: 40),
              ],
            ),
          ),
        ],
      ),
    );
  }

  Widget _buildDesktopProjectRow(int rowIndex, List<DateTime> days, DateTime now) {
    final row = _rows[rowIndex];

    return Padding(
      padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 8),
      child: Row(
        children: [
          // Project Dropdown
          Expanded(
            flex: 5,
            child: DropdownButtonFormField<int?>(
              initialValue: row.projectId,
              isExpanded: true,
              decoration: const InputDecoration(
                isDense: true,
                contentPadding: EdgeInsets.symmetric(horizontal: 10, vertical: 8),
                hintText: 'Select Project',
              ),
              items: [
                const DropdownMenuItem(value: null, child: Text('General / Overhead (None)', style: TextStyle(fontSize: 12))),
                for (final p in widget.projects)
                  DropdownMenuItem(
                    value: p.id,
                    child: Text(p.name, style: const TextStyle(fontSize: 12), overflow: TextOverflow.ellipsis),
                  ),
              ],
              onChanged: (v) {
                setState(() => row.projectId = v);
              },
            ),
          ),
          const SizedBox(width: 8),

          // 7 Day Inputs
          for (int i = 0; i < 7; i++) ...[
            Expanded(
              flex: 2,
              child: Container(
                margin: const EdgeInsets.symmetric(horizontal: 3),
                child: TextField(
                  controller: row.controllers[i],
                  keyboardType: const TextInputType.numberWithOptions(decimal: true),
                  textAlign: TextAlign.center,
                  style: const TextStyle(fontSize: 14, fontWeight: FontWeight.bold),
                  decoration: InputDecoration(
                    isDense: true,
                    hintText: '0',
                    hintStyle: TextStyle(color: AppTheme.muted.withValues(alpha: 0.3)),
                    contentPadding: const EdgeInsets.symmetric(vertical: 8),
                    border: OutlineInputBorder(borderRadius: BorderRadius.circular(6)),
                  ),
                ),
              ),
            ),
          ],

          // Row Total
          Expanded(
            flex: 2,
            child: Center(
              child: Text(
                row.totalHours > 0 ? '${row.totalHours.toStringAsFixed(1)}h' : '—',
                style: TextStyle(
                  fontSize: 12.5,
                  fontWeight: FontWeight.bold,
                  color: row.totalHours > 0 ? AppTheme.text : AppTheme.muted,
                ),
              ),
            ),
          ),

          // Remove Row Button
          SizedBox(
            width: 40,
            child: IconButton(
              icon: Icon(LucideIcons.trash2, size: 16, color: _rows.length > 1 ? AppTheme.muted : Colors.transparent),
              tooltip: _rows.length > 1 ? 'Remove project row' : null,
              onPressed: _rows.length > 1 ? () => _removeProjectRow(rowIndex) : null,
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
          icon: const Icon(LucideIcons.plus, size: 16),
          label: const Text('Add Another Project'),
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
        borderRadius: BorderRadius.circular(10),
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
                  initialValue: row.projectId,
                  isExpanded: true,
                  decoration: const InputDecoration(isDense: true, contentPadding: EdgeInsets.symmetric(horizontal: 10, vertical: 8)),
                  items: [
                    const DropdownMenuItem(value: null, child: Text('General / Overhead (None)', style: TextStyle(fontSize: 12))),
                    for (final p in widget.projects)
                      DropdownMenuItem(
                        value: p.id,
                        child: Text(p.name, style: const TextStyle(fontSize: 12), overflow: TextOverflow.ellipsis),
                      ),
                  ],
                  onChanged: (v) => setState(() => row.projectId = v),
                ),
              ),
              if (_rows.length > 1)
                IconButton(
                  icon: const Icon(LucideIcons.trash2, size: 16, color: Colors.red),
                  onPressed: () => _removeProjectRow(rowIndex),
                ),
            ],
          ),
          const SizedBox(height: 10),
          const Divider(height: 1),
          const SizedBox(height: 8),

          // 7 Day inputs
          for (int i = 0; i < 7; i++) ...[
            Padding(
              padding: const EdgeInsets.symmetric(vertical: 4),
              child: Row(
                children: [
                  SizedBox(
                    width: 90,
                    child: Text(
                      '${dayNames[i]} ${days[i].day}',
                      style: TextStyle(fontSize: 12, fontWeight: FontWeight.w600, color: i >= 5 ? AppTheme.muted : AppTheme.text),
                    ),
                  ),
                  const Spacer(),
                  SizedBox(
                    width: 75,
                    child: TextField(
                      controller: row.controllers[i],
                      keyboardType: const TextInputType.numberWithOptions(decimal: true),
                      textAlign: TextAlign.center,
                      style: const TextStyle(fontSize: 14, fontWeight: FontWeight.bold),
                      decoration: const InputDecoration(
                        isDense: true,
                        hintText: '0',
                        suffixText: 'h',
                        contentPadding: EdgeInsets.symmetric(horizontal: 6, vertical: 6),
                      ),
                    ),
                  ),
                ],
              ),
            ),
          ],
          const SizedBox(height: 6),
          Row(
            mainAxisAlignment: MainAxisAlignment.end,
            children: [
              Text(
                'Project Total: ${row.totalHours.toStringAsFixed(1)} hrs',
                style: TextStyle(fontSize: 12.5, fontWeight: FontWeight.bold, color: AppTheme.accent),
              ),
            ],
          ),
        ],
      ),
    );
  }

  Widget _buildFooter() {
    return Row(
      mainAxisAlignment: MainAxisAlignment.spaceBetween,
      children: [
        // Live breakdown summary
        Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          mainAxisSize: MainAxisSize.min,
          children: [
            Row(
              children: [
                Text('Total: ', style: TextStyle(fontSize: 13, color: AppTheme.muted)),
                Text('${_totalWeekHours.toStringAsFixed(1)} hrs',
                    style: TextStyle(fontSize: 16, fontWeight: FontWeight.bold, color: AppTheme.accent)),
              ],
            ),
            Text(
              'Reg: ${_totalRegularHours.toStringAsFixed(1)}h · OT: ${_totalOvertimeHours.toStringAsFixed(1)}h',
              style: TextStyle(fontSize: 11, color: _totalOvertimeHours > 0 ? const Color(0xFFD97706) : AppTheme.muted),
            ),
          ],
        ),

        // Action Buttons
        Row(
          mainAxisSize: MainAxisSize.min,
          children: [
            OutlinedButton(
              onPressed: _isSaving ? null : () => Navigator.pop(context, false),
              child: const Text('Cancel'),
            ),
            const SizedBox(width: 12),
            ElevatedButton(
              onPressed: _isSaving ? null : _handleSave,
              child: _isSaving
                  ? const SizedBox(width: 16, height: 16, child: CircularProgressIndicator(strokeWidth: 2, color: Colors.white))
                  : Text('Save Timesheet (${_totalWeekHours.toStringAsFixed(1)}h)'),
            ),
          ],
        ),
      ],
    );
  }

  bool _isSameDay(DateTime a, DateTime b) {
    return a.year == b.year && a.month == b.month && a.day == b.day;
  }
}
