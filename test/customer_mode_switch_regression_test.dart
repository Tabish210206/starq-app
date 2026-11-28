import 'package:dio/dio.dart';
import 'package:flutter/material.dart';
import 'package:flutter_dotenv/flutter_dotenv.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:provider/provider.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'package:starq_app/app/router/app_routes.dart';
import 'package:starq_app/core/network/api_client.dart';
import 'package:starq_app/core/storage/secure_storage_service.dart';
import 'package:starq_app/features/auth/presentation/auth_provider.dart';
import 'package:starq_app/features/partner_onboarding/screens/partner_status_screen.dart';
import 'package:starq_app/features/providers/vehicle_provider.dart';
import 'package:starq_app/features/vehicles/presentation/garage_provider.dart';
import 'package:starq_app/features/booking/presentation/booking_flow_provider.dart';
import 'package:starq_app/features/providers/booking_provider.dart';
import 'package:starq_app/features/providers/address_provider.dart';
import 'package:starq_app/features/providers/partner_provider.dart';
import 'package:starq_app/features/providers/admin_provider.dart';
import 'package:starq_app/features/providers/rewards_provider.dart';

class MockApiClient implements ApiClient {
  final Map<String, dynamic> responses = {};
  final List<String> requestedPaths = [];
  dynamic lastRequestBody;

  @override
  Future<Response<T>> get<T>(
    String path, {
    Map<String, dynamic>? queryParameters,
    Options? options,
    CancelToken? cancelToken,
    ProgressCallback? onReceiveProgress,
  }) async {
    requestedPaths.add(path);
    final data = responses[path] ?? {};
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
    requestedPaths.add(path);
    lastRequestBody = data;
    final res = responses[path] ?? {
      'accessToken': 'switched_token',
      'user': {
        'id': 'u1',
        'email': 'tuba@starq.com',
        'fullName': 'Tuba Chaudhary',
        'role': 'CUSTOMER',
        'roles': ['CUSTOMER'],
        'partnerApplication': {
          'id': 'app1',
          'applicationId': 'STQ-APP-13938',
          'status': 'PENDING_VERIFICATION',
        },
      },
    };
    return Response<T>(
      data: res as T,
      statusCode: 200,
      requestOptions: RequestOptions(path: path),
    );
  }

  @override
  dynamic noSuchMethod(Invocation invocation) => super.noSuchMethod(invocation);
}

class MockSecureStorage implements SecureStorageService {
  String? token = 'existing_token';

  @override
  Future<String?> getAccessToken() async => token;

  @override
  Future<void> saveTokens({required String accessToken, String? refreshToken}) async {
    token = accessToken;
  }

  @override
  Future<void> clearAll() async {
    token = null;
  }

