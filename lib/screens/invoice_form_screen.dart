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

enum _PaymentTermPreset {
  dueOnReceipt(0, 'Due on receipt'),
  net7(7, 'Net 7'),
  net15(15, 'Net 15'),
  net30(30, 'Net 30'),
  custom(null, 'Custom');

  final int? days;
  final String label;
  const _PaymentTermPreset(this.days, this.label);

  static _PaymentTermPreset forDays(int days) => switch (days) {
        0 => _PaymentTermPreset.dueOnReceipt,
        7 => _PaymentTermPreset.net7,
        15 => _PaymentTermPreset.net15,
        30 => _PaymentTermPreset.net30,
        _ => _PaymentTermPreset.custom,
      };
}

/// Everything the form normally fetches, supplied up front. Used by tests so the form can be built without a server.
class InvoiceFormPreload {
  final Organization? org;
  final List<Client> clients;
  final List<Project> projects;
  final List<TaxRate> taxRates;
  final DocumentTransitions? transitions;
  const InvoiceFormPreload({
    this.org,
    this.clients = const [],
    this.projects = const [],
    this.taxRates = const [],
    this.transitions,
  });
}

/// The form's calls to the server. Tests substitute a fake so the save and issue sequences can run without a network.
class InvoiceFormGateway {
  const InvoiceFormGateway();

  Future<Document> create(Document doc) => Database.createDocument(doc);
  Future<Document> update(Document doc) => Database.updateDocument(doc);
  Future<void> setStatus(int id, DocumentStatus status) => Database.updateDocumentStatus(id, status);
  Future<DocumentTransitions> transitions(int id) => Database.getDocumentTransitions(id);

  /// Renders the invoice as a PDF and stores it against the document. Returns where it was stored.
  Future<String?> storePdf(int id, Invoice invoice,
      {required String subject, required bool showSubtotal, required String currency, List<(String, String)> extraFields = const []}) async {
    final org = await Database.getOrganization() ?? Organization();
    final bytes = await PdfService.invoice(org, invoice, subject: subject, extraFields: extraFields, showSubtotal: showSubtotal, currency: currency);
    final uploaded = await Database.uploadDocumentPdf(id, bytes, '${invoice.invoiceNumber}.pdf');
    return uploaded.storageKey;
  }
}

/// One user-added field ("PO number" = "4521"): an editable label and value.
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

// Sentinels for the tax dropdown (real tax rates use their database id).
const int _noTax = -1;
const int _customTax = -2;

class InvoiceFormScreen extends StatefulWidget {
  final Document? doc;
  final Client? initialClient;
  final InvoiceFormPreload? preload;
  final InvoiceFormGateway gateway;
  // How often the form checks for unsaved changes and keeps a draft on this device.
  final Duration autosaveInterval;
  // True when this form was opened from a local draft: its content is not on the server yet.
  final bool restoredFromDraft;
  const InvoiceFormScreen({
    super.key,
    this.doc,
    this.initialClient,
    this.preload,
    this.gateway = const InvoiceFormGateway(),
    this.autosaveInterval = const Duration(seconds: 4),
    this.restoredFromDraft = false,
  });

  @override
  State<InvoiceFormScreen> createState() => _InvoiceFormScreenState();
}

class _InvoiceFormScreenState extends State<InvoiceFormScreen> {
  late final Invoice _inv;
  late final TextEditingController _number;
  late final TextEditingController _clientName;
  late final TextEditingController _clientEmail;
  late final TextEditingController _clientAddr;
  late final TextEditingController _notes;
  late final TextEditingController _tax;
  late final TextEditingController _discount;
  late final TextEditingController _shipping;
  late final TextEditingController _adjustment;
  late final TextEditingController _roundOff;
  late final TextEditingController _project;
  late final TextEditingController _paymentTerms;
  late DocumentStatus _status;
  DocumentTransitions? _transitions;

