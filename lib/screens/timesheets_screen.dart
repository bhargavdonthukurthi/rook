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
  int _selectedDayIndex = 0; // 0 = Mon, 6 = Sun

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
    _selectedDayIndex = (now.weekday - 1).clamp(0, 6);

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
      _selectedDayIndex = (now.weekday - 1).clamp(0, 6);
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

  Future<void> _openEntryDialog({TimesheetEntry? existing, DateTime? defaultDate}) async {
    final res = await showResponsiveDialog<TimesheetEntry>(
      context,
      (_) => _TimesheetDialog(
        existing: existing,
        defaultDate: defaultDate ?? _weekStart.add(Duration(days: _selectedDayIndex)),
        employees: _employees,
        projects: _projects,
        defaultEmployeeId: _selectedEmployeeId,
        defaultProjectId: _selectedProjectId,
      ),
    );

    if (res != null) {
      try {
        await Database.saveTimesheet(res);
        await _loadData();
        if (mounted) showSnack(context, existing != null ? 'Timesheet updated' : 'Timesheet entry logged');
      } catch (e) {
        if (mounted) showSnack(context, 'Error saving timesheet: $e');
      }
    }
  }

  Future<void> _deleteEntry(TimesheetEntry entry) async {
    final ok = await showDialog<bool>(
      context: context,
      builder: (_) => AlertDialog(
        title: const Text('Delete timesheet entry?'),
        content: Text('Delete shift on ${entry.workDate} (${entry.totalHours} hrs)?'),
        actions: [
          TextButton(onPressed: () => Navigator.pop(context, false), child: const Text('Cancel')),
          ElevatedButton(
            style: ElevatedButton.styleFrom(backgroundColor: AppTheme.danger),
            onPressed: () => Navigator.pop(context, true),
            child: const Text('Delete'),
          ),
        ],
      ),
    );
    if (ok == true && entry.id != null) {
      try {
        await Database.deleteTimesheet(entry.id!);
        await _loadData();
        if (mounted) showSnack(context, 'Entry deleted');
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
                    'Track work shifts, overtime, billable project time, and labor costs.',
                    style: TextStyle(fontSize: 12, color: AppTheme.muted),
                  ),
                ],
              ),
            ],
          ),
          ElevatedButton.icon(
            onPressed: () => _openEntryDialog(),
            icon: const Icon(Icons.add_rounded, size: 18),
            label: const Text('Log Time'),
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
                child: const Text('Today', style: TextStyle(fontSize: 12.5)),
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

  // --- Desktop Multi-Pane View ---
  Widget _buildDesktopLayout() {
    return Column(
      children: [
        // 7-day Weekly Grid Header / Table
        _buildWeeklyMatrix(),
        const Divider(height: 1),

        // Shift Details List Below
        Expanded(
          child: _entries.isEmpty
              ? _buildEmptyState()
              : ListView.separated(
                  padding: const EdgeInsets.symmetric(horizontal: 20, vertical: 12),
                  itemCount: _entries.length,
                  separatorBuilder: (_, __) => const SizedBox(height: 8),
                  itemBuilder: (_, i) => _buildEntryCard(_entries[i]),
                ),
        ),
      ],
    );
  }

  // --- Mobile Day-By-Day View ---
  Widget _buildMobileLayout() {
    final days = List.generate(7, (i) => _weekStart.add(Duration(days: i)));
    final dayFormat = DateFormat('E');
    final dateFormat = DateFormat('d');

    final selectedDayStr = days[_selectedDayIndex].toIso8601String().substring(0, 10);
    final dayEntries = _entries.where((e) => e.workDate == selectedDayStr).toList();

    return Column(
      children: [
        // Horizontal Day Selector
        Container(
          color: AppTheme.surface,
          padding: const EdgeInsets.symmetric(vertical: 8, horizontal: 12),
          child: Row(
            mainAxisAlignment: MainAxisAlignment.spaceAround,
            children: [
              for (int i = 0; i < 7; i++) ...[
                InkWell(
                  borderRadius: BorderRadius.circular(8),
                  onTap: () => setState(() => _selectedDayIndex = i),
                  child: Container(
                    padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 8),
                    decoration: BoxDecoration(
                      color: _selectedDayIndex == i ? AppTheme.accent.withValues(alpha: 0.12) : Colors.transparent,
                      borderRadius: BorderRadius.circular(8),
                      border: Border.all(
                        color: _selectedDayIndex == i ? AppTheme.accent : Colors.transparent,
                      ),
                    ),
                    child: Column(
                      mainAxisSize: MainAxisSize.min,
                      children: [
                        Text(dayFormat.format(days[i]),
                            style: TextStyle(
                              fontSize: 11,
                              fontWeight: FontWeight.w600,
                              color: _selectedDayIndex == i ? AppTheme.accent : AppTheme.muted,
                            )),
                        const SizedBox(height: 4),
                        Text(dateFormat.format(days[i]),
                            style: TextStyle(
                              fontSize: 14,
                              fontWeight: FontWeight.bold,
                              color: _selectedDayIndex == i ? AppTheme.accent : AppTheme.text,
                            )),
                      ],
                    ),
                  ),
                ),
              ],
            ],
          ),
        ),
        const Divider(height: 1),

        Expanded(
          child: dayEntries.isEmpty
              ? Center(
                  child: Column(
                    mainAxisSize: MainAxisSize.min,
                    children: [
                      Icon(LucideIcons.calendarOff, size: 36, color: AppTheme.muted),
                      const SizedBox(height: 10),
                      Text('No shifts logged for this day', style: TextStyle(color: AppTheme.muted)),
                      const SizedBox(height: 12),
                      OutlinedButton.icon(
                        onPressed: () => _openEntryDialog(defaultDate: days[_selectedDayIndex]),
                        icon: const Icon(Icons.add, size: 16),
                        label: const Text('Log Shift'),
                      ),
                    ],
                  ),
                )
              : ListView.separated(
                  padding: const EdgeInsets.all(12),
                  itemCount: dayEntries.length,
                  separatorBuilder: (_, __) => const SizedBox(height: 8),
                  itemBuilder: (_, i) => _buildEntryCard(dayEntries[i]),
                ),
        ),
      ],
    );
  }

  Widget _buildWeeklyMatrix() {
    final days = List.generate(7, (i) => _weekStart.add(Duration(days: i)));
    final dayNames = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

    return Container(
      color: AppTheme.surface,
      padding: const EdgeInsets.symmetric(horizontal: 20, vertical: 12),
      child: Row(
        children: [
          for (int i = 0; i < 7; i++) ...[
            Expanded(
              child: Builder(builder: (context) {
                final dStr = days[i].toIso8601String().substring(0, 10);
                final dayItems = _entries.where((e) => e.workDate == dStr).toList();
                final totalH = dayItems.fold<double>(0, (sum, e) => sum + e.totalHours);
                final otH = dayItems.fold<double>(0, (sum, e) => sum + e.overtimeHours);

                return Container(
                  margin: const EdgeInsets.symmetric(horizontal: 3),
                  padding: const EdgeInsets.all(8),
                  decoration: BoxDecoration(
                    color: totalH > 0 ? AppTheme.subtle : Colors.transparent,
                    borderRadius: BorderRadius.circular(6),
                    border: Border.all(color: totalH > 0 ? AppTheme.border : Colors.transparent),
                  ),
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Row(
                        mainAxisAlignment: MainAxisAlignment.spaceBetween,
                        children: [
                          Text('${dayNames[i]} ${days[i].day}',
                              style: TextStyle(fontSize: 11, fontWeight: FontWeight.bold, color: AppTheme.text)),
                          if (totalH > 0)
                            Text('${totalH.toStringAsFixed(1)}h',
                                style: TextStyle(
                                  fontSize: 11.5,
                                  fontWeight: FontWeight.bold,
                                  color: otH > 0 ? const Color(0xFFD97706) : AppTheme.accent,
                                )),
                        ],
                      ),
                      const SizedBox(height: 4),
                      Text(
                        dayItems.isEmpty ? '—' : '${dayItems.length} shift${dayItems.length > 1 ? 's' : ''}',
                        style: TextStyle(fontSize: 10.5, color: AppTheme.muted),
                      ),
                    ],
                  ),
                );
              }),
            ),
          ],
        ],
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
          Text('Click "Log Time" to add labor shifts against projects.',
              style: TextStyle(fontSize: 12.5, color: AppTheme.muted)),
          const SizedBox(height: 16),
          ElevatedButton.icon(
            onPressed: () => _openEntryDialog(),
            icon: const Icon(Icons.add, size: 16),
            label: const Text('Log First Shift'),
          ),
        ],
      ),
    );
  }

  Widget _buildEntryCard(TimesheetEntry entry) {
    final statusColor = _statusColor(entry.status);
    final isEditable = entry.status == 'DRAFT' || entry.status == 'REJECTED' || Session.canManage;

    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 12),
      decoration: BoxDecoration(
        color: AppTheme.surface,
        borderRadius: BorderRadius.circular(8),
        border: Border.all(color: AppTheme.border),
      ),
      child: Row(
        children: [
          // Status indicator bar
          Container(
            width: 4,
            height: 44,
            decoration: BoxDecoration(
              color: statusColor,
              borderRadius: BorderRadius.circular(2),
            ),
          ),
          const SizedBox(width: 14),

          // Worker & Project
          Expanded(
            flex: 3,
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Row(
                  children: [
                    Text(entry.employeeName.isNotEmpty ? entry.employeeName : 'Worker #${entry.employeeId}',
                        style: const TextStyle(fontSize: 13.5, fontWeight: FontWeight.bold)),
                    if (entry.workerType == 'subcontractor') ...[
                      const SizedBox(width: 6),
                      Container(
                        padding: const EdgeInsets.symmetric(horizontal: 5, vertical: 1),
                        decoration: BoxDecoration(
                          color: const Color(0xFFFEF3C7),
                          borderRadius: BorderRadius.circular(4),
                          border: Border.all(color: const Color(0xFFFDE68A)),
                        ),
                        child: const Text('SUB', style: TextStyle(fontSize: 9, fontWeight: FontWeight.bold, color: Color(0xFF92400E))),
                      ),
                    ],
                    if (entry.employeeCode.isNotEmpty) ...[
                      const SizedBox(width: 6),
                      Text(entry.employeeCode, style: TextStyle(fontSize: 11, color: AppTheme.muted)),
                    ],
                  ],
                ),
                const SizedBox(height: 4),
                Row(
                  children: [
                    Icon(LucideIcons.folder, size: 12, color: AppTheme.muted),
                    const SizedBox(width: 5),
                    Expanded(
                      child: Text(
                        entry.projectName.isNotEmpty ? entry.projectName : (entry.projectId != null ? 'Project #${entry.projectId}' : 'General / Overhead'),
                        style: TextStyle(fontSize: 11.5, color: AppTheme.muted),
                        overflow: TextOverflow.ellipsis,
                      ),
                    ),
                  ],
                ),
              ],
            ),
          ),

          // Date & Times
          Expanded(
            flex: 2,
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(entry.workDate, style: const TextStyle(fontSize: 12.5, fontWeight: FontWeight.w600)),
                if (entry.startTime != null && entry.endTime != null)
                  Text('${entry.startTime} – ${entry.endTime}', style: TextStyle(fontSize: 11, color: AppTheme.muted)),
                if (entry.notes.isNotEmpty)
                  Text(entry.notes, style: TextStyle(fontSize: 11, color: AppTheme.muted), maxLines: 1, overflow: TextOverflow.ellipsis),
              ],
            ),
          ),

          // Hours Breakdown
          Expanded(
            flex: 2,
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Row(
                  children: [
                    Text('${entry.totalHours.toStringAsFixed(1)} hrs',
                        style: TextStyle(
                          fontSize: 14,
                          fontWeight: FontWeight.bold,
                          color: entry.overtimeHours > 0 ? const Color(0xFFD97706) : AppTheme.text,
                        )),
                    if (entry.isBillable) ...[
                      const SizedBox(width: 6),
                      Icon(Icons.monetization_on_outlined, size: 14, color: AppTheme.success),
                    ],
                  ],
                ),
                Text(
                  'Reg: ${entry.regularHours.toStringAsFixed(1)}h · OT: ${entry.overtimeHours.toStringAsFixed(1)}h',
                  style: TextStyle(fontSize: 11, color: AppTheme.muted),
                ),
              ],
            ),
          ),

          // Financial snapshot (Admin only)
          if (Session.canManage)
            Expanded(
              flex: 2,
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text(
                    'Billable: ${Session.currency}${Formatters.formatNumber(entry.billableAmount)}',
                    style: TextStyle(fontSize: 12, fontWeight: FontWeight.w600, color: AppTheme.text),
                  ),
                  if (entry.costAmountMinor > 0)
                    Text(
                      'Cost: ${Session.currency}${Formatters.formatNumber(entry.costAmount)}',
                      style: TextStyle(fontSize: 11, color: AppTheme.muted),
                    ),
                ],
              ),
            ),

          // Status Badge
          Container(
            padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 3),
            decoration: BoxDecoration(
              color: statusColor.withValues(alpha: 0.12),
              borderRadius: BorderRadius.circular(12),
              border: Border.all(color: statusColor.withValues(alpha: 0.4)),
            ),
            child: Text(
              entry.status,
              style: TextStyle(fontSize: 10.5, fontWeight: FontWeight.bold, color: statusColor),
            ),
          ),
          const SizedBox(width: 8),

          // Action Menu
          PopupMenuButton<String>(
            icon: const Icon(Icons.more_vert, size: 18),
            onSelected: (val) {
              if (val == 'edit') {
                _openEntryDialog(existing: entry);
              } else if (val == 'submit') {
                _updateStatus([entry.id!], 'SUBMITTED');
              } else if (val == 'approve') {
                _updateStatus([entry.id!], 'APPROVED');
              } else if (val == 'reject') {
                _promptReject([entry.id!]);
              } else if (val == 'delete') {
                _deleteEntry(entry);
              }
            },
            itemBuilder: (_) => [
              if (isEditable)
                const PopupMenuItem(value: 'edit', child: Row(children: [Icon(Icons.edit_outlined, size: 16), SizedBox(width: 8), Text('Edit')])),
              if (entry.status == 'DRAFT' || entry.status == 'REJECTED')
                const PopupMenuItem(value: 'submit', child: Row(children: [Icon(Icons.send_outlined, size: 16), SizedBox(width: 8), Text('Submit')])),
              if (Session.canManage && entry.status == 'SUBMITTED') ...[
                const PopupMenuItem(value: 'approve', child: Row(children: [Icon(Icons.check_circle_outline, size: 16, color: Colors.green), SizedBox(width: 8), Text('Approve')])),
                const PopupMenuItem(value: 'reject', child: Row(children: [Icon(Icons.cancel_outlined, size: 16, color: Colors.red), SizedBox(width: 8), Text('Reject')])),
              ],
              if (entry.status != 'LOCKED')
                const PopupMenuItem(value: 'delete', child: Row(children: [Icon(Icons.delete_outline, size: 16, color: Colors.red), SizedBox(width: 8), Text('Delete')])),
            ],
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
        return const Color(0xFF6B21A8); // Purple
      default:
        return AppTheme.muted; // DRAFT
    }
  }
}