  @override
  dynamic noSuchMethod(Invocation invocation) => super.noSuchMethod(invocation);
}

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  setUp(() {
    SharedPreferences.setMockInitialValues({});
    dotenv.testLoad(mergeWith: {'API_BASE_URL': 'http://localhost:3000/api/v1'});
  });

  group('Customer Mode Switch & Routing Regression Tests', () {
    testWidgets('1. Tapping Continue in Customer Mode calls switch-mode API and navigates to Customer Home', (tester) async {
      final fakeApi = MockApiClient();
      final fakeStorage = MockSecureStorage();
      fakeStorage.token = 'existing_partner_jwt';

      // Seed cached user in PARTNER mode with pending application
      SharedPreferences.setMockInitialValues({
        'flutter.cached_user_json': '{"id":"user-123","email":"chaudharytuba9@gmail.com","fullName":"Tuba Chaudhary","role":"PARTNER","roles":["CUSTOMER"],"partnerApplication":{"id":"3de8830e-1680-4946-b3bd-90aa8d1e0abb","applicationId":"STQ-APP-13938","status":"PENDING_VERIFICATION"}}',
      });

      fakeApi.responses['/auth/me'] = {
        'id': 'user-123',
        'email': 'chaudharytuba9@gmail.com',
        'fullName': 'Tuba Chaudhary',
        'role': 'PARTNER',
        'roles': ['CUSTOMER'],
        'partnerApplication': {
          'id': '3de8830e-1680-4946-b3bd-90aa8d1e0abb',
          'applicationId': 'STQ-APP-13938',
          'status': 'PENDING_VERIFICATION',
        },
      };

      fakeApi.responses['/partners/application-status'] = {
        'id': '3de8830e-1680-4946-b3bd-90aa8d1e0abb',
        'applicationId': 'STQ-APP-13938',
        'status': 'PENDING_VERIFICATION',
        'fullName': 'Tuba Chaudhary',
      };

      // Target response when switching to CUSTOMER
      fakeApi.responses['/auth/switch-mode'] = {
        'accessToken': 'customer_jwt_token',
        'user': {
          'id': 'user-123',
          'email': 'chaudharytuba9@gmail.com',
          'fullName': 'Tuba Chaudhary',
          'role': 'CUSTOMER',
          'roles': ['CUSTOMER'],
          'partnerApplication': {
            'id': '3de8830e-1680-4946-b3bd-90aa8d1e0abb',
            'applicationId': 'STQ-APP-13938',
            'status': 'PENDING_VERIFICATION',
          },
        },
      };

      // Home dashboard dependencies
      fakeApi.responses['/vehicles'] = [];
      fakeApi.responses['/bookings/active'] = null;
      fakeApi.responses['/services'] = [];
      fakeApi.responses['/catalog'] = [];
      fakeApi.responses['/addresses'] = [];

      final authProvider = AuthProvider(fakeApi, fakeStorage);
      final router = createAppRouter(authProvider);

      await tester.pumpWidget(
        MultiProvider(
          providers: [
            ChangeNotifierProvider<AuthProvider>.value(value: authProvider),
            Provider<ApiClient>.value(value: fakeApi),
            ChangeNotifierProvider<VehicleProvider>(create: (_) => VehicleProvider(fakeApi)),
            ChangeNotifierProvider<GarageProvider>(create: (_) => GarageProvider()),
            ChangeNotifierProvider<BookingFlowProvider>(create: (_) => BookingFlowProvider()),
            ChangeNotifierProvider<BookingProvider>(create: (_) => BookingProvider(fakeApi)),
            ChangeNotifierProvider<AddressProvider>(create: (_) => AddressProvider(fakeApi)),
            ChangeNotifierProvider<PartnerProvider>(create: (_) => PartnerProvider(fakeApi)),
            ChangeNotifierProvider<AdminProvider>(create: (_) => AdminProvider(fakeApi)),
            ChangeNotifierProvider<RewardsProvider>(create: (_) => RewardsProvider()),
          ],
          child: MaterialApp.router(
            routerConfig: router,
          ),
        ),
      );

      // Navigate to /partner-status
      router.go('/partner-status', extra: {
        'applicationId': 'STQ-APP-13938',
        'status': 'PENDING_VERIFICATION',
      });
      await tester.pumpAndSettle();

      // Verify "Application Under Review" is visible
      expect(find.text('Application Under Review'), findsOneWidget);
      expect(find.text('STQ-APP-13938'), findsOneWidget);

      // Verify "Continue in Customer Mode" button is present
      final continueButton = find.text('Continue in Customer Mode');
      expect(continueButton, findsOneWidget);

      // Tap "Continue in Customer Mode"
      await tester.tap(continueButton);
      await tester.pumpAndSettle();

      // Verify POST /auth/switch-mode was called with {'role': 'CUSTOMER'}
      expect(fakeApi.requestedPaths, contains('/auth/switch-mode'));
      expect(fakeApi.lastRequestBody, {'role': 'CUSTOMER'});

      // Verify user state has been updated to role: 'CUSTOMER'
      expect(authProvider.currentUser?.role, 'CUSTOMER');
      expect(authProvider.currentUser?.partnerApplication?['status'], 'PENDING_VERIFICATION');

      // Verify router navigated away from PartnerStatusScreen to Customer Home
      expect(find.byType(PartnerStatusScreen), findsNothing);
    });

    testWidgets('2. App restart with pending partner application + CUSTOMER mode boots directly to Customer Home without redirection to Under Review', (tester) async {
      final fakeApi = MockApiClient();
      final fakeStorage = MockSecureStorage();
      fakeStorage.token = 'existing_customer_jwt';

      // Set cached user in CUSTOMER mode with a pending application
      SharedPreferences.setMockInitialValues({
        'flutter.cached_user_json': '{"id":"user-123","email":"chaudharytuba9@gmail.com","fullName":"Tuba Chaudhary","role":"CUSTOMER","roles":["CUSTOMER"],"partnerApplication":{"id":"3de8830e-1680-4946-b3bd-90aa8d1e0abb","applicationId":"STQ-APP-13938","status":"PENDING_VERIFICATION"}}',
      });

      fakeApi.responses['/auth/me'] = {
        'id': 'user-123',
        'email': 'chaudharytuba9@gmail.com',
        'fullName': 'Tuba Chaudhary',
        'role': 'CUSTOMER',
        'roles': ['CUSTOMER'],
        'partnerApplication': {
          'id': '3de8830e-1680-4946-b3bd-90aa8d1e0abb',
          'applicationId': 'STQ-APP-13938',
          'status': 'PENDING_VERIFICATION',
        },
      };

      fakeApi.responses['/vehicles'] = [];
      fakeApi.responses['/bookings/active'] = null;
      fakeApi.responses['/services'] = [];
      fakeApi.responses['/catalog'] = [];
      fakeApi.responses['/addresses'] = [];

      final authProvider = AuthProvider(fakeApi, fakeStorage);
      final router = createAppRouter(authProvider);

      await tester.pumpWidget(
        MultiProvider(
          providers: [
            ChangeNotifierProvider<AuthProvider>.value(value: authProvider),
            Provider<ApiClient>.value(value: fakeApi),
            ChangeNotifierProvider<VehicleProvider>(create: (_) => VehicleProvider(fakeApi)),
            ChangeNotifierProvider<GarageProvider>(create: (_) => GarageProvider()),
            ChangeNotifierProvider<BookingFlowProvider>(create: (_) => BookingFlowProvider()),
            ChangeNotifierProvider<BookingProvider>(create: (_) => BookingProvider(fakeApi)),
            ChangeNotifierProvider<AddressProvider>(create: (_) => AddressProvider(fakeApi)),
            ChangeNotifierProvider<PartnerProvider>(create: (_) => PartnerProvider(fakeApi)),
            ChangeNotifierProvider<AdminProvider>(create: (_) => AdminProvider(fakeApi)),
            ChangeNotifierProvider<RewardsProvider>(create: (_) => RewardsProvider()),
          ],
          child: MaterialApp.router(
            routerConfig: router,
          ),
        ),
      );

      await tester.pumpAndSettle();

      // Verify it did NOT redirect to PartnerStatusScreen
      expect(find.byType(PartnerStatusScreen), findsNothing);
      expect(find.text('Application Under Review'), findsNothing);

      // Verify auth state remains CUSTOMER
      expect(authProvider.currentUser?.role, 'CUSTOMER');
      expect(authProvider.currentUser?.partnerApplication?['status'], 'PENDING_VERIFICATION');
    });
  });
}
