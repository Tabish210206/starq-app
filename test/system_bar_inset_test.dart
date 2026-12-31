import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:provider/provider.dart';
import 'package:starq_app/core/network/api_client.dart';
import 'package:starq_app/core/widgets/bottom_nav_bar.dart';
import 'package:starq_app/core/widgets/system_bar_inset.dart';
import 'package:starq_app/features/auth/presentation/auth_provider.dart';
import 'package:starq_app/features/notifications/notification_provider.dart';
import 'package:starq_app/features/notifications/push_service.dart';
import 'package:starq_app/main.dart';

import 'support/january_fakes.dart';

void main() {
  void screen(WidgetTester tester, {double bottom = 0, double right = 0, double keyboard = 0}) {
    tester.view.devicePixelRatio = 1;
    tester.view.physicalSize = const Size(400, 800);
    tester.view.viewPadding = FakeViewPadding(top: 32, bottom: bottom, right: right);
    tester.view.padding = FakeViewPadding(top: 32, bottom: keyboard > 0 ? 0 : bottom, right: right);
    tester.view.viewInsets = FakeViewPadding(bottom: keyboard);
    addTearDown(tester.view.reset);
  }

  Widget app(Widget home) => MaterialApp(builder: (_, child) => SystemBarInset(child: child!), home: home);

  for (final (name, inset) in [('gesture bar', 24.0), ('3-button bar', 48.0), ('tall bar', 96.0)]) {
    testWidgets('nothing sits under the $name', (tester) async {
      screen(tester, bottom: inset);
      final limit = 800 - inset;
      await tester.pumpWidget(app(Builder(
        builder: (context) => Scaffold(
          body: Align(
            alignment: Alignment.bottomCenter,
            child: ElevatedButton(
              onPressed: () => showModalBottomSheet<void>(
                context: context,
                builder: (_) => Column(
                  mainAxisSize: MainAxisSize.min,
                  children: [ElevatedButton(onPressed: () {}, child: const Text('Pay in sheet'))],
                ),
              ),
              child: const Text('Pinned'),
            ),
          ),
          floatingActionButton: FloatingActionButton(
            onPressed: () => ScaffoldMessenger.of(context).showSnackBar(const SnackBar(content: Text('Saved'))),
          ),
          bottomNavigationBar: const AppBottomNav(currentIndex: 0, items: customerNavItems),
        ),
      )));
      expect(tester.getRect(find.byType(AppBottomNav)).bottom, limit);
      expect(tester.getRect(find.byType(FloatingActionButton)).bottom, lessThan(limit));

      await tester.tap(find.text('Pinned'));
      await tester.pumpAndSettle();
      expect(tester.getRect(find.widgetWithText(ElevatedButton, 'Pay in sheet')).bottom, lessThanOrEqualTo(limit));
      Navigator.of(tester.element(find.text('Pay in sheet'))).pop();
      await tester.pumpAndSettle();

      await tester.tap(find.byType(FloatingActionButton));
      await tester.pumpAndSettle();
      expect(tester.getRect(find.text('Saved')).bottom, lessThan(limit));
    });
  }

  testWidgets('the keyboard lifts a field to its edge without a gap', (tester) async {
    screen(tester, bottom: 48, keyboard: 300);
    await tester.pumpWidget(app(const Scaffold(
      body: Align(alignment: Alignment.bottomCenter, child: SizedBox(key: Key('field'), height: 40, width: 40)),
    )));
    expect(tester.getRect(find.byKey(const Key('field'))).bottom, 500);
  });

  testWidgets('side navigation buttons in landscape do not cover content', (tester) async {
    screen(tester, right: 48);
    await tester.pumpWidget(app(const Scaffold(body: SizedBox.expand(key: Key('body')))));
    expect(tester.getRect(find.byKey(const Key('body'))).right, 352);
  });

  testWidgets('the real app is wrapped', (tester) async {
    screen(tester, bottom: 48);
    final api = RecordingApi();
    final auth = FakeAuth();
    final notifications = NotificationProvider(api);
    await tester.pumpWidget(MultiProvider(
      providers: [
        Provider<ApiClient>.value(value: api),
        ChangeNotifierProvider<AuthProvider>.value(value: auth),
        ChangeNotifierProvider.value(value: notifications),
        Provider.value(value: PushService(api, auth, notifications, backend: FakePush(available: false))),
      ],
      child: const MyApp(),
    ));
    await tester.pump(const Duration(seconds: 1));
    expect(tester.getRect(find.byType(Navigator).first).bottom, 752);
    await tester.pumpWidget(const SizedBox());
  });
}
