import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:provider/provider.dart';
import 'package:starq_app/core/network/api_client.dart';
import 'package:starq_app/features/auth/domain/user_model.dart';
import 'package:starq_app/features/auth/presentation/auth_provider.dart';
import 'package:starq_app/features/booking/domain/booking_model.dart' as bm;
import 'package:starq_app/features/partner/partner_dashboard_screen.dart';
import 'package:starq_app/features/providers/partner_provider.dart';

class FakeApiClient implements ApiClient {
  final Map<String, dynamic> responses = {};

  @override
  void configure() {}

  @override
  noSuchMethod(Invocation invocation) => super.noSuchMethod(invocation);
}

class FakePartnerProvider extends PartnerProvider {
  FakePartnerProvider() : super(FakeApiClient());

  List<PartnerJob> _mockJobs = [];
  List<PartnerReviewItem> _mockReviews = [];
  double _mockRating = 4.8;
  int _mockReviewCount = 5;

  @override
  List<PartnerJob> get jobs => _mockJobs;

  @override
  List<PartnerJob> get activeJobs => _mockJobs.where((j) => j.isActive).toList();

  @override
  List<PartnerJob> get historyJobs => _mockJobs.where((j) => !j.isActive).toList();

  @override
  double get rating => _mockRating;

  @override
  int get reviewCount => _mockReviewCount;

  @override
  List<PartnerReviewItem> get reviews => _mockReviews;

  @override
  int get todayCompleted => 2;

  @override
  int get totalCompleted => 15;

  @override
  bool get isActiveAccount => true;

  @override
  Future<void> refreshAll() async {}

  @override
  Future<void> fetchProfile() async {}

  @override
  Future<void> fetchAssignedBooking() async {}

  @override
  Future<void> fetchReviews() async {}

  void setJobs(List<PartnerJob> jobs) {
    _mockJobs = jobs;
    notifyListeners();
  }

  void setReviews(List<PartnerReviewItem> reviews, double rating, int count) {
    _mockReviews = reviews;
    _mockRating = rating;
    _mockReviewCount = count;
    notifyListeners();
  }
}

class FakeAuthProvider extends ChangeNotifier implements AuthProvider {
  @override
  User? currentUser = User(
    id: 'u-partner-1',
    fullName: 'Ramesh Partner',
    email: 'ramesh@starq.com',
    role: 'PARTNER',
    roles: ['CUSTOMER', 'PARTNER'],
  );

  @override
  bool isAuthenticated = true;

  @override
  Future<bool> switchMode(String targetRole) async => true;

  @override
  noSuchMethod(Invocation invocation) => super.noSuchMethod(invocation);
}

PartnerJob createMockJob({
  required String id,
  required String status,
  required DateTime scheduledAt,
  bool hasBeforePhoto = false,
}) {
  return PartnerJob(
    booking: bm.Booking(
      id: id,
      bookingNumber: 'STQ-$id',
      customerId: 'cust-1',
      status: bm.BookingStatus.arrived,
      scheduledDate: scheduledAt,
      scheduledTimeSlot: '10:00 AM - 10:45 AM',
      finalTotalAmount: 499.0,
      createdAt: DateTime.now(),
      service: null,
      vehicle: null,
      address: null,
    ),
    customerName: 'Anil Kumar',
    customerPhone: '9876543210',
    addons: [],
    rawStatus: status,
    durationMinutes: 45,
    hasBeforePhoto: hasBeforePhoto,
  );
}

