import 'dart:async';

import 'package:dio/dio.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_dotenv/flutter_dotenv.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:go_router/go_router.dart';
import 'package:provider/provider.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'package:starq_app/app/theme/app_theme.dart';
import 'package:starq_app/core/errors/app_exception.dart';
import 'package:starq_app/core/network/api_client.dart';
import 'package:starq_app/core/widgets/custom_button.dart';
import 'package:starq_app/features/booking/booking_summary_screen.dart';
import 'package:starq_app/features/providers/booking_provider.dart';

const native = MethodChannel('razorpay_flutter');
const bookingId = 'booking-test';
const retryPath = '/payments/retry/$bookingId';
const payable = <String, dynamic>{
  'bookingId': bookingId,
  'amountPaise': 29995,
  'checkoutState': 'payable',
  'orderId': 'order_test',
  'razorpayKeyId': 'rzp_test_fixture',
};
const confirmed = <String, dynamic>{
  'bookingId': bookingId,
  'amountPaise': 29995,
  'checkoutState': 'confirmed',
  'success': true,
};
const nativeSuccess = {
  'type': 0,
  'data': {
    'razorpay_order_id': 'order_test',
    'razorpay_payment_id': 'pay_test',
    'razorpay_signature': 'test_signature',
  },
};

class CheckoutApi implements ApiClient {
  final List<String> requests = [];
  FutureOr<Map<String, dynamic>> Function(String, Object?) respond;
  CheckoutApi(this.respond);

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
    requests.add(path);
    return Response<T>(
      requestOptions: RequestOptions(path: path),
      statusCode: 200,
      data: await respond(path, data) as T,
    );
  }

  @override
  dynamic noSuchMethod(Invocation invocation) => super.noSuchMethod(invocation);
}

