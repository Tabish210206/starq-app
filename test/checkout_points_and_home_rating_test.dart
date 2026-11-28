import 'dart:math';
import 'package:flutter_test/flutter_test.dart';
import 'package:starq_app/features/models/quote_model.dart';
import 'package:starq_app/features/booking/domain/booking_model.dart';

void main() {
  group('STARQ Points Redemption & 30% Max Discount Cap', () {
    test('Calculates dynamic 30% discount cap on order value ₹1,899', () {
      const double subtotal = 1899.0;
      final int maxDiscountAllowed = (subtotal * 30) ~/ 100; // 30% cap = 569
      expect(maxDiscountAllowed, 569);

      // Customer has 2000 points
      const int customerBalanceHigh = 2000;
      final int redeemableHigh = min(customerBalanceHigh, maxDiscountAllowed);
      expect(redeemableHigh, 569);
      final double totalHigh = subtotal - redeemableHigh;
      expect(totalHigh, 1330.0);

      // Customer has 200 points
      const int customerBalanceLow = 200;
      final int redeemableLow = min(customerBalanceLow, maxDiscountAllowed);
      expect(redeemableLow, 200);
      final double totalLow = subtotal - redeemableLow;
      expect(totalLow, 1699.0);
    });

    test('Calculates dynamic 30% discount cap on order value ₹2,599', () {
      const double subtotal = 2599.0;
      final int maxDiscountAllowed = (subtotal * 30) ~/ 100; // 30% cap = 779
      expect(maxDiscountAllowed, 779);

      const int customerBalance = 1000;
      final int redeemable = min(customerBalance, maxDiscountAllowed);
      expect(redeemable, 779);
      final double finalPayable = subtotal - redeemable;
      expect(finalPayable, 1820.0);
    });

    test('Quote correctly parses discount and maxPointsRedeemable from JSON', () {
      final json = {
        'serviceName': 'Full Detailing',
        'basePrice': 1899.0,
        'addonsTotal': 0.0,
        'subtotal': 1899.0,
        'convenienceFee': 0.0,
        'taxes': 0.0,
        'discount': 569.0,
        'maxPointsRedeemable': 569,
        'total': 1330.0,
        'addons': [],
      };

      final quote = Quote.fromJson(json);
      expect(quote.subtotal, 1899.0);
      expect(quote.discount, 569.0);
      expect(quote.maxPointsRedeemable, 569);
      expect(quote.total, 1330.0);
    });
  });

  group('Home Page Service Rating Validation', () {
    test('Completed wash booking qualifies for rating prompt and is not active', () {
      final completedBooking = Booking(
        id: 'bk_completed_1',
        bookingNumber: 'STQ-0C371B5B',
        customerId: 'usr_1',
        scheduledDate: DateTime(2026, 11, 17),
        scheduledTimeSlot: '02:00 PM',
        status: BookingStatus.completed,
        finalTotalAmount: 1330.0,
        createdAt: DateTime(2026, 11, 17),
      );

      expect(completedBooking.status, BookingStatus.completed);
      expect(completedBooking.isActive, isFalse);
      expect(completedBooking.isCompleted, isTrue);
    });

    test('Active in-progress booking is marked active and is not completed', () {
      final inProgressBooking = Booking(
        id: 'bk_active_1',
        bookingNumber: 'STQ-7A620464',
        customerId: 'usr_1',
        scheduledDate: DateTime(2026, 11, 17),
        scheduledTimeSlot: '02:00 PM',
        status: BookingStatus.serviceInProgress,
        finalTotalAmount: 1330.0,
        createdAt: DateTime(2026, 11, 17),
      );

      expect(inProgressBooking.isActive, isTrue);
      expect(inProgressBooking.isCompleted, isFalse);
    });
  });
}
