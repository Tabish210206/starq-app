import 'package:flutter/material.dart';
import 'package:flutter_dotenv/flutter_dotenv.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:go_router/go_router.dart';
import 'package:provider/provider.dart';
import 'package:starq_app/core/errors/app_exception.dart';
import 'package:starq_app/core/network/api_client.dart';
import 'package:starq_app/features/auth/presentation/auth_provider.dart';
import 'package:starq_app/features/admin/admin_dashboard_screen.dart';
import 'package:starq_app/features/booking/booking_details_screen.dart';
import 'package:starq_app/features/booking/domain/booking_model.dart';
import 'package:starq_app/features/booking/order_confirmed_screen.dart';
import 'package:starq_app/features/booking/presentation/booking_flow_provider.dart';
import 'package:starq_app/features/payments/payment_history_screen.dart';
import 'package:starq_app/features/providers/admin_provider.dart';
import 'package:starq_app/features/providers/booking_provider.dart';
import 'package:starq_app/features/vehicles/presentation/garage_provider.dart';

import 'support/january_fakes.dart';

Map<String, dynamic> bookingJson(String status, {String id = 'abcdef12-1', DateTime? at, List<String>? actions, String? pay}) => {
      'id': id, 'status': status, 'totalAmount': 299, 'userId': 'u1',
      'scheduledAt': (at ?? DateTime.now().add(const Duration(hours: 5))).toUtc().toIso8601String(),
      'user': {'fullName': 'Asha', 'phone': '9876543210'},
      if (actions != null) 'adminActions': actions,
      if (pay != null) 'paymentStatus': pay,
    };

const receipt = {'id': 'p1', 'status': 'PAID', 'amountPaise': 29950, 'reference': 'pay_123', 'createdAt': '2026-12-30T10:00:00Z'};

