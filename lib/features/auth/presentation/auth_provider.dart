import 'dart:convert';
import 'package:flutter/foundation.dart';
import 'package:dio/dio.dart';
import 'package:google_sign_in/google_sign_in.dart';
import '../../../core/config/env_config.dart';
import '../../../core/network/api_client.dart';
import '../../../core/storage/secure_storage_service.dart';
import '../../../core/storage/local_cache_service.dart';
import '../../../core/errors/app_exception.dart';
import '../../../core/utils/validators.dart';
import '../domain/user_model.dart';


class AuthProvider extends ChangeNotifier {
  final ApiClient _apiClient;
  final SecureStorageService _storageService;

  User? _currentUser;
  bool _isLoading = true;
  // True only while the app restores a saved session at start-up. The router uses this
  // (not isLoading) so that a login/OTP attempt doesn't bounce the user to the splash screen.
  bool _isInitializing = true;
  String? _error;
  bool _isServerUnavailable = false;

  AuthProvider(this._apiClient, this._storageService) {
    _init();
  }

  User? get currentUser => _currentUser;
  bool get isAuthenticated => _currentUser != null;
  bool get isLoading => _isLoading;
  bool get isInitializing => _isInitializing;
  String? get error => _error;
  bool get isServerUnavailable => _isServerUnavailable;

  void _setLoading(bool value) {
    _isLoading = value;
    notifyListeners();
  }

  void _setError(String? message) {
    _error = message;
    notifyListeners();
  }

  Future<void> _init() async {
    _isInitializing = true;
    _setLoading(true);
    _setError(null);
    _isServerUnavailable = false;

    // 1. Try restoring cached user profile so UI does not flicker or dump to login on blip
    final cachedJson = LocalCacheService().getString('cached_user_json');
    if (cachedJson != null && cachedJson.isNotEmpty) {
      try {
        final Map<String, dynamic> decoded = jsonDecode(cachedJson);
        _currentUser = User.fromJson(decoded);
      } catch (_) {
        _currentUser = null;
      }
    }

    // 2. Check saved access token
    final token = await _storageService.getAccessToken();
    if (token != null && token.isNotEmpty) {
      await fetchMe();
    } else {
      _currentUser = null;
      await LocalCacheService().remove('cached_user_json');
    }
    _isInitializing = false;
    _setLoading(false);
  }

  Future<void> retryInit() async {
    await _init();
  }

  Future<bool> login(String email, String password) async {
    _setLoading(true);
    _setError(null);
    _isServerUnavailable = false;
    final normalizedEmail = email.trim().toLowerCase();

    final emailError = AppValidators.email(normalizedEmail);
    if (emailError != null) {
      _setError(emailError);
      _setLoading(false);
      return false;
    }

    try {
      final response = await _apiClient.post(
        '/auth/login',
        data: {'email': normalizedEmail, 'password': password},
      );

      final token = response.data['accessToken'];
      await _storageService.saveTokens(accessToken: token);
      final userData = response.data['user'] is Map<String, dynamic>
          ? response.data['user']
          : Map<String, dynamic>.from(response.data['user'] as Map);
      _currentUser = User.fromJson(userData);
      await LocalCacheService().setString('cached_user_json', jsonEncode(userData));
      _setLoading(false);
      return true;
    } on UnauthorizedException catch (_) {
      _setError('Invalid email or password');
      _setLoading(false);
      return false;
    } on NetworkException catch (_) {
      _isServerUnavailable = true;
      _setError('Unable to connect to STARQ server. Please verify your connection and try again.');
      _setLoading(false);
      return false;
    } on DioException catch (e) {
      final status = e.response?.statusCode;
      if (status == 401) {
        _setError('Invalid email or password');
      } else {
        _setError(e.response?.data['message'] ?? 'Failed to login');
      }
      _setLoading(false);
      return false;
    } on AppException catch (e) {
      _setError(e.message);
      _setLoading(false);
      return false;
    } catch (e) {
      _setError('An unexpected error occurred. Please try again.');
      _setLoading(false);
      return false;
    }
  }

