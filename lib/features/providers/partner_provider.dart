import 'dart:async';
import 'package:dio/dio.dart';
import 'package:geolocator/geolocator.dart';
import 'package:flutter/foundation.dart';
import '../../core/errors/app_exception.dart';
import '../../core/network/api_client.dart';
import '../booking/domain/booking_model.dart' as bm;
import '../../core/location/location_service.dart';

/// Single customer review item for a partner
class PartnerReviewItem {
  final String id;
  final String bookingId;
  final int rating;
  final String? comment;
  final String customerName;
  final String serviceName;
  final DateTime createdAt;

  PartnerReviewItem({
    required this.id,
    required this.bookingId,
    required this.rating,
    this.comment,
    required this.customerName,
    required this.serviceName,
    required this.createdAt,
  });

  factory PartnerReviewItem.fromJson(Map<String, dynamic> json) {
    return PartnerReviewItem(
      id: json['id']?.toString() ?? '',
      bookingId: json['bookingId']?.toString() ?? '',
      rating: (json['rating'] as num?)?.toInt() ?? 5,
      comment: json['comment']?.toString(),
      customerName: json['customerName']?.toString() ?? 'Customer',
      serviceName: json['serviceName']?.toString() ?? 'Wash Service',
      createdAt: json['createdAt'] != null
          ? DateTime.tryParse(json['createdAt'].toString()) ?? DateTime.now()
          : DateTime.now(),
    );
  }
}

/// A booking as seen by the service partner (adds customer contact + add-ons + duration + photo verification).
class PartnerJob {
  final bm.Booking booking;
  final String customerName;
  final String customerPhone;
  final List<String> addons;
  final String rawStatus;
  final int durationMinutes;
  int beforePhotosCount;
  int afterPhotosCount;
  bool get hasBeforePhoto => beforePhotosCount >= 2;
  bool get hasAfterPhoto => afterPhotosCount >= 2;
  bool get canStartService => beforePhotosCount >= 2;
  bool get canCompleteService => afterPhotosCount >= 2;
  String? beforePhotoName;
  String? afterPhotoName;

  PartnerJob({
    required this.booking,
    required this.customerName,
    required this.customerPhone,
    required this.addons,
    required this.rawStatus,
    required this.durationMinutes,
    int? beforePhotosCount,
    int? afterPhotosCount,
    bool? hasBeforePhoto,
    this.beforePhotoName,
    this.afterPhotoName,
  })  : beforePhotosCount = beforePhotosCount ?? (hasBeforePhoto == true ? 2 : 0),
        afterPhotosCount = afterPhotosCount ?? 0;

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

    int duration = 0;
    if (json['items'] is List) {
      for (final item in json['items'] as List) {
        if (item is Map && item['serviceVariant'] is Map) {
          final d = (item['serviceVariant'] as Map)['durationMins'];
          if (d is num) duration += d.toInt();
        }
      }
    }
    if (duration <= 0) duration = 45;

    final rawStatus = json['status']?.toString() ?? '';
    final isAlreadyStarted = rawStatus == 'SERVICE_STARTED' ||
        rawStatus == 'SERVICE_IN_PROGRESS' ||
        rawStatus == 'SERVICE_COMPLETED' ||
        rawStatus == 'COMPLETED';
    final isAlreadyCompleted = rawStatus == 'SERVICE_COMPLETED' || rawStatus == 'COMPLETED';

    final beforeCount = (json['beforePhotosCount'] as num?)?.toInt() ?? (isAlreadyStarted ? 2 : 0);
    final afterCount = (json['afterPhotosCount'] as num?)?.toInt() ?? (isAlreadyCompleted ? 2 : 0);

