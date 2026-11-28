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
  @override
  Future<Response<T>> get<T>(
    String path, {
    Map<String, dynamic>? queryParameters,
    Options? options,
    CancelToken? cancelToken,
    ProgressCallback? onReceiveProgress,
  }) async {
    dynamic data;
    if (path.contains('/admin/partner-applications')) {
      if (path.contains('status=APPROVED') || path.contains('status=REJECTED')) {
        data = [];
      } else {
        data = [
          {
            "id": "3de8830e-1680-4946-b3bd-90aa8d1e0abb",
            "applicationId": "STQ-APP-13938",
            "userId": "fd5aa30c-2e7b-43a6-97fa-d0467cc73203",
            "fullName": "Tuba Chaudhary",
            "email": "chaudharytuba9@gmail.com",
            "phone": "9920484845",
            "address": "Allwyn apartment",
            "city": "Mumbai",
            "pinCode": "400070",
            "profilePhotoPath": "1794324576264_06f8cf7e-d616-4035-b11f-38e00af9c0a5.jpg",
            "idDocumentType": "AADHAAR",
            "idDocumentPath": "1794324591585_be82784f-29a0-4bcd-8824-20a50da95cd8.pdf",
            "status": "PENDING_VERIFICATION",
            "rejectionReason": null,
            "reviewedAt": null,
            "reviewedById": null,
            "createdAt": "2026-11-10T15:29:54.853Z",
            "updatedAt": "2026-11-10T15:29:54.853Z",
            "user": {
              "id": "fd5aa30c-2e7b-43a6-97fa-d0467cc73203",
              "fullName": "Tuba Chaudhary",
              "phone": "9920484845",
              "email": "chaudharytuba9@gmail.com"
            },
            "reviewedBy": null
          },
          {
            "id": "a695552c-93af-4052-8bd7-d0ea27a9db16",
            "applicationId": "STQ-APP-80859",
            "userId": "4c160512-5185-4398-9769-c83a514d3779",
            "fullName": "Tuba Chaudhary",
            "email": "chaudharytuba83@gmail.com",
            "phone": "+918655094740",
            "address": "Allwyn apartment kurla West -70",
            "city": "mumbai",
            "pinCode": "400070",
            "profilePhotoPath": "1794029728931_b1f0576d-e34e-4acf-8625-bdae9edb4316.jpg",
            "idDocumentType": "AADHAAR",
            "idDocumentPath": "1794029729009_ce6cfff9-d7c8-4557-a42d-88c9e4af525d.pdf",
            "status": "PENDING_VERIFICATION",
            "rejectionReason": null,
            "reviewedAt": null,
            "reviewedById": null,
            "createdAt": "2026-11-07T05:35:29.026Z",
            "updatedAt": "2026-11-07T05:35:29.026Z",
            "user": {
              "id": "4c160512-5185-4398-9769-c83a514d3779",
              "fullName": "Tuba Chaudhary",
              "phone": "+918655094740",
              "email": "chaudharytuba83@gmail.com"
            },
            "reviewedBy": null
          }
        ];
      }
    } else if (path.contains('/admin/stats')) {
      data = {'totalRevenue': 0, 'activeBookings': 0, 'activePartners': 0, 'rating': 5.0};
    } else {
      data = [];
    }
    return Response<T>(
      data: data as T,
      statusCode: 200,
      requestOptions: RequestOptions(path: path),
    );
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
  testWidgets('Renders real applications in AdminDashboardScreen with appTheme on 392dp viewport', (tester) async {
    // 1080 / 2.75 = 392.7 dp logical width (OnePlus Nord 3)
    tester.view.physicalSize = const Size(1080, 2400);
    tester.view.devicePixelRatio = 2.75;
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

    // 1. Verify Applications tab header count
    expect(find.textContaining('Applications (2)'), findsOneWidget);

    // 2. Switch to Applications Tab
    await tester.tap(find.textContaining('Applications (2)'));
    await tester.pumpAndSettle();

    // 3. Verify both applications render with IDs and names
    expect(find.text('STQ-APP-13938'), findsOneWidget);
    expect(find.text('STQ-APP-80859'), findsOneWidget);
    expect(find.text('Tuba Chaudhary'), findsNWidgets(2));

    // 4. Verify action buttons are rendered without overflow
    expect(find.text('Review Application'), findsNWidgets(2));
    expect(find.text('Reject'), findsNWidgets(2));
    expect(find.text('Approve'), findsNWidgets(2));

    // 5. Test filter chips: tap "Pending"
    await tester.tap(find.widgetWithText(ChoiceChip, 'Pending'));
    await tester.pumpAndSettle();
    expect(find.text('STQ-APP-13938'), findsOneWidget);
    expect(find.text('STQ-APP-80859'), findsOneWidget);

    // 6. Tap "Approved" -> displays empty state
    await tester.tap(find.widgetWithText(ChoiceChip, 'Approved'));
    await tester.pumpAndSettle();
    expect(find.text('No approved applications.'), findsOneWidget);
    expect(find.text('STQ-APP-13938'), findsNothing);

    // 7. Tap "All" -> both cards return
    await tester.tap(find.widgetWithText(ChoiceChip, 'All'));
    await tester.pumpAndSettle();
    expect(find.text('STQ-APP-13938'), findsOneWidget);
    expect(find.text('STQ-APP-80859'), findsOneWidget);
  });

  testWidgets('Renders applications without overflow on narrow 320dp viewport', (tester) async {
    // 320dp narrow mobile viewport
    tester.view.physicalSize = const Size(320, 640);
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

    // Switch to Applications Tab
    await tester.tap(find.textContaining('Applications (2)'));
    await tester.pumpAndSettle();

    // Verify both applications still render cleanly without RenderFlex overflow
    expect(find.text('STQ-APP-13938'), findsOneWidget);
    expect(find.text('STQ-APP-80859'), findsOneWidget);
    expect(find.text('Review Application'), findsNWidgets(2));
  });

  testWidgets('Approved filter selection when 0 approved applications exist displays empty state even if a background error occurred', (tester) async {
    tester.view.physicalSize = const Size(1080, 2400);
    tester.view.devicePixelRatio = 2.75;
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

    // Switch to Applications Tab
    await tester.tap(find.textContaining('Applications (2)'));
    await tester.pumpAndSettle();

    // Tap "Approved" chip
    await tester.tap(find.widgetWithText(ChoiceChip, 'Approved'));
    await tester.pumpAndSettle();

    // Verify it shows clean empty state
    expect(find.text('No approved applications.'), findsOneWidget);
    expect(find.textContaining('Network connection failed'), findsNothing);
    expect(find.text('Retry'), findsNothing);

    // Drag horizontal chip bar to bring Rejected into view
    await tester.drag(find.widgetWithText(ChoiceChip, 'Approved'), const Offset(-150, 0));
    await tester.pumpAndSettle();

    // Tap "Rejected" chip
    await tester.tap(find.widgetWithText(ChoiceChip, 'Rejected'));
    await tester.pumpAndSettle();
    expect(find.text('No rejected applications.'), findsOneWidget);
    expect(find.textContaining('Network connection failed'), findsNothing);
  });
}
