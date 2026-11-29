import 'dart:convert';

import 'package:shared_preferences/shared_preferences.dart';

/// An unsaved invoice kept on this device, so a closed tab, a crash or a dropped connection cannot lose an hour of work.
class DraftEntry {
  final DateTime savedAt;

  /// The server's `updated_at` of the invoice when editing began (null for a new invoice), to tell whether it has changed since.
  final String? baseUpdatedAt;
  final Map<String, dynamic> doc;
  const DraftEntry({required this.savedAt, required this.baseUpdatedAt, required this.doc});
}

/// Reads and writes local drafts. Every failure (storage full, blocked, corrupt) is swallowed: a draft is a convenience and
/// must never get in the way of saving the invoice for real.
class DraftStore {
  DraftStore._();

  static String keyFor(int? orgId, int? documentId, {String kind = 'invoice'}) =>
      '${kind}_draft:${orgId ?? 0}:${documentId ?? 'new'}';

  static Future<void> save(String key, Map<String, dynamic> doc, {String? baseUpdatedAt, DateTime? now}) async {
    try {
      final prefs = await SharedPreferences.getInstance();
      await prefs.setString(key, jsonEncode({
        'saved_at': (now ?? DateTime.now()).toUtc().toIso8601String(),
        'base_updated_at': baseUpdatedAt,
        'doc': doc,
      }));
    } catch (_) {}
  }

  static Future<DraftEntry?> load(String key) async {
    try {
      final prefs = await SharedPreferences.getInstance();
      final raw = prefs.getString(key);
      if (raw == null) return null;
      final map = jsonDecode(raw) as Map<String, dynamic>;
      return DraftEntry(
        savedAt: DateTime.parse(map['saved_at'] as String).toLocal(),
        baseUpdatedAt: map['base_updated_at'] as String?,
        doc: Map<String, dynamic>.from(map['doc'] as Map),
      );
    } catch (_) {
      return null;
    }
  }

  static Future<void> clear(String key) async {
    try {
      final prefs = await SharedPreferences.getInstance();
      await prefs.remove(key);
    } catch (_) {}
  }
}
