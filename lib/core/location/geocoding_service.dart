import 'package:flutter/foundation.dart';
import 'package:starq_app/core/network/api_client.dart';

/// Address search and reverse geocoding through the STARQ API, which calls Google's Geocoding API
/// with a server-held key. The app never calls a public geocoder directly.
class GeocodingService {
  static final GeocodingService _instance = GeocodingService._internal(null);
  factory GeocodingService() => _instance;
  GeocodingService._internal(this._injectedClient);

  @visibleForTesting
  GeocodingService.withClient(ApiClient client) : _injectedClient = client;

  final ApiClient? _injectedClient;
  ApiClient get _api => _injectedClient ?? ApiClient();

  static Map<String, dynamic>? _address(Object? value) {
    if (value is! Map) return null;
    final lat = value['latitude'];
    final lon = value['longitude'];
    if (lat is! num || lon is! num) return null;
    String field(String key) => value[key] is String ? value[key] as String : '';
    return {
      'label': field('label'),
      'fullAddress': field('fullAddress'),
      'street': field('street'),
      'area': field('area'),
      'city': field('city'),
      'state': field('state'),
      'pincode': field('pincode'),
      'latitude': lat.toDouble(),
      'longitude': lon.toDouble(),
    };
  }

  /// Reverse geocodes coordinates (lat, lon) into a clean, human-readable address.
  Future<Map<String, dynamic>?> reverseGeocode(double lat, double lon) async {
    try {
      final response = await _api.get('/geocoding/reverse', queryParameters: {'lat': lat, 'lng': lon});
      final data = response.data;
      final found = data is Map ? _address(data['result']) : null;
      if (found != null) return {...found, 'latitude': lat, 'longitude': lon};
    } catch (_) {
      // Offline, rate-limited or not configured: keep the GPS fix with a coordinate label.
    }

    return {
      'label': 'GPS Location',
      'fullAddress': 'Location (${lat.toStringAsFixed(4)}, ${lon.toStringAsFixed(4)})',
      'street': '',
      'area': '',
      'city': 'Noida',
      'state': 'Uttar Pradesh',
      'pincode': '',
      'latitude': lat,
      'longitude': lon,
    };
  }

  /// Searches places dynamically with live autocomplete suggestions.
  Future<List<Map<String, dynamic>>> searchPlaces(String query) async {
    final q = query.trim();
    if (q.length < 2) return [];

    try {
      final response = await _api.get('/geocoding/search', queryParameters: {'q': q});
      final data = response.data;
      final results = data is Map ? data['results'] : null;
      if (results is List) {
        return results.map(_address).whereType<Map<String, dynamic>>().toList();
      }
    } catch (_) {
      // Search is optional: the user can still pick the location on the map.
    }

    return [];
  }
}