class _TimesheetDialog extends StatefulWidget {
  final TimesheetEntry? existing;
  final DateTime defaultDate;
  final List<Employee> employees;
  final List<Project> projects;
  final int? defaultEmployeeId;
  final int? defaultProjectId;

  const _TimesheetDialog({
    this.existing,
    required this.defaultDate,
    required this.employees,
    required this.projects,
    this.defaultEmployeeId,
    this.defaultProjectId,
  });

  @override
  State<_TimesheetDialog> createState() => _TimesheetDialogState();
}

class _TimesheetDialogState extends State<_TimesheetDialog> {
  late int? _employeeId = widget.existing?.employeeId ?? widget.defaultEmployeeId ?? (widget.employees.isNotEmpty ? widget.employees.first.id : null);
  late int? _projectId = widget.existing?.projectId ?? widget.defaultProjectId;
  late int? _contractId = widget.existing?.contractId;
  List<Contract> _contracts = [];
  late DateTime _workDate = DateTime.tryParse(widget.existing?.workDate ?? '') ?? widget.defaultDate;

  @override
  void initState() {
    super.initState();
    if (_projectId != null) {
      _loadContracts(_projectId!);
    }
  }

  Future<void> _loadContracts(int projectId) async {
    try {
      final list = await Database.listContracts(projectId: projectId);
      if (mounted) {
        setState(() {
          _contracts = list;
          if (_contractId != null && !list.any((c) => c.id == _contractId)) {
            _contractId = null;
          }
        });
      }
    } catch (_) {}
  }

