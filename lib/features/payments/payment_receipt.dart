import 'package:intl/intl.dart';

String moneyFromPaise(int paise) => NumberFormat.currency(
      locale: 'en_IN', symbol: '₹', decimalDigits: paise % 100 == 0 ? 0 : 2,
    ).format(paise / 100);

/// One payment as the customer sees it.
class PaymentReceipt {
  final String id;
  final String status;
  final int amountPaise;
  final String? reference;
  final DateTime createdAt;
  final DateTime? refundedAt;
  final String? bookingId;
  final String? bookingNumber;
  final String? serviceName;

  const PaymentReceipt({
    required this.id,
    required this.status,
    required this.amountPaise,
    required this.createdAt,
    this.reference,
    this.refundedAt,
    this.bookingId,
    this.bookingNumber,
    this.serviceName,
  });

  factory PaymentReceipt.fromJson(Map<String, dynamic> json) => PaymentReceipt(
        id: json['id']?.toString() ?? '',
        status: json['status']?.toString() ?? '',
        amountPaise: (json['amountPaise'] as num?)?.toInt() ?? 0,
        reference: json['reference']?.toString(),
        createdAt: DateTime.tryParse(json['createdAt']?.toString() ?? '') ?? DateTime.now(),
        refundedAt: DateTime.tryParse(json['refundedAt']?.toString() ?? ''),
        bookingId: json['bookingId']?.toString(),
        bookingNumber: json['bookingNumber']?.toString(),
        serviceName: json['serviceName']?.toString(),
      );

  String get amount => moneyFromPaise(amountPaise);

  String get statusLabel => switch (status) {
        'PAID' => 'Paid',
        'REFUND_PENDING' => 'Refund in progress',
        'REFUNDED' => 'Refunded',
        'UNDER_REVIEW' => 'Being checked',
        'FAILED' => 'Failed',
        _ => 'Not completed',
      };

  String get explanation => switch (status) {
        'REFUND_PENDING' => 'STARQ is sending this back to your original payment method.',
        'REFUNDED' => 'Sent to your original payment method. Your bank may take longer to show it.',
        'UNDER_REVIEW' => 'Our team is checking this payment. Please do not pay again.',
        'FAILED' => 'This payment did not go through.',
        'NOT_COMPLETED' => 'No payment was received for this attempt.',
        _ => '',
      };
}
