import 'package:dio/dio.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:go_router/go_router.dart';
import 'package:provider/provider.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'package:starq_app/core/errors/app_exception.dart';
import 'package:starq_app/core/storage/local_cache_service.dart';
import 'package:starq_app/features/auth/presentation/auth_provider.dart';
import 'package:starq_app/features/partner/partner_dashboard_screen.dart';
import 'package:starq_app/features/profile/profile_screen.dart';
import 'package:starq_app/features/providers/partner_provider.dart';
import 'package:starq_app/features/providers/rewards_provider.dart';
import 'package:starq_app/features/support/policy_screen.dart';

import 'auth_test.dart' show FakeApiClient, FakeSecureStorage;
import 'partner_dashboard_phase2_test.dart' show FakePartnerProvider;
import 'profile_navigation_test.dart' show StubPointsRepository;

class _DeletionApi extends FakeApiClient {
  final deletedPaths = <String>[];
  bool hasOpenBooking = false;

  @override
  Future<Response<T>> delete<T>(
    String path, {
    dynamic data,
    Map<String, dynamic>? queryParameters,
    Options? options,
  }) async {
    deletedPaths.add(path);
    if (hasOpenBooking) {
      throw AppException(
          'Resolve active bookings before deleting your account.',
          statusCode: 409);
    }
    return Response<T>(
        requestOptions: RequestOptions(path: path), statusCode: 200);
  }
}

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  setUp(() async {
    SharedPreferences.setMockInitialValues({'cached_addresses_fixture': '[]'});
    await LocalCacheService().init();
  });

  for (final partner in [false, true]) {
    testWidgets(
        '${partner ? 'partner' : 'customer'} can review, cancel and confirm account deletion',
        (tester) async {
      final api = _DeletionApi()
        ..mockResponseData = {
          'id': 'fixture',
          'fullName': 'Fixture User',
          'email': 'fixture@example.test',
          'role': partner ? 'PARTNER' : 'CUSTOMER',
        };
      final storage = FakeSecureStorage()..token = 'fixture-token';
      final auth = AuthProvider(api, storage);
      final rewards = RewardsProvider(StubPointsRepository());
      final partnerProvider = FakePartnerProvider();
      final router = GoRouter(routes: [
        GoRoute(
            path: '/',
            builder: (_, __) => partner
                ? const PartnerDashboardScreen()
                : const ProfileScreen()),
        GoRoute(
            path: '/onboarding',
            builder: (_, __) => const Scaffold(body: Text('Onboarding'))),
      ]);
      addTearDown(router.dispose);
      addTearDown(auth.dispose);
      addTearDown(rewards.dispose);
      addTearDown(partnerProvider.dispose);
      await tester.pumpWidget(MultiProvider(providers: [
        ChangeNotifierProvider<AuthProvider>.value(value: auth),
        ChangeNotifierProvider<RewardsProvider>.value(value: rewards),
        ChangeNotifierProvider<PartnerProvider>.value(value: partnerProvider),
      ], child: MaterialApp.router(routerConfig: router)));
      await tester.pumpAndSettle();

      Future<void> openConfirmation() async {
        if (partner) {
          await tester.tap(find.byTooltip('Account options'));
          await tester.pumpAndSettle();
        } else {
          await tester.ensureVisible(find.text('Delete Account'));
        }
        await tester.tap(find.text('Delete Account'));
        await tester.pumpAndSettle();
      }

      await openConfirmation();
      expect(find.textContaining('partner applications and ID files'),
          findsOneWidget);
      expect(find.textContaining('booking and payment records are kept'),
          findsOneWidget);
      await tester.tap(find.text('Cancel'));
      await tester.pumpAndSettle();
      expect(api.deletedPaths, isEmpty);

      api.hasOpenBooking = true;
      await openConfirmation();
      await tester.tap(find.text('Delete'));
      await tester.pumpAndSettle();
      expect(find.text('Resolve active bookings before deleting your account.'),
          findsOneWidget);
      expect(auth.isAuthenticated, isTrue);

      api.hasOpenBooking = false;
      await openConfirmation();
      await tester.tap(find.text('Delete'));
      await tester.pumpAndSettle();
      expect(api.deletedPaths, ['/auth/me', '/auth/me']);
      expect(find.text('Onboarding'), findsOneWidget);
      expect(storage.token, isNull);
      expect(LocalCacheService().getString('cached_addresses_fixture'), isNull);
    });
  }

  testWidgets(
      'only a configured HTTPS privacy policy launches the external browser',
      (tester) async {
    const url = String.fromEnvironment('PRIVACY_POLICY_URL');
    const channel = MethodChannel('plugins.flutter.io/url_launcher');
    final messenger = tester.binding.defaultBinaryMessenger;
    final launches = <MethodCall>[];
    messenger.setMockMethodCallHandler(channel, (call) async {
      launches.add(call);
      return false;
    });
    addTearDown(() => messenger.setMockMethodCallHandler(channel, null));
    await tester
        .pumpWidget(const MaterialApp(home: PolicyScreen(policyId: 'privacy')));
    final link = find.text('Open full privacy policy');
    final uri = Uri.tryParse(url);
    if (uri == null || uri.scheme != 'https' || uri.host.isEmpty) {
      expect(link, findsNothing);
      return;
    }
    await tester.tap(link);
    await tester.pumpAndSettle();
    expect(launches.single.method, 'launch');
    expect(launches.single.arguments, containsPair('url', url));
    expect(launches.single.arguments, containsPair('useWebView', false));
    expect(find.text('Could not open the privacy policy.'), findsOneWidget);
  });
}
