import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:provider/provider.dart';
import 'package:starq_app/app/theme/app_theme.dart';
import 'package:starq_app/core/network/api_client.dart';
import 'package:starq_app/core/storage/secure_storage_service.dart';
import 'package:starq_app/features/admin/admin_dashboard_screen.dart';
import 'package:starq_app/features/auth/presentation/auth_provider.dart';
import 'package:starq_app/features/providers/admin_provider.dart';
import 'package:dio/dio.dart';

class MockApi implements ApiClient {
  String? lastAssignedBookingId;
  String? lastAssignedPartnerId;

  @override
  Future<Response<T>> get<T>(
    String path, {
    Map<String, dynamic>? queryParameters,
    Options? options,
    CancelToken? cancelToken,
    ProgressCallback? onReceiveProgress,
  }) async {
    dynamic data;
    if (path.contains('/admin/stats')) {
      data = {'totalRevenue': 0, 'activeBookings': 1, 'activePartners': 2, 'rating': 5.0};
    } else if (path.contains('/admin/bookings')) {
      data = [
        {
          'id': 'booking-target-1',
          'userId': 'user-cust-1',
          'vehicleId': 'veh-1',
          'addressId': 'addr-1',
          'partnerId': null,
          'status': 'ASSIGNMENT_PENDING',
          'totalAmount': 699,
          'scheduledAt': '2026-11-20T10:00:00.000Z',
          'user': {'fullName': 'Aarav Patel', 'phone': '9876543210'},
          'service': {'id': 's1', 'name': 'Exterior Foam Wash', 'basePrice': 699, 'category': 'CAR'},
          'vehicle': {'id': 'v1', 'make': 'Honda', 'model': 'City', 'licensePlate': 'MH01AB1234'},
          'address': {'id': 'a1', 'line1': '101 Bandra West', 'city': 'Mumbai'},
          'items': [
            {
              'serviceVariant': {'name': 'Standard', 'price': 699, 'durationMins': 45}
            }
          ]
        }
      ];
    } else if (path.contains('/admin/partners')) {
      data = [
        {
          'id': 'partner-avail',
          'userId': 'u-avail',
          'isActive': true,
          'status': 'AVAILABLE',
          'serviceArea': 'Bandra West',
          'totalCompletedJobs': 42,
          'rating': 4.9,
          'user': {'fullName': 'Suresh Kumar', 'phone': '9820111222', 'email': 'suresh@starq.com'},
          'bookings': [],
          'isAvailableForSlot': true,
          'conflictReason': null,
        },
        {
          'id': 'partner-conflict',
          'userId': 'u-conflict',
          'isActive': true,
          'status': 'AVAILABLE',
          'serviceArea': 'Andheri East',
          'totalCompletedJobs': 15,
          'rating': 4.7,
          'user': {'fullName': 'Rajesh Sharma', 'phone': '9820333444', 'email': 'rajesh@starq.com'},
          'bookings': [
            {
              'id': 'booking-other',
              'status': 'PARTNER_ASSIGNED',
              'scheduledAt': '2026-11-20T10:30:00.000Z',
            }
          ],
          'isAvailableForSlot': false,
          'conflictReason': 'Conflict with STQ-BOOKING-O (10:30 AM - 11:45 AM IST)',
        },
      ];
    } else {
      data = [];
    }
    return Response<T>(data: data as T, statusCode: 200, requestOptions: RequestOptions(path: path));
  }

  @override
  Future<Response<T>> patch<T>(
    String path, {
    dynamic data,
    Map<String, dynamic>? queryParameters,
    Options? options,
    CancelToken? cancelToken,
    ProgressCallback? onSendProgress,
    ProgressCallback? onReceiveProgress,
  }) async {
    if (path.contains('/assign-partner')) {
      final parts = path.split('/');
      lastAssignedBookingId = parts[3];
      lastAssignedPartnerId = (data as Map)['partnerId']?.toString();
    }
    return Response<T>(data: {'ok': true} as T, statusCode: 200, requestOptions: RequestOptions(path: path));
  }

  @override
  dynamic noSuchMethod(Invocation invocation) => super.noSuchMethod(invocation);
}

class MockStorage implements SecureStorageService {
  @override
  Future<String?> getAccessToken() async => 'test_token';

  @override
  dynamic noSuchMethod(Invocation invocation) => super.noSuchMethod(invocation);
}

void main() {
  testWidgets('Admin Partner Assignment Dialog differentiates Available vs Conflict partners', (tester) async {
    tester.view.physicalSize = const Size(800, 1200);
    tester.view.devicePixelRatio = 1.0;
    addTearDown(tester.view.resetPhysicalSize);
    addTearDown(tester.view.resetDevicePixelRatio);

    final api = MockApi();
    final auth = AuthProvider(api, MockStorage());
    final admin = AdminProvider(api);

    await admin.refreshAll();

    await tester.pumpWidget(
      MultiProvider(
        providers: [
          ChangeNotifierProvider<AuthProvider>.value(value: auth),
          ChangeNotifierProvider<AdminProvider>.value(value: admin),
        ],
        child: MaterialApp(
          theme: appTheme,
          home: const AdminDashboardScreen(),
        ),
      ),
    );

    await tester.pumpAndSettle();

    // 1. Switch to Requests Tab
    final requestsTabFinder = find.textContaining('Requests (1)');
    expect(requestsTabFinder, findsOneWidget);
    await tester.tap(requestsTabFinder);
    await tester.pumpAndSettle();

    // 2. Verify booking card is visible with 'Assign service partner'
    expect(find.text('Assign service partner'), findsOneWidget);

    // 3. Tap 'Assign service partner'
    await tester.tap(find.text('Assign service partner'));
    await tester.pumpAndSettle();

    // 4. Verify Bottom Sheet opens with both partners
    expect(find.text('Select a service partner'), findsOneWidget);
    expect(find.text('Suresh Kumar'), findsOneWidget);
    expect(find.text('Rajesh Sharma'), findsOneWidget);

    // 5. Verify Suresh Kumar is Available and Rajesh Sharma has Conflict badge & reason
    expect(find.text('Available'), findsOneWidget);
    expect(find.text('Conflict'), findsOneWidget);
    expect(find.textContaining('Conflict with STQ-BOOKING-O'), findsOneWidget);

    // 6. Tap available partner Suresh Kumar
    await tester.tap(find.text('Suresh Kumar'));
    await tester.pumpAndSettle();

    // 7. Verify API assignment was called with partner-avail
    expect(api.lastAssignedBookingId, 'booking-target-1');
    expect(api.lastAssignedPartnerId, 'partner-avail');
  });
}
