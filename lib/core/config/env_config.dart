import 'package:flutter_dotenv/flutter_dotenv.dart';
import 'package:flutter/foundation.dart';

class EnvConfig {
  static const String devLanUrl = 'http://192.168.1.14:3000/api/v1';
  static const String androidLoopbackUrl = 'http://127.0.0.1:3000/api/v1';

  static Future<void> init() async {
    if (kReleaseMode) {
      await dotenv.load(fileName: '.env');
      return;
    }
    try {
      await dotenv.load(fileName: '.env');
    } catch (_) {
      try {
        await dotenv.load(fileName: '.env.example');
      } catch (_) {
        // Tests and platforms without bundled env files use defaults.
      }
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

  static String get appEnv => dotenv.env['APP_ENV'] ?? 'development';

  static bool get isDev => appEnv == 'development';
}
