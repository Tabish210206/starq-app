import 'package:flutter/foundation.dart';
import '../../core/errors/app_exception.dart';
import '../../core/network/api_client.dart';
import '../booking/domain/booking_model.dart' as bm;
import '../support/complaint_model.dart';

/// Admin view of a booking: parsed booking + raw fields the customer app doesn't need.
class AdminBooking {
  final bm.Booking booking;
  final String rawStatus;
  final String customerName;
  final String customerPhone;
  final String customerEmail;
  final String? partnerId;
  final String? partnerName;
  final String? partnerPhone;
  final String paymentStatus;
  final List<String> addons;

  AdminBooking({
    required this.booking,
    required this.rawStatus,
    required this.customerName,
    required this.customerPhone,
    required this.customerEmail,
    required this.paymentStatus,
    required this.addons,
    this.partnerId,
    this.partnerName,
    this.partnerPhone,
  });

  factory AdminBooking.fromJson(Map<String, dynamic> j) {
    final user = j['user'] is Map ? Map<String, dynamic>.from(j['user'] as Map) : const <String, dynamic>{};
    final partner = j['partner'] is Map ? Map<String, dynamic>.from(j['partner'] as Map) : null;
    final partnerUser = partner?['user'] is Map ? Map<String, dynamic>.from(partner!['user'] as Map) : null;
    String payStatus = 'none';
    if (j['payments'] is List && (j['payments'] as List).isNotEmpty) {
      final pays = (j['payments'] as List).whereType<Map>().toList();
      payStatus = pays.any((p) => p['status'] == 'captured') ? 'captured' : (pays.first['status']?.toString() ?? 'none');
    }
    final addons = <String>[];
    if (j['addons'] is List) {
      for (final a in j['addons'] as List) {
        if (a is Map && a['serviceAddon'] is Map) {
          final n = (a['serviceAddon'] as Map)['name']?.toString();
          if (n != null) addons.add(n);
        }
      }
    }
    return AdminBooking(
      booking: bm.Booking.fromJson(j),
      rawStatus: j['status']?.toString() ?? '',
      customerName: user['fullName']?.toString() ?? 'Customer',
      customerPhone: user['phone']?.toString() ?? '',
      customerEmail: user['email']?.toString() ?? '',
      partnerId: partner?['id']?.toString(),
      partnerName: partnerUser?['fullName']?.toString(),
      partnerPhone: partnerUser?['phone']?.toString(),
      paymentStatus: payStatus,
      addons: addons,
    );
  }

  String get id => booking.id;
  bool get needsAssignment => rawStatus == 'CONFIRMED' || rawStatus == 'ASSIGNMENT_PENDING';
  bool get canReassign => const ['PARTNER_ASSIGNED', 'PARTNER_ON_THE_WAY', 'PARTNER_ARRIVED'].contains(rawStatus);
  bool get canCancel => !const ['SERVICE_STARTED', 'SERVICE_IN_PROGRESS', 'SERVICE_COMPLETED', 'COMPLETED', 'CANCELLED', 'REFUNDED', 'REFUND_PENDING']
      .contains(rawStatus);
  String get statusLabel => rawStatus.replaceAll('_', ' ');
}

class AdminPartner {
  final String id;
  final String name;
  final String phone;
  final String email;
  final String status;
  final bool isActive;
  final String? serviceArea;
  final int activeJobs;
  final int completedJobs;
  final double rating;

  AdminPartner({
    required this.id,
    required this.name,
    required this.phone,
    required this.email,
    required this.status,
    required this.isActive,
    required this.activeJobs,
    required this.completedJobs,
    required this.rating,
    this.serviceArea,
  });

  factory AdminPartner.fromJson(Map<String, dynamic> j) {
    final user = j['user'] is Map ? Map<String, dynamic>.from(j['user'] as Map) : const <String, dynamic>{};
    return AdminPartner(
      id: j['id']?.toString() ?? '',
      name: user['fullName']?.toString() ?? 'Partner',
      phone: user['phone']?.toString() ?? '',
      email: user['email']?.toString() ?? '',
      status: j['status']?.toString() ?? 'OFFLINE',
      isActive: j['isActive'] != false,
      serviceArea: j['serviceArea']?.toString(),
      activeJobs: j['bookings'] is List ? (j['bookings'] as List).length : 0,
      completedJobs: (j['totalCompletedJobs'] as num?)?.toInt() ?? 0,
      rating: (j['rating'] as num?)?.toDouble() ?? 0,
    );
  }

  bool get assignable => isActive && status != 'BUSY';
}

class AdminProvider extends ChangeNotifier {
  final ApiClient _apiClient;
  AdminProvider(this._apiClient);

  bool _isLoading = false;
  bool get isLoading => _isLoading;
  String? _error;
  String? get error => _error;

  Map<String, dynamic> _stats = {};
  Map<String, dynamic> get stats => _stats;

  List<AdminBooking> _requests = [];
  List<AdminBooking> get requests => _requests;

