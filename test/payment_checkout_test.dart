import 'dart:async';

import 'package:dio/dio.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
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
    SharedPreferences.setMockInitialValues({});
    AppTextStyles.heading = const TextStyle();
    AppTextStyles.subheading = const TextStyle();
    AppTextStyles.body = const TextStyle();
    AppTextStyles.button = const TextStyle();
  });
  tearDown(() => messenger.setMockMethodCallHandler(native, null));

  test('a lost create response replays one stable key and then uses the retry API after restart', () async {
    final payloads = <Map>[];
    final api = CheckoutApi((path, payload) {
      if (path == retryPath) return confirmed;
      payloads.add(payload as Map);
      if (payloads.length == 1) throw NetworkException();
      return payable;
    });
    final date = DateTime.utc(2030, 1, 1);
    Future<Map<String, dynamic>?> submit(BookingProvider provider, int points) => provider.createBooking(
      'address-1', date, serviceId: 'service-1', vehicleId: 'vehicle-1', accountId: 'customer-1', pointsToRedeem: points,
    );
    final first = BookingProvider(api);
    expect(await submit(first, 10), isNull);
    first.dispose();
    final relaunched = BookingProvider(api);
    expect(await submit(relaunched, 0), containsPair('orderId', 'order_test'));
    relaunched.dispose();
    final reentered = BookingProvider(api);
    addTearDown(reentered.dispose);
    expect(await submit(reentered, 5), containsPair('checkoutState', 'confirmed'));
    expect(payloads.first['idempotencyKey'], isA<String>());
    expect(payloads.first['pointsToRedeem'], 10);
    expect(payloads.last, payloads.first);
    expect(api.requests, ['/bookings', '/bookings', retryPath]);
  });

  test('a closed saved checkout requires explicit clearance to rebook', () async {
    final keys = <Object?>[];
    var retryState = 'review';
    var canRebook = false;
    final api = CheckoutApi((path, payload) {
      if (path == retryPath) return {'bookingId': bookingId, 'amountPaise': 29995, 'checkoutState': retryState, 'canRebook': canRebook};
      final rebooked = {...payable, 'bookingId': 'booking-new'};
      if (path == '/payments/retry/booking-new') return rebooked;
      keys.add((payload as Map)['idempotencyKey']);
      return keys.length == 1 ? payable : rebooked;
    });
    final provider = BookingProvider(api);
    addTearDown(provider.dispose);
    Future<Map<String, dynamic>?> submit() => provider.createBooking(
      'address-1', DateTime.utc(2030, 1, 1), serviceId: 'service-1', vehicleId: 'vehicle-1', accountId: 'customer-1',
    );

    expect(await submit(), containsPair('bookingId', bookingId));
    expect(await submit(), containsPair('checkoutState', 'review'));
    retryState = 'closed';
    expect(await submit(), containsPair('bookingId', bookingId));
    canRebook = true;
    expect(await submit(), containsPair('bookingId', 'booking-new'));
    expect(await submit(), containsPair('bookingId', 'booking-new'));
    expect(keys, hasLength(2));
    expect(keys[1], isNot(keys[0]));
    expect(api.requests, ['/bookings', retryPath, retryPath, retryPath, '/bookings', '/payments/retry/booking-new']);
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
}
