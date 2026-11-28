library;

/// Comprehensive timezone utility for STARQ.
/// All scheduling and slot rules run in Asia/Kolkata (IST = UTC +05:30).
/// All timestamps sent over the network or stored in backend are strict UTC.

class IstDateTime {
  static const Duration istOffset = Duration(hours: 5, minutes: 30);

  /// Current time in Asia/Kolkata (IST)
  static DateTime get nowIst => DateTime.now().toUtc().add(istOffset);

  /// Converts a given UTC DateTime to IST
  static DateTime toIst(DateTime dateTime) {
    return dateTime.toUtc().add(istOffset);
  }

  /// Parses slot string like "08:00 AM", "01:00 PM", "14:00" into (hour, minute) in 24h format.
  static (int, int) parseSlotTime(String slot) {
    final trimmed = slot.trim();
    final parts = trimmed.split(' ');
    if (parts.length == 2) {
      final timeParts = parts[0].split(':');
      int hour = int.tryParse(timeParts[0]) ?? 9;
      final int minute = timeParts.length > 1 ? (int.tryParse(timeParts[1]) ?? 0) : 0;
      final isPm = parts[1].toUpperCase() == 'PM';
      if (isPm && hour < 12) hour += 12;
      if (!isPm && hour == 12) hour = 0;
      return (hour, minute);
    } else {
      final timeParts = trimmed.split(':');
      final hour = int.tryParse(timeParts[0]) ?? 9;
      final minute = timeParts.length > 1 ? (int.tryParse(timeParts[1]) ?? 0) : 0;
      return (hour, minute);
    }
  }

  /// Combines a date (IST day) with a slot string into a strict UTC DateTime.
  static DateTime slotToUtc(DateTime dateInIst, String slot) {
    final (hour, minute) = parseSlotTime(slot);
    // Construct in UTC representation of IST components, then subtract 5h30m
    final utc = DateTime.utc(
      dateInIst.year,
      dateInIst.month,
      dateInIst.day,
      hour,
      minute,
    ).subtract(istOffset);
    return utc;
  }

  /// Checks whether a time slot on the given date has already elapsed.
  /// Strictly rejects past times with 0 tolerance.
  static bool isSlotInPast(DateTime? selectedDate, String slot) {
    if (selectedDate == null) return false;
    final slotUtc = slotToUtc(selectedDate, slot);
    final nowUtc = DateTime.now().toUtc();
    return slotUtc.isBefore(nowUtc) || slotUtc.isAtSameMomentAs(nowUtc);
  }

  /// Checks whether a calendar date is entirely in the past (before today in IST).
  static bool isDateInPast(DateTime date) {
    final currentIst = nowIst;
    final todayIst = DateTime(currentIst.year, currentIst.month, currentIst.day);
    final targetDate = DateTime(date.year, date.month, date.day);
    return targetDate.isBefore(todayIst);
  }
}
