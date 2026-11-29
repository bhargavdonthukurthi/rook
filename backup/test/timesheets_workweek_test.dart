import 'package:flutter_test/flutter_test.dart';

void main() {
  group('Dynamic Workweek & Standard Hours Math', () {
    int calculateWorkingDays(double stdHoursPerDay, double stdHoursPerWeek) {
      if (stdHoursPerDay <= 0) return 5;
      final days = (stdHoursPerWeek / stdHoursPerDay).round();
      return days.clamp(1, 7);
    }

    String quickFillLabel(double stdHoursPerDay, double stdHoursPerWeek) {
      final dayNames = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
      final count = calculateWorkingDays(stdHoursPerDay, stdHoursPerWeek);
      final hoursStr = stdHoursPerDay % 1 == 0
          ? stdHoursPerDay.toInt().toString()
          : stdHoursPerDay.toString();
      if (count == 1) return '${hoursStr}h Mon';
      final endDay = dayNames[count - 1];
      return '${hoursStr}h Mon–$endDay';
    }

    bool isNonWorkingDay(int dayIndex, int standardWorkingDays) {
      return dayIndex >= standardWorkingDays;
    }

    Map<String, double> computeHours({
      required List<double> dailyHours,
      required double dailyThreshold,
      required double weeklyThreshold,
    }) {
      final workingDays = calculateWorkingDays(dailyThreshold, weeklyThreshold);
      double total = 0.0;
      double dailyOt = 0.0;

      for (int i = 0; i < 7; i++) {
        final d = dailyHours[i];
        total += d;
        if (isNonWorkingDay(i, workingDays)) {
          dailyOt += d; // Rest day is 100% overtime
        } else if (d > dailyThreshold) {
          dailyOt += (d - dailyThreshold);
        }
      }

      final regularFromDaily = total - dailyOt;
      double totalOt = dailyOt;
      if (weeklyThreshold > 0 && regularFromDaily > weeklyThreshold) {
        totalOt += (regularFromDaily - weeklyThreshold);
      }
      final regular = total - totalOt;
      return {'total': total, 'regular': regular, 'overtime': totalOt};
    }

    test('48h standard workweek considers Saturday as a regular working day', () {
      final workingDays = calculateWorkingDays(8.0, 48.0);
      expect(workingDays, equals(6));
      expect(quickFillLabel(8.0, 48.0), equals('8h Mon–Sat'));

      // Monday through Saturday are working days (0 to 5)
      for (int i = 0; i <= 5; i++) {
        expect(isNonWorkingDay(i, workingDays), isFalse);
      }
      // Sunday is rest day (6)
      expect(isNonWorkingDay(6, workingDays), isTrue);
    });

    test('40h standard workweek considers Saturday as a non-working day', () {
      final workingDays = calculateWorkingDays(8.0, 40.0);
      expect(workingDays, equals(5));
      expect(quickFillLabel(8.0, 40.0), equals('8h Mon–Fri'));

      for (int i = 0; i <= 4; i++) {
        expect(isNonWorkingDay(i, workingDays), isFalse);
      }
      expect(isNonWorkingDay(5, workingDays), isTrue); // Sat is weekend
      expect(isNonWorkingDay(6, workingDays), isTrue); // Sun is weekend
    });

    test('Overtime breakdown with 48h workweek and daily overtime matches user case', () {
      // User worked: Mon 8h, Tue 9h, Wed 8h, Thu 8h, Fri 8h, Sat 9h, Sun 0h = 50h total
      final res = computeHours(
        dailyHours: [8.0, 9.0, 8.0, 8.0, 8.0, 9.0, 0.0],
        dailyThreshold: 8.0,
        weeklyThreshold: 48.0,
      );

      expect(res['total'], equals(50.0));
      expect(res['regular'], equals(48.0));
      expect(res['overtime'], equals(2.0)); // 1h Tue + 1h Sat
    });

    test('Sunday work on 48h workweek is counted as overtime', () {
      // Mon-Sat: 8h each (48h total) + Sun 4h = 52h total
      final res = computeHours(
        dailyHours: [8.0, 8.0, 8.0, 8.0, 8.0, 8.0, 4.0],
        dailyThreshold: 8.0,
        weeklyThreshold: 48.0,
      );

      expect(res['total'], equals(52.0));
      expect(res['regular'], equals(48.0));
      expect(res['overtime'], equals(4.0));
    });
  });
}