void main() {
  setUp(() {
    dotenv.testLoad(mergeWith: {'API_BASE_URL': 'http://localhost:3000/api/v1'});
    final view = TestWidgetsFlutterBinding.ensureInitialized().platformDispatcher.views.first;
    view.devicePixelRatio = 1;
    view.physicalSize = const Size(500, 1400);
    addTearDown(view.reset);
  });

  Future<void> openDetails(WidgetTester tester, RecordingApi api, {BookingProvider? provider}) async {
    await tester.pumpWidget(ChangeNotifierProvider(
      create: (_) => provider ?? BookingProvider(api),
      child: const MaterialApp(home: BookingDetailsScreen(bookingId: 'abcdef12-1')),
    ));
    await tester.pump();
    await tester.pump();
  }

  test('every status has its own label and a next step', () {
    for (final status in BookingStatus.values) {
      final b = Booking(id: 'x', bookingNumber: 'STQ-X', customerId: 'u', status: status, scheduledDate: DateTime.now(),
          scheduledTimeSlot: '', finalTotalAmount: 1, createdAt: DateTime.now());
      expect(b.nextStep, isNotEmpty, reason: '$status');
      if (![BookingStatus.confirmed].contains(status)) expect(b.statusDisplay, isNot('Confirmed'), reason: '$status');
    }
  });

  test('an unrated partner has no invented score, and slots show Indian time', () {
    final partner = BookingPartner.fromJson({'id': 'p'});
    expect((partner.rating, partner.completedJobs), (0, 0));
    expect(Booking.fromJson({'id': 'x', 'scheduledAt': '2027-01-10T04:30:00Z'}).scheduledTimeSlot, '10:00 AM');
  });

  testWidgets('an unpaid booking is not shown as confirmed', (tester) async {
    await openDetails(tester, RecordingApi({'/bookings/abcdef12-1': bookingJson('PENDING_PAYMENT')}));
    expect(find.text('Payment Pending'), findsOneWidget);
    expect(find.text('Complete the payment to confirm this booking.'), findsOneWidget);
    expect(find.textContaining('Confirmed'), findsNothing);
  });

  testWidgets('a paid booking shows its receipt and picks up a new status by itself', (tester) async {
    final replies = <String, Object?>{'/bookings/abcdef12-1': {...bookingJson('ASSIGNMENT_PENDING'), 'receipts': [receipt]}};
    await openDetails(tester, RecordingApi(replies));
    expect(find.text('Finding Partner'), findsOneWidget);
    expect(find.textContaining('Paid ₹299.50 on'), findsOneWidget);
    expect(find.text('Payment ID pay_123'), findsOneWidget);
    replies['/bookings/abcdef12-1'] = bookingJson('PARTNER_ASSIGNED');
    await tester.pump(const Duration(seconds: 21));
    await tester.pump();
    expect(find.text('Partner Assigned'), findsOneWidget);
  });

  testWidgets('a failed load offers a retry and never shows another booking', (tester) async {
    final api = RecordingApi({
      '/bookings/other': bookingJson('COMPLETED', id: 'other'),
      '/bookings/abcdef12-1': NotFoundException('Booking not found'),
    });
    final provider = BookingProvider(api);
    await provider.fetchBookingById('other');
    await openDetails(tester, api, provider: provider);
    expect(find.text('Booking not found'), findsOneWidget);
    expect(find.text('Try again'), findsOneWidget);
    expect(find.text('Completed'), findsNothing);
  });

  testWidgets('the confirmation screen shows what was paid', (tester) async {
    await tester.pumpWidget(MultiProvider(
      providers: [ChangeNotifierProvider(create: (_) => BookingFlowProvider()), ChangeNotifierProvider(create: (_) => GarageProvider())],
      child: const MaterialApp(home: OrderConfirmedScreen(bookingId: 'abcdef12-1', amount: 299.5, data: {'paymentId': 'pay_123'})),
    ));
    expect(find.text('Booking Confirmed!'), findsOneWidget);
    expect(find.text('Payment of ₹299.50 received'), findsOneWidget);
    expect(find.text('Payment ID pay_123'), findsOneWidget);
    expect(find.text('Service On The Way'), findsNothing);
  });

  testWidgets('payment history shows the status of every payment', (tester) async {
    final api = RecordingApi({
      '/payments/history': [
        receipt,
        {...receipt, 'id': 'p2', 'status': 'REFUNDED'},
        {...receipt, 'id': 'p3', 'status': 'NOT_COMPLETED', 'reference': null},
      ],
    });
    await tester.pumpWidget(Provider<ApiClient>.value(value: api, child: const MaterialApp(home: PaymentHistoryScreen())));
    await tester.pumpAndSettle();
    for (final label in ['Paid', 'Refunded', 'Not completed']) {
      expect(find.text(label), findsOneWidget);
    }
  });

  group('admin', () {
    Future<RecordingApi> openAdmin(WidgetTester tester, Map<String, dynamic> booking) async {
      final api = RecordingApi({
        '/admin/stats': <String, dynamic>{}, '/admin/bookings': [booking], '/admin/partners': <dynamic>[],
        '/admin/complaints': <dynamic>[], '/admin/partner-applications': <dynamic>[], '/admin/bookings/abcdef12-1': booking,
      });
      final router = GoRouter(routes: [GoRoute(path: '/', builder: (_, __) => const AdminDashboardScreen())]);
      await tester.pumpWidget(MultiProvider(
        providers: [
          ChangeNotifierProvider<AuthProvider>.value(value: FakeAuth(FakeAuth.person('a', 'ADMIN'))),
          ChangeNotifierProvider(create: (_) => AdminProvider(api)),
        ],
        child: MaterialApp.router(routerConfig: router),
      ));
      await tester.pumpAndSettle();
      await tester.ensureVisible(find.text('Bookings'));
      await tester.pumpAndSettle();
      await tester.tap(find.text('Bookings'));
      await tester.pumpAndSettle();
      return api;
    }

    testWidgets('an overdue paid booking offers rescheduling', (tester) async {
      final api = await openAdmin(tester,
          bookingJson('ASSIGNMENT_PENDING', at: DateTime.now().subtract(const Duration(hours: 2)), actions: ['RESCHEDULE', 'CANCEL'], pay: 'PAID'));
      expect(find.text('Paid'), findsOneWidget);
      expect(find.textContaining('The slot has passed'), findsOneWidget);
      await tester.tap(find.text('Reschedule'));
      await tester.pumpAndSettle();
      await tester.tap(find.text('OK'));
      await tester.pumpAndSettle();
      await tester.tap(find.text('OK'));
      await tester.pumpAndSettle();
      expect(api.calls, contains('PATCH /admin/bookings/abcdef12-1/reschedule'));
    });

    testWidgets('a stuck wash can be completed after confirming', (tester) async {
      final api = await openAdmin(tester, bookingJson('SERVICE_IN_PROGRESS', actions: ['COMPLETE'], pay: 'PAID'));
      await tester.tap(find.text('Mark wash complete'));
      await tester.pumpAndSettle();
      await tester.tap(find.text('Mark complete'));
      await tester.pumpAndSettle();
      expect(api.calls, contains('PATCH /admin/bookings/abcdef12-1/complete'));
    });

    testWidgets('details list every action once', (tester) async {
      await openAdmin(tester, bookingJson('PARTNER_ASSIGNED', actions: ['REASSIGN', 'RESCHEDULE', 'CANCEL'], pay: 'PAID'));
      await tester.tap(find.text('Asha · 9876543210'));
      await tester.pumpAndSettle();
      await tester.scrollUntilVisible(find.text('Cancel booking'), 200, scrollable: find.byType(Scrollable).last);
      expect(find.text('Reschedule'), findsOneWidget);
      expect(find.text('Cancel booking'), findsOneWidget);
    });
  });
}
