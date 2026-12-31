import 'package:dio/dio.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:provider/provider.dart';
import 'package:starq_app/core/network/api_client.dart';
import 'package:starq_app/features/booking/booking_details_screen.dart';
import 'package:starq_app/features/booking/domain/booking_model.dart' as bm;
import 'package:starq_app/features/providers/booking_provider.dart';

class FakeBookingApiClient implements ApiClient {
  bool reviewChecked = false;
  bool reviewSubmitted = false;

  @override
  void configure() {}

  @override
  Future<Response<T>> get<T>(
    String path, {
    Map<String, dynamic>? queryParameters,
    Options? options,
    CancelToken? cancelToken,
    ProgressCallback? onReceiveProgress,
  }) async {
    dynamic data;
    if (path.startsWith('/reviews/booking/')) {
      reviewChecked = true;
      data = {'isReviewed': false, 'review': null};
    } else if (path.startsWith('/bookings/')) {
      data = {
        'id': 'b-completed-1',
        'bookingNumber': 'STQ-1001',
        'customerId': 'cust-1',
        'status': 'COMPLETED',
        'scheduledAt': DateTime.now().toIso8601String(),
        'totalAmount': 499.0,
      };
    } else {
      data = {};
    }
    return Response<T>(
      data: data as T,
      statusCode: 200,
      requestOptions: RequestOptions(path: path),
    );
  }

  @override
  Future<Response<T>> post<T>(
    String path, {
    dynamic data,
    Map<String, dynamic>? queryParameters,
    Options? options,
    CancelToken? cancelToken,
    ProgressCallback? onSendProgress,
    ProgressCallback? onReceiveProgress,
  }) async {
    if (path == '/reviews') {
      reviewSubmitted = true;
      return Response<T>(
        data: {'success': true} as T,
        statusCode: 201,
        requestOptions: RequestOptions(path: path),
      );
    }
    return Response<T>(
      data: {} as T,
      statusCode: 200,
      requestOptions: RequestOptions(path: path),
    );
  }

  @override
  noSuchMethod(Invocation invocation) => super.noSuchMethod(invocation);
}

class FakeBookingProvider extends BookingProvider {
  bm.Booking? _mockBooking;

  FakeBookingProvider() : super(FakeBookingApiClient());

  @override
  bm.Booking? get activeBooking => _mockBooking;

  void setMockBooking(bm.Booking b) {
    _mockBooking = b;
    notifyListeners();
  }

  @override
  Future<void> fetchActiveBooking() async {}

  @override
  Future<void> fetchBookingById(String id, {bool quiet = false}) async {}

  @override
  Future<Map<String, dynamic>?> checkReviewStatus(String bookingId) async {
    return {'isReviewed': false, 'review': null};
  }

  @override
  Future<bool> submitReview(String bookingId, int rating, String? comment) async {
    return true;
  }
}

void main() {
  group('Customer Rating & Review System', () {
    testWidgets('Completed booking renders rating card and allows submission', (tester) async {
      tester.view.physicalSize = const Size(800, 1200);
      tester.view.devicePixelRatio = 1.0;
      addTearDown(() => tester.view.resetPhysicalSize());

      final bookingProvider = FakeBookingProvider();
      final completedBooking = bm.Booking(
        id: 'b-completed-1',
        bookingNumber: 'STQ-1001',
        customerId: 'cust-1',
        status: bm.BookingStatus.completed,
        scheduledDate: DateTime.now(),
        scheduledTimeSlot: '11:00 AM - 12:00 PM',
        finalTotalAmount: 499.0,
        createdAt: DateTime.now(),
        partner: bm.BookingPartner(
          id: 'p1',
          name: 'Mukesh Sharma',
          phone: '9876543210',
          rating: 4.8,
          completedJobs: 45,
        ),
      );
      bookingProvider.setMockBooking(completedBooking);

      await tester.pumpWidget(
        ChangeNotifierProvider<BookingProvider>.value(
          value: bookingProvider,
          child: const MaterialApp(
            home: BookingDetailsScreen(bookingId: 'b-completed-1'),
          ),
        ),
      );
      await tester.pumpAndSettle();

      // Check rating section exists
      expect(find.text('Rate Your Service Experience'), findsOneWidget);
      expect(find.text('Submit Rating'), findsOneWidget);

      // Submit rating
      await tester.tap(find.text('Submit Rating'));
      await tester.pumpAndSettle();

      // Successfully transitioned to "Service Rated" state
      expect(find.text('Service Rated'), findsOneWidget);
      expect(find.text('Thank you for your rating and feedback!'), findsOneWidget);
    });
  });
}
