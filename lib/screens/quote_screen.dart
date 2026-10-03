import 'dart:async';
import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart' show LogicalKeyboardKey;
import 'package:pdf/pdf.dart';
import 'package:printing/printing.dart';
import '../main.dart' show auth;
import '../models/models.dart';
import '../services/database.dart';
import '../services/draft_store.dart';
import '../services/formatters.dart';
import '../services/pdf_service.dart';
import '../services/session.dart';
import '../theme/app_theme.dart';
import '../theme/tokens.dart';
import '../utils/invoice_defaults.dart';
import '../utils/money.dart';
import '../widgets/common.dart';
import 'invoice_form_screen.dart';

enum _ValidityPreset {
  valid7(7, '7 days'),
  valid15(15, '15 days'),
  valid30(30, '30 days'),
  valid60(60, '60 days'),
  custom(null, 'Custom');

  final int? days;
  final String label;
  const _ValidityPreset(this.days, this.label);

  static _ValidityPreset forDays(int days) => switch (days) {
        7 => _ValidityPreset.valid7,
        15 => _ValidityPreset.valid15,
        30 => _ValidityPreset.valid30,
        60 => _ValidityPreset.valid60,
        _ => _ValidityPreset.custom,
      };
}

/// Preloaded dependencies for the quote form. Used by tests and callers to supply data synchronously.
class QuoteFormPreload {
  final Organization? org;
  final List<Client> clients;
  final List<Project> projects;
  final List<TaxRate> taxRates;
  final DocumentTransitions? transitions;
  const QuoteFormPreload({
    this.org,
    this.clients = const [],
    this.projects = const [],
    this.taxRates = const [],
    this.transitions,
  });
}

/// Server call gateway for QuoteFormScreen. Can be substituted with a mock in tests.
class QuoteFormGateway {
  const QuoteFormGateway();

  Future<Document> create(Document doc) => Database.createDocument(doc);
  Future<Document> update(Document doc) => Database.updateDocument(doc);
  Future<void> setStatus(int id, DocumentStatus status) => Database.updateDocumentStatus(id, status);
  Future<DocumentTransitions> transitions(int id) => Database.getDocumentTransitions(id);

  Future<String?> storePdf(int id, Quote quote,
      {required String subject, required bool showSubtotal, required String currency, List<(String, String)> extraFields = const []}) async {
    final org = await Database.getOrganization() ?? Organization();
    final bytes = await PdfService.quote(org, quote, currency: currency, extraFields: extraFields);
    final uploaded = await Database.uploadDocumentPdf(id, bytes, '${quote.reference.isEmpty ? "quote" : quote.reference}.pdf');
    return uploaded.storageKey;
  }
}

/// User-added key-value metadata field ("PO number" = "4521").
class _CustomFieldRow {
  final TextEditingController label;
  final TextEditingController value;
  _CustomFieldRow({String label = '', String value = ''})
      : label = TextEditingController(text: label),
        value = TextEditingController(text: value);
  void dispose() {
    label.dispose();
    value.dispose();
  }
}

const int _noTax = -1;
const int _customTax = -2;

class QuoteFormScreen extends StatefulWidget {
  final Document? doc;
  final Client? initialClient;
  final QuoteFormPreload? preload;
  final QuoteFormGateway gateway;
  final Duration autosaveInterval;
  final bool restoredFromDraft;

  const QuoteFormScreen({
    super.key,
    this.doc,
    this.initialClient,
    this.preload,
    this.gateway = const QuoteFormGateway(),
    this.autosaveInterval = const Duration(seconds: 4),
    this.restoredFromDraft = false,
  });

  @override
  State<QuoteFormScreen> createState() => _QuoteFormScreenState();
}

class _QuoteFormScreenState extends State<QuoteFormScreen> {
  late final Quote _quote;
  late final TextEditingController _number;
  late final TextEditingController _clientName;
  late final TextEditingController _clientEmail;
  late final TextEditingController _clientAddr;
  late final TextEditingController _salutation;
  late final TextEditingController _notes;
  late final TextEditingController _tax;
  late final TextEditingController _discount;
  late final TextEditingController _shipping;
  late final TextEditingController _adjustment;
  late final TextEditingController _roundOff;
  late final TextEditingController _project;
  late final TextEditingController _paymentTerms;
  late final TextEditingController _subject;

  late DocumentStatus _status;
  DocumentTransitions? _transitions;

  int? _existingId;
  String? _storageKey;
  bool _busy = false;
  bool _didSave = false;
  bool _defaultsApplied = false;

  final Set<String> _extras = {};
  bool _showSubject = false;
  final List<_CustomFieldRow> _fields = [];
  final FocusNode _projectFocus = FocusNode();

  MoneyBreakdown? _breakdownCache;
  final ValueNotifier<int> _totalsRev = ValueNotifier<int>(0);

  Timer? _autosaveTimer;
  bool _touched = false;
  String? _baseline;
  String? _lastDraftSnapshot;
  DraftEntry? _pendingDraft;
  final ValueNotifier<String> _saveStatus = ValueNotifier<String>('');

  MoneyBreakdown get _b => _breakdownCache ??= _quote.breakdown;
  double _m(int minor) => fromMinor(minor, exponentForCurrency(_effectiveCurrency));

  List<Client> _clients = [];
  Client? _selectedClient;
  bool _editClientManually = false;
  List<Project> _projects = [];
  List<TaxRate> _taxRates = [];
  int _taxChoice = _noTax;
  Organization? _org;
  _ValidityPreset _selectedPreset = _ValidityPreset.valid15;

  String get _effectiveCurrency =>
      _quote.currency.isNotEmpty ? _quote.currency : (_org?.currency ?? Session.currency);

  bool get _isNew => _existingId == null;
  bool get _moneyLocked => _transitions?.moneyLocked ?? false;
  bool get _preIssue => isPreIssueStatus(_status);
  bool get _canIssue => _preIssue && (auth.isAdmin || _status != DocumentStatus.pendingApproval);
  String get _issueLabel => auth.isAdmin ? 'Approve quote' : 'Submit for approval';

  @override
  void initState() {
    super.initState();
    final doc = widget.doc;
    if (doc != null) {
      _quote = doc.toQuote();
      _existingId = doc.id;
      _storageKey = doc.storageKey;
      _status = doc.status;
      final diff = (_quote.validUntil ?? (_quote.issueDate ?? DateTime.now())).difference(_quote.issueDate ?? DateTime.now()).inDays;
      _selectedPreset = _ValidityPreset.forDays(diff);
    } else {
      _quote = Quote(showSubtotal: false);
      _status = DocumentStatus.draft;
      _selectedPreset = _ValidityPreset.valid15;
      _quote.issueDate = DateTime.now();
      _quote.validUntil = _quote.issueDate!.add(const Duration(days: 15));
    }

    var initialTerms = _quote.paymentTerms;
    if (initialTerms.isEmpty && doc == null) {
      initialTerms = suggestedPaymentTerms(days: 15, retention: _quote.retentionPercent);
    }

    _number = TextEditingController(text: doc?.reference ?? _quote.reference);
    _clientName = TextEditingController(text: _quote.clientName);
    _clientEmail = TextEditingController(text: _quote.clientEmail);
    _clientAddr = TextEditingController(text: _quote.clientAddress);
    _salutation = TextEditingController(text: _quote.salutation);
    _notes = TextEditingController(text: _quote.notes);
    _tax = TextEditingController(text: _quote.taxPercent == 0 ? '0' : _quote.taxPercent.toString());
    _discount = TextEditingController(text: _quote.discountValue == 0 ? '0' : _quote.discountValue.toString());
    _shipping = TextEditingController(text: _quote.shippingCharges == 0 ? '0' : _quote.shippingCharges.toString());
    _adjustment = TextEditingController(text: _quote.adjustment == 0 ? '0' : _quote.adjustment.toString());
    _roundOff = TextEditingController(text: _quote.roundOff == 0 ? '0' : _quote.roundOff.toString());
    _project = TextEditingController(text: _quote.project);
    _paymentTerms = TextEditingController(text: initialTerms);
    _quote.paymentTerms = initialTerms;
    _subject = TextEditingController(text: doc?.subject ?? _quote.subject);
    _showSubject = _subject.text.trim().isNotEmpty;

    if (doc != null) {
      for (final (label, value) in doc.customFieldPairs) {
        _fields.add(_CustomFieldRow(label: label, value: value));
      }
    }

    if (widget.initialClient != null && doc == null) _pickClient(widget.initialClient);
    _syncExtras();

    if (widget.restoredFromDraft) {
      _touched = true;
      _baseline = '';
      _saveStatus.value = 'Restored from a draft on this device · not saved yet';
    } else {
      _loadPendingDraft();
    }
    _autosaveTimer = Timer.periodic(widget.autosaveInterval, (_) => _autosaveTick());

    final pre = widget.preload;
    if (pre != null) {
      _clients = pre.clients;
      _projects = pre.projects;
      _taxRates = pre.taxRates;
      _transitions = pre.transitions;
      _syncSelectedClient();
      _syncTaxChoice();
      if (pre.org != null) _useOrganization(pre.org!);
    } else {
      _loadTransitions();
      _loadClients();
      _loadProjects();
      _loadTaxRates();
      _loadOrg();
    }
  }

