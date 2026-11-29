// Money as integers in minor units. A line-for-line mirror of
// backend/app/money.py (ARCHITECTURE.md §10.3): the shared cases in
// test/fixtures/money_cases.json are run against both, so the app and the
// server agree to the last unit. Change one, regenerate the fixtures
// (python backend/scripts/generate_money_fixtures.py), and fix the other.

const Map<String, int> currencyExponents = {
  'INR': 2, 'USD': 2, 'EUR': 2, 'GBP': 2, 'AED': 2, 'SAR': 2, 'QAR': 2, 'CAD': 2, 'AUD': 2, 'SGD': 2, 'CHF': 2,
  'ZAR': 2, 'EGP': 2, 'PKR': 2, 'BDT': 2, 'LKR': 2, 'NPR': 2,
  'JPY': 0, 'KRW': 0, 'VND': 0,
  'KWD': 3, 'BHD': 3, 'OMR': 3,
};

const Map<String, String> currencySymbols = {
  '₹': 'INR', 'Rs': 'INR', 'Rs.': 'INR', r'$': 'USD', '€': 'EUR', '£': 'GBP', '¥': 'JPY', 'د.إ': 'AED', 'ر.س': 'SAR',
};

/// An ISO code for a symbol or code, or null if it cannot be understood.
String? normalizeCurrency(String? value) {
  if (value == null || value.isEmpty) return null;
  final text = value.trim();
  if (text.isEmpty) return null;
  final symbol = currencySymbols[text];
  if (symbol != null) return symbol;
  final upper = text.toUpperCase();
  if (currencyExponents.containsKey(upper)) return upper;
  if (upper.length == 3 && RegExp(r'^[A-Z]{3}$').hasMatch(upper)) return upper;
  return null;
}

int currencyExponent(String? code) => currencyExponents[code ?? ''] ?? 2;

/// The decimals a symbol or code implies (a blank or unknown currency uses 2).
int exponentForCurrency(String? symbolOrCode) => currencyExponent(normalizeCurrency(symbolOrCode));

const List<int> _scales = [1, 10, 100, 1000];

/// Major -> minor units, half away from zero.
int toMinor(double value, int exponent) {
  final sign = value < 0 ? -1 : 1;
  return sign * (value.abs() * _scales[exponent] + 0.5 + 1e-9).floor();
}

double fromMinor(int minor, int exponent) => minor / _scales[exponent];

/// A percentage in thousandths of a percent (7.5% -> 7500).
int pctMilli(double percent) {
  final sign = percent < 0 ? -1 : 1;
  return sign * (percent.abs() * 1000 + 0.5 + 1e-9).floor();
}

/// `percent`% of an amount in exact integer math, half away from zero.
/// BigInt so that Flutter web (where int is a double) stays exact too.
int percentOf(int baseMinor, double percent) {
  final numerator = BigInt.from(baseMinor) * BigInt.from(pctMilli(percent));
  final half = BigInt.from(50000);
  final divisor = BigInt.from(100000);
  if (numerator.isNegative) return -((-numerator + half) ~/ divisor).toInt();
  return ((numerator + half) ~/ divisor).toInt();
}

int lineTotalMinor(String itemType, double quantity, double unitPrice, int exponent) {
  if (itemType == 'descriptionOnly') return 0;
  if (itemType == 'flatFee') return toMinor(unitPrice, exponent);
  return toMinor(quantity * unitPrice, exponent);
}

class MoneyBreakdown {
  final int subtotal, discount, net, tax, shipping, adjustment, roundOff, total, retention, balance;
  const MoneyBreakdown({
    required this.subtotal,
    required this.discount,
    required this.net,
    required this.tax,
    required this.shipping,
    required this.adjustment,
    required this.roundOff,
    required this.total,
    required this.retention,
    required this.balance,
  });
}

MoneyBreakdown computeBreakdown(
  int subtotalMinor,
  int exponent, {
  required double discountValue,
  required bool discountIsPercent,
  required double taxPercent,
  required double shippingCharges,
  required double adjustment,
  required double roundOff,
  required double retentionPercent,
}) {
  final discount =
      discountIsPercent ? percentOf(subtotalMinor, discountValue) : toMinor(discountValue, exponent);
  final net = subtotalMinor - discount;
  final tax = percentOf(net, taxPercent);
  final shipping = toMinor(shippingCharges, exponent);
  final adjust = toMinor(adjustment, exponent);
  final rounding = toMinor(roundOff, exponent);
  final total = net + tax + shipping + adjust + rounding;
  final retention = percentOf(total, retentionPercent);
  return MoneyBreakdown(
    subtotal: subtotalMinor,
    discount: discount,
    net: net,
    tax: tax,
    shipping: shipping,
    adjustment: adjust,
    roundOff: rounding,
    total: total,
    retention: retention,
    balance: total - retention,
  );
}

/// The symbol to show for a currency code (the reverse of [currencySymbols]); codes without a common symbol display as the code.
String symbolForCode(String? code) {
  switch ((code ?? '').toUpperCase()) {
    case 'INR':
      return '₹';
    case 'USD':
      return r'$';
    case 'EUR':
      return '€';
    case 'GBP':
      return '£';
    case 'JPY':
      return '¥';
    default:
      return (code ?? '').toUpperCase();
  }
}
