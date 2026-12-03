import 'dart:async';

import 'package:dio/dio.dart';
import 'package:flutter/material.dart';
import 'package:flutter_dotenv/flutter_dotenv.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:provider/provider.dart';
import 'package:starq_app/core/network/api_client.dart';
import 'package:starq_app/features/auth/presentation/auth_provider.dart';
import 'package:starq_app/features/auth/sign_in_screen.dart';
import 'package:starq_app/features/booking/widgets/customer_tracking_map.dart';

class _SignedOutAuth extends ChangeNotifier implements AuthProvider {
  @override
  bool get isLoading => false;

  @override
  bool get isServerUnavailable => false;

  @override
  String? get error => null;

  @override
  dynamic noSuchMethod(Invocation invocation) => super.noSuchMethod(invocation);
}

void main() {
  testWidgets('sign-in offers email and OTP but not Google or Apple', (
    tester,
  ) async {
    final auth = _SignedOutAuth();
    addTearDown(auth.dispose);
    await tester.pumpWidget(
      ChangeNotifierProvider<AuthProvider>.value(
        value: auth,
        child: const MaterialApp(home: SignInScreen()),
      ),
    );

    expect(find.text('Email Address'), findsOneWidget);
    expect(find.text('Log in with Mobile OTP'), findsOneWidget);
    expect(find.text('Google'), findsNothing);
    expect(find.text('Apple'), findsNothing);
  });

  for (final statusCode in [200, 403]) {
    testWidgets('leaving tracking during a poll handles HTTP $statusCode', (
      tester,
    ) async {
      dotenv.testLoad(mergeWith: {'API_BASE_URL': 'http://localhost:3000/api/v1'});
      final dio = ApiClient().dio;
      final delayedPoll = Completer<void>();
      var polls = 0;
      final interceptor = InterceptorsWrapper(
        onRequest: (options, handler) async {
          expect(options.path, '/bookings/id/partner-location');
          if (++polls == 1) {
            handler.reject(
              DioException(
                requestOptions: options,
                response: Response(requestOptions: options, statusCode: 403),
                type: DioExceptionType.badResponse,
              ),
            );
            return;
          }
          await delayedPoll.future;
          final response = Response<Map<String, dynamic>>(
            requestOptions: options,
            statusCode: statusCode,
            data: {
              'available': true,
              'latitude': 1.0,
              'longitude': 2.0,
              'recordedAt': '2026-12-03T10:00:00Z',
            },
          );
          if (statusCode == 200) {
            handler.resolve(response);
          } else {
            handler.reject(
              DioException(
                requestOptions: options,
                response: response,
                type: DioExceptionType.badResponse,
              ),
            );
          }
        },
      );
      dio.interceptors.insert(0, interceptor);
      addTearDown(() => dio.interceptors.remove(interceptor));

      await tester.pumpWidget(
        const MaterialApp(
          home: Scaffold(
            body: CustomerTrackingMap(bookingId: 'id', destLat: 0, destLng: 0),
          ),
        ),
      );
      await tester.pump(const Duration(milliseconds: 1));
      expect(find.text('Error fetching location'), findsOneWidget);

      await tester.pump(const Duration(seconds: 10));
      await tester.pump(const Duration(milliseconds: 1));
      expect(polls, 2);
      await tester.pumpWidget(const SizedBox.shrink());
      delayedPoll.complete();
      await tester.pump(const Duration(seconds: 10));
      expect(polls, 2);
    });
  }
}
