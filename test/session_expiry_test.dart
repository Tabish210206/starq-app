import 'dart:typed_data';

import 'package:dio/dio.dart';
import 'package:flutter/services.dart';
import 'package:flutter_dotenv/flutter_dotenv.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:starq_app/core/network/api_client.dart';
import 'package:starq_app/features/auth/presentation/auth_provider.dart';

import 'auth_test.dart' show FakeApiClient, FakeSecureStorage;

class _Unauthorized implements HttpClientAdapter {
  @override
  Future<ResponseBody> fetch(RequestOptions options, Stream<Uint8List>? body, Future<void>? cancel) async =>
      ResponseBody.fromString('{"message":"Unauthorized"}', 401, headers: {
        Headers.contentTypeHeader: [Headers.jsonContentType],
      });
  @override
  void close({bool force = false}) {}
}

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();
  dotenv.testLoad(mergeWith: {'API_BASE_URL': 'http://localhost:3000/api/v1'});

  test('a rejected session signs the user out with a reason', () async {
    TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
        .setMockMethodCallHandler(const MethodChannel('plugins.it_nomads.com/flutter_secure_storage'), (_) async => null);
    final fake = FakeApiClient()
      ..mockResponseData = {'id': 'u1', 'fullName': 'Test', 'email': 't@example.com', 'role': 'CUSTOMER'};
    final storage = FakeSecureStorage()..token = 'old';
    final auth = AuthProvider(fake, storage);
    addTearDown(auth.dispose);
    await pumpEventQueue();
    expect(auth.isAuthenticated, isTrue);

    final api = ApiClient();
    final adapter = api.dio.httpClientAdapter;
    api.dio.httpClientAdapter = _Unauthorized();
    api.onUnauthorized = auth.expireSession;
    addTearDown(() {
      api.dio.httpClientAdapter = adapter;
      api.onUnauthorized = null;
    });

    // A wrong password is also a 401, but carries no session.
    await expectLater(api.post('/auth/login'), throwsA(anything));
    await pumpEventQueue();
    expect(auth.isAuthenticated, isTrue);

    await expectLater(api.get('/bookings', options: Options(headers: {'Authorization': 'Bearer old'})), throwsA(anything));
    await pumpEventQueue();
    expect(auth.isAuthenticated, isFalse);
    expect(storage.cleared, isTrue);
    expect(auth.error, 'Session expired. Please sign in again.');
  });
}