  late final _startTimeController = TextEditingController(text: widget.existing?.startTime ?? '09:00');
  late final _endTimeController = TextEditingController(text: widget.existing?.endTime ?? '17:30');
  late final _breakController = TextEditingController(text: (widget.existing?.breakMinutes ?? 30).toString());

  late final _totalHoursController = TextEditingController(
      text: widget.existing != null ? widget.existing!.totalHours.toString() : '8.0');
  late final _regHoursController = TextEditingController(
      text: widget.existing != null && widget.existing!.regularHours > 0 ? widget.existing!.regularHours.toString() : '');
  late final _otHoursController = TextEditingController(
      text: widget.existing != null && widget.existing!.overtimeHours > 0 ? widget.existing!.overtimeHours.toString() : '');

  late bool _isBillable = widget.existing?.isBillable ?? true;
  late String _category = widget.existing?.billingCategory ?? 'standard';
  late final _billRateController = TextEditingController(
      text: widget.existing != null && widget.existing!.billingRate > 0 ? widget.existing!.billingRate.toString() : '');
  late final _notesController = TextEditingController(text: widget.existing?.notes ?? '');
  late final _locationController = TextEditingController(text: widget.existing?.location ?? '');

  @override
  void dispose() {
    _startTimeController.dispose();
    _endTimeController.dispose();
    _breakController.dispose();
    _totalHoursController.dispose();
    _regHoursController.dispose();
    _otHoursController.dispose();
    _billRateController.dispose();
    _notesController.dispose();
    _locationController.dispose();
    super.dispose();
  }