  int? _existingId;
  String? _storageKey;
  bool _busy = false;
  bool _didSave = false;
  bool _defaultsApplied = false;
  // Optional lines (retention, discount, shipping, adjustment, round off) the invoice shows; others stay behind "Add ...".
  final Set<String> _extras = {};
  // Optional details: a subject line and any number of labelled fields, added on demand like the optional lines.
  late final TextEditingController _subject;
  bool _showSubject = false;
  final List<_CustomFieldRow> _fields = [];
  final FocusNode _projectFocus = FocusNode();
  // The money breakdown is computed once and reused for everything on screen; it is dropped whenever something changes.
  MoneyBreakdown? _breakdownCache;
  // Cell edits in a big table bump this so only the totals repaint, instead of rebuilding the whole form.
  final ValueNotifier<int> _totalsRev = ValueNotifier<int>(0);

  // Unsaved-work protection: once the user interacts, a draft of the form is kept on this device every few seconds and
  // leaving with unsaved changes asks first. `_baseline` is what the server has (or the form held when editing began).
  Timer? _autosaveTimer;
  bool _touched = false;
  String? _baseline;
  String? _lastDraftSnapshot;
  DraftEntry? _pendingDraft;
  final ValueNotifier<String> _saveStatus = ValueNotifier<String>('');

  MoneyBreakdown get _b => _breakdownCache ??= _inv.breakdown;
  double _m(int minor) => fromMinor(minor, exponentForCurrency(_effectiveCurrency));

  List<Client> _clients = [];
  Client? _selectedClient;
  bool _editClientManually = false;
  List<Project> _projects = [];
  List<TaxRate> _taxRates = [];
  int _taxChoice = _noTax;
  Organization? _org;
  _PaymentTermPreset _selectedPreset = _PaymentTermPreset.net15;

  String get _effectiveCurrency =>
      _inv.currency.isNotEmpty ? _inv.currency : (_org?.currency ?? Session.currency);

  bool get _isNew => _existingId == null;
  bool get _moneyLocked => _transitions?.moneyLocked ?? false;
  bool get _preIssue => isPreIssueStatus(_status);
  // A member cannot issue; they can send a draft for approval, but not move it on once it is waiting.
  bool get _canIssue => _preIssue && (auth.isAdmin || _status != DocumentStatus.pendingApproval);
  String get _issueLabel => auth.isAdmin ? 'Save & issue' : 'Submit for approval';