Future<void> showSavedBooking(WidgetTester tester, CheckoutApi api) async {
  final provider = BookingProvider(api);
  final router = GoRouter(initialLocation: '/checkout', routes: [
    GoRoute(path: '/checkout', builder: (_, __) => BookingSummaryScreen(data: {
      'resumeBookingId': bookingId,
      'servicePrice': 299.95,
      'serviceTitle': 'Test wash',
      'date': DateTime.now().add(const Duration(days: 1)),
    })),
    GoRoute(path: '/order-confirmed', builder: (_, state) {
      final data = state.extra as Map<String, dynamic>;
      return Scaffold(body: Text('Confirmed ${data['bookingId']} at ${data['amount']}'));
    }),
  ]);
  addTearDown(provider.dispose);
  addTearDown(router.dispose);
  await tester.pumpWidget(ChangeNotifierProvider.value(
    value: provider,
    child: MaterialApp.router(routerConfig: router),
  ));
  await tester.pumpAndSettle();
}

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();
  final messenger = TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger;

  setUp(() {
    dotenv.testLoad(mergeWith: {'API_BASE_URL': 'http://localhost:3000/api/v1'});
    SharedPreferences.setMockInitialValues({});
    AppTextStyles.heading = const TextStyle();
    AppTextStyles.subheading = const TextStyle();
    AppTextStyles.body = const TextStyle();
    AppTextStyles.button = const TextStyle();
  });
  tearDown(() => messenger.setMockMethodCallHandler(native, null));

  test('submits the form without a device key and starts new only when replacing a named draft', () async {
    final payloads = <Map>[];
    final api = CheckoutApi((path, payload) {
      payloads.add(payload as Map);
      return payable;
    });
    final provider = BookingProvider(api);
    addTearDown(provider.dispose);
    final date = DateTime.utc(2030, 1, 1);
    await provider.createBooking('address-1', date, serviceId: 'service-1', vehicleId: 'vehicle-1', pointsToRedeem: 10);
    await provider.createBooking('address-1', date, serviceId: 'service-1', vehicleId: 'vehicle-1', replacesBookingId: 'booking-old');
    expect(payloads.first, isNot(contains('idempotencyKey')));
    expect(payloads.first, isNot(contains('startNew')));
    expect(payloads.first['pointsToRedeem'], 10);
    expect(payloads.last, containsPair('startNew', true));
    expect(payloads.last, containsPair('replacesBookingId', 'booking-old'));
    expect(api.requests, ['/bookings', '/bookings']);
  });

  testWidgets('double tap opens once, sends exact paise, and stays busy until server verification', (tester) async {
    final nativeReply = Completer<Object?>();
    final serverReply = Completer<Map<String, dynamic>>();
    var opens = 0;
    messenger.setMockMethodCallHandler(native, (call) {
      opens++;
      expect(call.method, 'open');
      expect(call.arguments['amount'], isA<int>());
      expect(call.arguments['amount'], 29995);
      return nativeReply.future;
    });
    final api = CheckoutApi((path, body) => path == retryPath ? payable : serverReply.future);
    await showSavedBooking(tester, api);
    expect(find.text('₹299.95'), findsOneWidget);
    await tester.tap(find.byType(AppButton));
    await tester.tap(find.byType(AppButton));
    await tester.pump();
    expect(find.byType(CircularProgressIndicator), findsOneWidget);
    expect(opens, 1);
    nativeReply.complete(nativeSuccess);
    await tester.pump();
    expect(find.byType(CircularProgressIndicator), findsOneWidget);
    expect(api.requests, [retryPath, '/payments/verify']);
    serverReply.complete(confirmed);
    await tester.pumpAndSettle();
    expect(find.text('Confirmed $bookingId at 299.95'), findsOneWidget);
  });

  for (final (code, message) in [
    (2, 'You closed Razorpay.'),
    (0, 'Payment was not completed.'),
  ]) {
    testWidgets('native result $code reconciles the same order on retry', (tester) async {
      final openedOrders = <Object?>[];
      messenger.setMockMethodCallHandler(native, (call) async {
        openedOrders.add(call.arguments['order_id']);
        if (openedOrders.length == 1) return {'type': 1, 'data': {'code': code}};
        return nativeSuccess;
      });
      final api = CheckoutApi((path, _) => path == retryPath ? payable : confirmed);
      await showSavedBooking(tester, api);
      await tester.tap(find.byType(AppButton));
      await tester.pumpAndSettle();
      expect(find.textContaining(message), findsOneWidget);
      ScaffoldMessenger.of(tester.element(find.byType(AppButton))).hideCurrentSnackBar();
      await tester.pumpAndSettle();
      await tester.tap(find.byType(AppButton));
      await tester.pumpAndSettle();
      expect(openedOrders, ['order_test', 'order_test']);
      expect(api.requests, [retryPath, retryPath, '/payments/verify']);
      expect(find.text('Confirmed $bookingId at 299.95'), findsOneWidget);
    });
  }

  testWidgets('shows a native launch failure and leaves the booking recoverable', (tester) async {
    messenger.setMockMethodCallHandler(native, (_) async => throw PlatformException(code: 'unavailable'));
    final api = CheckoutApi((_, __) => payable);
    await showSavedBooking(tester, api);
    await tester.tap(find.byType(AppButton));
    await tester.pumpAndSettle();
    expect(find.textContaining('Could not open Razorpay'), findsOneWidget);
    expect(api.requests, [retryPath]);
  });

  testWidgets('a missing integer amount cannot open checkout', (tester) async {
    final api = CheckoutApi((_, __) => {...payable, 'amountPaise': '29995'});
    await showSavedBooking(tester, api);
    await tester.tap(find.byType(AppButton));
    await tester.pumpAndSettle();
    expect(find.textContaining('valid payment amount'), findsOneWidget);
    expect(api.requests, [retryPath]);
  });

  testWidgets('reopened booking shows a confirmed server state without reopening Razorpay', (tester) async {
    final api = CheckoutApi((_, __) => confirmed);
    await showSavedBooking(tester, api);
    await tester.tap(find.byType(AppButton));
    await tester.pumpAndSettle();
    expect(find.text('Confirmed $bookingId at 299.95'), findsOneWidget);
    expect(api.requests, [retryPath]);
  });

  Map<String, dynamic> savedDraft({bool canStartNew = true}) => {
    ...payable,
    'resumed': true,
    'canStartNew': canStartNew,
    'draft': {
      'bookingId': bookingId,
      'scheduledAt': '2030-01-01T04:30:00.000Z',
      'service': {'id': 'service-saved', 'name': 'Saved wash'},
      'addons': [{'id': 'addon-1', 'name': 'Wax'}],
      'vehicle': {'id': 'vehicle-saved', 'make': 'Maruti', 'model': 'Swift', 'licensePlate': 'up16ab1234'},
      'address': {'id': 'address-saved', 'line1': '12 Saved Street', 'city': 'Noida'},
      'pointsToRedeem': 0,
    },
  };

  Future<void> showNewForm(WidgetTester tester, CheckoutApi api) async {
    final provider = BookingProvider(api);
    final router = GoRouter(initialLocation: '/checkout', routes: [
      GoRoute(path: '/checkout', builder: (_, __) => BookingSummaryScreen(data: {
        'addressId': 'address-form',
        'serviceId': 'service-form',
        'vehicleId': 'vehicle-form',
        'serviceTitle': 'Form wash',
        'servicePrice': 499,
        'date': DateTime.now().add(const Duration(days: 2)),
      })),
      GoRoute(path: '/order-confirmed', builder: (_, state) {
        final data = state.extra as Map<String, dynamic>;
        return Scaffold(body: Text('Confirmed ${data['bookingId']} for ${data['serviceTitle']} at ${data['amount']}'));
      }),
    ]);
    addTearDown(provider.dispose);
    addTearDown(router.dispose);
    await tester.pumpWidget(ChangeNotifierProvider.value(
      value: provider,
      child: MaterialApp.router(routerConfig: router),
    ));
    await tester.pumpAndSettle();
  }

  testWidgets('an open draft from another device is shown and paid with its saved details', (tester) async {
    final opened = <Object?>[];
    messenger.setMockMethodCallHandler(native, (call) async {
      opened.add(call.arguments['amount']);
      return nativeSuccess;
    });
    final api = CheckoutApi((path, _) => path == '/bookings' ? savedDraft() : confirmed);
    await showNewForm(tester, api);
    await tester.tap(find.text('Continue to Payment'));
    await tester.pumpAndSettle();
    expect(find.text('You have an unfinished booking'), findsOneWidget);
    expect(find.text('Saved wash + Wax'), findsOneWidget);
    expect(find.text('Maruti Swift · UP16AB1234'), findsOneWidget);
    expect(find.text('12 Saved Street, Noida'), findsOneWidget);
    expect(find.text('1 Jan 2030, 10:00 AM'), findsOneWidget);
    expect(find.text('₹299.95'), findsWidgets);
    await tester.tap(find.text('Continue with this booking'));
    await tester.pumpAndSettle();
    expect(opened, [29995]);
    expect(api.requests.where((path) => path != '/pricing/quote'), ['/bookings', '/payments/verify']);
    expect(find.text('Confirmed $bookingId for Saved wash + Wax at 299.95'), findsOneWidget);
  });

  testWidgets('starting a new booking names the saved draft it replaces', (tester) async {
    final bodies = <Map>[];
    final api = CheckoutApi((path, body) {
      if (path != '/bookings') return confirmed;
      bodies.add(body as Map);
      return bodies.length == 1 ? savedDraft() : {...payable, 'bookingId': 'booking-new', 'amountPaise': 1, 'resumed': false};
    });
    await showNewForm(tester, api);
    await tester.tap(find.text('Continue to Payment'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Start a new booking instead'));
    await tester.pumpAndSettle();
    expect(bodies.last, containsPair('startNew', true));
    expect(bodies.last, containsPair('replacesBookingId', bookingId));
    expect(bodies.last['serviceId'], 'service-form');
  });

  testWidgets('a draft that may still be charged cannot be replaced from the app', (tester) async {
    final api = CheckoutApi((path, _) => path == '/bookings' ? savedDraft(canStartNew: false) : confirmed);
    await showNewForm(tester, api);
    await tester.tap(find.text('Continue to Payment'));
    await tester.pumpAndSettle();
    expect(find.text('Start a new booking instead'), findsNothing);
    expect(find.textContaining('may still be in progress'), findsOneWidget);
  });
}
