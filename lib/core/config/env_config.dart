import 'package:firebase_core/firebase_core.dart' show FirebaseOptions;
import 'package:flutter_dotenv/flutter_dotenv.dart';
import 'package:flutter/foundation.dart';

class EnvConfig {
  static const String devLanUrl = 'http://192.168.1.14:3000/api/v1';
  static const String androidLoopbackUrl = 'http://127.0.0.1:3000/api/v1';

  static Future<void> init() async {
    try {
      await dotenv.load(fileName: '.env');
    } on FileNotFoundError {
      throw StateError(
        'Missing .env asset. Copy .env.example to .env in the project root.',
      );
    }
  }

  static String get apiBaseUrl {
    final url = dotenv.env['API_BASE_URL'];
    if (kReleaseMode) {
      if (url == null || Uri.tryParse(url)?.scheme != 'https') {
        throw StateError('Release requires an HTTPS API_BASE_URL in .env.');
      }
      return url;
    }
    if (url != null && url.isNotEmpty) {
      // For physical Android devices, resolve localhost to 127.0.0.1 (works with adb reverse)
      if (!kIsWeb && defaultTargetPlatform == TargetPlatform.android && url.contains('localhost')) {
        return url.replaceAll('localhost', '127.0.0.1');
      }
      return url;
    }
    if (!kIsWeb && defaultTargetPlatform == TargetPlatform.android) {
      return androidLoopbackUrl;
    }
    return 'http://localhost:3000/api/v1';
  }

  static String get razorpayKeyId =>
      dotenv.env['RAZORPAY_KEY_ID'] ?? 'rzp_test_placeholder';

  static String get googleMapsApiKey =>
      dotenv.env['GOOGLE_MAPS_API_KEY'] ?? '';

  /// OAuth Web client ID; Google issues the ID token for this audience and the backend checks it.
  static String? get googleServerClientId {
    final id = dotenv.env['GOOGLE_SERVER_CLIENT_ID'];
    return (id == null || id.isEmpty) ? null : id;
  }

  /// Public Firebase client settings for push. Null (push off) until all four are set.
  static FirebaseOptions? get firebaseOptions {
    String read(String key) => dotenv.env[key]?.trim() ?? '';
    final apiKey = read('FIREBASE_API_KEY');
    final appId = read('FIREBASE_APP_ID');
    final senderId = read('FIREBASE_SENDER_ID');
    final projectId = read('FIREBASE_PROJECT_ID');
    if ([apiKey, appId, senderId, projectId].any((v) => v.isEmpty)) return null;
    return FirebaseOptions(apiKey: apiKey, appId: appId, messagingSenderId: senderId, projectId: projectId);
  }

  static String get appEnv => dotenv.env['APP_ENV'] ?? 'development';

  static bool get isDev => appEnv == 'development';
}
