import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:go_router/go_router.dart';
import 'package:provider/provider.dart';
import 'package:starq_app/core/errors/app_exception.dart';
import 'package:starq_app/features/auth/presentation/auth_provider.dart';
import 'package:starq_app/features/notifications/notification_bell.dart';
import 'package:starq_app/features/notifications/notification_provider.dart';
import 'package:starq_app/features/notifications/notifications_screen.dart';
import 'package:starq_app/features/notifications/push_service.dart';

import 'support/january_fakes.dart';

Map<String, dynamic> row(String id, String type, {bool read = false, String title = 'Payment received'}) => {
      'id': id, 'title': title, 'body': 'Payment of ₹299 received for booking STQ-1.', 'type': type,
      'bookingId': 'b1', 'createdAt': '2026-12-30T10:00:00Z', 'readAt': read ? '2026-12-30T11:00:00Z' : null,
    };

void main() {
  testWidgets('bell counts unread, opens the list, and a tap opens the booking', (tester) async {
    final api = RecordingApi({'/notifications': [row('n1', 'PAYMENT_RECEIVED'), row('n2', 'CONFIRMED', read: true, title: 'Booking confirmed')]});
    final router = GoRouter(routes: [
      GoRoute(path: '/', builder: (_, __) => const Scaffold(body: NotificationBell())),
      GoRoute(path: '/notifications', builder: (_, __) => const NotificationsScreen()),
      GoRoute(path: '/booking-details', builder: (_, state) => Text('booking ${state.extra}')),
    ]);
    await tester.pumpWidget(MultiProvider(
      providers: [
        ChangeNotifierProvider(create: (_) => NotificationProvider(api)),
        ChangeNotifierProvider<AuthProvider>.value(value: FakeAuth(FakeAuth.person('u1'))),
      ],
      child: MaterialApp.router(routerConfig: router),
    ));
    await tester.pumpAndSettle();
    expect(find.text('1'), findsOneWidget);

    await tester.tap(find.byType(NotificationBell));
    await tester.pumpAndSettle();
    expect(find.text('Booking confirmed'), findsOneWidget);
    await tester.tap(find.text('Payment received'));
    await tester.pumpAndSettle();
    expect(find.text('booking b1'), findsOneWidget);
    expect(api.calls, contains('PATCH /notifications/n1/read'));
  });

  test('a failed load says so and keeps nothing stale after sign-out', () async {
    final provider = NotificationProvider(RecordingApi({'/notifications': NetworkException()}));
    await provider.refresh();
    expect(provider.error, isNotNull);
    provider.clear();
    expect(provider.error, isNull);
  });

  group('push', () {
    late RecordingApi api;
    late FakeAuth auth;
    late NotificationProvider notifications;
    final opened = <String?>[];
    final received = <String>[];

    setUp(() {
      api = RecordingApi({'/notifications': <dynamic>[]});
      auth = FakeAuth();
      notifications = NotificationProvider(api);
      opened.clear();
      received.clear();
    });

    Future<PushService> start(FakePush backend) async {
      final push = PushService(api, auth, notifications, backend: backend);
      addTearDown(push.dispose);
      await push.start(onReceived: (m) => received.add(m.title), onOpened: (m) => opened.add(m.bookingId));
      return push;
    }

    test('registers after sign-in, follows a new token, and unregisters before sign-out', () async {
      final backend = FakePush();
      await start(backend);
      expect(api.calls, isEmpty);
      auth.become(FakeAuth.person('u1'));
      await pumpEventQueue();
      expect(api.calls.where((c) => c == 'POST /notifications/device-token'), hasLength(1));
      auth.become(auth.user); // Profile refreshes must not register again.
      await pumpEventQueue();
      expect(api.calls.where((c) => c == 'POST /notifications/device-token'), hasLength(1));

      backend.tokens.add('token-2');
      await pumpEventQueue();
      expect(api.bodies.last, {'token': 'token-2', 'platform': 'android'});
      await auth.beforeLogout!();
      expect(api.calls.last, 'DELETE /notifications/device-token');
      expect(api.bodies.last, {'token': 'token-2'});
    });

    test('a tap that starts the app waits for the session', () async {
      final backend = FakePush()..first = const PushMessage(type: 'CONFIRMED', bookingId: 'b9');
      await start(backend);
      expect(opened, isEmpty);
      auth.become(FakeAuth.person('u1'));
      await pumpEventQueue();
      expect(opened, ['b9']);
    });

    test('a message while the app is open refreshes the list and is shown', () async {
      final backend = FakePush();
      await start(backend);
      backend.incoming.add(const PushMessage(title: 'Partner assigned'));
      await pumpEventQueue();
      expect(received, ['Partner assigned']);
      expect(api.calls, contains('GET /notifications'));
    });

    test('without Firebase settings the in-app list still loads', () async {
      await start(FakePush(available: false));
      auth.become(FakeAuth.person('u1'));
      await pumpEventQueue();
      expect(api.calls, ['GET /notifications']);
    });
  });
}
