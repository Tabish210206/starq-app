import 'package:flutter/foundation.dart';
import 'package:dio/dio.dart';
import '../../core/errors/app_exception.dart';
import '../../core/network/api_client.dart';
import '../booking/domain/booking_model.dart' as bm;
import '../support/complaint_model.dart';

enum AdminPriority {
  overdue,
  red,    // <= 24h
  yellow, // > 24h && <= 48h
  green,  // > 48h (49h+)
}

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
  final List<String>? _serverActions;
  final String? _serverPaymentStatus;

  bool get isUnassigned => partnerId == null || partnerId!.isEmpty;

  AdminPriority get priority {
    final now = DateTime.now().toUtc();
    final scheduledUtc = booking.scheduledDate.toUtc();
    final diff = scheduledUtc.difference(now);
    if (diff.isNegative) {
      return AdminPriority.overdue;
    }
    final hours = diff.inMinutes / 60.0;
    if (hours <= 24.0) {
      return AdminPriority.red;
    } else if (hours <= 48.0) {
      return AdminPriority.yellow;
    } else {
      return AdminPriority.green;
    }
  }

  bool get isOverdue => isUnassigned && priority == AdminPriority.overdue;
  bool get isUrgentRed => isUnassigned && priority == AdminPriority.red;
  bool get isAttentionYellow => isUnassigned && priority == AdminPriority.yellow;
  bool get isNormalGreen => isUnassigned && priority == AdminPriority.green;

  bool get isUnassignedUrgent => isOverdue || isUrgentRed;

  String get timeRemainingText {
    final now = DateTime.now().toUtc();
    final scheduledUtc = booking.scheduledDate.toUtc();
    final diff = scheduledUtc.difference(now);
    if (diff.isNegative) {
      final passed = diff.abs();
      final hours = passed.inHours;
      final mins = passed.inMinutes % 60;
      final label = hours > 0 ? '${hours}h ${mins}m' : '${mins}m';
      return 'Overdue by $label (Action required)';
    }
    final hours = diff.inHours;
    final mins = diff.inMinutes % 60;
    if (hours > 0) {
      return '${hours}h ${mins}m remaining';
    } else {
      return '${mins}m remaining';
    }
  }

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
    List<String>? serverActions,
    String? serverPaymentStatus,
  })  : _serverActions = serverActions,
        _serverPaymentStatus = serverPaymentStatus;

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
      serverActions: (j['adminActions'] as List?)?.map((e) => e.toString()).toList(),
      serverPaymentStatus: j['paymentStatus']?.toString(),
    );
  }

  String get id => booking.id;
  bool get needsAssignment => rawStatus == 'CONFIRMED' || rawStatus == 'ASSIGNMENT_PENDING';
  bool get canReassign => const ['PARTNER_ASSIGNED', 'PARTNER_ON_THE_WAY', 'PARTNER_ARRIVED'].contains(rawStatus);
  bool get canCancel => !const ['SERVICE_STARTED', 'SERVICE_IN_PROGRESS', 'SERVICE_COMPLETED', 'COMPLETED', 'CANCELLED', 'REFUNDED', 'REFUND_PENDING']
      .contains(rawStatus);
  /// What the admin can do now, most useful first. The server decides; the fallback covers an older server.
  List<String> get actions => _serverActions ?? [
        if (needsAssignment) 'ASSIGN',
        if (canReassign) 'REASSIGN',
        if (canCancel) 'CANCEL',
      ];

  String get statusLabel => switch (rawStatus) {
        'CONFIRMED' || 'ASSIGNMENT_PENDING' => 'Needs partner',
        'PENDING_PAYMENT' => 'Awaiting payment',
        'PAYMENT_PROCESSING' => 'Checking payment',
        'PAYMENT_FAILED' => 'Payment failed',
        'SERVICE_COMPLETED' || 'CUSTOMER_FEEDBACK_PENDING' => 'Wash done',
        'COMPLETED' => 'Closed',
        _ => rawStatus.isEmpty ? 'Unknown' : '${rawStatus[0]}${rawStatus.substring(1).toLowerCase().replaceAll('_', ' ')}',
      };

  /// The next step for this booking in one line.
  String get nextStep => switch (rawStatus) {
        'PENDING_PAYMENT' || 'PAYMENT_PROCESSING' || 'PAYMENT_FAILED' => 'Waiting for the customer to pay.',
        'CONFIRMED' || 'ASSIGNMENT_PENDING' => priority == AdminPriority.overdue
            ? 'The slot has passed. Agree a new time with the customer, then reschedule.'
            : 'Paid and confirmed. Assign a partner.',
        'PARTNER_ASSIGNED' => 'Waiting for the partner to start the journey.',
        'PARTNER_ON_THE_WAY' => 'Partner is travelling to the customer.',
        'PARTNER_ARRIVED' => 'Partner is at the address and should start the wash.',
        'SERVICE_STARTED' || 'SERVICE_IN_PROGRESS' => 'Wash in progress. Mark it complete only if the partner cannot.',
        'SERVICE_COMPLETED' || 'CUSTOMER_FEEDBACK_PENDING' => 'Closes when the customer rates it, or close it now.',
        'REFUND_PENDING' => 'Refund it in Razorpay, then record the refund ID here.',
        _ => '',
      };

  String get paymentLabel => switch (_serverPaymentStatus) {
        'PAID' => 'Paid',
        'REFUND_PENDING' => 'Refund due',
        'REFUNDED' => 'Refunded',
        'UNDER_REVIEW' => 'Payment review',
        'FAILED' => 'Payment failed',
        'UNPAID' => 'Unpaid',
        _ => paymentStatus == 'captured' ? 'Paid' : paymentStatus == 'refunded' ? 'Refunded' : 'Unpaid',
      };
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
  final bool isAvailableForSlot;
  final String? conflictReason;
  final bool coversArea;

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
    this.isAvailableForSlot = true,
    this.conflictReason,
    this.coversArea = true,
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
      isAvailableForSlot: j['isAvailableForSlot'] != false,
      conflictReason: j['conflictReason']?.toString(),
      coversArea: j['coversArea'] != false,
    );
  }

  bool get assignable => isActive && isAvailableForSlot;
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

  List<AdminBooking> get overdueRequests =>
      _requests.where((r) => r.isOverdue).toList()
        ..sort((a, b) => a.booking.scheduledDate.compareTo(b.booking.scheduledDate));

  List<AdminBooking> get urgentRedRequests =>
      _requests.where((r) => r.isUrgentRed).toList()
        ..sort((a, b) => a.booking.scheduledDate.compareTo(b.booking.scheduledDate));

  List<AdminBooking> get attentionYellowRequests =>
      _requests.where((r) => r.isAttentionYellow).toList()
        ..sort((a, b) => a.booking.scheduledDate.compareTo(b.booking.scheduledDate));

  List<AdminBooking> get normalGreenRequests =>
      _requests.where((r) => r.isNormalGreen).toList()
        ..sort((a, b) => a.booking.scheduledDate.compareTo(b.booking.scheduledDate));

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

  List<dynamic> _applications = [];
  List<dynamic> _allApplications = [];
  String? _applicationsError;
  String? get applicationsError => _applicationsError;
  List<dynamic> get allApplications => _allApplications;
  String _applicationFilter = '';
  String get applicationFilter => _applicationFilter;

  List<dynamic> get applications {
    final active = _applicationFilter.trim();
    if (active.isEmpty || active == 'ALL') {
      return _allApplications.isNotEmpty ? _allApplications : _applications;
    }
    final src = _allApplications.isNotEmpty ? _allApplications : _applications;
    return src.where((a) {
      if (a is Map) return a['status'] == active;
      return false;
    }).toList();
  }

  int get pendingApplicationsCount {
    final src = _allApplications.isNotEmpty ? _allApplications : _applications;
    return src.where((a) {
      if (a is Map) return a['status'] == 'PENDING_VERIFICATION';
      return false;
    }).length;
  }

  void setApplicationFilter(String filter) {
    _applicationFilter = filter;
    _applications = applications;
    notifyListeners();
  }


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
      fetchApplications(notify: false),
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
  Future<void> fetchPartners({String? bookingId, bool notify = true}) async {
    try {
      final res = await _apiClient.get(
        '/admin/partners',
        queryParameters: bookingId != null ? {'bookingId': bookingId} : null,
      );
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

  Future<String?> rescheduleBooking(String bookingId, DateTime when) => _mutate(() async => _apiClient.patch(
        '/admin/bookings/$bookingId/reschedule',
        data: {'scheduledAt': when.toUtc().toIso8601String()},
      ));

  /// Finishes a wash the partner could not finish, or closes a finished one.
  Future<String?> completeBooking(String bookingId) =>
      _mutate(() async => _apiClient.patch('/admin/bookings/$bookingId/complete'));

  Future<String?> completeRefund(String bookingId, String paymentId, String refundId) =>
      _mutate(() async => _apiClient.patch(
        '/admin/bookings/$bookingId/payments/$paymentId/refund',
        data: {'refundId': refundId},
      ));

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

  Future<void> fetchApplications({String? filter, String? status, bool notify = true}) async {
    if (filter != null) _applicationFilter = filter;
    if (status != null) _applicationFilter = status;
    if (notify) {
      _isLoading = true;
      _applicationsError = null;
      notifyListeners();
    }
    try {
      final response = await _apiClient.get('/admin/partner-applications');
      final list = response.data is List ? (response.data as List) : [];
      _allApplications = list;
      _applications = applications;
      _applicationsError = null;
    } catch (e) {
      _applicationsError = _msg(e);
      _error = _applicationsError;
    } finally {
      if (notify) {
        _isLoading = false;
        notifyListeners();
      }
    }
  }

  Future<Map<String, dynamic>?> fetchApplicationDetails(String id) async {
    try {
      final response = await _apiClient.get('/admin/partner-applications/$id');
      if (response.data is Map<String, dynamic>) {
        return response.data as Map<String, dynamic>;
      }
      return Map<String, dynamic>.from(response.data as Map);
    } catch (e) {
      _error = _msg(e);
      notifyListeners();
      return null;
    }
  }

  String getDocumentUrl(String applicationId, String docType) {
    return '${_apiClient.dio.options.baseUrl}/admin/partner-applications/$applicationId/document/$docType';
  }

  Future<List<int>?> fetchApplicationDocumentBytes(String applicationId, String docType) async {
    try {
      final response = await _apiClient.get<List<int>>(
        '/admin/partner-applications/$applicationId/document/$docType',
        options: Options(responseType: ResponseType.bytes),
      );
      return response.data;
    } catch (e) {
      _error = _msg(e);
      notifyListeners();
      return null;
    }
  }

  Future<bool> approveApplication(String id) async {
    try {
      await _apiClient.patch('/admin/partner-applications/$id/approve');
    } catch (e) {
      _error = _msg(e);
      _applicationsError = _error;
      notifyListeners();
      return false;
    }
    try {
      await Future.wait([
        fetchApplications(notify: false),
        fetchPartners(notify: false),
        fetchStats(notify: false),
      ]);
    } catch (_) {}
    _applicationsError = null;
    _error = null;
    notifyListeners();
    return true;
  }

  Future<bool> rejectApplication(String id, String rejectionReason) async {
    try {
      await _apiClient.patch(
        '/admin/partner-applications/$id/reject',
        data: {'rejectionReason': rejectionReason.trim()},
      );
    } catch (e) {
      _error = _msg(e);
      _applicationsError = _error;
      notifyListeners();
      return false;
    }
    try {
      await Future.wait([
        fetchApplications(notify: false),
        fetchPartners(notify: false),
        fetchStats(notify: false),
      ]);
    } catch (_) {}
    _applicationsError = null;
    _error = null;
    notifyListeners();
    return true;
  }

  Future<bool> suspendApplication(String id) async {
    try {
      await _apiClient.patch('/admin/partner-applications/$id/suspend');
    } catch (e) {
      _error = _msg(e);
      _applicationsError = _error;
      notifyListeners();
      return false;
    }
    try {
      await Future.wait([
        fetchApplications(notify: false),
        fetchPartners(notify: false),
        fetchStats(notify: false),
      ]);
    } catch (_) {}
    _applicationsError = null;
    _error = null;
    notifyListeners();
    return true;
  }
}

