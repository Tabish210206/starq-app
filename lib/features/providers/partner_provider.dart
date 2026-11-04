import 'dart:async';
import 'package:geolocator/geolocator.dart';
import 'package:flutter/foundation.dart';
import '../../core/errors/app_exception.dart';
import '../../core/network/api_client.dart';
import '../booking/domain/booking_model.dart' as bm;
import '../../core/location/location_service.dart';

/// A booking as seen by the service partner (adds customer contact + add-ons).
class PartnerJob {
  final bm.Booking booking;
  final String customerName;
  final String customerPhone;
  final List<String> addons;
  final String rawStatus;

  PartnerJob({
    required this.booking,
    required this.customerName,
    required this.customerPhone,
    required this.addons,
    required this.rawStatus,
  });

  factory PartnerJob.fromJson(Map<String, dynamic> json) {
    final user = json['user'] is Map ? Map<String, dynamic>.from(json['user'] as Map) : const <String, dynamic>{};
    final addons = <String>[];
    if (json['addons'] is List) {
      for (final a in json['addons'] as List) {
        if (a is Map && a['serviceAddon'] is Map) {
          final name = (a['serviceAddon'] as Map)['name']?.toString();
          if (name != null) addons.add(name);
        }
      }
    }
    return PartnerJob(
      booking: bm.Booking.fromJson(json),
      customerName: user['fullName']?.toString() ?? 'Customer',
      customerPhone: user['phone']?.toString() ?? '',
      addons: addons,
      rawStatus: json['status']?.toString() ?? '',
    );
  }

  static const activeStatuses = [
    'PARTNER_ASSIGNED',
    'PARTNER_ON_THE_WAY',
    'PARTNER_ARRIVED',
    'SERVICE_STARTED',
    'SERVICE_IN_PROGRESS',
  ];

  bool get isActive => activeStatuses.contains(rawStatus);
  bool get isDone => rawStatus == 'SERVICE_COMPLETED' || rawStatus == 'COMPLETED';
}

class PartnerProvider extends ChangeNotifier {
  final ApiClient _apiClient;

  List<PartnerJob> _jobs = [];
  List<PartnerJob> get jobs => _jobs;
  List<PartnerJob> get activeJobs => _jobs.where((j) => j.isActive).toList();
  List<PartnerJob> get historyJobs =>
      _jobs.where((j) => !j.isActive).toList()..sort((a, b) => b.booking.scheduledDate.compareTo(a.booking.scheduledDate));

  /// Kept for backwards compatibility with older screens.
  bm.Booking? get assignedBooking => activeJobs.isNotEmpty ? activeJobs.first.booking : null;

  String _status = 'OFFLINE';
  String get status => _status;
  bool _isActiveAccount = true;
  bool get isActiveAccount => _isActiveAccount;
  int _totalCompleted = 0;
  int get totalCompleted => _totalCompleted;
  int _todayCompleted = 0;
  int get todayCompleted => _todayCompleted;
  double _todayEarnings = 0;
  double get todayEarnings => _todayEarnings;
  String? _locationWarning;
  String? get locationWarning => _locationWarning;
  double _rating = 0;
  double get rating => _rating;
  String? _serviceArea;
  String? get serviceArea => _serviceArea;

  bool _isLoading = false;
  bool get isLoading => _isLoading;
  bool _isUpdating = false;
  bool get isUpdating => _isUpdating;
  String? _error;
  String? get error => _error;

  PartnerProvider(this._apiClient);

  String _msg(Object e) => e is AppException ? e.message : e.toString();

  Future<void> refreshAll() async {
    await Future.wait([fetchProfile(), fetchAssignedBooking()]);
  }

  Future<void> fetchProfile() async {
    try {
      final res = await _apiClient.get('/partners/me');
      final d = Map<String, dynamic>.from(res.data as Map);
      _status = d['status']?.toString() ?? 'OFFLINE';
      _isActiveAccount = d['isActive'] != false;
      _totalCompleted = (d['totalCompletedJobs'] as num?)?.toInt() ?? 0;
      _todayCompleted = (d['todayCompleted'] as num?)?.toInt() ?? 0;
      _todayEarnings = (d['todayEarnings'] as num?)?.toDouble() ?? 0;
      _rating = (d['rating'] as num?)?.toDouble() ?? 0;
      _serviceArea = d['serviceArea']?.toString();
      notifyListeners();
    } catch (e) {
      _error = _msg(e);
      notifyListeners();
    }
  }

