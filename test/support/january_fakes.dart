import 'dart:async';

import 'package:dio/dio.dart';
import 'package:flutter/foundation.dart';
import 'package:starq_app/core/network/api_client.dart';
import 'package:starq_app/features/auth/domain/user_model.dart';
import 'package:starq_app/features/auth/presentation/auth_provider.dart';
import 'package:starq_app/features/notifications/push_service.dart';

/// Answers GETs from [replies] by path and records every write as 'METHOD path'.
class RecordingApi implements ApiClient {
  final Map<String, Object?> replies;
  final calls = <String>[];
  final bodies = <Object?>[];
  RecordingApi([this.replies = const {}]);

  Future<Response<T>> _answer<T>(String method, String path, Object? body) async {
    calls.add('$method $path');
    bodies.add(body);
    final reply = replies[path];
    if (reply is Exception) throw reply;
    return Response<T>(data: (reply ?? <String, dynamic>{}) as T, statusCode: 200, requestOptions: RequestOptions(path: path));
  }

  @override
  Future<Response<T>> get<T>(String path, {Map<String, dynamic>? queryParameters, Options? options}) =>
      _answer<T>('GET', path, null);
  @override
  Future<Response<T>> post<T>(String path, {dynamic data, Map<String, dynamic>? queryParameters, Options? options}) =>
      _answer<T>('POST', path, data);
  @override
  Future<Response<T>> patch<T>(String path, {dynamic data, Map<String, dynamic>? queryParameters, Options? options}) =>
      _answer<T>('PATCH', path, data);
  @override
  Future<Response<T>> delete<T>(String path, {dynamic data, Map<String, dynamic>? queryParameters, Options? options}) =>
      _answer<T>('DELETE', path, data);

  @override
  dynamic noSuchMethod(Invocation invocation) => super.noSuchMethod(invocation);
}

class FakeAuth extends ChangeNotifier implements AuthProvider {
  User? user;
  FakeAuth([this.user]);

  static User person(String id, [String role = 'CUSTOMER']) =>
      User(id: id, email: '$id@example.com', fullName: 'Test $id', role: role, roles: [role]);

  void become(User? next) {
    user = next;
    notifyListeners();
  }

  @override
  Future<void> Function()? beforeLogout;
  @override
  User? get currentUser => user;
  @override
  bool get isAuthenticated => user != null;
  @override
  bool get isInitializing => false;
  @override
  bool get isLoading => false;
  @override
  bool get isServerUnavailable => false;
  @override
  String? get error => null;
  @override
  dynamic noSuchMethod(Invocation invocation) => super.noSuchMethod(invocation);
}

class FakePush implements PushBackend {
  final bool available;
  FakePush({this.available = true});
  final tokens = StreamController<String>.broadcast();
  final incoming = StreamController<PushMessage>.broadcast();
  final taps = StreamController<PushMessage>.broadcast();
  PushMessage? first;

  @override
  Future<bool> start() async => available;
  @override
  Future<bool> askPermission() async => true;
  @override
  Future<String?> token() async => 'token-1';
  @override
  Stream<String> get tokenChanges => tokens.stream;
  @override
  Stream<PushMessage> get received => incoming.stream;
  @override
  Stream<PushMessage> get opened => taps.stream;
  @override
  Future<PushMessage?> openedFromClosed() async => first;
}