  void _calculateHoursFromTimes() {
    final start = _parseTimeOfDay(_startTimeController.text.trim());
    final end = _parseTimeOfDay(_endTimeController.text.trim());
    final brk = int.tryParse(_breakController.text.trim()) ?? 0;

    if (start != null && end != null) {
      double diffMinutes = ((end.hour * 60 + end.minute) - (start.hour * 60 + start.minute) - brk).toDouble();
      if (diffMinutes < 0) diffMinutes += 24 * 60; // Overnight shift
      final tot = (diffMinutes / 60).clamp(0.0, 24.0);
      setState(() {
        _totalHoursController.text = tot.toStringAsFixed(1);
        if (tot > 8.0) {
          _regHoursController.text = '8.0';
          _otHoursController.text = (tot - 8.0).toStringAsFixed(1);
        } else {
          _regHoursController.text = tot.toStringAsFixed(1);
          _otHoursController.text = '0.0';
        }
      });
    }
  }

  TimeOfDay? _parseTimeOfDay(String str) {
    final parts = str.split(':');
    if (parts.length != 2) return null;
    final h = int.tryParse(parts[0]);
    final m = int.tryParse(parts[1]);
    if (h == null || m == null) return null;
    return TimeOfDay(hour: h, minute: m);
  }

  @override
  Widget build(BuildContext context) {
    final isEdit = widget.existing != null;

    return ResponsiveDialogShell(
      title: Text(isEdit ? 'Edit Timesheet Entry' : 'Log Work Shift',
          style: Theme.of(context).textTheme.titleMedium),
      footer: Row(
        mainAxisAlignment: MainAxisAlignment.end,
        children: [
          OutlinedButton(onPressed: () => Navigator.pop(context), child: const Text('Cancel')),
          const SizedBox(width: 12),
          ElevatedButton(
            onPressed: () {
              if (_employeeId == null) {
                showSnack(context, 'Please select a worker');
                return;
              }
              final tot = double.tryParse(_totalHoursController.text.trim()) ?? 0;
              if (tot <= 0) {
                showSnack(context, 'Total hours must be greater than 0');
                return;
              }
              final reg = double.tryParse(_regHoursController.text.trim());
              final ot = double.tryParse(_otHoursController.text.trim());
              final billRate = double.tryParse(_billRateController.text.trim()) ?? 0;

              final entry = TimesheetEntry(
                id: widget.existing?.id,
                employeeId: _employeeId!,
                projectId: _projectId,
                contractId: _contractId,
                invoiceId: widget.existing?.invoiceId,
                billedAt: widget.existing?.billedAt,
                workDate: _workDate.toIso8601String().substring(0, 10),
                startTime: _startTimeController.text.trim(),
                endTime: _endTimeController.text.trim(),
                breakMinutes: int.tryParse(_breakController.text.trim()) ?? 0,
                totalHours: tot,
                regularHours: reg ?? (tot > 8.0 ? 8.0 : tot),
                overtimeHours: ot ?? (tot > 8.0 ? tot - 8.0 : 0.0),
                isBillable: _isBillable,
                billingCategory: _category,
                billingRateMinor: (billRate * 100).round(),
                notes: _notesController.text.trim(),
                location: _locationController.text.trim(),
                status: widget.existing?.status ?? 'DRAFT',
              );

              Navigator.pop(context, entry);
            },
            child: Text(isEdit ? 'Save Changes' : 'Log Entry'),
          ),
        ],
      ),
      body: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          // Worker & Date Row
          Row(
            children: [
              Expanded(
                flex: 3,
                child: Labeled(
                  label: 'Worker',
                  child: DropdownButtonFormField<int>(
                    initialValue: _employeeId,
                    isExpanded: true,
                    items: [
                      for (final e in widget.employees)
                        DropdownMenuItem(
                          value: e.id,
                          child: Text('${e.name}${e.workerType == 'subcontractor' ? ' (SUB)' : ''}',
                              overflow: TextOverflow.ellipsis),
                        ),
                    ],
                    onChanged: (v) => setState(() => _employeeId = v),
                  ),
                ),
              ),
              const SizedBox(width: 12),
              Expanded(
                flex: 2,
                child: DateField(
                  label: 'Work Date',
                  value: _workDate,
                  onChanged: (d) => setState(() => _workDate = d),
                ),
              ),
            ],
          ),
          const SizedBox(height: 12),

          // Project & Category Row
          Row(
            children: [
              Expanded(
                flex: 3,
                child: Labeled(
                  label: 'Project (Optional)',
                  child: DropdownButtonFormField<int?>(
                    initialValue: _projectId,
                    isExpanded: true,
                    items: [
                      const DropdownMenuItem(value: null, child: Text('None / Overhead')),
                      for (final p in widget.projects)
                        DropdownMenuItem(value: p.id, child: Text(p.name, overflow: TextOverflow.ellipsis)),
                    ],
                    onChanged: (v) {
                      setState(() {
                        _projectId = v;
                        _contractId = null;
                        _contracts = [];
                      });
                      if (v != null) {
                        _loadContracts(v);
                      }
                    },
                  ),
                ),
              ),
              const SizedBox(width: 12),
              Expanded(
                flex: 2,
                child: Labeled(
                  label: 'Work Category',
                  child: DropdownButtonFormField<String>(
                    initialValue: _category,
                    items: const [
                      DropdownMenuItem(value: 'standard', child: Text('Standard')),
                      DropdownMenuItem(value: 'overtime', child: Text('Overtime Shift')),
                      DropdownMenuItem(value: 'travel', child: Text('Site Travel')),
                      DropdownMenuItem(value: 'on_call', child: Text('On-Call')),
                      DropdownMenuItem(value: 'milestone', child: Text('Milestone Work')),
                    ],
                    onChanged: (v) => setState(() => _category = v ?? 'standard'),
                  ),
                ),
              ),
            ],
          ),
          if (_contracts.isNotEmpty) ...[
            const SizedBox(height: 12),
            Labeled(
              label: 'Contract / Billing Schedule (Optional)',
              child: DropdownButtonFormField<int?>(
                initialValue: _contractId,
                isExpanded: true,
                items: [
                  const DropdownMenuItem(value: null, child: Text('No specific contract')),
                  for (final c in _contracts)
                    DropdownMenuItem(
                      value: c.id,
                      child: Text(
                        '${c.title}${c.contractNumber.isNotEmpty ? ' (${c.contractNumber})' : ''} - ${c.billingModel}',
                        overflow: TextOverflow.ellipsis,
                      ),
                    ),
                ],
                onChanged: (v) => setState(() => _contractId = v),
              ),
            ),
          ],
          const SizedBox(height: 16),

          // Shift Timings Calculator
          Row(
            children: [
              Expanded(
                child: TField(
                  label: 'Start (HH:MM)',
                  controller: _startTimeController,
                  hint: '09:00',
                  onChanged: (_) => _calculateHoursFromTimes(),
                ),
              ),
              const SizedBox(width: 10),
              Expanded(
                child: TField(
                  label: 'End (HH:MM)',
                  controller: _endTimeController,
                  hint: '17:30',
                  onChanged: (_) => _calculateHoursFromTimes(),
                ),
              ),
              const SizedBox(width: 10),
              Expanded(
                child: TField(
                  label: 'Break (min)',
                  controller: _breakController,
                  keyboard: TextInputType.number,
                  hint: '30',
                  onChanged: (_) => _calculateHoursFromTimes(),
                ),
              ),
            ],
          ),
          const SizedBox(height: 12),

          // Total Hours, Regular & OT Breakdown
          Row(
            children: [
              Expanded(
                child: TField(
                  label: 'Total Hours *',
                  controller: _totalHoursController,
                  keyboard: TextInputType.number,
                  hint: '8.0',
                ),
              ),
              const SizedBox(width: 10),
              Expanded(
                child: TField(
                  label: 'Regular Hours',
                  controller: _regHoursController,
                  keyboard: TextInputType.number,
                  hint: '8.0',
                ),
              ),
              const SizedBox(width: 10),
              Expanded(
                child: TField(
                  label: 'Overtime Hours',
                  controller: _otHoursController,
                  keyboard: TextInputType.number,
                  hint: '0.0',
                ),
              ),
            ],
          ),
          const SizedBox(height: 16),

          // Billable Toggle & Rate (Only visible to Org Admins/Managers to prevent exposing billing rates to employees)
          if (Session.canManage) ...[
            Row(
              children: [
                Expanded(
                  child: SwitchListTile.adaptive(
                    title: const Text('Billable to Client', style: TextStyle(fontSize: 13, fontWeight: FontWeight.w600)),
                    subtitle: const Text('Include in project invoice WIP queue', style: TextStyle(fontSize: 11)),
                    value: _isBillable,
                    onChanged: (v) => setState(() => _isBillable = v),
                    contentPadding: EdgeInsets.zero,
                  ),
                ),
                if (_isBillable) ...[
                  const SizedBox(width: 12),
                  Expanded(
                    child: TField(
                      label: 'Client Rate / hr (${Session.currency})',
                      controller: _billRateController,
                      keyboard: TextInputType.number,
                      hint: 'e.g. 500',
                    ),
                  ),
                ],
              ],
            ),
            const SizedBox(height: 12),
          ],

          // Notes & Location
          TField(label: 'Work Description / Notes', controller: _notesController, hint: 'Summary of tasks completed'),
          const SizedBox(height: 12),
          TField(label: 'Job Site / Location', controller: _locationController, hint: 'e.g. Building A - Level 2, Site #4'),
        ],
      ),
    );
  }
}
