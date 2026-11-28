import 'dart:typed_data';
import 'package:dio/dio.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:provider/provider.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'package:starq_app/core/network/api_client.dart';
import 'package:starq_app/core/storage/secure_storage_service.dart';
import 'package:starq_app/features/admin/admin_dashboard_screen.dart';
import 'package:starq_app/features/auth/presentation/auth_provider.dart';
import 'package:starq_app/features/partner_onboarding/data/file_picker_service.dart';
import 'package:starq_app/features/partner_onboarding/screens/partner_onboarding_wizard_screen.dart';
import 'package:starq_app/features/providers/admin_provider.dart';

class FakeApiClient implements ApiClient {
  final Map<String, dynamic> responses = {};
  final List<String> requestedPaths = [];
  final List<dynamic> requestBodies = [];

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
    requestBodies.add(data);
    if (responses.containsKey(path + '__ERROR')) {
      throw DioException(
        requestOptions: RequestOptions(path: path),
        response: Response(
          statusCode: 400,
          data: {'message': responses[path + '__ERROR']},
          requestOptions: RequestOptions(path: path),
        ),
      );
    }
    final res = responses[path] ?? {'success': true};
    return Response<T>(
      data: res as T,
      statusCode: 200,
      requestOptions: RequestOptions(path: path),
    );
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
    requestedPaths.add(path);
    requestBodies.add(data);
    final res = responses[path] ?? {'success': true};
    return Response<T>(
      data: res as T,
      statusCode: 200,
      requestOptions: RequestOptions(path: path),
    );
  }

  @override
  dynamic noSuchMethod(Invocation invocation) => super.noSuchMethod(invocation);
}