  @override
  void initState() {
    super.initState();
    final doc = widget.doc;
    if (doc != null) {
      _inv = doc.toInvoice();
      _existingId = doc.id;
      _storageKey = doc.storageKey;
      _status = doc.status;
      _selectedPreset = _PaymentTermPreset.forDays(_inv.dueDate.difference(_inv.issueDate).inDays);
    } else {
      _inv = Invoice(invoiceNumber: '');
      _status = DocumentStatus.draft;
      _selectedPreset = _PaymentTermPreset.net15;
      _inv.dueDate = _inv.issueDate.add(const Duration(days: 15));
    }

    var initialTerms = _inv.paymentTerms;
    if (initialTerms.isEmpty && doc == null) {
      initialTerms = suggestedPaymentTerms(days: 15, retention: _inv.retentionPercent);
    }

    _number = TextEditingController(text: _inv.invoiceNumber);
    _clientName = TextEditingController(text: _inv.clientName);
    _clientEmail = TextEditingController(text: _inv.clientEmail);
    _clientAddr = TextEditingController(text: _inv.clientAddress);
    _notes = TextEditingController(text: _inv.notes);
    _tax = TextEditingController(text: _inv.taxPercent == 0 ? '0' : _inv.taxPercent.toString());
    _discount = TextEditingController(text: _inv.discountValue == 0 ? '0' : _inv.discountValue.toString());
    _shipping = TextEditingController(text: _inv.shippingCharges == 0 ? '0' : _inv.shippingCharges.toString());
    _adjustment = TextEditingController(text: _inv.adjustment == 0 ? '0' : _inv.adjustment.toString());
    _roundOff = TextEditingController(text: _inv.roundOff == 0 ? '0' : _inv.roundOff.toString());
    _project = TextEditingController(text: _inv.project);
    _paymentTerms = TextEditingController(text: initialTerms);
    _inv.paymentTerms = initialTerms;
    _subject = TextEditingController(text: doc?.subject ?? '');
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
      _baseline = '';        // nothing of this is on the server yet, so it counts as unsaved from the start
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

  /// Remembers the organization and, for a brand-new invoice, starts it from the organization's own defaults.
  void _useOrganization(Organization org) {
    _org = org;
    if (_inv.currency.isEmpty) _inv.currency = org.currency;
    if (widget.doc != null || _defaultsApplied) return;
    _defaultsApplied = true;
    final d = InvoiceDefaults.fromOrganization(org);
    if (_inv.bankDetails.isEmpty) _inv.bankDetails = d.bankDetails;
    _selectedPreset = _PaymentTermPreset.forDays(d.dueDays);
    _inv.dueDate = _inv.issueDate.add(Duration(days: d.dueDays));
    if (d.retentionPercent > 0) {
      _inv.retentionPercent = d.retentionPercent;
      _inv.retentionReleaseDate = _inv.issueDate.add(const Duration(days: 365));
      _extras.add('retention');
      _recalculate();
    }
    _paymentTerms.text = d.paymentTerms;
    _inv.paymentTerms = d.paymentTerms;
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

  /// Picks the tax dropdown entry that matches the invoice. A new invoice starts on the organization's default rate.
  void _syncTaxChoice() {
    if (_taxRates.isEmpty) return;
    if (widget.doc == null && _inv.taxPercent == 0) {
      final preset = _taxRates.where((r) => r.isDefault);
      if (preset.isNotEmpty) {
        _chooseTax(preset.first.id ?? _noTax);
        return;
      }
    }
    final match = _taxRates.where((r) => (r.percent - _inv.taxPercent).abs() < 0.0001);
    if (match.isNotEmpty) {
      _taxChoice = match.first.id ?? _noTax;
    } else {
      _taxChoice = _inv.taxPercent == 0 ? _noTax : _customTax;
    }
  }

  void _chooseTax(int choice) {
    _taxChoice = choice;
    if (choice == _noTax) {
      _inv.taxPercent = 0;
      _tax.text = '0';
    } else if (choice != _customTax) {
      final rate = _taxRates.firstWhere((r) => r.id == choice);
      _inv.taxPercent = rate.percent;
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
      _inv.clientName = c.name;
      _inv.clientEmail = c.email;
      _inv.clientAddress = c.address;
    }
  }

  // ---------------------------------------------------------------- calculations

  void _recalculate() {
    _breakdownCache = null;
    final b = _b;
    _inv.retentionAmount = _m(b.retention);
    _inv.balanceDue = _m(b.balance);
  }

  /// A cell of the custom table was edited: refresh the money, and only the money.
  void _onCellsChanged() {
    _recalculate();
    _totalsRev.value++;
  }

  void _applyPaymentTermPreset(_PaymentTermPreset preset) {
    setState(() {
      _selectedPreset = preset;
      if (preset.days != null) {
        _inv.dueDate = _inv.issueDate.add(Duration(days: preset.days!));
        _paymentTerms.text = suggestedPaymentTerms(days: preset.days!, retention: _inv.retentionPercent);
        _inv.paymentTerms = _paymentTerms.text;
      }
    });
  }

  void _onRetentionChanged(double percent) {
    setState(() {
      _inv.retentionPercent = percent;
      _recalculate();
      if (percent > 0 && _inv.retentionReleaseDate == null) {
        _inv.retentionReleaseDate = _inv.issueDate.add(const Duration(days: 365));
      }
      if (_selectedPreset.days != null) {
        _paymentTerms.text = suggestedPaymentTerms(days: _selectedPreset.days!, retention: percent);
        _inv.paymentTerms = _paymentTerms.text;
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
        projectId: _inv.projectId,
        kind: 'invoice',
        // Blank for a new invoice: the server numbers it from the organization's prefix and counter.
        reference: _number.text.trim(),
        clientName: _clientName.text.trim(),
        clientEmail: _clientEmail.text.trim(),
        clientAddress: _clientAddr.text.trim(),
        status: _status,
        issueDate: _inv.issueDate,
        dueDate: _inv.dueDate,
        notes: _notes.text.trim(),
        taxPercent: _inv.taxPercent,
        items: _inv.items.where((it) => it.description.trim().isNotEmpty || it.unitPrice > 0).toList(),
        storageKey: _storageKey,
        project: _project.text.trim(),
        paymentTerms: _paymentTerms.text.trim(),
        bankDetails: _inv.bankDetails,
        pdfLayout: _inv.pdfLayout,
        subject: _subject.text.trim(),
        salutation: widget.doc?.salutation ?? (widget.doc?.metaJson['salutation'] as String? ?? ''),
        showSubtotal: widget.doc?.showSubtotal ?? true,
        metaJson: {
          ...?widget.doc?.metaJson,
          if (_selectedClient != null) 'client_display_name': _selectedClient!.displayName,
          'currency': _effectiveCurrency,
          'table_label': _inv.tableLabel,
          'custom_fields': [for (final (label, value) in _pdfExtraFields) {'label': label, 'value': value}],
        },
        isCustomTable: _inv.isCustomTable,
        customTable: _inv.customTable,
        additionalTables: _inv.additionalTables,
        retentionPercent: _inv.retentionPercent,
        retentionAmount: _m(_b.retention),
        retentionReleaseDate: _inv.retentionReleaseDate,
        retentionStatus: _inv.retentionStatus,
        discountValue: _inv.discountValue,
        discountIsPercent: _inv.discountIsPercent,
        shippingCharges: _inv.shippingCharges,
        adjustment: _inv.adjustment,
        roundOff: _inv.roundOff,
        currencyCode: widget.doc?.currencyCode ?? '',
      );

  // ---------------------------------------------------------------- local draft and unsaved-changes guard

  String get _draftKey => DraftStore.keyFor(Session.orgId, _existingId);

  String _clock(DateTime t) => '${t.hour.toString().padLeft(2, '0')}:${t.minute.toString().padLeft(2, '0')}';

  String _snapshot() {
    _breakdownCache = null;
    return jsonEncode(_buildDocument().toDraftJson());
  }

  bool get _hasUnsavedChanges => _touched && _snapshot() != _baseline;

  /// Called on the first click or key press in the form: remember what the form held just before the user changed anything.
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
        DraftStore.clear(_draftKey);           // the user undid their edits: nothing to keep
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
        builder: (_) => InvoiceFormScreen(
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

  /// Back arrow, browser back and the system back gesture all come here.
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

  /// Ctrl+S (or Cmd+S): save without leaving the form.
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
            '${changedSince ? ' This invoice has been changed since then, so restoring will replace those newer changes.' : ''}',
            style: TextStyle(fontSize: 13, color: AppTheme.text),
          ),
        ),
        const SizedBox(width: 10),
        TextButton(onPressed: _discardDraft, child: const Text('Discard')),
        FilledButton(onPressed: _restoreDraft, child: const Text('Restore')),
      ]),
    );
  }