  @override
  void dispose() {
    _number.dispose();
    _clientName.dispose();
    _clientEmail.dispose();
    _clientAddr.dispose();
    _salutation.dispose();
    _notes.dispose();
    _tax.dispose();
    _discount.dispose();
    _shipping.dispose();
    _adjustment.dispose();
    _roundOff.dispose();
    _project.dispose();
    _paymentTerms.dispose();
    _subject.dispose();
    for (final f in _fields) {
      f.dispose();
    }
    _projectFocus.dispose();
    _totalsRev.dispose();
    _autosaveTimer?.cancel();
    _saveStatus.dispose();
    super.dispose();
  }

  // ---------------------------------------------------------------- loading

  Future<void> _loadOrg() async {
    try {
      final org = await Database.getOrganization();
      if (org != null && mounted) setState(() => _useOrganization(org));
    } catch (_) {}
  }

  void _useOrganization(Organization org) {
    _org = org;
    if (_quote.currency.isEmpty) _quote.currency = org.currency;
    if (widget.doc != null || _defaultsApplied) return;
    _defaultsApplied = true;
    final d = InvoiceDefaults.fromOrganization(org);
    if (_quote.bankDetails.isEmpty) _quote.bankDetails = d.bankDetails;
    _selectedPreset = _ValidityPreset.forDays(d.dueDays);
    final issue = _quote.issueDate ?? DateTime.now();
    _quote.validUntil = issue.add(Duration(days: d.dueDays > 0 ? d.dueDays : 15));
    if (d.retentionPercent > 0) {
      _quote.retentionPercent = d.retentionPercent;
      _quote.retentionReleaseDate = issue.add(const Duration(days: 365));
      _extras.add('retention');
      _recalculate();
    }
    _paymentTerms.text = d.paymentTerms;
    _quote.paymentTerms = d.paymentTerms;
  }

  Future<void> _loadProjects() async {
    try {
      final list = await Database.listProjects();
      if (mounted) setState(() => _projects = list);
    } catch (_) {}
  }

  Future<void> _loadClients() async {
    try {
      final list = await Database.listClients();
      if (!mounted) return;
      setState(() {
        _clients = list;
        _syncSelectedClient();
      });
    } catch (_) {}
  }

  void _syncSelectedClient() {
    final id = widget.doc?.clientId ?? _selectedClient?.id;
    if (id == null) return;
    final match = _clients.where((c) => c.id == id);
    if (match.isNotEmpty) _selectedClient = match.first;
  }

  Future<void> _loadTaxRates() async {
    try {
      final list = await Database.listTaxRates();
      if (!mounted) return;
      setState(() {
        _taxRates = list;
        _syncTaxChoice();
      });
    } catch (_) {}
  }

  void _syncTaxChoice() {
    if (_taxRates.isEmpty) return;
    if (widget.doc == null && _quote.taxPercent == 0) {
      final preset = _taxRates.where((r) => r.isDefault);
      if (preset.isNotEmpty) {
        _chooseTax(preset.first.id ?? _noTax);
        return;
      }
    }
    final match = _taxRates.where((r) => (r.percent - _quote.taxPercent).abs() < 0.0001);
    if (match.isNotEmpty) {
      _taxChoice = match.first.id ?? _noTax;
    } else {
      _taxChoice = _quote.taxPercent == 0 ? _noTax : _customTax;
    }
  }

  void _chooseTax(int choice) {
    _taxChoice = choice;
    if (choice == _noTax) {
      _quote.taxPercent = 0;
      _tax.text = '0';
    } else if (choice != _customTax) {
      final rate = _taxRates.firstWhere((r) => r.id == choice);
      _quote.taxPercent = rate.percent;
      _tax.text = rate.percent.toString();
    }
    _recalculate();
  }

  Future<void> _loadTransitions() async {
    if (_existingId == null) return;
    try {
      final t = await widget.gateway.transitions(_existingId!);
      if (mounted) setState(() => _transitions = t);
    } catch (_) {}
  }

  // ---------------------------------------------------------------- client and project

  void _pickClient(Client? c) {
    _selectedClient = c;
    _editClientManually = false;
    if (c != null) {
      _clientName.text = c.name;
      _clientEmail.text = c.email;
      _clientAddr.text = c.address;
      if (c.salutation.isNotEmpty) {
        _salutation.text = c.salutation;
        _quote.salutation = c.salutation;
      }
      _quote.clientName = c.name;
      _quote.clientEmail = c.email;
      _quote.clientAddress = c.address;
    }
  }

  // ---------------------------------------------------------------- calculations

  void _recalculate() {
    _breakdownCache = null;
    final b = _b;
    _quote.retentionAmount = _m(b.retention);
  }

  void _onCellsChanged() {
    _recalculate();
    _totalsRev.value++;
  }

  void _applyValidityPreset(_ValidityPreset preset) {
    setState(() {
      _selectedPreset = preset;
      if (preset.days != null) {
        final issue = _quote.issueDate ?? DateTime.now();
        _quote.validUntil = issue.add(Duration(days: preset.days!));
      }
    });
  }

  void _onRetentionChanged(double percent) {
    setState(() {
      _quote.retentionPercent = percent;
      _recalculate();
      if (percent > 0 && _quote.retentionReleaseDate == null) {
        final issue = _quote.issueDate ?? DateTime.now();
        _quote.retentionReleaseDate = issue.add(const Duration(days: 365));
      }
    });
  }

  // ---------------------------------------------------------------- saving

  Document _buildDoc() {
    _breakdownCache = null;
    return _buildDocument();
  }