  Future<bool> register(
    String fullName,
    String email,
    String phone,
    String password, {
    String? referralCode,
    String? otp,
  }) async {
    _setLoading(true);
    _setError(null);
    _isServerUnavailable = false;
    final normalizedEmail = email.trim().toLowerCase();
    try {
      final payload = <String, dynamic>{
        'fullName': fullName.trim(),
        'email': normalizedEmail,
        'phone': phone.trim(),
        'password': password,
      };
      if (referralCode != null && referralCode.trim().isNotEmpty) {
        payload['referralCode'] = referralCode.trim().toUpperCase();
      }
      if (otp != null && otp.trim().isNotEmpty) {
        payload['otp'] = otp.trim();
      }
      final response = await _apiClient.post(
        '/auth/register',
        data: payload,
      );
      final token = response.data['accessToken'];
      await _storageService.saveTokens(accessToken: token);
      final userData = response.data['user'] is Map<String, dynamic>
          ? response.data['user']
          : Map<String, dynamic>.from(response.data['user'] as Map);
      _currentUser = User.fromJson(userData);
      await LocalCacheService().setString('cached_user_json', jsonEncode(userData));
      _setLoading(false);
      return true;
    } on NetworkException catch (_) {
      _isServerUnavailable = true;
      _setError('Unable to connect to STARQ server. Please verify your connection and try again.');
      _setLoading(false);
      return false;
    } on DioException catch (e) {
      _setError(e.response?.data['message'] ?? 'Failed to register');
      _setLoading(false);
      return false;
    } on AppException catch (e) {
      _setError(e.message);
      _setLoading(false);
      return false;
    } catch (e) {
      _setError('An unexpected error occurred. Please try again.');
      _setLoading(false);
      return false;
    }
  }

  static Future<void>? _googleInit;

  Future<bool> socialLogin(String provider, {String? email, String? fullName}) async {
    _setLoading(true);
    _setError(null);
    _isServerUnavailable = false;
    try {
      if (provider.toLowerCase() != 'google') {
        throw AppException('Only Google sign-in is supported.');
      }
      _googleInit ??= GoogleSignIn.instance.initialize(
        serverClientId: EnvConfig.googleServerClientId,
      );
      await _googleInit;
      final account = await GoogleSignIn.instance.authenticate();
      final idToken = account.authentication.idToken;
      if (idToken == null || idToken.isEmpty) {
        throw AppException('Google did not return a sign-in token. Please try again.');
      }

      final response = await _apiClient.post(
        '/auth/social',
        data: {'provider': 'google', 'idToken': idToken},
      );
      final token = response.data['accessToken'];
      await _storageService.saveTokens(accessToken: token);
      final userData = response.data['user'] is Map<String, dynamic>
          ? response.data['user']
          : Map<String, dynamic>.from(response.data['user'] as Map);
      _currentUser = User.fromJson(userData);
      await LocalCacheService().setString('cached_user_json', jsonEncode(userData));
      _setLoading(false);
      return true;
    } on GoogleSignInException catch (e) {
      _setError(e.code == GoogleSignInExceptionCode.canceled
          ? 'Google sign-in was cancelled.'
          : 'Google sign-in failed. Please try again.');
      _setLoading(false);
      return false;
    } on NetworkException catch (_) {
      _isServerUnavailable = true;
      _setError('Unable to connect to STARQ server. Please verify your connection and try again.');
      _setLoading(false);
      return false;
    } on DioException catch (e) {
      _setError(e.response?.data['message'] ?? 'Failed to authenticate with $provider');
      _setLoading(false);
      return false;
    } on AppException catch (e) {
      _setError(e.message);
      _setLoading(false);
      return false;
    } catch (e) {
      _setError('Failed to authenticate with $provider. Please try again.');
      _setLoading(false);
      return false;
    }
  }

