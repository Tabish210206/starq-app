import 'dart:async';

import 'package:firebase_core/firebase_core.dart';
import 'package:firebase_messaging/firebase_messaging.dart';
import 'package:flutter/foundation.dart';
import 'package:starq_app/core/config/env_config.dart';
import 'package:starq_app/core/network/api_client.dart';
import 'package:starq_app/features/auth/presentation/auth_provider.dart';
import 'notification_provider.dart';

class PushMessage {
  final String title;
  final String body;
  final String type;
  final String? bookingId;
  const PushMessage({this.title = '', this.body = '', this.type = '', this.bookingId});
}

/// The part of Firebase the app uses, so tests can stand in for it.
abstract class PushBackend {
  /// False when this build has no Firebase settings or the phone has no Google Play services.
  Future<bool> start();
  Future<bool> askPermission();
  Future<String?> token();
  Stream<String> get tokenChanges;
  Stream<PushMessage> get received;
  Stream<PushMessage> get opened;
  Future<PushMessage?> openedFromClosed();
}

class FirebasePushBackend implements PushBackend {
  @override
  Future<bool> start() async {
    final options = EnvConfig.firebaseOptions;
    if (kIsWeb || defaultTargetPlatform != TargetPlatform.android || options == null) return false;
    await Firebase.initializeApp(options: options);
    return true;
  }

  @override
  Future<bool> askPermission() async {
    final settings = await FirebaseMessaging.instance.requestPermission();
    return settings.authorizationStatus != AuthorizationStatus.denied;
  }

  @override
  Future<String?> token() => FirebaseMessaging.instance.getToken();
  @override
  Stream<String> get tokenChanges => FirebaseMessaging.instance.onTokenRefresh;
  @override
  Stream<PushMessage> get received => FirebaseMessaging.onMessage.map(_message);
  @override
  Stream<PushMessage> get opened => FirebaseMessaging.onMessageOpenedApp.map(_message);
  @override
  Future<PushMessage?> openedFromClosed() async {
    final message = await FirebaseMessaging.instance.getInitialMessage();
    return message == null ? null : _message(message);
  }

  static PushMessage _message(RemoteMessage m) => PushMessage(
        title: m.notification?.title ?? '',
        body: m.notification?.body ?? '',
        type: m.data['type']?.toString() ?? '',
        bookingId: m.data['bookingId']?.toString(),
      );
}

/// Ties this phone to whoever is signed in: registers its push token after sign-in and removes it at
/// sign-out. Without Firebase settings it does nothing and the in-app list still works.
class PushService {
  final ApiClient _api;
  final AuthProvider _auth;
  final NotificationProvider _notifications;
  final PushBackend _backend;
  PushService(this._api, this._auth, this._notifications, {PushBackend? backend})
      : _backend = backend ?? FirebasePushBackend();

  bool _ready = false;
  String? _userId;
  String? _token;
  PushMessage? _waiting;
  void Function(PushMessage)? _onOpen;
  final _subscriptions = <StreamSubscription<Object?>>[];

  Future<void> start({
    required void Function(PushMessage) onReceived,
    required void Function(PushMessage) onOpened,
  }) async {
    _onOpen = onOpened;
    _auth.beforeLogout = _unregister;
    _auth.addListener(_accountChanged);
    try {
      _ready = await _backend.start();
      if (_ready) {
        _subscriptions.addAll([
          _backend.tokenChanges.listen(_register),
          _backend.received.listen((m) {
            _notifications.refresh();
            onReceived(m);
          }),
          _backend.opened.listen(_open),
        ]);
        final first = await _backend.openedFromClosed();
        if (first != null) _open(first);
      }
    } catch (e) {
      _ready = false;
      debugPrint('Push is unavailable: ${e.runtimeType}');
    }
    _accountChanged();
  }

  void dispose() {
    _auth.removeListener(_accountChanged);
    for (final s in _subscriptions) {
      s.cancel();
    }
  }

  // A tap can start the app before the saved session has loaded.
  void _open(PushMessage message) {
    if (_auth.isAuthenticated && !_auth.isInitializing) {
      _onOpen?.call(message);
    } else {
      _waiting = message;
    }
  }

  void _accountChanged() {
    if (_auth.isInitializing) return;
    final userId = _auth.currentUser?.id;
    if (userId == null) {
      if (_userId != null) _notifications.clear();
      _userId = null;
      return;
    }
    final waiting = _waiting;
    if (waiting != null) {
      _waiting = null;
      scheduleMicrotask(() => _onOpen?.call(waiting));
    }
    if (userId == _userId) return;
    if (_userId != null) _notifications.clear();
    _userId = userId;
    _notifications.refresh();
    if (_ready) unawaited(_registerAccount());
  }

  Future<void> _registerAccount() async {
    try {
      await _backend.askPermission();
      final token = await _backend.token();
      if (token != null) await _register(token);
    } catch (e) {
      debugPrint('Push token is unavailable: ${e.runtimeType}');
    }
  }

  Future<void> _register(String token) async {
    _token = token;
    if (_auth.currentUser == null) return;
    try {
      await _api.post('/notifications/device-token', data: {'token': token, 'platform': 'android'});
    } catch (_) {
      // Tried again at the next app start or sign-in.
    }
  }

  Future<void> _unregister() async {
    final token = _token;
    if (token == null) return;
    try {
      await _api.delete('/notifications/device-token', data: {'token': token}).timeout(const Duration(seconds: 5));
    } catch (_) {
      // Signing out must still work offline.
    }
  }
}
