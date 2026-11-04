class Complaint {
  final String id;
  final String category;
  final String subject;
  final String description;
  final String status;
  final String? adminNotes;
  final String? bookingId;
  final DateTime createdAt;
  final String? customerName;
  final String? customerPhone;
  final String? customerEmail;
  final String? bookingStatus;
  final String? partnerName;

  Complaint({
    required this.id,
    required this.category,
    required this.subject,
    required this.description,
    required this.status,
    required this.createdAt,
    this.adminNotes,
    this.bookingId,
    this.customerName,
    this.customerPhone,
    this.customerEmail,
    this.bookingStatus,
    this.partnerName,
  });

  factory Complaint.fromJson(Map<String, dynamic> j) {
    final user = j['user'] is Map ? Map<String, dynamic>.from(j['user'] as Map) : null;
    final booking = j['booking'] is Map ? Map<String, dynamic>.from(j['booking'] as Map) : null;
    final partner = booking?['partner'] is Map ? Map<String, dynamic>.from(booking!['partner'] as Map) : null;
    final partnerUser = partner?['user'] is Map ? Map<String, dynamic>.from(partner!['user'] as Map) : null;
    return Complaint(
      id: j['id']?.toString() ?? '',
      category: j['category']?.toString() ?? 'OTHER',
      subject: j['subject']?.toString() ?? '',
      description: j['description']?.toString() ?? '',
      status: j['status']?.toString() ?? 'OPEN',
      adminNotes: j['adminNotes']?.toString(),
      bookingId: j['bookingId']?.toString(),
      createdAt: DateTime.tryParse(j['createdAt']?.toString() ?? '') ?? DateTime.now(),
      customerName: user?['fullName']?.toString(),
      customerPhone: user?['phone']?.toString(),
      customerEmail: user?['email']?.toString(),
      bookingStatus: booking?['status']?.toString(),
      partnerName: partnerUser?['fullName']?.toString(),
    );
  }

  String get shortId => id.length >= 8 ? id.substring(0, 8).toUpperCase() : id.toUpperCase();
}

const Map<String, String> complaintCategoryLabels = {
  'SERVICE_QUALITY': 'Service quality',
  'PAYMENT': 'Payment issue',
  'REFUND': 'Refund',
  'PARTNER_BEHAVIOUR': 'Partner behaviour',
  'VEHICLE_DAMAGE': 'Vehicle damage',
  'DELAY': 'Delay / no-show',
  'APP_ISSUE': 'App problem',
  'OTHER': 'Other',
};

String complaintStatusLabel(String s) {
  switch (s) {
    case 'OPEN':
      return 'Open';
    case 'IN_PROGRESS':
      return 'In progress';
    case 'RESOLVED':
      return 'Resolved';
    case 'CLOSED':
      return 'Closed';
    default:
      return s;
  }
}