  /// Sends an OTP to [phone]. [purpose] is optionally 'REGISTER' or 'LOGIN'.
  /// When called without purpose (e.g. unified partner/customer sheet), returns bool and sets error state.
  /// When called with purpose (e.g. registration/login screens), returns response map or throws error.
  Future<dynamic> sendOtp(String phone, [String? purpose]) async {
    _setError(null);
    _isServerUnavailable = false;
    try {
      final response = await _apiClient.post(
        '/auth/otp/send',
        data: {
          'phone': phone.trim(),
          if (purpose != null) 'purpose': purpose,
        },
      );
      if (purpose == null) {
        return true;
      }
      final data = response.data;
      return data is Map<String, dynamic> ? data : {'success': true};
    } on NetworkException catch (_) {
      _isServerUnavailable = true;
      if (purpose == null) {
        _setError('Unable to connect to STARQ server. Please check your connection.');
        return false;
      }
      throw 'Unable to connect to STARQ server. Please check your connection.';
    } on AppException catch (e) {
      if (purpose == null) {
        _setError(e.message);
        return false;
      }
      throw e.message;
    } catch (e) {
      if (purpose == null) {
        _setError('Failed to send verification code. Please try again.');
        return false;
      }
      throw 'Could not send OTP. Please try again.';
    }
  }

  /// Verifies an OTP for unified registration/login without creating duplicate users.
  Future<bool> verifyOtp(String phone, String otp, {String? fullName, String? email, String? intendedRole}) async {
    _setLoading(true);
    _setError(null);
    _isServerUnavailable = false;
    try {
      final response = await _apiClient.post(
        '/auth/otp/verify',
        data: {
          'phone': phone.trim(),
          'otp': otp.trim(),
          if (fullName != null) 'fullName': fullName.trim(),
          if (email != null) 'email': email.trim(),
        },
      );
      final token = response.data['accessToken'];
      await _storageService.saveTokens(accessToken: token);
      final userData = response.data['user'] is Map<String, dynamic>
          ? response.data['user']
          : Map<String, dynamic>.from(response.data['user'] as Map);
      _currentUser = User.fromJson(userData);
      await LocalCacheService().setString('cached_user_json', jsonEncode(userData));
      _setLoading(false);
      return true;
    } on NetworkException catch (_) {
      _isServerUnavailable = true;
      _setError('Unable to connect to STARQ server. Please verify your connection and try again.');
      _setLoading(false);
      return false;
    } on AppException catch (e) {
      _setError(e.message);
      _setLoading(false);
      return false;
    } catch (e) {
      _setError('OTP verification failed. Please try again.');
      _setLoading(false);
      return false;
    }
  }

  /// Switches active role mode between CUSTOMER and PARTNER.
  Future<bool> switchMode(String targetRole) async {
    _setLoading(true);
    _setError(null);
    try {
      final response = await _apiClient.post(
        '/auth/switch-mode',
        data: {'role': targetRole},
      );
      final token = response.data['accessToken'];
      await _storageService.saveTokens(accessToken: token);
      final userData = response.data['user'] is Map<String, dynamic>
          ? response.data['user']
          : Map<String, dynamic>.from(response.data['user'] as Map);
      _currentUser = User.fromJson(userData);
      await LocalCacheService().setString('cached_user_json', jsonEncode(userData));
      _setLoading(false);
      return true;
    } on AppException catch (e) {
      _setError(e.message);
      _setLoading(false);
      return false;
    } catch (e) {
      _setError('Failed to switch role mode. Please try again.');
      _setLoading(false);
      return false;
    }
  }