  /// The labelled fields to print and save: only rows that have both a label and a value.
  List<(String, String)> get _pdfExtraFields => [
        for (final f in _fields)
          if (f.label.text.trim().isNotEmpty && f.value.text.trim().isNotEmpty) (f.label.text.trim(), f.value.text.trim()),
      ];

  /// Creates or updates the invoice and adopts the number the server assigned.
  Future<Document> _persist() async {
    final doc = _buildDoc();
    final saved = _existingId == null ? await widget.gateway.create(doc) : await widget.gateway.update(doc);
    _existingId = saved.id;
    if (widget.doc != null) widget.doc!.id = saved.id;
    if (saved.reference.isNotEmpty) {
      _number.text = saved.reference;
      _inv.invoiceNumber = saved.reference;
    }
    _didSave = true;
    _baseline = _snapshot();
    _lastDraftSnapshot = null;
    // Housekeeping only: never let local storage hold up (or fail) a real save.
    unawaited(DraftStore.clear(DraftStore.keyFor(Session.orgId, null)));
    unawaited(DraftStore.clear(_draftKey));
    _saveStatus.value = 'Saved ${_clock(DateTime.now())}';
    return saved;
  }

  Future<void> _save() async {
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

  /// Saves, then really moves the invoice to its issued state (or to "pending approval" for people who cannot issue).
  Future<void> _issue() async {
    final target = issueTargetStatus(isAdmin: auth.isAdmin);
    final issuing = target == DocumentStatus.approved;
    final ok = await _confirm(
      title: issuing ? 'Issue this invoice?' : 'Send for approval?',
      body: issuing
          ? 'Once issued, the client, items, amounts and tax can no longer be changed, and payments can be recorded. '
              'To correct a mistake you void the invoice and create a new one.'
          : 'An owner or admin will review and issue it. You can keep editing until then.',
      action: issuing ? 'Issue' : 'Send',
    );
    if (!ok || !mounted) return;
    setState(() => _busy = true);
    try {
      final saved = await _persist();
      await widget.gateway.setStatus(saved.id!, target);
      _status = target;
      if (issuing) await _uploadPdf();
      if (!mounted) return;
      showSnack(context, issuing ? 'Invoice ${_number.text} issued' : 'Invoice ${_number.text} sent for approval');
      Navigator.pop(context, true);
    } catch (e) {
      if (mounted) showSnack(context, 'Error: $e');
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  /// Saves edits to an invoice that has already been issued (notes, due date, terms; amounts are locked by the server).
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
      _inv,
      subject: _subject.text.trim(),
      showSubtotal: widget.doc?.showSubtotal ?? true,
      currency: _effectiveCurrency,
      extraFields: _pdfExtraFields,
    ) ?? _storageKey;
  }

  // ---------------------------------------------------------------- status, void, duplicate

  /// The current status plus whatever the server allows next. (`DropdownButton`, which `StatusDropdown` wraps, asserts
  /// its `value` is one of its items, so the current status must always be in the list.)
  List<DocumentStatus> get _statusDropdownOptions => [
        _status,
        ...(_transitions?.allowed ?? const <DocumentStatus>[]).where((s) => s != _status),
      ];

  bool get _canChangeStatus => (_transitions?.allowed ?? const <DocumentStatus>[]).isNotEmpty;

  Future<void> _changeStatus(DocumentStatus s) async {
    if (_existingId == null) {
      showSnack(context, 'Save the invoice first before changing status');
      return;
    }
    if (s == DocumentStatus.voided &&
        !await _confirm(
          title: 'Void this invoice?',
          body: 'A voided invoice stays on record but no longer counts as money owed, and it cannot be reopened. '
              'You can create a corrected invoice from it afterwards.',
          action: 'Void invoice',
          danger: true,
        )) {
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
      MaterialPageRoute(builder: (_) => InvoiceFormScreen(doc: copy), fullscreenDialog: true),
    );
  }

  // ---------------------------------------------------------------- preview

  Future<void> _previewPdf() async {
    setState(() => _busy = true);
    try {
      final org = await Database.getOrganization() ?? Organization();
      if (!mounted) return;
      final previewNumber = _inv.invoiceNumber.isEmpty ? 'DRAFT' : _inv.invoiceNumber;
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
                  build: (format) async {
                    final original = _inv.invoiceNumber;
                    _inv.invoiceNumber = previewNumber;
                    try {
                      return await PdfService.invoice(
                        org,
                        _inv,
                        subject: _subject.text.trim(),
                        extraFields: _pdfExtraFields,
                        showSubtotal: widget.doc?.showSubtotal ?? true,
                        pageFormat: format,
                      );
                    } finally {
                      _inv.invoiceNumber = original;
                    }
                  },
                  allowPrinting: true,
                  allowSharing: true,
                  canChangePageFormat: false,
                  canChangeOrientation: true,
                  initialPageFormat:
                      (_inv.customTable?.orientation == 'landscape') ? PdfPageFormat.a4.landscape : PdfPageFormat.a4,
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

  // ---------------------------------------------------------------- build

  /// Fields the server refuses to change once an invoice is issued are shown dimmed and cannot be edited.
  Widget _lockable(Widget child) =>
      _moneyLocked ? Opacity(opacity: 0.55, child: IgnorePointer(child: child)) : child;

  Widget _lockedBanner() {
    final canVoid = (_transitions?.allowed ?? const <DocumentStatus>[]).contains(DocumentStatus.voided);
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
              child: Text('This invoice has been issued',
                  style: TextStyle(fontWeight: FontWeight.w700, color: AppTheme.text)),
            ),
          ]),
          const SizedBox(height: 6),
          Text(
            'The client, items, tax and amounts can no longer be changed. You can still edit the due date, payment terms and '
            'notes. To correct an amount, void this invoice and create a new one.',
            style: TextStyle(fontSize: 12.5, height: 1.4, color: AppTheme.muted),
          ),
          const SizedBox(height: 10),
          Wrap(spacing: 8, runSpacing: 8, children: [
            if (canVoid)
              OutlinedButton.icon(
                onPressed: _busy ? null : () => _changeStatus(DocumentStatus.voided),
                icon: Icon(Icons.block, size: 16, color: AppTheme.danger),
                label: Text('Void invoice', style: TextStyle(color: AppTheme.danger)),
              ),
            OutlinedButton.icon(
              onPressed: _busy ? null : _duplicateAsNewDraft,
              icon: const Icon(Icons.copy_all_outlined, size: 16),
              label: const Text('Duplicate as new draft'),
            ),
          ]),
        ],
      ),
    );
  }

  Widget _numberField() => TField(
        label: 'Invoice number',
        controller: _number,
        readOnly: true,
        hint: _isNew ? 'Assigned when you save' : null,
      );

  /// A flat, bordered surface: the form uses these instead of titled, shadowed cards so more fits on screen.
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

  /// Who the invoice is for, and (optionally) which project, side by side on a wide screen.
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
            if (_clientEmail.text.isNotEmpty) Text(_clientEmail.text, style: TextStyle(fontSize: 12.5, color: AppTheme.muted)),
            if (_clientAddr.text.isNotEmpty) Text(_clientAddr.text, style: TextStyle(fontSize: 12.5, color: AppTheme.muted)),
          ]),
        ),
        Align(
          alignment: Alignment.centerLeft,
          child: TextButton(
            onPressed: () => setState(() => _editClientManually = true),
            child: const Text('Edit these details for this invoice'),
          ),
        ),
      ] else ...[
        TField(label: 'Client name', controller: _clientName, onChanged: (v) => _inv.clientName = v),
        const SizedBox(height: 10),
        Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
          Expanded(
            child: TField(
              label: 'Client email',
              controller: _clientEmail,
              keyboard: TextInputType.emailAddress,
              onChanged: (v) => _inv.clientEmail = v,
            ),
          ),
          const SizedBox(width: 10),
          Expanded(
            child: TField(
              label: 'Address',
              controller: _clientAddr,
              lines: 2,
              keyboard: TextInputType.multiline,
              onChanged: (v) => _inv.clientAddress = v,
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
        _sectionLabel('Bill to'),
        const SizedBox(height: 10),
        // Who and which project are locked once the invoice is issued; the details below stay editable.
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

  /// One field for the project: pick a saved project to link the invoice to it, or just type a name to print on the invoice.
  Widget _projectField() {
    final linked = _inv.projectId != null && _projects.any((p) => p.id == _inv.projectId);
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
          _inv.projectId = p.id;
          _inv.project = p.name;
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
              _inv.project = v;
              final current = _projects.where((p) => p.id == _inv.projectId);
              // Typing something different from the linked project's name turns it back into a plain label.
              if (current.isNotEmpty && current.first.name != v) setState(() => _inv.projectId = null);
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

  // ---------------------------------------------------------------- optional details (subject, labelled fields)

  void _addCustomField([String label = '']) => setState(() => _fields.add(_CustomFieldRow(label: label)));

  void _removeCustomField(_CustomFieldRow row) {
    setState(() => _fields.remove(row));
    row.dispose();
  }

  /// A subject line and any labelled fields ("PO number", "Site", ...), shown only once added. They print on the PDF under the project.
  Widget _detailsSection() {
    return Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
      if (_showSubject) ...[
        Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
          Expanded(child: TField(label: 'Subject', controller: _subject, hint: 'e.g. Progress billing for Tower A, phase 2')),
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
          Expanded(flex: 2, child: TField(label: 'Field name', controller: row.label, hint: 'e.g. PO number')),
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
          label: const Text('Add PO number', style: TextStyle(fontSize: 11.5)),
          visualDensity: VisualDensity.compact,
          onPressed: () => _addCustomField('PO number'),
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
        child: TField(label: 'Notes for the client', controller: _notes, lines: 3, onChanged: (v) => _inv.notes = v),
      );

  // ---------------------------------------------------------------- right panel

  Widget _taxField() {
    if (_taxRates.isEmpty) {
      return TField(
        label: 'Tax %',
        controller: _tax,
        keyboard: TextInputType.number,
        onChanged: (v) => setState(() {
          _inv.taxPercent = double.tryParse(v) ?? 0;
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
            _inv.taxPercent = double.tryParse(v) ?? 0;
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
            label: 'Issue date',
            value: _inv.issueDate,
            onChanged: (d) => setState(() {
              _inv.issueDate = d;
              if (_selectedPreset.days != null) _inv.dueDate = d.add(Duration(days: _selectedPreset.days!));
            }),
          )),
        ),
        const SizedBox(width: 10),
        Expanded(
          child: DateField(
            label: 'Due date',
            value: _inv.dueDate,
            onChanged: (d) => setState(() {
              _inv.dueDate = d;
              _selectedPreset = _PaymentTermPreset.forDays(d.difference(_inv.issueDate).inDays);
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
          Text('Terms', style: TextStyle(fontSize: 12, fontWeight: FontWeight.w600, color: AppTheme.muted)),
          for (final preset in _PaymentTermPreset.values)
            ChoiceChip(
              label: Text(preset.label,
                  style: TextStyle(fontSize: 11.5, fontWeight: _selectedPreset == preset ? FontWeight.w600 : FontWeight.w500)),
              selected: _selectedPreset == preset,
              onSelected: (val) {
                if (val) _applyPaymentTermPreset(preset);
              },
              selectedColor: AppTheme.primary.withValues(alpha: 0.12),
              labelStyle: TextStyle(color: _selectedPreset == preset ? AppTheme.primary : AppTheme.text),
              visualDensity: VisualDensity.compact,
            ),
        ],
      ),
    ]);
  }

  // Optional lines (retention, discount, shipping, ...) appear only once the user adds them, so the common invoice stays short.
  static const Map<String, String> _extraLabels = {
    'retention': 'Retention',
    'discount': 'Discount',
    'shipping': 'Shipping',
    'adjustment': 'Adjustment',
    'roundOff': 'Round off',
  };

  void _syncExtras() {
    if (_inv.retentionPercent > 0) _extras.add('retention');
    if (_inv.discountValue > 0) _extras.add('discount');
    if (_inv.shippingCharges > 0) _extras.add('shipping');
    if (_inv.adjustment != 0) _extras.add('adjustment');
    if (_inv.roundOff != 0) _extras.add('roundOff');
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
        _inv.discountValue = 0;
        _discount.text = '0';
      case 'shipping':
        _inv.shippingCharges = 0;
        _shipping.text = '0';
      case 'adjustment':
        _inv.adjustment = 0;
        _adjustment.text = '0';
      case 'roundOff':
        _inv.roundOff = 0;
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
                    style: TextStyle(fontSize: 11.5, fontWeight: (_inv.retentionPercent - rate).abs() < 0.01 ? FontWeight.w700 : FontWeight.w500)),
                selected: (_inv.retentionPercent - rate).abs() < 0.01,
                onSelected: (val) {
                  if (val) _onRetentionChanged(rate);
                },
                selectedColor: AppTheme.primary.withValues(alpha: 0.12),
                labelStyle: TextStyle(color: (_inv.retentionPercent - rate).abs() < 0.01 ? AppTheme.primary : AppTheme.text),
                visualDensity: VisualDensity.compact,
              ),
          ]),
          const SizedBox(height: 8),
          DateField(
            label: 'Release date',
            value: _inv.retentionReleaseDate ?? DateTime.now().add(const Duration(days: 365)),
            onChanged: (d) => setState(() => _inv.retentionReleaseDate = d),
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
                _inv.discountValue = double.tryParse(v) ?? 0;
                _recalculate();
              }),
            ),
          ),
          const SizedBox(width: 10),
          Expanded(
            child: AppDropdownField<bool>(
              label: 'Type',
              value: _inv.discountIsPercent,
              items: [
                const DropdownMenuItem(value: true, child: Text('%')),
                DropdownMenuItem(value: false, child: Text(_effectiveCurrency)),
              ],
              onChanged: (v) {
                if (v == null) return;
                setState(() {
                  _inv.discountIsPercent = v;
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
            _inv.shippingCharges = double.tryParse(v) ?? 0;
            _recalculate();
          }),
        ),
      'adjustment' => TField(
          label: 'Adjustment (+/-)',
          controller: _adjustment,
          keyboard: const TextInputType.numberWithOptions(signed: true, decimal: true),
          onChanged: (v) => setState(() {
            _inv.adjustment = double.tryParse(v) ?? 0;
            _recalculate();
          }),
        ),
      _ => TField(
          label: 'Round off (+/-)',
          controller: _roundOff,
          keyboard: const TextInputType.numberWithOptions(signed: true, decimal: true),
          onChanged: (v) => setState(() {
            _inv.roundOff = double.tryParse(v) ?? 0;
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

  /// Everything that sets the invoice's terms and money, in one column beside the items: number, dates, tax, extras, totals.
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
        TField(label: 'Payment terms', controller: _paymentTerms, lines: 2, onChanged: (v) => _inv.paymentTerms = v),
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
        if (_inv.discountValue > 0)
          _calcRow(
            'Discount (${_inv.discountIsPercent ? "${_inv.discountValue.toStringAsFixed(0)}%" : Formatters.currency(_inv.discountValue, currency: _effectiveCurrency)})',
            '-${Formatters.currency(_m(b.discount), currency: _effectiveCurrency)}',
            isNegative: true,
          ),
        if (_inv.taxPercent > 0)
          _calcRow('Tax (${_inv.taxPercent.toStringAsFixed(1)}%)', '+${Formatters.currency(_m(b.tax), currency: _effectiveCurrency)}'),
        if (_inv.shippingCharges > 0)
          _calcRow('Shipping charges', '+${Formatters.currency(_inv.shippingCharges, currency: _effectiveCurrency)}'),
        if (_inv.adjustment != 0)
          _calcRow('Adjustment', '${_inv.adjustment > 0 ? "+" : ""}${Formatters.currency(_inv.adjustment, currency: _effectiveCurrency)}'),
        if (_inv.roundOff != 0)
          _calcRow('Round off', '${_inv.roundOff > 0 ? "+" : ""}${Formatters.currency(_inv.roundOff, currency: _effectiveCurrency)}'),
        const Padding(padding: EdgeInsets.symmetric(vertical: 8), child: Divider(height: 1)),
        _calcRow('Grand total', Formatters.currency(_m(b.total), currency: _effectiveCurrency), isBold: true),
        if (_inv.retentionPercent > 0) ...[
          const SizedBox(height: 6),
          _calcRow(
            'Retention held (${_inv.retentionPercent.toStringAsFixed(1)}%)',
            '-${Formatters.currency(_m(b.retention), currency: _effectiveCurrency)}',
            color: const Color(0xFF8B5CF6),
          ),
          const SizedBox(height: 2),
          _calcRow('Payable now', Formatters.currency(_m(b.balance), currency: _effectiveCurrency),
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
            if (_inv.retentionPercent > 0)
              Text(
                'Net due: ${Formatters.currency(_m(b.balance), currency: _effectiveCurrency)}',
                style: TextStyle(color: AppTheme.success, fontSize: 10, fontWeight: FontWeight.w600),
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
              _isNew ? 'New invoice' : (_number.text.isEmpty ? 'Edit invoice' : 'Invoice ${_number.text}'),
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
        // Wide: the work (client, items, notes) on the left, the terms and money in a fixed panel on the right.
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
            isCustomTable: _inv.isCustomTable,
            standardTableLabel: _inv.tableLabel,
            onStandardTableLabelChanged: (val) => setState(() => _inv.tableLabel = val),
            onModeChanged: (val) => setState(() {
              _inv.isCustomTable = val;
              if (val) _inv.customTable ??= CustomTable.defaultTable(boxedTotal: true);
            }),
            getAllTables: () => [
              _inv.customTable ??= CustomTable.defaultTable(boxedTotal: true),
              ...?_inv.additionalTables,
            ],
            onTablesChanged: (list) => setState(() {
              _inv.customTable = list.first;
              _inv.additionalTables = list.length > 1 ? list.sublist(1) : null;
            }),
            items: _inv.items,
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
      child: Row(children: [
        Icon(Icons.cloud_done_outlined, size: 18, color: AppTheme.success),
        const SizedBox(width: 10),
        Expanded(
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Text('Stored in Oracle Object Storage',
                  style: TextStyle(fontSize: 13, fontWeight: FontWeight.w600, color: AppTheme.success)),
              const SizedBox(height: 2),
              Text(storageKey,
                  style: TextStyle(fontSize: 11, color: AppTheme.muted), maxLines: 1, overflow: TextOverflow.ellipsis),
            ],
          ),
        ),
      ]),
    );
  }
}
