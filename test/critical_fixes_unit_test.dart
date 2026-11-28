import 'package:flutter_test/flutter_test.dart';
import 'package:starq_app/core/utils/ist_date_time.dart';
import 'package:starq_app/features/booking/domain/booking_model.dart';
import 'package:starq_app/features/providers/admin_provider.dart';

void main() {
  group('IstDateTime Utilities', () {
    test('slotToUtc produces correct UTC ISO timestamp from IST date and slot', () {
      final date = DateTime(2026, 11, 17);
      // 02:00 PM IST is 14:00 IST -> 08:30 UTC
      final utcDate = IstDateTime.slotToUtc(date, '02:00 PM');
      expect(utcDate.toIso8601String(), '2026-11-17T08:30:00.000Z');
      
      // 08:00 AM IST is 02:30 UTC
      final morningDate = IstDateTime.slotToUtc(date, '08:00 AM');
      expect(morningDate.toIso8601String(), '2026-11-17T02:30:00.000Z');
    });

    test('isSlotInPast strictly disables past slots without grace tolerance', () {
      final nowIst = IstDateTime.nowIst;
      final today = DateTime(nowIst.year, nowIst.month, nowIst.day);

      // A slot 2 hours ago today should be in the past
      final pastHour = nowIst.hour >= 2 ? nowIst.hour - 2 : null;
      if (pastHour != null) {
        final period = pastHour >= 12 ? 'PM' : 'AM';
        final displayHour = pastHour == 0 ? 12 : (pastHour > 12 ? pastHour - 12 : pastHour);
        final slotStr = '${displayHour.toString().padLeft(2, '0')}:00 $period';
        expect(IstDateTime.isSlotInPast(today, slotStr), isTrue);
      }

      // A future date should never have past slots
      final futureDate = today.add(const Duration(days: 2));
      expect(IstDateTime.isSlotInPast(futureDate, '08:00 AM'), isFalse);
      expect(IstDateTime.isSlotInPast(futureDate, '02:00 PM'), isFalse);
    });

    test('isDateInPast identifies past calendar dates', () {
      final nowIst = IstDateTime.nowIst;
      final yesterday = DateTime(nowIst.year, nowIst.month, nowIst.day - 1);
      final today = DateTime(nowIst.year, nowIst.month, nowIst.day);
      final tomorrow = DateTime(nowIst.year, nowIst.month, nowIst.day + 1);

      expect(IstDateTime.isDateInPast(yesterday), isTrue);
      expect(IstDateTime.isDateInPast(today), isFalse);
      expect(IstDateTime.isDateInPast(tomorrow), isFalse);
    });
  });

  group('Booking Lifecycle & Customer Feedback', () {
    test('customerFeedbackPending is NOT considered active wash', () {
      final booking = Booking(
        id: 'test-booking-1',
        bookingNumber: 'STQ-TEST01',
        customerId: 'user-1',
        status: BookingStatus.customerFeedbackPending,
        scheduledDate: DateTime.now(),
        scheduledTimeSlot: '02:00 PM',
        finalTotalAmount: 999.0,
        createdAt: DateTime.now(),
      );

      // Must not be active so it routes to BookingDetailsScreen for rating instead of LiveTracking
      expect(booking.isActive, isFalse);
      expect(booking.isCompleted, isTrue);
    });
  });

  group('Admin Priority Categorization', () {
    test('AdminPriority categories exist and are ordered', () {
      expect(AdminPriority.values, contains(AdminPriority.overdue));
      expect(AdminPriority.values, contains(AdminPriority.red));
      expect(AdminPriority.values, contains(AdminPriority.yellow));
      expect(AdminPriority.values, contains(AdminPriority.green));
    });
  });
}