class FakeSecureStorage implements SecureStorageService {
  String? token = 'mock_access_token';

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
  });

  group('FIX 1: Partner Document Upload Validation Tests', () {
    testWidgets('1. Tapping upload without selecting a file shows clear error and keeps submit disabled', (tester) async {
      final fakeApi = FakeApiClient();
      final fakeStorage = FakeSecureStorage();
      final auth = AuthProvider(fakeApi, fakeStorage);

      fakeApi.responses['/auth/me'] = {
        'id': 'u1',
        'email': 'partner@test.com',
        'fullName': 'Ramesh Kumar',
        'phone': '9876543210',
        'role': 'CUSTOMER',
        'roles': ['CUSTOMER'],
      };
      await auth.fetchMe();

      Future<PickedFileData?> nullPicker({required List<String> allowedExtensions, required String typeLabel}) async {
        return null;
      }

      await tester.pumpWidget(
        MultiProvider(
          providers: [
            Provider<ApiClient>.value(value: fakeApi),
            ChangeNotifierProvider<AuthProvider>.value(value: auth),
          ],
          child: MaterialApp(
            home: PartnerOnboardingWizardScreen(filePickerHandler: nullPicker),
          ),
        ),
      );
      await tester.pumpAndSettle();

      // Wizard starts on Step 2 because phone exists
      expect(find.text('Step 2 of 3'), findsOneWidget);
      final fields = find.byType(TextField);
      await tester.enterText(fields.at(0), 'Ramesh Kumar');
      await tester.enterText(fields.at(1), 'ramesh@example.com');
      await tester.enterText(fields.at(2), 'Shop 4, MG Road');
      await tester.enterText(fields.at(3), 'Mumbai');
      await tester.enterText(fields.at(4), '400001');
      await tester.ensureVisible(find.text('Next: Upload Documents'));
      await tester.tap(find.text('Next: Upload Documents'));
      await tester.pumpAndSettle();

      // Step 3
      expect(find.text('Upload Documents'), findsOneWidget);
      expect(find.text('Upload Photo'), findsOneWidget);
      expect(find.text('Upload ID Proof'), findsOneWidget);

      // Verify submit button is disabled initially
      final submitButton = tester.widget<ElevatedButton>(find.widgetWithText(ElevatedButton, 'Submit Application'));
      expect(submitButton.onPressed, isNull);

      // Tap Upload Photo with null picker
      await tester.tap(find.text('Upload Photo'));
      await tester.pumpAndSettle();

      // Expect "No file selected." error
      expect(find.textContaining('No file selected. Please choose a photo.'), findsOneWidget);
      // Submit button still disabled
      final submitButtonStillDisabled = tester.widget<ElevatedButton>(find.widgetWithText(ElevatedButton, 'Submit Application'));
      expect(submitButtonStillDisabled.onPressed, isNull);
    });

    testWidgets('2. Selecting unsupported file type or oversized file shows validation errors', (tester) async {
      final fakeApi = FakeApiClient();
      final fakeStorage = FakeSecureStorage();
      final auth = AuthProvider(fakeApi, fakeStorage);
      fakeApi.responses['/auth/me'] = {
        'id': 'u1',
        'email': 'partner@test.com',
        'fullName': 'Ramesh Kumar',
        'phone': '9876543210',
        'role': 'CUSTOMER',
        'roles': ['CUSTOMER'],
      };
      await auth.fetchMe();

      PickedFileData? fileToReturn;
      Future<PickedFileData?> dynamicPicker({required List<String> allowedExtensions, required String typeLabel}) async {
        return fileToReturn;
      }

      await tester.pumpWidget(
        MultiProvider(
          providers: [
            Provider<ApiClient>.value(value: fakeApi),
            ChangeNotifierProvider<AuthProvider>.value(value: auth),
          ],
          child: MaterialApp(
            home: PartnerOnboardingWizardScreen(filePickerHandler: dynamicPicker),
          ),
        ),
      );
      await tester.pumpAndSettle();

      final fields = find.byType(TextField);
      await tester.enterText(fields.at(0), 'Ramesh Kumar');
      await tester.enterText(fields.at(1), 'ramesh@example.com');
      await tester.enterText(fields.at(2), 'Shop 4, MG Road');
      await tester.enterText(fields.at(3), 'Mumbai');
      await tester.enterText(fields.at(4), '400001');
      await tester.ensureVisible(find.text('Next: Upload Documents'));
      await tester.tap(find.text('Next: Upload Documents'));
      await tester.pumpAndSettle();

      // Case A: Unsupported file type (.txt)
      fileToReturn = PickedFileData(
        name: 'test.txt',
        bytes: Uint8List.fromList([1, 2, 3]),
        size: 3,
        extension: 'txt',
      );
      await tester.tap(find.text('Upload Photo'));
      await tester.pumpAndSettle();
      expect(find.textContaining('Unsupported file type (.txt)'), findsOneWidget);

      // Case B: File too large (> 5 MB)
      fileToReturn = PickedFileData(
        name: 'huge.jpg',
        bytes: Uint8List(6 * 1024 * 1024),
        size: 6 * 1024 * 1024,
        extension: 'jpg',
      );
      await tester.tap(find.text('Upload Photo'));
      await tester.pumpAndSettle();
      expect(find.textContaining('File too large (6.0 MB)'), findsOneWidget);
    });

    testWidgets('3. Upload failure displays error and allows retry; success enables submit', (tester) async {
      final fakeApi = FakeApiClient();
      final fakeStorage = FakeSecureStorage();
      final auth = AuthProvider(fakeApi, fakeStorage);
      fakeApi.responses['/auth/me'] = {
        'id': 'u1',
        'email': 'partner@test.com',
        'fullName': 'Ramesh Kumar',
        'phone': '9876543210',
        'role': 'CUSTOMER',
        'roles': ['CUSTOMER'],
      };
      await auth.fetchMe();

      PickedFileData? fileToReturn = PickedFileData(
        name: 'photo.jpg',
        bytes: Uint8List.fromList([10, 20, 30]),
        size: 3,
        extension: 'jpg',
      );
      Future<PickedFileData?> dynamicPicker({required List<String> allowedExtensions, required String typeLabel}) async {
        return fileToReturn;
      }

      await tester.pumpWidget(
        MultiProvider(
          providers: [
            Provider<ApiClient>.value(value: fakeApi),
            ChangeNotifierProvider<AuthProvider>.value(value: auth),
          ],
          child: MaterialApp(
            home: PartnerOnboardingWizardScreen(filePickerHandler: dynamicPicker),
          ),
        ),
      );
      await tester.pumpAndSettle();

      final fields = find.byType(TextField);
      await tester.enterText(fields.at(0), 'Ramesh Kumar');
      await tester.enterText(fields.at(1), 'ramesh@example.com');
      await tester.enterText(fields.at(2), 'Shop 4, MG Road');
      await tester.enterText(fields.at(3), 'Mumbai');
      await tester.enterText(fields.at(4), '400001');
      await tester.ensureVisible(find.text('Next: Upload Documents'));
      await tester.tap(find.text('Next: Upload Documents'));
      await tester.pumpAndSettle();

      // Configure upload to fail first
      fakeApi.responses['/partners/upload-document__ERROR'] = 'Backend storage unavailable';
      await tester.tap(find.text('Upload Photo'));
      await tester.pumpAndSettle();

      expect(find.textContaining('Upload failure: Backend storage unavailable. Please retry.'), findsOneWidget);
      expect(tester.widget<ElevatedButton>(find.widgetWithText(ElevatedButton, 'Submit Application')).onPressed, isNull);

      // Now retry upload photo with success
      fakeApi.responses.remove('/partners/upload-document__ERROR');
      fakeApi.responses['/partners/upload-document'] = {
        'success': true,
        'storedFilename': 'stored_photo_123.jpg',
      };
      await tester.tap(find.text('Upload Photo'));
      await tester.pumpAndSettle();

      expect(find.text('Photo Uploaded: photo.jpg'), findsOneWidget);

      // Now upload ID Proof
      fileToReturn = PickedFileData(
        name: 'aadhaar.pdf',
        bytes: Uint8List.fromList([40, 50, 60]),
        size: 3,
        extension: 'pdf',
      );
      fakeApi.responses['/partners/upload-document'] = {
        'success': true,
        'storedFilename': 'stored_aadhaar_456.pdf',
      };
      await tester.ensureVisible(find.text('Upload ID Proof'));
      await tester.tap(find.text('Upload ID Proof'));
      await tester.pumpAndSettle();

      expect(find.text('Document Uploaded: aadhaar.pdf'), findsOneWidget);

      // Both are uploaded! Submit Application must now be enabled!
      final enabledSubmit = tester.widget<ElevatedButton>(find.widgetWithText(ElevatedButton, 'Submit Application'));
      expect(enabledSubmit.onPressed, isNotNull);

      // Mock submit endpoint
      fakeApi.responses['/partners/apply'] = {
        'id': 'app-1',
        'applicationId': 'STQ-APP-99999',
        'status': 'PENDING_VERIFICATION',
      };

      await tester.ensureVisible(find.widgetWithText(ElevatedButton, 'Submit Application'));
      await tester.tap(find.widgetWithText(ElevatedButton, 'Submit Application'));
      await tester.pumpAndSettle();

      expect(fakeApi.requestedPaths, contains('/partners/apply'));
    });
  });

  group('FIX 2: Admin Dashboard Applications Tab Tests', () {
    test('1. AdminProvider.refreshAll fetches partner applications from API', () async {
      final fakeApi = FakeApiClient();
      final adminProvider = AdminProvider(fakeApi);

      fakeApi.responses['/admin/stats'] = {'totalRevenue': 0, 'activeBookings': 0, 'activePartners': 0, 'rating': 5.0};
      fakeApi.responses['/admin/bookings'] = [];
      fakeApi.responses['/admin/partners'] = [];
      fakeApi.responses['/admin/partner-applications'] = [
        {
          'id': 'app-101',
          'applicationId': 'STQ-APP-20261101-ABCD',
          'fullName': 'Sunil Verma',
          'phone': '9876543210',
          'city': 'Bengaluru',
          'address': 'Koramangala 4th Block',
          'status': 'PENDING_VERIFICATION',
          'createdAt': '2026-11-01T10:00:00.000Z',
          'user': {'email': 'sunil@starq.app'},
        },
        {
          'id': 'app-102',
          'applicationId': 'STQ-APP-20261102-EFGH',
          'fullName': 'Aakash Sharma',
          'phone': '9123456780',
          'city': 'Delhi',
          'address': 'Connaught Place',
          'status': 'APPROVED',
          'createdAt': '2026-11-02T10:00:00.000Z',
          'user': {'email': 'aakash@starq.app'},
        },
      ];

      await adminProvider.refreshAll();

      expect(fakeApi.requestedPaths, contains('/admin/partner-applications'));
      expect(adminProvider.applications.length, 2);
      expect(adminProvider.applications.first['fullName'], 'Sunil Verma');
      expect(adminProvider.applications.first['applicationId'], 'STQ-APP-20261101-ABCD');
      expect(adminProvider.applications.first['status'], 'PENDING_VERIFICATION');
    });

    testWidgets('2. AdminDashboardScreen displays Applications tab with applicant details', (tester) async {
      final fakeApi = FakeApiClient();
      final fakeStorage = FakeSecureStorage();
      final auth = AuthProvider(fakeApi, fakeStorage);
      final adminProvider = AdminProvider(fakeApi);

      fakeApi.responses['/admin/stats'] = {'totalRevenue': 0, 'activeBookings': 0, 'activePartners': 0, 'rating': 5.0};
      fakeApi.responses['/admin/bookings'] = [];
      fakeApi.responses['/admin/partners'] = [];
      fakeApi.responses['/admin/partner-applications'] = [
        {
          'id': 'app-101',
          'applicationId': 'STQ-APP-20261101-ABCD',
          'fullName': 'Sunil Verma',
          'phone': '9876543210',
          'city': 'Bengaluru',
          'address': 'Koramangala 4th Block',
          'status': 'PENDING_VERIFICATION',
          'createdAt': '2026-11-01T10:00:00.000Z',
          'user': {'email': 'sunil@starq.app'},
        },
      ];

      await adminProvider.refreshAll();

      await tester.pumpWidget(
        MultiProvider(
          providers: [
            ChangeNotifierProvider<AuthProvider>.value(value: auth),
            ChangeNotifierProvider<AdminProvider>.value(value: adminProvider),
          ],
          child: const MaterialApp(
            home: AdminDashboardScreen(),
          ),
        ),
      );
      await tester.pumpAndSettle();

      // Verify Applications Tab is present
      expect(find.textContaining('Applications'), findsOneWidget);

      // Tap on Applications tab
      await tester.tap(find.textContaining('Applications'));
      await tester.pumpAndSettle();

      // Check applicant card details
      expect(find.text('Sunil Verma'), findsOneWidget);
      expect(find.textContaining('STQ-APP-20261101-ABCD'), findsOneWidget);
      expect(find.textContaining('Bengaluru'), findsOneWidget);
      expect(find.text('PENDING VERIFICATION'), findsOneWidget);

      // Action buttons: Approve and Reject
      expect(find.text('Approve'), findsOneWidget);
      expect(find.text('Reject'), findsOneWidget);
    });

    testWidgets('3. Rejection dialog requires mandatory rejection reason', (tester) async {
      final fakeApi = FakeApiClient();
      final fakeStorage = FakeSecureStorage();
      final auth = AuthProvider(fakeApi, fakeStorage);
      final adminProvider = AdminProvider(fakeApi);

      fakeApi.responses['/admin/stats'] = {'totalRevenue': 0, 'activeBookings': 0, 'activePartners': 0, 'rating': 5.0};
      fakeApi.responses['/admin/bookings'] = [];
      fakeApi.responses['/admin/partners'] = [];
      fakeApi.responses['/admin/partner-applications'] = [
        {
          'id': 'app-101',
          'applicationId': 'STQ-APP-20261101-ABCD',
          'fullName': 'Sunil Verma',
          'phone': '9876543210',
          'city': 'Bengaluru',
          'status': 'PENDING_VERIFICATION',
          'createdAt': '2026-11-01T10:00:00.000Z',
        },
      ];

      await adminProvider.refreshAll();

      await tester.pumpWidget(
        MultiProvider(
          providers: [
            ChangeNotifierProvider<AuthProvider>.value(value: auth),
            ChangeNotifierProvider<AdminProvider>.value(value: adminProvider),
          ],
          child: const MaterialApp(
            home: AdminDashboardScreen(),
          ),
        ),
      );
      await tester.pumpAndSettle();

      await tester.tap(find.textContaining('Applications'));
      await tester.pumpAndSettle();

      // Tap Reject button
      await tester.tap(find.text('Reject'));
      await tester.pumpAndSettle();

      // Rejection dialog opens
      expect(find.text('Reject Partner Application'), findsOneWidget);
      expect(find.text('Confirm Reject'), findsOneWidget);

      // Confirm Reject without typing reason
      await tester.tap(find.widgetWithText(ElevatedButton, 'Confirm Reject'));
      await tester.pumpAndSettle();

      // Should show validation error in dialog
      expect(find.text('Please provide a valid rejection reason.'), findsOneWidget);
      expect(fakeApi.requestedPaths, isNot(contains('/admin/partner-applications/app-101/reject')));

      // Now enter a valid rejection reason
      await tester.enterText(find.byType(TextField), 'Document blurry and unreadable.');
      fakeApi.responses['/admin/partner-applications/app-101/reject'] = {
        'id': 'app-101',
        'status': 'REJECTED',
        'rejectionReason': 'Document blurry and unreadable.',
      };

      await tester.tap(find.widgetWithText(ElevatedButton, 'Confirm Reject'));
      await tester.pumpAndSettle();

      // Verifies reject endpoint was called
      expect(fakeApi.requestedPaths, contains('/admin/partner-applications/app-101/reject'));
    });
  });
}
