import 'package:dio/dio.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:starq_app/core/errors/app_exception.dart';
import 'package:starq_app/core/location/geocoding_service.dart';
import 'package:starq_app/core/network/api_client.dart';

class FakeApi implements ApiClient {
  final List<(String, Map<String, dynamic>?)> calls = [];
  Object? Function(String path) reply;
  FakeApi(this.reply);

  @override
  Future<Response<T>> get<T>(String path, {Map<String, dynamic>? queryParameters, Options? options}) async {
    calls.add((path, queryParameters));
    final data = reply(path);
    if (data is Exception) throw data;
    return Response<T>(requestOptions: RequestOptions(path: path), statusCode: 200, data: data as T);
  }

  @override
  dynamic noSuchMethod(Invocation invocation) => super.noSuchMethod(invocation);
}

const noida = {
  'label': 'Atta Market', 'fullAddress': 'Atta Market, Sector 18, Noida, Uttar Pradesh 201301',
  'street': 'Atta Market', 'area': 'Sector 18', 'city': 'Noida', 'state': 'Uttar Pradesh', 'pincode': '201301',
  'latitude': 28.5708, 'longitude': 77.3261,
};

void main() {
  test('searches through the STARQ API, not a public geocoder', () async {
    final api = FakeApi((_) => {'results': [noida, {'label': 'no coordinates'}]});
    final results = await GeocodingService.withClient(api).searchPlaces('  Sector 18 ');
    expect(api.calls.single.$1, '/geocoding/search');
    expect(api.calls.single.$2, {'q': 'Sector 18'});
    expect(results, [noida]);
  });

  test('reverse geocoding keeps the exact GPS fix', () async {
    final api = FakeApi((_) => {'result': noida});
    final found = await GeocodingService.withClient(api).reverseGeocode(28.57081, 77.32612);
    expect(api.calls.single.$1, '/geocoding/reverse');
    expect(api.calls.single.$2, {'lat': 28.57081, 'lng': 77.32612});
    expect(found, {...noida, 'latitude': 28.57081, 'longitude': 77.32612});
  });

  test('falls back without failing when the service is unavailable', () async {
    final api = FakeApi((_) => ServerException('Address search is not configured'));
    final service = GeocodingService.withClient(api);
    expect(await service.searchPlaces('Sector 18'), isEmpty);
    expect(await service.reverseGeocode(28.5, 77.3), containsPair('label', 'GPS Location'));
    expect(await service.searchPlaces('a'), isEmpty);
    expect(api.calls, hasLength(2));
  });
}