    return PartnerJob(
      booking: bm.Booking.fromJson(json),
      customerName: user['fullName']?.toString() ?? 'Customer',
      customerPhone: user['phone']?.toString() ?? '',
      addons: addons,
      rawStatus: rawStatus,
      durationMinutes: duration,
      beforePhotosCount: beforeCount,
      afterPhotosCount: afterCount,
    );
  }

  DateTime get scheduledEndTime => booking.scheduledDate.add(Duration(minutes: durationMinutes));
  DateTime get bufferEndTime => scheduledEndTime.add(const Duration(minutes: 30));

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

  String? _locationWarning;
  String? get locationWarning => _locationWarning;
  double _rating = 0;
  double get rating => _rating;
  int _reviewCount = 0;
  int get reviewCount => _reviewCount;
  String? _serviceArea;
  String? get serviceArea => _serviceArea;

  List<PartnerReviewItem> _reviews = [];
  List<PartnerReviewItem> get reviews => _reviews;
  bool _isLoadingReviews = false;
  bool get isLoadingReviews => _isLoadingReviews;

  bool _isLoading = false;
  bool get isLoading => _isLoading;
  bool _isUpdating = false;
  bool get isUpdating => _isUpdating;
  bool _isUploadingPhoto = false;
  bool get isUploadingPhoto => _isUploadingPhoto;
  String? _error;
  String? get error => _error;

  PartnerProvider(this._apiClient);

  String _msg(Object e) => e is AppException ? e.message : e.toString();

  Future<void> refreshAll() async {
    await Future.wait([
      fetchProfile(),
      fetchAssignedBooking(),
      fetchReviews(),
    ]);
  }

  Future<void> fetchProfile() async {
    try {
      final res = await _apiClient.get('/partners/me');
      final d = Map<String, dynamic>.from(res.data as Map);
      _status = d['status']?.toString() ?? 'OFFLINE';
      _isActiveAccount = d['isActive'] != false;
      _totalCompleted = (d['totalCompletedJobs'] as num?)?.toInt() ?? 0;
      _todayCompleted = (d['todayCompleted'] as num?)?.toInt() ?? 0;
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

      // Check photo verification status for jobs that arrived
      for (final job in _jobs) {
        if (job.rawStatus == 'PARTNER_ARRIVED' && !job.hasBeforePhoto) {
          checkBeforePhoto(job.booking.id);
        }
      }

      _manageTracking();
    } catch (e) {
      _error = _msg(e);
    } finally {
      _isLoading = false;
      notifyListeners();
    }
  }

  Future<void> fetchReviews() async {
    _isLoadingReviews = true;
    notifyListeners();
    try {
      final response = await _apiClient.get('/partners/me/reviews');
      if (response.data is Map) {
        final data = Map<String, dynamic>.from(response.data as Map);
        _rating = (data['averageRating'] as num?)?.toDouble() ?? _rating;
        _reviewCount = (data['reviewCount'] as num?)?.toInt() ?? 0;
        if (data['reviews'] is List) {
          _reviews = (data['reviews'] as List)
              .map((r) => PartnerReviewItem.fromJson(Map<String, dynamic>.from(r as Map)))
              .toList();
        }
      }
    } catch (e) {
      // Non-fatal if reviews fetch fails
    } finally {
      _isLoadingReviews = false;
      notifyListeners();
    }
  }

  Future<bool> checkBeforePhoto(String bookingId) async {
    try {
      final res = await _apiClient.get('/partners/bookings/$bookingId/before-photo-status');
      if (res.data is Map) {
        final d = Map<String, dynamic>.from(res.data as Map);
        final hasPhoto = d['hasPhoto'] == true;
        final photoName = d['photoFilename']?.toString();
        for (final j in _jobs) {
          if (j.booking.id == bookingId) {
            j.beforePhotosCount = (d['beforeCount'] as num?)?.toInt() ?? (hasPhoto ? 2 : 0);
            j.beforePhotoName = photoName;
            notifyListeners();
            break;
          }
        }
        return hasPhoto;
      }
    } catch (_) {}
    return false;
  }

  Future<Map<String, dynamic>?> checkPhotosStatus(String bookingId) async {
    try {
      final res = await _apiClient.get('/partners/bookings/$bookingId/photos-status');
      if (res.data is Map) {
        final d = Map<String, dynamic>.from(res.data as Map);
        final beforeCount = (d['beforeCount'] as num?)?.toInt() ?? 0;
        final afterCount = (d['afterCount'] as num?)?.toInt() ?? 0;
        for (final j in _jobs) {
          if (j.booking.id == bookingId) {
            j.beforePhotosCount = beforeCount;
            j.afterPhotosCount = afterCount;
            notifyListeners();
            break;
          }
        }
        return d;
      }
    } catch (_) {}
    return null;
  }

  Future<bool> uploadBeforePhoto(String bookingId, List<int> bytes, String fileName, {DateTime? capturedAt}) async {
    _isUploadingPhoto = true;
    _error = null;
    notifyListeners();
    try {
      final map = <String, dynamic>{
        'photo': MultipartFile.fromBytes(bytes, filename: fileName),
      };
      if (capturedAt != null) {
        map['capturedAt'] = capturedAt.toIso8601String();
      }
      final formData = FormData.fromMap(map);

      final res = await _apiClient.post(
        '/partners/bookings/$bookingId/before-photo',
        data: formData,
      );

      final success = res.data is Map && res.data['success'] == true;
      if (success) {
        final stored = res.data['storedFilename']?.toString();
        final count = (res.data['count'] as num?)?.toInt() ?? 1;
        for (final j in _jobs) {
          if (j.booking.id == bookingId) {
            j.beforePhotosCount = count;
            j.beforePhotoName = stored;
            break;
          }
        }
        notifyListeners();
        return true;
      } else {
        _error = 'Upload failed. Please try again.';
        return false;
      }
    } catch (e) {
      _error = _msg(e);
      return false;
    } finally {
      _isUploadingPhoto = false;
      notifyListeners();
    }
  }

  Future<bool> uploadAfterPhoto(String bookingId, List<int> bytes, String fileName, {DateTime? capturedAt}) async {
    _isUploadingPhoto = true;
    _error = null;
    notifyListeners();
    try {
      final map = <String, dynamic>{
        'photo': MultipartFile.fromBytes(bytes, filename: fileName),
      };
      if (capturedAt != null) {
        map['capturedAt'] = capturedAt.toIso8601String();
      }
      final formData = FormData.fromMap(map);

      final res = await _apiClient.post(
        '/partners/bookings/$bookingId/after-photo',
        data: formData,
      );

      final success = res.data is Map && res.data['success'] == true;
      if (success) {
        final stored = res.data['storedFilename']?.toString();
        final count = (res.data['count'] as num?)?.toInt() ?? 1;
        for (final j in _jobs) {
          if (j.booking.id == bookingId) {
            j.afterPhotosCount = count;
            j.afterPhotoName = stored;
            break;
          }
        }
        notifyListeners();
        return true;
      } else {
        _error = 'Upload failed. Please try again.';
        return false;
      }
    } catch (e) {
      _error = _msg(e);
      return false;
    } finally {
      _isUploadingPhoto = false;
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
    // Share location only while travelling to or working at a customer, not for later jobs.
    if (activeJobs.any((j) => j.rawStatus != 'PARTNER_ASSIGNED')) {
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
    _reviews = [];
    _status = 'OFFLINE';
    notifyListeners();
  }
}