  /// Logs in with phone + OTP.
  Future<bool> loginWithOtp(String phone, String otp) async {
    _setLoading(true);
    _setError(null);
    _isServerUnavailable = false;
    try {
      final response = await _apiClient.post(
        '/auth/otp/login',
        data: {'phone': phone.trim(), 'otp': otp.trim()},
      );
      final token = response.data['accessToken'];
      await _storageService.saveTokens(accessToken: token);
      final userData = response.data['user'] is Map<String, dynamic>
          ? response.data['user']
          : Map<String, dynamic>.from(response.data['user'] as Map);
      _currentUser = User.fromJson(userData);
      await LocalCacheService().setString('cached_user_json', jsonEncode(userData));
      _setLoading(false);
      return true;
    } on NetworkException catch (_) {
      _isServerUnavailable = true;
      _setError('Unable to connect to STARQ server. Please verify your connection and try again.');
      _setLoading(false);
      return false;
    } on AppException catch (e) {
      _setError(e.message);
      _setLoading(false);
      return false;
    } catch (e) {
      _setError('OTP login failed. Please try again.');
      _setLoading(false);
      return false;
    }
  }

  Future<void> fetchMe() async {
    try {
      final response = await _apiClient.get('/auth/me');
      final userData = response.data is Map<String, dynamic>
          ? response.data
          : Map<String, dynamic>.from(response.data as Map);
      _currentUser = User.fromJson(userData);
      await LocalCacheService().setString('cached_user_json', jsonEncode(userData));
      _error = null;
      _isServerUnavailable = false;
    } on UnauthorizedException catch (_) {
      // 401 Unauthorized: token genuinely expired or invalid.
      await _storageService.clearAll();
      await LocalCacheService().remove('cached_user_json');
      _currentUser = null;
      _setError('Session expired. Please sign in again.');
      _isServerUnavailable = false;
    } on NetworkException catch (_) {
      // Server unreachable: preserve token and do NOT log out!
      _isServerUnavailable = true;
      _setError('Unable to reach STARQ server. Please check your connection.');
    } catch (e) {
      if (e is AppException && e.statusCode == 401) {
        await _storageService.clearAll();
        await LocalCacheService().remove('cached_user_json');
        _currentUser = null;
        _setError('Session expired. Please sign in again.');
        _isServerUnavailable = false;
      } else {
        // Unknown or network error: preserve session token
        _isServerUnavailable = true;
        _setError('Unable to reach STARQ server. Please check your connection.');
      }
    } finally {
      _setLoading(false);
    }
  }

  Future<bool> deleteAccount() async {
    _setLoading(true);
    _setError(null);
    try {
      await _apiClient.delete('/auth/me');
      await _clearSession(); // The server has already removed this phone's push token.
      return true;
    } on DioException catch (e) {
      _setError(e.response?.data['message'] ?? 'Failed to delete account');
      return false;
    } catch (e) {
      _setError(e.toString());
      return false;
    } finally {
      _setLoading(false);
    }
  }

  /// Runs while the session is still valid, to detach this phone from the account.
  Future<void> Function()? beforeLogout;

  /// The server rejected the saved session (it lasts 7 days). Sends the user to sign in again.
  Future<void> expireSession() async {
    if (_currentUser == null || _isExpiring) return;
    _isExpiring = true;
    await _clearSession();
    _isExpiring = false;
    _setError('Session expired. Please sign in again.');
  }

  bool _isExpiring = false;

  Future<void> logout() async {
    if (_currentUser != null) await beforeLogout?.call();
    await _clearSession();
  }

  Future<void> _clearSession() async {
    if (_googleInit != null) {
      try {
        await GoogleSignIn.instance.signOut();
      } catch (_) {}
    }
    final uid = _currentUser?.id;
    await _storageService.clearAll();
    await LocalCacheService().remove('cached_user_json');
    await LocalCacheService().remove('cached_referral_code');
    await LocalCacheService().remove('selected_address_id');
    await LocalCacheService().remove('selected_vehicle_id');
    if (uid != null && uid.isNotEmpty) {
      await LocalCacheService().remove('cached_addresses_$uid');
      await LocalCacheService().remove('selected_address_id_$uid');
    }
    await LocalCacheService().remove('cached_addresses_default');
    _currentUser = null;
    _error = null;
    _isServerUnavailable = false;
    notifyListeners();
  }
}