  Document _buildDocument() => Document(
        id: _existingId,
        orgId: Session.requireOrgId(),
        clientId: _selectedClient?.id,
        projectId: _quote.projectId,
        kind: 'quote',
        reference: _number.text.trim(),
        clientName: _clientName.text.trim(),
        clientEmail: _clientEmail.text.trim(),
        clientAddress: _clientAddr.text.trim(),
        status: _status,
        issueDate: _quote.issueDate ?? DateTime.now(),
        dueDate: _quote.validUntil,
        notes: _notes.text.trim(),
        taxPercent: _quote.taxPercent,
        items: _quote.items.where((it) => it.description.trim().isNotEmpty || it.unitPrice > 0).toList(),
        storageKey: _storageKey,
        project: _project.text.trim(),
        paymentTerms: _paymentTerms.text.trim(),
        bankDetails: _quote.bankDetails,
        pdfLayout: _quote.pdfLayout,
        subject: _subject.text.trim(),
        salutation: _salutation.text.trim(),
        showSubtotal: widget.doc?.showSubtotal ?? false,
        metaJson: {
          ...?widget.doc?.metaJson,
          if (_selectedClient != null) 'client_display_name': _selectedClient!.displayName,
          'currency': _effectiveCurrency,
          'table_label': _quote.tableLabel,
          'subject': _subject.text.trim(),
          'salutation': _salutation.text.trim(),
          'custom_fields': [for (final (label, value) in _pdfExtraFields) {'label': label, 'value': value}],
        },
        isCustomTable: _quote.isCustomTable,
        customTable: _quote.customTable,
        additionalTables: _quote.additionalTables,
        retentionPercent: _quote.retentionPercent,
        retentionAmount: _m(_b.retention),
        retentionReleaseDate: _quote.retentionReleaseDate,
        retentionStatus: _quote.retentionStatus,
        discountValue: _quote.discountValue,
        discountIsPercent: _quote.discountIsPercent,
        shippingCharges: _quote.shippingCharges,
        adjustment: _quote.adjustment,
        roundOff: _quote.roundOff,
        currencyCode: widget.doc?.currencyCode ?? '',
      );

  // ---------------------------------------------------------------- local draft & guard

  String get _draftKey => DraftStore.keyFor(Session.orgId, _existingId, kind: 'quote');

  String _clock(DateTime t) => '${t.hour.toString().padLeft(2, '0')}:${t.minute.toString().padLeft(2, '0')}';

  String _snapshot() {
    _breakdownCache = null;
    return jsonEncode(_buildDocument().toDraftJson());
  }

  bool get _hasUnsavedChanges => _touched && _snapshot() != _baseline;

  void _markTouched() {
    if (_touched) return;
    _baseline ??= _snapshot();
    setState(() => _touched = true);
  }

  void _autosaveTick() {
    if (!_touched || _busy || !mounted) return;
    final snapshot = _snapshot();
    if (snapshot == _baseline) {
      if (_lastDraftSnapshot != null) {
        _lastDraftSnapshot = null;
        DraftStore.clear(_draftKey);
      }
      return;
    }
    if (snapshot == _lastDraftSnapshot) return;
    _lastDraftSnapshot = snapshot;
    DraftStore.save(
      _draftKey,
      _buildDocument().toDraftJson(),
      baseUpdatedAt: _existingId == null ? null : widget.doc?.updatedAt.toUtc().toIso8601String(),
    );
    _saveStatus.value = 'Unsaved changes · kept on this device at ${_clock(DateTime.now())}';
  }

  Future<void> _loadPendingDraft() async {
    final entry = await DraftStore.load(_draftKey);
    if (entry != null && mounted) setState(() => _pendingDraft = entry);
  }

  void _restoreDraft() {
    final entry = _pendingDraft;
    if (entry == null) return;
    final restored = Document.fromDraftJson(entry.doc);
    Navigator.pushReplacement(
      context,
      MaterialPageRoute(
        builder: (_) => QuoteFormScreen(
          doc: restored,
          gateway: widget.gateway,
          preload: widget.preload,
          autosaveInterval: widget.autosaveInterval,
          restoredFromDraft: true,
        ),
        fullscreenDialog: true,
      ),
    );
  }

  Future<void> _discardDraft() async {
    await DraftStore.clear(_draftKey);
    if (mounted) setState(() => _pendingDraft = null);
  }

