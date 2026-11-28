import 'package:flutter_test/flutter_test.dart';
import 'package:starq_app/features/providers/partner_provider.dart';

void main() {
  group('Partner Mandatory Live Photos Policy', () {
    test('PartnerJob requires at least 2 before photos before starting service', () {
      final json = {
        'id': 'b1000000-0000-0000-0000-000000000001',
        'status': 'PARTNER_ARRIVED',
        'scheduledAt': DateTime.now().toIso8601String(),
        'beforePhotosCount': 0,
        'afterPhotosCount': 0,
      };

      final job = PartnerJob.fromJson(json);
      expect(job.beforePhotosCount, 0);
      expect(job.hasBeforePhoto, isFalse);
      expect(job.canStartService, isFalse);

      // Upload 1 before photo
      job.beforePhotosCount = 1;
      expect(job.hasBeforePhoto, isFalse);
      expect(job.canStartService, isFalse);

      // Upload 2nd before photo
      job.beforePhotosCount = 2;
      expect(job.hasBeforePhoto, isTrue);
      expect(job.canStartService, isTrue);
    });

    test('PartnerJob requires at least 2 after photos before completing service', () {
      final json = {
        'id': 'b1000000-0000-0000-0000-000000000001',
        'status': 'SERVICE_IN_PROGRESS',
        'scheduledAt': DateTime.now().toIso8601String(),
        'beforePhotosCount': 2,
        'afterPhotosCount': 0,
      };

      final job = PartnerJob.fromJson(json);
      expect(job.canStartService, isTrue);
      expect(job.afterPhotosCount, 0);
      expect(job.hasAfterPhoto, isFalse);
      expect(job.canCompleteService, isFalse);

      // Upload 1 after photo
      job.afterPhotosCount = 1;
      expect(job.hasAfterPhoto, isFalse);
      expect(job.canCompleteService, isFalse);

      // Upload 2nd after photo
      job.afterPhotosCount = 2;
      expect(job.hasAfterPhoto, isTrue);
      expect(job.canCompleteService, isTrue);
    });

    test('Canonical order number format in PartnerJob', () {
      final json = {
        'id': 'c2000000-1111-2222-3333-444455556666',
        'status': 'PARTNER_ASSIGNED',
        'scheduledAt': DateTime.now().toIso8601String(),
      };

      final job = PartnerJob.fromJson(json);
      expect(job.booking.bookingNumber, 'STQ-C2000000');
    });
  });
}
