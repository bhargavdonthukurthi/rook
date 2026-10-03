import 'package:intl/intl.dart';

import '../utils/money.dart';
import 'session.dart';

/// Centralized, high-precision currency and number formatting.
/// Adheres to commercial SaaS standards: never hardcodes currency symbols,
/// guarantees consistent decimal places, and provides proper spacing for multi-char currencies.
class Formatters {
  Formatters._();

  /// Resolves the effective currency symbol.
  /// Priority: Explicit argument -> Session.currency -> Fallback ('AED')
  static String resolveCurrency([String? currency]) {
    if (currency != null && currency.trim().isNotEmpty) {
      return currency.trim();
    }
    return Session.currency;
  }

  /// Returns symbol formatted with appropriate trailing whitespace.
  /// e.g. "AED " for multi-character, "$" or "₹" for single character glyphs.
  static String symbol([String? currency]) {
    final sym = resolveCurrency(currency);
    return sym.length > 1 ? '$sym ' : sym;
  }

  /// Formats an amount with currency symbol and 2 decimal places.
  /// e.g. "AED 15,395.00" or "$15,395.00"
  static String currency(num amount, {String? currency, int? decimalDigits}) {
    final sym = symbol(currency);
    final fmt = NumberFormat.currency(
      symbol: sym,
      // Unless told otherwise, show the number of decimals the currency itself has (0 for yen, 3 for dinars, 2 for most).
      decimalDigits: decimalDigits ?? exponentForCurrency(resolveCurrency(currency)),
    );
    return fmt.format(amount);
  }

  /// Formats an amount in compact representation with currency symbol.
  /// e.g. "AED 15.4K" or "$15.4K"
  static String compactCurrency(num amount, {String? currency, int decimalDigits = 1}) {
    final sym = symbol(currency);
    final fmt = NumberFormat.compactCurrency(
      symbol: sym,
      decimalDigits: decimalDigits,
    );
    return fmt.format(amount);
  }

  /// Generates a reusable NumberFormat object for table cells or loops.
  static NumberFormat moneyFormat({String? currency, int decimalDigits = 2}) {
    return NumberFormat.currency(
      symbol: symbol(currency),
      decimalDigits: decimalDigits,
    );
  }

  /// Formats a pure number with thousand separators (e.g. "15,395.00").
  static String formatNumber(num amount, {int decimalDigits = 2}) {
    final fmt = NumberFormat.currency(symbol: '', decimalDigits: decimalDigits);
    return fmt.format(amount).trim();
  }

  /// Standard date format: "Sep 26, 2026"
  static String date(DateTime? dt) {
    if (dt == null) return '';
    return DateFormat.yMMMd().format(dt);
  }

  /// Extended date format: "September 26, 2026"
  static String dateLong(DateTime? dt) {
    if (dt == null) return '';
    return DateFormat('MMMM d, yyyy').format(dt);
  }
}