  Future<void> _leave() async {
    if (!_hasUnsavedChanges) {
      Navigator.pop(context, _didSave);
      return;
    }
    final choice = await showDialog<String>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: const Text('Leave with unsaved changes?'),
        content: ConstrainedBox(
          constraints: const BoxConstraints(maxWidth: 420),
          child: const Text('These changes are not saved to your account yet. Save them now, or discard them. '
              'Until then a copy is kept on this device.'),
        ),
        actions: [
          TextButton(onPressed: () => Navigator.pop(ctx, 'stay'), child: const Text('Keep editing')),
          TextButton(
            onPressed: () => Navigator.pop(ctx, 'discard'),
            child: Text('Discard changes', style: TextStyle(color: AppTheme.danger)),
          ),
          FilledButton(onPressed: () => Navigator.pop(ctx, 'save'), child: Text(_preIssue ? 'Save draft' : 'Save changes')),
        ],
      ),
    );
    if (!mounted) return;
    if (choice == 'discard') {
      await DraftStore.clear(_draftKey);
      if (mounted) Navigator.pop(context, _didSave);
    } else if (choice == 'save') {
      if (_preIssue) {
        await _save();
      } else {
        await _saveChanges(close: false);
      }
      if (mounted && !_hasUnsavedChanges) Navigator.pop(context, true);
    }
  }

  void _shortcutSave() {
    if (_busy) return;
    _preIssue ? _save() : _saveChanges(close: false);
  }

  Widget _guarded(Widget child) {
    return PopScope(
      canPop: !_touched,
      onPopInvokedWithResult: (didPop, _) {
        if (!didPop) _leave();
      },
      child: CallbackShortcuts(
        bindings: {
          const SingleActivator(LogicalKeyboardKey.keyS, control: true): _shortcutSave,
          const SingleActivator(LogicalKeyboardKey.keyS, meta: true): _shortcutSave,
        },
        child: Focus(
          autofocus: true,
          onKeyEvent: (node, event) {
            _markTouched();
            return KeyEventResult.ignored;
          },
          child: Listener(behavior: HitTestBehavior.translucent, onPointerDown: (_) => _markTouched(), child: child),
        ),
      ),
    );
  }

  Widget _restoreBanner() {
    final entry = _pendingDraft!;
    final changedSince = _existingId != null &&
        entry.baseUpdatedAt != null &&
        entry.baseUpdatedAt != widget.doc?.updatedAt.toUtc().toIso8601String();
    return Container(
      margin: const EdgeInsets.only(bottom: 14),
      padding: const EdgeInsets.all(14),
      decoration: BoxDecoration(
        color: AppTheme.warningSoft,
        borderRadius: BorderRadius.circular(12),
        border: Border.all(color: AppTheme.warning.withValues(alpha: 0.4)),
      ),
      child: Row(children: [
        Icon(Icons.restore, size: 20, color: AppTheme.warning),
        const SizedBox(width: 10),
        Expanded(
          child: Text(
            'You have unsaved changes from ${_clock(entry.savedAt)} on this device.'
            '${changedSince ? ' This quote has been changed since then, so restoring will replace those newer changes.' : ''}',
            style: TextStyle(fontSize: 13, color: AppTheme.text),
          ),
        ),
        const SizedBox(width: 10),
        TextButton(onPressed: _discardDraft, child: const Text('Discard')),
        FilledButton(onPressed: _restoreDraft, child: const Text('Restore')),
      ]),
    );
  }

  List<(String, String)> get _pdfExtraFields => [
        for (final f in _fields)
          if (f.label.text.trim().isNotEmpty && f.value.text.trim().isNotEmpty) (f.label.text.trim(), f.value.text.trim()),
      ];

  Future<Document> _persist() async {
    final doc = _buildDoc();
    final saved = _existingId == null ? await widget.gateway.create(doc) : await widget.gateway.update(doc);
    _existingId = saved.id;
    if (widget.doc != null) widget.doc!.id = saved.id;
    if (saved.reference.isNotEmpty) {
      _number.text = saved.reference;
      _quote.reference = saved.reference;
    }
    _didSave = true;
    _baseline = _snapshot();
    _lastDraftSnapshot = null;
    unawaited(DraftStore.clear(DraftStore.keyFor(Session.orgId, null, kind: 'quote')));
    unawaited(DraftStore.clear(_draftKey));
    _saveStatus.value = 'Saved ${_clock(DateTime.now())}';
    return saved;
  }

  Future<void> _save() async {
    if (_clientName.text.trim().isEmpty) {
      showSnack(context, 'Client name is required');
      return;
    }
    setState(() => _busy = true);
    try {
      await _persist();
      await _loadTransitions();
      if (mounted) showSnack(context, 'Draft saved as ${_number.text}');
    } catch (e) {
      if (mounted) showSnack(context, 'Error: $e');
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  Future<bool> _confirm({required String title, required String body, required String action, bool danger = false}) async {
    final ok = await showDialog<bool>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: Text(title),
        content: ConstrainedBox(constraints: const BoxConstraints(maxWidth: 420), child: Text(body)),
        actions: [
          TextButton(onPressed: () => Navigator.pop(ctx, false), child: const Text('Cancel')),
          FilledButton(
            style: danger ? FilledButton.styleFrom(backgroundColor: AppTheme.danger) : null,
            onPressed: () => Navigator.pop(ctx, true),
            child: Text(action),
          ),
        ],
      ),
    );
    return ok == true;
  }

  Future<void> _issue() async {
    if (_clientName.text.trim().isEmpty) {
      showSnack(context, 'Client name is required');
      return;
    }
    final target = issueTargetStatus(isAdmin: auth.isAdmin);
    final issuing = target == DocumentStatus.approved;
    final ok = await _confirm(
      title: issuing ? 'Approve & lock quote?' : 'Send for approval?',
      body: issuing
          ? 'Once approved, the client, items, amounts and tax can no longer be changed. '
              'To revise the quote later you can duplicate it as a new draft.'
          : 'An owner or admin will review and approve it. You can keep editing until then.',
      action: issuing ? 'Approve' : 'Send',
    );
    if (!ok || !mounted) return;
    setState(() => _busy = true);
    try {
      final saved = await _persist();
      await widget.gateway.setStatus(saved.id!, target);
      _status = target;
      if (issuing) await _uploadPdf();
      if (!mounted) return;
      showSnack(context, issuing ? 'Quote ${_number.text} approved' : 'Quote ${_number.text} sent for approval');
      Navigator.pop(context, true);
    } catch (e) {
      if (mounted) showSnack(context, 'Error: $e');
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  Future<void> _saveChanges({bool close = true}) async {
    setState(() => _busy = true);
    try {
      await _persist();
      await _uploadPdf();
      if (!mounted) return;
      showSnack(context, 'Changes saved');
      if (close) Navigator.pop(context, true);
    } catch (e) {
      if (mounted) showSnack(context, 'Error: $e');
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  Future<void> _uploadPdf() async {
    _storageKey = await widget.gateway.storePdf(
      _existingId!,
      _quote,
      subject: _subject.text.trim(),
      showSubtotal: widget.doc?.showSubtotal ?? false,
      currency: _effectiveCurrency,
      extraFields: _pdfExtraFields,
    ) ?? _storageKey;
  }

  // ---------------------------------------------------------------- status, convert, duplicate

  List<DocumentStatus> get _statusDropdownOptions => [
        _status,
        ...(_transitions?.allowed ?? const <DocumentStatus>[]).where((s) => s != _status),
      ];

  bool get _canChangeStatus => (_transitions?.allowed ?? const <DocumentStatus>[]).isNotEmpty;

  Future<void> _changeStatus(DocumentStatus s) async {
    if (_existingId == null) {
      showSnack(context, 'Save the quote first before changing status');
      return;
    }
    setState(() => _busy = true);
    try {
      await widget.gateway.setStatus(_existingId!, s);
      setState(() => _status = s);
      await _loadTransitions();
      _didSave = true;
      if (mounted) showSnack(context, 'Status updated to ${s.label}');
    } catch (e) {
      if (mounted) showSnack(context, 'Error: $e');
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  void _duplicateAsNewDraft() {
    final copy = _buildDoc().duplicateAsDraft();
    Navigator.pushReplacement(
      context,
      MaterialPageRoute(builder: (_) => QuoteFormScreen(doc: copy), fullscreenDialog: true),
    );
  }

  Future<void> _convertToInvoice() async {
    final draftInvoice = Document(
      orgId: Session.requireOrgId(),
      clientId: _selectedClient?.id,
      projectId: _quote.projectId,
      kind: 'invoice',
      reference: '',
      clientName: _clientName.text.trim(),
      clientEmail: _clientEmail.text.trim(),
      clientAddress: _clientAddr.text.trim(),
      project: _project.text.trim(),
      paymentTerms: _paymentTerms.text.trim(),
      notes: _notes.text.trim(),
      items: List.from(_quote.items),
      taxPercent: _quote.taxPercent,
      retentionPercent: _quote.retentionPercent,
      retentionAmount: _quote.retentionAmount,
      retentionReleaseDate: _quote.retentionReleaseDate,
      retentionStatus: _quote.retentionStatus,
      status: DocumentStatus.draft,
      bankDetails: _quote.bankDetails,
      pdfLayout: _quote.pdfLayout,
      subject: _subject.text.trim(),
      salutation: _salutation.text.trim(),
      showSubtotal: _quote.showSubtotal,
      metaJson: {
        'currency': _effectiveCurrency,
        'table_label': _quote.tableLabel,
        'custom_fields': [for (final (label, value) in _pdfExtraFields) {'label': label, 'value': value}],
      },
      isCustomTable: _quote.isCustomTable,
      customTable: _quote.customTable,
      additionalTables: _quote.additionalTables,
      discountValue: _quote.discountValue,
      discountIsPercent: _quote.discountIsPercent,
      shippingCharges: _quote.shippingCharges,
      adjustment: _quote.adjustment,
      roundOff: _quote.roundOff,
    );

    Navigator.push(
      context,
      MaterialPageRoute(
        builder: (_) => InvoiceFormScreen(doc: draftInvoice),
        fullscreenDialog: true,
      ),
    );
  }

  // ---------------------------------------------------------------- preview

  Future<void> _previewPdf() async {
    setState(() => _busy = true);
    try {
      final org = await Database.getOrganization() ?? Organization();
      if (!mounted) return;
      final previewNumber = _number.text.trim().isEmpty ? 'DRAFT' : _number.text.trim();
      showDialog(
        context: context,
        builder: (context) => AlertDialog(
          title: Row(
            mainAxisAlignment: MainAxisAlignment.spaceBetween,
            children: [
              const Text('PDF Preview'),
              IconButton(icon: const Icon(Icons.close), onPressed: () => Navigator.pop(context)),
            ],
          ),
          contentPadding: const EdgeInsets.all(8),
          content: Builder(
            builder: (ctx) {
              final size = MediaQuery.of(ctx).size;
              final dialogWidth = (size.width * 0.9).clamp(320.0, 900.0);
              final dialogHeight = (size.height * 0.85).clamp(400.0, 750.0);
              return SizedBox(
                width: dialogWidth,
                height: dialogHeight,
                child: PdfPreview(
                  build: (format) async => PdfService.quote(
                    org,
                    _quote,
                    reference: previewNumber,
                    currency: _effectiveCurrency,
                    pageFormat: format,
                    extraFields: _pdfExtraFields,
                  ),
                  allowPrinting: true,
                  allowSharing: true,
                  canChangePageFormat: false,
                  canChangeOrientation: true,
                  initialPageFormat:
                      (_quote.customTable?.orientation == 'landscape') ? PdfPageFormat.a4.landscape : PdfPageFormat.a4,
                  pdfFileName: '$previewNumber.pdf',
                  onError: (context, error) => Center(
                    child: Padding(
                       padding: const EdgeInsets.all(16.0),
                       child: SelectableText('Preview error: $error', style: TextStyle(color: AppTheme.danger)),
                    ),
                  ),
                ),
              );
            },
          ),
        ),
      );
    } catch (e) {
      if (mounted) showSnack(context, 'Error: $e');
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  // ---------------------------------------------------------------- build helpers

  Widget _lockable(Widget child) =>
      _moneyLocked ? Opacity(opacity: 0.55, child: IgnorePointer(child: child)) : child;

  Widget _lockedBanner() {
    return Container(
      margin: const EdgeInsets.only(bottom: 16),
      padding: const EdgeInsets.all(16),
      decoration: BoxDecoration(
        color: AppTheme.warningSoft,
        borderRadius: BorderRadius.circular(12),
        border: Border.all(color: AppTheme.warning.withValues(alpha: 0.4)),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Row(children: [
            Icon(Icons.lock_outline, size: 18, color: AppTheme.warning),
            const SizedBox(width: 8),
            Expanded(
              child: Text('This quote has been approved',
                  style: TextStyle(fontWeight: FontWeight.w700, color: AppTheme.text)),
            ),
          ]),
          const SizedBox(height: 6),
          Text(
            'The client, items, tax and amounts can no longer be changed. You can still edit the validity date, payment terms and '
            'notes. To revise amounts, duplicate this quote as a new draft.',
            style: TextStyle(fontSize: 12.5, height: 1.4, color: AppTheme.muted),
          ),
          const SizedBox(height: 10),
          Wrap(spacing: 8, runSpacing: 8, children: [
            OutlinedButton.icon(
              onPressed: _busy ? null : _duplicateAsNewDraft,
              icon: const Icon(Icons.copy_all_outlined, size: 16),
              label: const Text('Duplicate as new draft'),
            ),
            OutlinedButton.icon(
              onPressed: _busy ? null : _convertToInvoice,
              icon: const Icon(Icons.receipt_long_outlined, size: 16),
              label: const Text('Convert to invoice'),
            ),
          ]),
        ],
      ),
    );
  }

  Widget _numberField() => TField(
        label: 'Quote number',
        controller: _number,
        readOnly: true,
        hint: _isNew ? 'Assigned when you save' : null,
      );

  Widget _surface({required Widget child, EdgeInsets padding = const EdgeInsets.all(18)}) => Container(
        padding: padding,
        decoration: BoxDecoration(
          color: AppTheme.surface,
          borderRadius: BorderRadius.circular(12),
          border: Border.all(color: AppTheme.border),
        ),
        child: child,
      );

  Widget _sectionLabel(String text) => Text(
        text.toUpperCase(),
        style: TextStyle(fontSize: 11, fontWeight: FontWeight.w700, letterSpacing: 0.6, color: AppTheme.muted),
      );

  // ---------------------------------------------------------------- left column

  Widget _clientCard() {
    final picker = AppDropdownField<Client?>(
      label: 'Client',
      value: _selectedClient,
      hint: 'Choose a saved client',
      items: [
        const DropdownMenuItem<Client?>(value: null, child: Text('Enter details manually', overflow: TextOverflow.ellipsis)),
        ..._clients.map((c) => DropdownMenuItem<Client?>(
              value: c,
              child: Text(
                c.hasCustomDisplayName ? '${c.displayName} (${c.name})' : '${c.displayName} (${c.contactName})',
                overflow: TextOverflow.ellipsis,
              ),
            )),
        if (_selectedClient != null && !_clients.any((c) => c.id == _selectedClient!.id))
          DropdownMenuItem<Client?>(
            value: _selectedClient,
            child: Text('${_selectedClient!.displayName} (Loading...)', overflow: TextOverflow.ellipsis),
          ),
      ],
      onChanged: (c) => setState(() {
        _pickClient(c);
        _editClientManually = c == null;
      }),
    );

    final showSummary = _selectedClient != null && !_editClientManually;
    final clientColumn = Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
      picker,
      const SizedBox(height: 10),
      if (showSummary) ...[
        Container(
          key: const ValueKey('client-summary'),
          padding: const EdgeInsets.all(12),
          decoration: BoxDecoration(
            color: AppTheme.subtle,
            borderRadius: BorderRadius.circular(8),
            border: Border.all(color: AppTheme.border),
          ),
          child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
            Text(_clientName.text, style: TextStyle(fontWeight: FontWeight.w700, color: AppTheme.text)),
            if (_salutation.text.isNotEmpty) Text(_salutation.text, style: TextStyle(fontSize: 12.5, color: AppTheme.muted)),
            if (_clientEmail.text.isNotEmpty) Text(_clientEmail.text, style: TextStyle(fontSize: 12.5, color: AppTheme.muted)),
            if (_clientAddr.text.isNotEmpty) Text(_clientAddr.text, style: TextStyle(fontSize: 12.5, color: AppTheme.muted)),
          ]),
        ),
        Align(
          alignment: Alignment.centerLeft,
          child: TextButton(
            onPressed: () => setState(() => _editClientManually = true),
            child: const Text('Edit these details for this quote'),
          ),
        ),
      ] else ...[
        TField(label: 'Client name', controller: _clientName, onChanged: (v) => _quote.clientName = v),
        const SizedBox(height: 10),
        TField(
          label: 'Salutation / Attention (e.g. The Manager)',
          controller: _salutation,
          hint: 'e.g. The Manager, Managing Director, Attn: Project Head',
          onChanged: (v) => _quote.salutation = v,
        ),
        const SizedBox(height: 10),
        Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
          Expanded(
            child: TField(
              label: 'Client email',
              controller: _clientEmail,
              keyboard: TextInputType.emailAddress,
              onChanged: (v) => _quote.clientEmail = v,
            ),
          ),
          const SizedBox(width: 10),
          Expanded(
            child: TField(
              label: 'Address',
              controller: _clientAddr,
              lines: 2,
              keyboard: TextInputType.multiline,
              onChanged: (v) => _quote.clientAddress = v,
            ),
          ),
        ]),
        if (_selectedClient != null)
          Align(
            alignment: Alignment.centerLeft,
            child: TextButton(
              onPressed: () => setState(() => _pickClient(_selectedClient)),
              child: const Text('Use the saved client details'),
            ),
          ),
      ],
    ]);

    final projectColumn = _projectField();

    return _surface(
      child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
        _sectionLabel('Quotation For'),
        const SizedBox(height: 10),
        _lockable(LayoutBuilder(
          builder: (context, constraints) => constraints.maxWidth >= 640
              ? Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
                  Expanded(flex: 3, child: clientColumn),
                  const SizedBox(width: 20),
                  Expanded(flex: 2, child: projectColumn),
                ])
              : Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [clientColumn, const SizedBox(height: 14), projectColumn]),
        )),
        const SizedBox(height: 12),
        _detailsSection(),
      ]),
    );
  }

  Widget _projectField() {
    final linked = _quote.projectId != null && _projects.any((p) => p.id == _quote.projectId);
    return LayoutBuilder(
      builder: (context, constraints) => RawAutocomplete<Project>(
        textEditingController: _project,
        focusNode: _projectFocus,
        displayStringForOption: (p) => p.name,
        optionsBuilder: (value) {
          final q = value.text.trim().toLowerCase();
          return _projects.where((p) => q.isEmpty || p.name.toLowerCase().contains(q));
        },
        onSelected: (p) => setState(() {
          _quote.projectId = p.id;
          _quote.project = p.name;
        }),
        fieldViewBuilder: (context, controller, focusNode, onSubmitted) => Focus(
          focusNode: focusNode,
          child: TField(
            label: 'Project (optional)',
            controller: controller,
            hint: _projects.isEmpty ? 'Type a project name' : 'Pick a saved project, or type a name',
            suffix: linked
                ? Tooltip(message: 'Linked to a saved project', child: Icon(Icons.link, size: 18, color: AppTheme.success))
                : null,
            onChanged: (v) {
              _quote.project = v;
              final current = _projects.where((p) => p.id == _quote.projectId);
              if (current.isNotEmpty && current.first.name != v) setState(() => _quote.projectId = null);
            },
          ),
        ),
        optionsViewBuilder: (context, onSelected, options) => Align(
          alignment: Alignment.topLeft,
          child: Material(
            elevation: 4,
            borderRadius: BorderRadius.circular(8),
            child: SizedBox(
              width: constraints.maxWidth,
              child: ConstrainedBox(
                constraints: const BoxConstraints(maxHeight: 220),
                child: ListView(
                  padding: EdgeInsets.zero,
                  shrinkWrap: true,
                  children: [
                    for (final p in options) ListTile(dense: true, title: Text(p.name), onTap: () => onSelected(p)),
                  ],
                ),
              ),
            ),
          ),
        ),
      ),
    );
  }

  void _addCustomField([String label = '']) => setState(() => _fields.add(_CustomFieldRow(label: label)));

  void _removeCustomField(_CustomFieldRow row) {
    setState(() => _fields.remove(row));
    row.dispose();
  }

  Widget _detailsSection() {
    return Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
      if (_showSubject) ...[
        Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
          Expanded(child: TField(label: 'Subject', controller: _subject, hint: 'e.g. Scope proposal for interior fit-out')),
          const SizedBox(width: 6),
          Padding(
            padding: const EdgeInsets.only(top: 22),
            child: IconButton(
              tooltip: 'Remove subject',
              icon: Icon(Icons.close, size: 18, color: AppTheme.muted),
              onPressed: () => setState(() {
                _showSubject = false;
                _subject.clear();
              }),
            ),
          ),
        ]),
        const SizedBox(height: 10),
      ],
      for (final row in _fields) ...[
        Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
          Expanded(flex: 2, child: TField(label: 'Field name', controller: row.label, hint: 'e.g. Tender Ref')),
          const SizedBox(width: 10),
          Expanded(flex: 3, child: TField(label: 'Value', controller: row.value, hint: 'Value')),
          const SizedBox(width: 6),
          Padding(
            padding: const EdgeInsets.only(top: 22),
            child: IconButton(
              tooltip: 'Remove field',
              icon: Icon(Icons.close, size: 18, color: AppTheme.muted),
              onPressed: () => _removeCustomField(row),
            ),
          ),
        ]),
        const SizedBox(height: 10),
      ],
      Wrap(spacing: 6, runSpacing: 4, children: [
        if (!_showSubject)
          ActionChip(
            avatar: Icon(Icons.add, size: 14, color: AppTheme.muted),
            label: const Text('Add subject', style: TextStyle(fontSize: 11.5)),
            visualDensity: VisualDensity.compact,
            onPressed: () => setState(() => _showSubject = true),
          ),
        ActionChip(
          avatar: Icon(Icons.add, size: 14, color: AppTheme.muted),
          label: const Text('Add Tender/PO #', style: TextStyle(fontSize: 11.5)),
          visualDensity: VisualDensity.compact,
          onPressed: () => _addCustomField('Tender Ref'),
        ),
        ActionChip(
          avatar: Icon(Icons.add, size: 14, color: AppTheme.muted),
          label: const Text('Add field', style: TextStyle(fontSize: 11.5)),
          visualDensity: VisualDensity.compact,
          onPressed: _addCustomField,
        ),
      ]),
    ]);
  }

  Widget _notesCard() => _surface(
        child: TField(label: 'Terms & Notes for the customer', controller: _notes, lines: 3, onChanged: (v) => _quote.notes = v),
      );

  // ---------------------------------------------------------------- right panel

  Widget _taxField() {
    if (_taxRates.isEmpty) {
      return TField(
        label: 'Tax %',
        controller: _tax,
        keyboard: TextInputType.number,
        onChanged: (v) => setState(() {
          _quote.taxPercent = double.tryParse(v) ?? 0;
          _recalculate();
        }),
      );
    }
    return Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
      AppDropdownField<int>(
        label: 'Tax',
        value: _taxChoice,
        items: [
          const DropdownMenuItem(value: _noTax, child: Text('No tax')),
          for (final r in _taxRates)
            DropdownMenuItem(value: r.id ?? _noTax, child: Text('${r.name} (${r.percent.toStringAsFixed(r.percent % 1 == 0 ? 0 : 1)}%)')),
          const DropdownMenuItem(value: _customTax, child: Text('Custom rate…')),
        ],
        onChanged: (v) => setState(() => _chooseTax(v ?? _noTax)),
      ),
      if (_taxChoice == _customTax) ...[
        const SizedBox(height: 10),
        TField(
          label: 'Tax %',
          controller: _tax,
          keyboard: TextInputType.number,
          onChanged: (v) => setState(() {
            _quote.taxPercent = double.tryParse(v) ?? 0;
            _recalculate();
          }),
        ),
      ],
    ]);
  }

  Widget _datesBlock() {
    return Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
      Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
        Expanded(
          child: _lockable(DateField(
            label: 'Quote date',
            value: _quote.issueDate ?? DateTime.now(),
            onChanged: (d) => setState(() {
              _quote.issueDate = d;
              if (_selectedPreset.days != null) {
                _quote.validUntil = d.add(Duration(days: _selectedPreset.days!));
              }
            }),
          )),
        ),
        const SizedBox(width: 10),
        Expanded(
          child: DateField(
            label: 'Valid until',
            value: _quote.validUntil ?? (_quote.issueDate ?? DateTime.now()).add(const Duration(days: 15)),
            onChanged: (d) => setState(() {
              _quote.validUntil = d;
              final issue = _quote.issueDate ?? DateTime.now();
              _selectedPreset = _ValidityPreset.forDays(d.difference(issue).inDays);
            }),
          ),
        ),
      ]),
      const SizedBox(height: 8),
      Wrap(
        spacing: 6,
        runSpacing: 4,
        crossAxisAlignment: WrapCrossAlignment.center,
        children: [
          Text('Validity', style: TextStyle(fontSize: 12, fontWeight: FontWeight.w600, color: AppTheme.muted)),
          for (final preset in _ValidityPreset.values)
            ChoiceChip(
              label: Text(preset.label,
                  style: TextStyle(fontSize: 11.5, fontWeight: _selectedPreset == preset ? FontWeight.w600 : FontWeight.w500)),
              selected: _selectedPreset == preset,
              onSelected: (val) {
                if (val) _applyValidityPreset(preset);
              },
              selectedColor: AppTheme.primary.withValues(alpha: 0.12),
              labelStyle: TextStyle(color: _selectedPreset == preset ? AppTheme.primary : AppTheme.text),
              visualDensity: VisualDensity.compact,
            ),
        ],
      ),
    ]);
  }

  static const Map<String, String> _extraLabels = {
    'retention': 'Retention',
    'discount': 'Discount',
    'shipping': 'Shipping',
    'adjustment': 'Adjustment',
    'roundOff': 'Round off',
  };

  void _syncExtras() {
    if (_quote.retentionPercent > 0) _extras.add('retention');
    if (_quote.discountValue > 0) _extras.add('discount');
    if (_quote.shippingCharges > 0) _extras.add('shipping');
    if (_quote.adjustment != 0) _extras.add('adjustment');
    if (_quote.roundOff != 0) _extras.add('roundOff');
  }

  void _addExtra(String key) {
    if (key == 'retention') {
      final preset = _org == null ? 0.0 : InvoiceDefaults.fromOrganization(_org!).retentionPercent;
      _onRetentionChanged(preset > 0 ? preset : 5);
    }
    setState(() => _extras.add(key));
  }

  void _removeExtra(String key) {
    switch (key) {
      case 'retention':
        _onRetentionChanged(0);
      case 'discount':
        _quote.discountValue = 0;
        _discount.text = '0';
      case 'shipping':
        _quote.shippingCharges = 0;
        _shipping.text = '0';
      case 'adjustment':
        _quote.adjustment = 0;
        _adjustment.text = '0';
      case 'roundOff':
        _quote.roundOff = 0;
        _roundOff.text = '0';
    }
    setState(() {
      _extras.remove(key);
      _recalculate();
    });
  }

  Widget _extraEditor(String key) {
    final label = _extraLabels[key]!;
    final Widget body = switch (key) {
      'retention' => Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
          Wrap(spacing: 6, children: [
            for (final rate in const [5.0, 10.0, 15.0])
              ChoiceChip(
                label: Text('${rate.toStringAsFixed(0)}%',
                    style: TextStyle(fontSize: 11.5, fontWeight: (_quote.retentionPercent - rate).abs() < 0.01 ? FontWeight.w700 : FontWeight.w500)),
                selected: (_quote.retentionPercent - rate).abs() < 0.01,
                onSelected: (val) {
                  if (val) _onRetentionChanged(rate);
                },
                selectedColor: AppTheme.primary.withValues(alpha: 0.12),
                labelStyle: TextStyle(color: (_quote.retentionPercent - rate).abs() < 0.01 ? AppTheme.primary : AppTheme.text),
                visualDensity: VisualDensity.compact,
              ),
          ]),
          const SizedBox(height: 8),
          DateField(
            label: 'Release date',
            value: _quote.retentionReleaseDate ?? DateTime.now().add(const Duration(days: 365)),
            onChanged: (d) => setState(() => _quote.retentionReleaseDate = d),
          ),
        ]),
      'discount' => Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
          Expanded(
            flex: 2,
            child: TField(
              label: 'Discount',
              controller: _discount,
              keyboard: TextInputType.number,
              onChanged: (v) => setState(() {
                _quote.discountValue = double.tryParse(v) ?? 0;
                _recalculate();
              }),
            ),
          ),
          const SizedBox(width: 10),
          Expanded(
            child: AppDropdownField<bool>(
              label: 'Type',
              value: _quote.discountIsPercent,
              items: [
                const DropdownMenuItem(value: true, child: Text('%')),
                DropdownMenuItem(value: false, child: Text(_effectiveCurrency)),
              ],
              onChanged: (v) {
                if (v == null) return;
                setState(() {
                  _quote.discountIsPercent = v;
                  _recalculate();
                });
              },
            ),
          ),
        ]),
      'shipping' => TField(
          label: 'Shipping charges',
          controller: _shipping,
          keyboard: TextInputType.number,
          onChanged: (v) => setState(() {
            _quote.shippingCharges = double.tryParse(v) ?? 0;
            _recalculate();
          }),
        ),
      'adjustment' => TField(
          label: 'Adjustment (+/-)',
          controller: _adjustment,
          keyboard: const TextInputType.numberWithOptions(signed: true, decimal: true),
          onChanged: (v) => setState(() {
            _quote.adjustment = double.tryParse(v) ?? 0;
            _recalculate();
          }),
        ),
      _ => TField(
          label: 'Round off (+/-)',
          controller: _roundOff,
          keyboard: const TextInputType.numberWithOptions(signed: true, decimal: true),
          onChanged: (v) => setState(() {
            _quote.roundOff = double.tryParse(v) ?? 0;
            _recalculate();
          }),
        ),
    };
    return Padding(
      padding: const EdgeInsets.only(bottom: 12),
      child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
        Row(children: [
          _sectionLabel(label),
          const Spacer(),
          InkWell(
            onTap: () => _removeExtra(key),
            borderRadius: BorderRadius.circular(12),
            child: Tooltip(
              message: 'Remove ${label.toLowerCase()}',
              child: Padding(padding: const EdgeInsets.all(2), child: Icon(Icons.close, size: 16, color: AppTheme.muted)),
            ),
          ),
        ]),
        const SizedBox(height: 6),
        body,
      ]),
    );
  }

  Widget _extrasSection() {
    final inactive = [for (final key in _extraLabels.keys) if (!_extras.contains(key)) key];
    return _lockable(Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
      for (final key in _extraLabels.keys)
        if (_extras.contains(key)) _extraEditor(key),
      if (inactive.isNotEmpty)
        Wrap(spacing: 6, runSpacing: 4, children: [
          for (final key in inactive)
            ActionChip(
              avatar: Icon(Icons.add, size: 14, color: AppTheme.muted),
              label: Text('Add ${_extraLabels[key]!.toLowerCase()}', style: const TextStyle(fontSize: 11.5)),
              visualDensity: VisualDensity.compact,
              onPressed: () => _addExtra(key),
            ),
        ]),
    ]));
  }

  Widget _summaryPanel() {
    return _surface(
      child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
        _numberField(),
        const SizedBox(height: 12),
        _datesBlock(),
        const SizedBox(height: 12),
        _lockable(_taxField()),
        const SizedBox(height: 12),
        const Divider(height: 1),
        const SizedBox(height: 12),
        _extrasSection(),
        const SizedBox(height: 4),
        _totalsCard(),
        const SizedBox(height: 12),
        TField(label: 'Commercial terms', controller: _paymentTerms, lines: 2, onChanged: (v) => _quote.paymentTerms = v),
      ]),
    );
  }

  Widget _totalsCard() => ValueListenableBuilder<int>(valueListenable: _totalsRev, builder: (context, _, __) => _totalsBox());

  Widget _totalsBox() {
    final b = _b;
    return Container(
      padding: const EdgeInsets.all(16),
      decoration: BoxDecoration(
        color: AppTheme.subtle,
        borderRadius: BorderRadius.circular(10),
        border: Border.all(color: AppTheme.border),
      ),
      child: Column(children: [
        _calcRow('Subtotal', Formatters.currency(_m(b.subtotal), currency: _effectiveCurrency)),
        if (_quote.discountValue > 0)
          _calcRow(
            'Discount (${_quote.discountIsPercent ? "${_quote.discountValue.toStringAsFixed(0)}%" : Formatters.currency(_quote.discountValue, currency: _effectiveCurrency)})',
            '-${Formatters.currency(_m(b.discount), currency: _effectiveCurrency)}',
            isNegative: true,
          ),
        if (_quote.taxPercent > 0)
          _calcRow('Tax (${_quote.taxPercent.toStringAsFixed(1)}%)', '+${Formatters.currency(_m(b.tax), currency: _effectiveCurrency)}'),
        if (_quote.shippingCharges > 0)
          _calcRow('Shipping charges', '+${Formatters.currency(_quote.shippingCharges, currency: _effectiveCurrency)}'),
        if (_quote.adjustment != 0)
          _calcRow('Adjustment', '${_quote.adjustment > 0 ? "+" : ""}${Formatters.currency(_quote.adjustment, currency: _effectiveCurrency)}'),
        if (_quote.roundOff != 0)
          _calcRow('Round off', '${_quote.roundOff > 0 ? "+" : ""}${Formatters.currency(_quote.roundOff, currency: _effectiveCurrency)}'),
        const Padding(padding: EdgeInsets.symmetric(vertical: 8), child: Divider(height: 1)),
        _calcRow('Total quotation', Formatters.currency(_m(b.total), currency: _effectiveCurrency), isBold: true),
        if (_quote.retentionPercent > 0) ...[
          const SizedBox(height: 6),
          _calcRow(
            'Retention proposed (${_quote.retentionPercent.toStringAsFixed(1)}%)',
            '-${Formatters.currency(_m(b.retention), currency: _effectiveCurrency)}',
            color: const Color(0xFF8B5CF6),
          ),
          const SizedBox(height: 2),
          _calcRow('Initial net payable', Formatters.currency(_m(b.balance), currency: _effectiveCurrency),
              isBold: true, color: AppTheme.success),
        ],
      ]),
    );
  }

  List<Widget> _actionButtons({required bool compact}) {
    final busyIcon = const SizedBox(
        width: 14, height: 14, child: CircularProgressIndicator(strokeWidth: 2, color: Colors.white));
    return [
      if (compact)
        IconButton(tooltip: 'Preview', onPressed: _busy ? null : _previewPdf, icon: const Icon(Icons.remove_red_eye_outlined))
      else
        OutlinedButton.icon(
          onPressed: _busy ? null : _previewPdf,
          icon: const Icon(Icons.remove_red_eye_outlined, size: 14),
          label: const Text('Preview'),
        ),
      if (_preIssue) OutlinedButton(onPressed: _busy ? null : _save, child: const Text('Save draft')),
      if (_canIssue)
        FilledButton.icon(
          onPressed: _busy ? null : _issue,
          icon: _busy ? busyIcon : const Icon(Icons.check, size: 16),
          label: Text(_issueLabel),
        )
      else if (!_preIssue)
        FilledButton.icon(
          onPressed: _busy ? null : _saveChanges,
          icon: _busy ? busyIcon : const Icon(Icons.check, size: 16),
          label: const Text('Save changes'),
        ),
    ];
  }

  @override
  Widget build(BuildContext context) {
    _breakdownCache = null;
    final isWide = MediaQuery.of(context).size.width >= AppMobile.mediumMax;
    final totalText = ValueListenableBuilder<int>(
      valueListenable: _totalsRev,
      builder: (context, _, __) {
        final b = _b;
        return Column(
          mainAxisAlignment: MainAxisAlignment.center,
          crossAxisAlignment: isWide ? CrossAxisAlignment.end : CrossAxisAlignment.start,
          mainAxisSize: MainAxisSize.min,
          children: [
            Text(
              'Total: ${Formatters.currency(_m(b.total), currency: _effectiveCurrency)}',
              style: TextStyle(fontWeight: FontWeight.bold, color: AppTheme.text, fontSize: 13),
            ),
          ],
        );
      },
    );
    final buttons = _actionButtons(compact: !isWide);
    return _guarded(Scaffold(
      backgroundColor: AppTheme.bg,
      appBar: AppBar(
        backgroundColor: Colors.white,
        elevation: 0,
        titleSpacing: 0,
        leading: IconButton(icon: const Icon(Icons.arrow_back, size: 20), onPressed: _leave),
        title: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          mainAxisSize: MainAxisSize.min,
          children: [
            Text(
              _isNew ? 'New quote' : (_number.text.isEmpty ? 'Edit quote' : 'Quote ${_number.text}'),
              style: TextStyle(fontSize: 16, fontWeight: FontWeight.w600, color: AppTheme.text),
            ),
            ValueListenableBuilder<String>(
              valueListenable: _saveStatus,
              builder: (context, status, _) =>
                  status.isEmpty ? const SizedBox.shrink() : Text(status, style: TextStyle(fontSize: 11, color: AppTheme.muted)),
            ),
          ],
        ),
        bottom: const PreferredSize(preferredSize: Size.fromHeight(1), child: Divider(height: 1)),
        actions: !isWide
            ? null
            : [
                Padding(padding: const EdgeInsets.symmetric(horizontal: 12), child: totalText),
                if (!_isNew && auth.isAdmin) ...[
                  const SizedBox(width: 8),
                  StatusDropdown(
                    value: _status,
                    statuses: _statusDropdownOptions,
                    onChanged: (_busy || !_canChangeStatus) ? null : _changeStatus,
                  ),
                ],
                for (final b in buttons) ...[const SizedBox(width: 8), b],
                const SizedBox(width: 16),
              ],
      ),
      bottomNavigationBar: isWide
          ? null
          : DocumentActionBar(leading: totalText, actions: buttons),
      body: LayoutBuilder(builder: (context, constraints) {
        final twoPane = constraints.maxWidth >= 1000;
        final main = <Widget>[
          if (_pendingDraft != null) _restoreBanner(),
          if (_moneyLocked) _lockedBanner(),
          if (!isWide && !_isNew && auth.isAdmin) ...[
            Align(
              alignment: Alignment.centerLeft,
              child: StatusDropdown(
                value: _status,
                statuses: _statusDropdownOptions,
                onChanged: (_busy || !_canChangeStatus) ? null : _changeStatus,
              ),
            ),
            const SizedBox(height: AppSpace.sm),
          ],
          _clientCard(),
          const SizedBox(height: 14),
          _lockable(LineItemsSection(
            currencySymbol: _effectiveCurrency,
            isCustomTable: _quote.isCustomTable,
            standardTableLabel: _quote.tableLabel,
            onStandardTableLabelChanged: (val) => setState(() => _quote.tableLabel = val),
            onModeChanged: (val) => setState(() {
              _quote.isCustomTable = val;
              if (val) _quote.customTable ??= CustomTable.defaultTable(boxedTotal: true);
            }),
            getAllTables: () => [
              _quote.customTable ??= CustomTable.defaultTable(boxedTotal: true),
              ...?_quote.additionalTables,
            ],
            onTablesChanged: (list) => setState(() {
              _quote.customTable = list.first;
              _quote.additionalTables = list.length > 1 ? list.sublist(1) : null;
            }),
            items: _quote.items,
            onChanged: () => setState(() {}),
            onCellsChanged: _onCellsChanged,
          )),
          const SizedBox(height: 14),
          _notesCard(),
          if (_storageKey != null) ...[
            const SizedBox(height: 14),
            _StorageInfo(storageKey: _storageKey!),
          ],
        ];
        if (twoPane) {
          return Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
            Expanded(
              child: SingleChildScrollView(
                padding: const EdgeInsets.fromLTRB(24, 20, 12, 28),
                child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: main),
              ),
            ),
            SizedBox(
              width: 400,
              child: SingleChildScrollView(
                padding: const EdgeInsets.fromLTRB(12, 20, 24, 28),
                child: _summaryPanel(),
              ),
            ),
          ]);
        }
        return SingleChildScrollView(
          padding: EdgeInsets.fromLTRB(16, 16, 16, isWide ? 24 : AppMobile.scrollBottomClearance),
          child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
            ...main,
            const SizedBox(height: 14),
            _summaryPanel(),
          ]),
        );
      }),
    ));
  }

  Widget _calcRow(String label, String value, {bool isBold = false, bool isNegative = false, Color? color}) {
    return Padding(
      padding: const EdgeInsets.symmetric(vertical: 3),
      child: Row(
        mainAxisAlignment: MainAxisAlignment.spaceBetween,
        children: [
          Flexible(
            child: Text(
              label,
              maxLines: 1,
              overflow: TextOverflow.ellipsis,
              style: TextStyle(
                fontSize: 12.5,
                fontWeight: isBold ? FontWeight.w700 : FontWeight.w500,
                color: color ?? (isBold ? AppTheme.text : AppTheme.muted),
              ),
            ),
          ),
          const SizedBox(width: 8),
          Text(
            value,
            style: TextStyle(
              fontSize: 12.5,
              fontWeight: isBold ? FontWeight.w800 : FontWeight.w600,
              color: color ?? (isNegative ? AppTheme.danger : AppTheme.text),
              fontFeatures: const [FontFeature.tabularFigures()],
            ),
          ),
        ],
      ),
    );
  }
}

class _StorageInfo extends StatelessWidget {
  final String storageKey;
  const _StorageInfo({required this.storageKey});

  @override
  Widget build(BuildContext context) {
    return SectionCard(
      title: 'Stored PDF',
      icon: Icons.picture_as_pdf_outlined,
      subtitle: 'The quotation PDF generated and stored on the server',
      child: SelectableText(storageKey, style: TextStyle(fontSize: 12, color: AppTheme.muted)),
    );
  }
}
