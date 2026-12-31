import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:go_router/go_router.dart';
import 'package:provider/provider.dart';
import 'package:starq_app/app/router/app_routes.dart';
import 'package:starq_app/app/theme/app_theme.dart';
import 'package:starq_app/core/network/api_client.dart';
import 'package:starq_app/core/storage/secure_storage_service.dart';
import 'package:starq_app/core/widgets/system_bar_inset.dart';
import 'package:starq_app/features/auth/presentation/auth_provider.dart';
import 'package:starq_app/features/notifications/notification_provider.dart';
import 'package:starq_app/features/notifications/notifications_screen.dart';
import 'package:starq_app/features/notifications/push_service.dart';
import 'package:starq_app/features/providers/vehicle_provider.dart';
import 'package:starq_app/features/providers/booking_provider.dart';
import 'package:starq_app/features/providers/address_provider.dart';
import 'package:starq_app/features/providers/partner_provider.dart';
import 'package:starq_app/features/providers/admin_provider.dart';
import 'package:starq_app/core/storage/local_cache_service.dart';
import 'package:starq_app/features/vehicles/presentation/garage_provider.dart';
import 'package:starq_app/features/booking/presentation/booking_flow_provider.dart';
import 'package:starq_app/core/config/env_config.dart';

import 'package:starq_app/features/providers/rewards_provider.dart';

void main() async {
  WidgetsFlutterBinding.ensureInitialized();
  await LocalCacheService().init();
  await EnvConfig.init();
  final apiClient = ApiClient();
  apiClient.configure(); // Using singleton
  final auth = AuthProvider(apiClient, SecureStorageService());
  apiClient.onUnauthorized = auth.expireSession;
  final notifications = NotificationProvider(apiClient);

  runApp(
    MultiProvider(
      providers: [
        Provider<ApiClient>.value(
          value: apiClient,
        ),
        ChangeNotifierProvider.value(value: auth),
        ChangeNotifierProvider.value(value: notifications),
        Provider<PushService>(
          create: (_) => PushService(apiClient, auth, notifications),
          dispose: (_, push) => push.dispose(),
        ),
        ChangeNotifierProvider(
          create: (_) => VehicleProvider(apiClient),
        ),
        ChangeNotifierProvider(
          create: (_) => GarageProvider()..load(),
        ),
        ChangeNotifierProvider(
          create: (_) => BookingFlowProvider(),
        ),
        ChangeNotifierProvider(
          create: (_) => BookingProvider(apiClient)..fetchCatalog(),
        ),
        ChangeNotifierProvider(
          create: (_) => AddressProvider(apiClient),
        ),
        ChangeNotifierProvider(
          create: (_) => PartnerProvider(apiClient),
        ),
        ChangeNotifierProvider(
          create: (_) => AdminProvider(apiClient),
        ),
        ChangeNotifierProvider(
          create: (_) => RewardsProvider(),
        ),
      ],
      child: const MyApp(),
    ),
  );
}

class MyApp extends StatefulWidget {
  const MyApp({super.key});

  @override
  State<MyApp> createState() => _MyAppState();
}

class _MyAppState extends State<MyApp> {
  final _messenger = GlobalKey<ScaffoldMessengerState>();
  late final GoRouter _router = createAppRouter(context.read<AuthProvider>());
  late final AppLifecycleListener _lifecycle;

  @override
  void initState() {
    super.initState();
    _lifecycle = AppLifecycleListener(onResume: () {
      if (context.read<AuthProvider>().isAuthenticated) context.read<NotificationProvider>().refresh();
    });
    unawaited(context.read<PushService>().start(onReceived: _showBanner, onOpened: _open));
  }

  @override
  void dispose() {
    _lifecycle.dispose();
    _router.dispose();
    super.dispose();
  }

  void _open(PushMessage message) {
    final context = _router.routerDelegate.navigatorKey.currentContext;
    if (context != null) openNotificationTarget(context, type: message.type, bookingId: message.bookingId);
  }

  // Android does not show a push while the app is open, so show it here.
  void _showBanner(PushMessage message) {
    _messenger.currentState?.showSnackBar(SnackBar(
      content: Text('${message.title}\n${message.body}'),
      action: (message.bookingId ?? '').isEmpty ? null : SnackBarAction(label: 'View', onPressed: () => _open(message)),
    ));
  }

  @override
  Widget build(BuildContext context) {
    return MaterialApp.router(
      routerConfig: _router,
      scaffoldMessengerKey: _messenger,
      theme: appTheme,
      builder: (context, child) => AnnotatedRegion<SystemUiOverlayStyle>(
        value: SystemUiOverlayStyle.dark.copyWith(
          systemNavigationBarColor: Colors.white,
          systemNavigationBarIconBrightness: Brightness.dark,
        ),
        child: SystemBarInset(child: child!),
      ),
    );
  }
}
