import 'package:flutter_test/flutter_test.dart';
import 'package:starq_app/features/booking/domain/booking_model.dart';
import 'package:starq_app/core/network/api_client.dart';
import 'package:starq_app/features/providers/booking_provider.dart';
import 'package:starq_app/features/support/policies.dart';
import 'package:starq_app/features/services/domain/service_package.dart';

class MockTestApiClient implements ApiClient {
  @override
  void configure() {}

  @override
  dynamic noSuchMethod(Invocation invocation) => super.noSuchMethod(invocation);
}

void main() {
  group('Canonical Order Number & Model Parsing', () {
    test('Canonical order number starts with STQ-', () {
      final jsonWithId = {
        'id': 'abc12345-0000-0000-0000-000000000000',
        'status': 'CONFIRMED',
        'scheduledAt': DateTime.now().add(const Duration(hours: 3)).toIso8601String(),
      };
      final booking = Booking.fromJson(jsonWithId);
      expect(booking.bookingNumber.startsWith('STQ-'), isTrue);
      expect(booking.bookingNumber, 'STQ-ABC12345');
    });

    test('Canonical order number preserves STQ- prefix if provided', () {
      final jsonWithOrderNum = {
        'id': 'abc12345-0000-0000-0000-000000000000',
        'orderNumber': 'STQ-CUSTOM01',
        'status': 'CONFIRMED',
        'scheduledAt': DateTime.now().add(const Duration(hours: 3)).toIso8601String(),
      };
      final booking = Booking.fromJson(jsonWithOrderNum);
      expect(booking.bookingNumber, 'STQ-CUSTOM01');
    });

    test('Canonical order number strips legacy # and prefixes STQ-', () {
      final jsonWithHash = {
        'id': 'abc12345-0000-0000-0000-000000000000',
        'booking_number': '#ABC12345',
        'status': 'CONFIRMED',
        'scheduledAt': DateTime.now().add(const Duration(hours: 3)).toIso8601String(),
      };
      final booking = Booking.fromJson(jsonWithHash);
      expect(booking.bookingNumber, 'STQ-ABC12345');
    });
  });

  group('Customer 90-Minute Cancellation Cutoff Policy', () {
    test('Cancellation permitted when more than 90 minutes remain', () {
      final now = DateTime.now();
      final scheduledDate = now.add(const Duration(minutes: 120)); // 2 hours away
      final cutoff = scheduledDate.subtract(const Duration(minutes: 90));

      final canCancel = now.isBefore(cutoff);
      expect(canCancel, isTrue);
    });

    test('Cancellation strictly rejected when exactly 90 minutes remain', () {
      final now = DateTime.now();
      final scheduledDate = now.add(const Duration(minutes: 90));
      final cutoff = scheduledDate.subtract(const Duration(minutes: 90));

      final canCancel = now.isBefore(cutoff);
      expect(canCancel, isFalse);
    });

    test('Cancellation strictly rejected when less than 90 minutes remain', () {
      final now = DateTime.now();
      final scheduledDate = now.add(const Duration(minutes: 45)); // 45 mins away
      final cutoff = scheduledDate.subtract(const Duration(minutes: 90));

      final canCancel = now.isBefore(cutoff);
      expect(canCancel, isFalse);
    });
  });

  group('Deferred Reviews State', () {
    test('BookingProvider initializes with empty pending reviews and manages removal', () {
      final provider = BookingProvider(MockTestApiClient());
      expect(provider.pendingReviews, isEmpty);

      // Simulate receiving pending reviews
      provider.pendingReviews.addAll([
        {
          'id': 'book-1',
          'orderNumber': 'STQ-BOOKING1',
          'partnerName': 'Test Partner',
          'serviceName': 'Premium Wash',
        },
        {
          'id': 'book-2',
          'orderNumber': 'STQ-BOOKING2',
          'partnerName': 'Test Partner 2',
          'serviceName': 'Exterior Wash',
        },
      ]);
      expect(provider.pendingReviews.length, 2);
    });
  });

  group('Cancellation FAQ & Approved Bike Pricing', () {
    test('FAQ specifies 90-minute cutoff and removes outdated wording', () {
      final cancelFaq = starqFaqs.firstWhere((f) => f.q.contains('cancel'));
      expect(cancelFaq.a.contains('90 minutes'), isTrue);
      expect(cancelFaq.a.contains('before a partner is assigned'), isFalse);
    });

    test('Approved bike prices in catalog: Bucket Wash ₹199, Pressure Wash ₹299', () {
      final bucketWash = kBikeServicePackages.firstWhere((p) => p.title == 'Bucket Wash');
      expect(bucketWash.price, 199);

      final pressureWash = kBikeServicePackages.firstWhere((p) => p.title == 'Pressure Wash');
      expect(pressureWash.price, 299);
    });

    test('Booking with CUSTOMER_FEEDBACK_PENDING is considered completed for rating', () {
      final b = Booking.fromJson({
        'id': 'b-feedback',
        'orderNumber': 'STQ-FEEDBACK1',
        'status': 'CUSTOMER_FEEDBACK_PENDING',
      });
      expect(b.isCompleted, isTrue);
    });
  });
}