void main() {
  group('PartnerDashboardScreen - Phase 2 Requirements', () {
    testWidgets('1. Online/Offline toggle is removed & Customer Mode button is visible', (tester) async {
      tester.view.physicalSize = const Size(800, 1200);
      tester.view.devicePixelRatio = 1.0;
      addTearDown(() => tester.view.resetPhysicalSize());

      final partnerProvider = FakePartnerProvider();
      final authProvider = FakeAuthProvider();

      await tester.pumpWidget(
        MultiProvider(
          providers: [
            ChangeNotifierProvider<PartnerProvider>.value(value: partnerProvider),
            ChangeNotifierProvider<AuthProvider>.value(value: authProvider),
          ],
          child: const MaterialApp(
            home: PartnerDashboardScreen(),
          ),
        ),
      );
      await tester.pumpAndSettle();

      // Online/Offline Switch must NOT exist
      expect(find.byType(Switch), findsNothing);

      // Customer Mode action button must exist
      expect(find.text('Customer Mode'), findsOneWidget);

      // Earnings must NOT be displayed
      expect(find.textContaining('Earned today'), findsNothing);
      expect(find.textContaining('₹'), findsNothing);
    });

    testWidgets('2. Schedule tab displays daily schedule with 30m buffer indication', (tester) async {
      tester.view.physicalSize = const Size(800, 1200);
      tester.view.devicePixelRatio = 1.0;
      addTearDown(() => tester.view.resetPhysicalSize());

      final partnerProvider = FakePartnerProvider();
      final authProvider = FakeAuthProvider();

      final now = DateTime.now();
      partnerProvider.setJobs([
        createMockJob(id: 'job-1', status: 'PARTNER_ASSIGNED', scheduledAt: now),
      ]);

      await tester.pumpWidget(
        MultiProvider(
          providers: [
            ChangeNotifierProvider<PartnerProvider>.value(value: partnerProvider),
            ChangeNotifierProvider<AuthProvider>.value(value: authProvider),
          ],
          child: const MaterialApp(
            home: PartnerDashboardScreen(),
          ),
        ),
      );
      await tester.pumpAndSettle();

      // Tap on Schedule tab
      await tester.tap(find.text('Schedule'));
      await tester.pumpAndSettle();

      // Daily Schedule heading and buffer indicator
      expect(find.text('Daily Schedule'), findsOneWidget);
      expect(find.textContaining('+30m buffer'), findsOneWidget);
    });

    testWidgets('3. Mandatory vehicle photo required before starting service', (tester) async {
      tester.view.physicalSize = const Size(800, 1200);
      tester.view.devicePixelRatio = 1.0;
      addTearDown(() => tester.view.resetPhysicalSize());

      final partnerProvider = FakePartnerProvider();
      final authProvider = FakeAuthProvider();

      // Job is at PARTNER_ARRIVED but has NOT uploaded before-photo
      final jobWithoutPhoto = createMockJob(
        id: 'job-photo-test',
        status: 'PARTNER_ARRIVED',
        scheduledAt: DateTime.now(),
        hasBeforePhoto: false,
      );
      partnerProvider.setJobs([jobWithoutPhoto]);

      await tester.pumpWidget(
        MultiProvider(
          providers: [
            ChangeNotifierProvider<PartnerProvider>.value(value: partnerProvider),
            ChangeNotifierProvider<AuthProvider>.value(value: authProvider),
          ],
          child: const MaterialApp(
            home: PartnerDashboardScreen(),
          ),
        ),
      );
      await tester.pumpAndSettle();

      // Must display mandatory vehicle photo section
      expect(find.textContaining('Mandatory: Upload Vehicle Before-Service Photo'), findsOneWidget);
      expect(find.text('Take or Choose Vehicle Photo'), findsOneWidget);

      // Start Service button must indicate photo requirement
      expect(find.text('Photo Required Before Start'), findsOneWidget);

      // Tapping it displays warning snackbar
      await tester.tap(find.text('Photo Required Before Start'));
      await tester.pump();
      expect(find.text('Please upload the mandatory vehicle before-service photo first.'), findsOneWidget);
    });

    testWidgets('4. My Ratings tab displays ratings, review count and feedback', (tester) async {
      tester.view.physicalSize = const Size(800, 1200);
      tester.view.devicePixelRatio = 1.0;
      addTearDown(() => tester.view.resetPhysicalSize());

      final partnerProvider = FakePartnerProvider();
      final authProvider = FakeAuthProvider();

      partnerProvider.setReviews([
        PartnerReviewItem(
          id: 'rev-1',
          bookingId: 'b-1',
          rating: 5,
          comment: 'Outstanding wash and very polite!',
          customerName: 'Vikram',
          serviceName: 'Full Detailing',
          createdAt: DateTime.now(),
        ),
      ], 4.9, 1);

      await tester.pumpWidget(
        MultiProvider(
          providers: [
            ChangeNotifierProvider<PartnerProvider>.value(value: partnerProvider),
            ChangeNotifierProvider<AuthProvider>.value(value: authProvider),
          ],
          child: const MaterialApp(
            home: PartnerDashboardScreen(),
          ),
        ),
      );
      await tester.pumpAndSettle();

      // Tap on My Ratings tab
      await tester.tap(find.text('My Ratings (1)'));
      await tester.pumpAndSettle();

      // Verify rating summary
      expect(find.text('4.9'), findsOneWidget);
      expect(find.text('Based on 1 customer review'), findsOneWidget);
      expect(find.text('Vikram'), findsOneWidget);
      expect(find.text('Outstanding wash and very polite!'), findsOneWidget);
    });
  });
}