  Future<void> fetchAssignedBooking() async {
    _isLoading = true;
    _error = null;
    notifyListeners();
    try {
      final response = await _apiClient.get('/partners/bookings');
      _jobs = (response.data as List)
          .map((e) => PartnerJob.fromJson(Map<String, dynamic>.from(e as Map)))
          .toList();
      _manageTracking();
    } catch (e) {
      _error = _msg(e);
    } finally {
      _isLoading = false;
      notifyListeners();
    }
  }

  Future<bool> setStatus(String newStatus) async {
    _isUpdating = true;
    _error = null;
    notifyListeners();
    try {
      await _apiClient.patch('/partners/status', data: {'status': newStatus});
      _status = newStatus;
      return true;
    } catch (e) {
      _error = _msg(e);
      return false;
    } finally {
      _isUpdating = false;
      notifyListeners();
    }
  }

  StreamSubscription? _locationSub;
  Timer? _heartbeat;
  Position? _lastPosition;
  final LocationService _locationService = LocationService();

  @override
  void dispose() {
    _locationSub?.cancel();
    _heartbeat?.cancel();
    super.dispose();
  }

  void _manageTracking() {
    if (activeJobs.isNotEmpty) {
      _startTracking();
    } else {
      _stopTracking();
    }
  }

  Future<void> _startTracking() async {
    if (_locationSub != null) return;
    final status = await _locationService.checkPermissionStatus();
    if (status != LocationStatus.success) {
      _locationWarning = status == LocationStatus.serviceDisabled
          ? 'Turn ON phone location (GPS) so the customer can track you.'
          : 'Allow location permission for STARQ so the customer can track you.';
      notifyListeners();
      return;
    }
    if (_locationWarning != null) {
      _locationWarning = null;
      notifyListeners();
    }
    // Send a first fix straight away so the customer sees the partner immediately.
    try {
      final first = await _locationService.getDetailedCurrentPosition();
      if (first.position != null) {
        _lastPosition = first.position;
        _sendLocationToBackend(first.position!.latitude, first.position!.longitude, first.position!.accuracy,
            first.position!.heading, first.position!.speed);
      }
    } catch (_) {}
    _locationSub = _locationService.getLocationStream()?.listen((position) {
      _lastPosition = position;
      _sendLocationToBackend(position.latitude, position.longitude, position.accuracy, position.heading, position.speed);
    });
    // The stream only fires after moving 10 m; re-send every 30 s so tracking stays "live" while parked/washing.
    _heartbeat?.cancel();
    _heartbeat = Timer.periodic(const Duration(seconds: 30), (_) {
      final p = _lastPosition;
      if (p != null) {
        _sendLocationToBackend(p.latitude, p.longitude, p.accuracy, p.heading, p.speed);
      }
    });
  }

  void _stopTracking() {
    _locationSub?.cancel();
    _locationSub = null;
    _heartbeat?.cancel();
    _heartbeat = null;
  }

  Future<void> _sendLocationToBackend(double lat, double lng, double acc, double heading, double speed) async {
    try {
      await _apiClient.patch('/partners/location', data: {
        'latitude': lat,
        'longitude': lng,
        'accuracy': acc,
        'heading': heading,
        'speed': speed,
      });
    } catch (_) {
      // Background tracking errors are ignored.
    }
  }

  Future<bool> updateBookingStatus(String bookingId, String newStatus) async {
    _isUpdating = true;
    _error = null;
    notifyListeners();
    try {
      await _apiClient.patch('/partners/bookings/$bookingId/status', data: {'status': newStatus});
      await fetchAssignedBooking();
      await fetchProfile();
      return true;
    } catch (e) {
      _error = _msg(e);
      return false;
    } finally {
      _isUpdating = false;
      notifyListeners();
    }
  }

  /// Decline a newly assigned job (before starting the journey). Goes back to admin for re-assignment.
  Future<bool> rejectBooking(String bookingId, String reason) async {
    _isUpdating = true;
    _error = null;
    notifyListeners();
    try {
      await _apiClient.patch('/partners/bookings/$bookingId/reject', data: {'reason': reason});
      await fetchAssignedBooking();
      await fetchProfile();
      return true;
    } catch (e) {
      _error = _msg(e);
      return false;
    } finally {
      _isUpdating = false;
      notifyListeners();
    }
  }

  /// Retry GPS after the partner enables location.
  Future<void> retryTracking() async {
    _stopTracking();
    _manageTracking();
  }

  void clear() {
    _stopTracking();
    _jobs = [];
    _status = 'OFFLINE';
    notifyListeners();
  }
}