  List<AdminBooking> _bookings = [];
  List<AdminBooking> get bookings => _bookings;
  String _bookingFilter = '';
  String get bookingFilter => _bookingFilter;

  List<AdminPartner> _partners = [];
  List<AdminPartner> get partners => _partners;

  List<Complaint> _complaints = [];
  List<Complaint> get complaints => _complaints;
  String _complaintFilter = '';
  String get complaintFilter => _complaintFilter;

  String _msg(Object e) => e is AppException ? e.message : e.toString();

  Future<void> refreshAll() async {
    _isLoading = true;
    _error = null;
    notifyListeners();
    await Future.wait([
      fetchStats(notify: false),
      fetchRequests(notify: false),
      fetchBookings(notify: false),
      fetchPartners(notify: false),
      fetchComplaints(notify: false),
    ]);
    _isLoading = false;
    notifyListeners();
  }

  Future<void> fetchStats({bool notify = true}) async {
    try {
      final res = await _apiClient.get('/admin/stats');
      _stats = Map<String, dynamic>.from(res.data as Map);
    } catch (e) {
      _error = _msg(e);
    }
    if (notify) notifyListeners();
  }

  Future<void> fetchRequests({bool notify = true}) async {
    try {
      final res = await _apiClient.get('/admin/bookings', queryParameters: {'status': 'requests', 'take': '100'});
      _requests = (res.data as List).map((e) => AdminBooking.fromJson(Map<String, dynamic>.from(e as Map))).toList();
    } catch (e) {
      _error = _msg(e);
    }
    if (notify) notifyListeners();
  }

  Future<void> fetchBookings({String? filter, bool notify = true}) async {
    if (filter != null) _bookingFilter = filter;
    try {
      final res = await _apiClient.get('/admin/bookings', queryParameters: {
        if (_bookingFilter.isNotEmpty) 'status': _bookingFilter,
        'take': '100',
      });
      _bookings = (res.data as List).map((e) => AdminBooking.fromJson(Map<String, dynamic>.from(e as Map))).toList();
    } catch (e) {
      _error = _msg(e);
    }
    if (notify) notifyListeners();
  }

  /// Old name kept for compatibility.
  Future<void> fetchPartners({bool notify = true}) async {
    try {
      final res = await _apiClient.get('/admin/partners');
      _partners = (res.data as List).map((e) => AdminPartner.fromJson(Map<String, dynamic>.from(e as Map))).toList();
    } catch (e) {
      _error = _msg(e);
    }
    if (notify) notifyListeners();
  }

  Future<void> fetchComplaints({String? filter, bool notify = true}) async {
    if (filter != null) _complaintFilter = filter;
    try {
      final res = await _apiClient.get('/admin/complaints', queryParameters: {
        if (_complaintFilter.isNotEmpty) 'status': _complaintFilter,
      });
      _complaints = (res.data as List).map((e) => Complaint.fromJson(Map<String, dynamic>.from(e as Map))).toList();
    } catch (e) {
      _error = _msg(e);
    }
    if (notify) notifyListeners();
  }

  Future<Map<String, dynamic>?> fetchBookingDetails(String id) async {
    try {
      final res = await _apiClient.get('/admin/bookings/$id');
      return Map<String, dynamic>.from(res.data as Map);
    } catch (e) {
      _error = _msg(e);
      notifyListeners();
      return null;
    }
  }

  Future<String?> _mutate(Future<void> Function() call) async {
    try {
      await call();
      await refreshAll();
      return null;
    } catch (e) {
      return _msg(e);
    }
  }

  /// Returns null on success, or an error message.
  Future<String?> assignPartner(String bookingId, String partnerId, {bool reassign = false}) => _mutate(() async {
        await _apiClient.patch(
          '/admin/bookings/$bookingId/${reassign ? 'reassign-partner' : 'assign-partner'}',
          data: {'partnerId': partnerId},
        );
      });

  Future<String?> cancelBooking(String bookingId) =>
      _mutate(() async => _apiClient.patch('/admin/bookings/$bookingId/cancel'));

  Future<String?> updateComplaint(String id, {String? status, String? adminNotes}) => _mutate(() async {
        await _apiClient.patch('/admin/complaints/$id', data: {
          if (status != null) 'status': status,
          if (adminNotes != null) 'adminNotes': adminNotes,
        });
      });

  Future<String?> createPartner({
    required String fullName,
    required String email,
    required String phone,
    required String password,
    String? serviceArea,
  }) =>
      _mutate(() async {
        await _apiClient.post('/admin/partners', data: {
          'fullName': fullName,
          'email': email,
          'phone': phone,
          'password': password,
          if (serviceArea != null && serviceArea.isNotEmpty) 'serviceArea': serviceArea,
        });
      });

  Future<String?> updatePartner(String id, {bool? isActive, String? status}) => _mutate(() async {
        await _apiClient.patch('/admin/partners/$id', data: {
          if (isActive != null) 'isActive': isActive,
          if (status != null) 'status': status,
        });
      });
}
