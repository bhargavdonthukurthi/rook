import 'dart:convert';
import 'dart:typed_data';
import 'package:http/http.dart' as http;
import '../config.dart';

class TursoClient {
  /// Transforms `libsql://host[:port]` (or `https://host`) into the
  /// HTTP pipeline endpoint Turso expects: `https://host/v2/pipeline`.
  static Uri get _endpoint {
    var raw = Config.tursoUrl.trim();
    if (raw.startsWith('libsql://')) raw = 'https://${raw.substring(9)}';
    final u = Uri.parse(raw);
    return Uri(
      scheme: 'https',
      host: u.host,
      // Drop :443 (default https). Keep custom ports if any.
      port: (u.hasPort && u.port != 443) ? u.port : null,
      path: '/v2/pipeline',
    );
  }

  static Map<String, String> get _headers => {
        'Authorization': 'Bearer ${Config.tursoToken}',
        'Content-Type': 'application/json',
      };

  static Future<List<Map<String, dynamic>>> query(String sql,
      [List<Object?> args = const []]) async {
    final result = await _execute(sql, args);
    final cols =
        (result['cols'] as List).map((c) => c['name'] as String).toList();
    final rows = result['rows'] as List;
    return [
      for (final row in rows)
        {
          for (int i = 0; i < cols.length; i++)
            cols[i]: _parseValue((row as List)[i]),
        }
    ];
  }

  static Future<(int, int?)> execute(String sql,
      [List<Object?> args = const []]) async {
    final result = await _execute(sql, args);
    final affected = (result['affected_row_count'] as int?) ?? 0;
    final lastIdRaw = result['last_insert_rowid'];
    final lastId = lastIdRaw == null
        ? null
        : (lastIdRaw is int ? lastIdRaw : int.tryParse(lastIdRaw.toString()));
    return (affected, lastId);
  }

  /// Runs a list of statements in one HTTP round-trip. Useful for migrations.
  static Future<void> batch(List<String> statements) async {
    if (statements.isEmpty) return;
    final resp = await http.post(_endpoint,
        headers: _headers,
        body: jsonEncode({
          'requests': [
            for (final sql in statements)
              {
                'type': 'execute',
                'stmt': {'sql': sql, 'args': const []},
              },
            {'type': 'close'},
          ],
        }));
    if (resp.statusCode != 200) {
      throw Exception('Turso HTTP ${resp.statusCode}: ${resp.body}');
    }
    final body = jsonDecode(resp.body) as Map<String, dynamic>;
    final results = body['results'] as List;
    for (int i = 0; i < results.length; i++) {
      final r = results[i] as Map<String, dynamic>;
      if (r['type'] == 'error') {
        throw Exception('Turso error in batch[$i]: ${r['error']}');
      }
    }
  }

  static Future<Map<String, dynamic>> _execute(
      String sql, List<Object?> args) async {
    if (Config.tursoUrl.isEmpty || Config.tursoToken.isEmpty) {
      throw Exception('Turso not configured — fill in lib/config.dart first.');
    }
    final resp = await http.post(_endpoint,
        headers: _headers,
        body: jsonEncode({
          'requests': [
            {
              'type': 'execute',
              'stmt': {'sql': sql, 'args': args.map(_encodeArg).toList()},
            },
            {'type': 'close'},
          ],
        }));

    if (resp.statusCode != 200) {
      throw Exception('Turso HTTP ${resp.statusCode}: ${resp.body}');
    }

    final body = jsonDecode(resp.body) as Map<String, dynamic>;
    final results = body['results'] as List;
    if (results.isEmpty) throw Exception('Turso returned no results');
    final first = results.first as Map<String, dynamic>;
    if (first['type'] == 'error') {
      throw Exception('Turso error: ${first['error']}');
    }
    final response = first['response'] as Map<String, dynamic>;
    return response['result'] as Map<String, dynamic>;
  }

  static Map<String, dynamic> _encodeArg(Object? v) {
    if (v == null) return {'type': 'null', 'value': null};
    if (v is bool) return {'type': 'integer', 'value': (v ? 1 : 0).toString()};
    if (v is int) return {'type': 'integer', 'value': v.toString()};
    if (v is double) return {'type': 'float', 'value': v};
    if (v is DateTime) return {'type': 'text', 'value': v.toIso8601String()};
    if (v is Uint8List) return {'type': 'blob', 'base64': base64Encode(v)};
    return {'type': 'text', 'value': v.toString()};
  }

  static dynamic _parseValue(Map<String, dynamic> v) {
    switch (v['type']) {
      case 'null':
        return null;
      case 'integer':
        final s = v['value'] as String;
        return int.tryParse(s) ?? 0;
      case 'float':
        final val = v['value'];
        return val is num
            ? val.toDouble()
            : double.tryParse(val.toString()) ?? 0.0;
      case 'text':
        return v['value'] as String;
      case 'blob':
        final b64 = (v['base64'] ?? v['value'] ?? '') as String;
        return b64.isEmpty ? Uint8List(0) : base64Decode(b64);
      default:
        return v['value'];
    }
  }
}
