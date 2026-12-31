import 'package:flutter/material.dart';
import 'package:go_router/go_router.dart';
import 'package:provider/provider.dart';
import 'package:starq_app/core/widgets/custom_button.dart';
import 'package:starq_app/app/theme/app_theme.dart';
import 'package:starq_app/features/providers/booking_provider.dart';
import 'package:starq_app/features/booking/payment_service.dart';
import 'package:starq_app/features/vehicles/domain/vehicle.dart' as dv;
import 'package:starq_app/core/config/env_config.dart';
import 'package:starq_app/features/points/points_repository.dart';
import 'package:starq_app/features/auth/presentation/auth_provider.dart';
import 'package:starq_app/core/utils/ist_date_time.dart';
import 'package:starq_app/features/rewards/data/rewards_repository.dart';

class BookingSummaryScreen extends StatefulWidget {
  final Map<String, dynamic>? data;
  const BookingSummaryScreen({super.key, this.data});

  @override
  State<BookingSummaryScreen> createState() => _BookingSummaryScreenState();
}

class _BookingSummaryScreenState extends State<BookingSummaryScreen> {
  bool _isSubmitting = false;
  String? _checkoutIdempotencyKey;
  PaymentService? _paymentService;
  // Vehicle added from this screen (when the user had none for this service type).
  dv.Vehicle? _addedVehicle;
  Future<void> Function()? _continueToPayment;
  int _pointsBalance = 0;
  bool _redeemPointsSelected = false;

  @override
  void dispose() {
    _paymentService?.dispose();
    super.dispose();
  }

  @override
  void initState() {
    super.initState();
    _checkoutIdempotencyKey = 'starq_idem_${DateTime.now().millisecondsSinceEpoch}';
    RewardsRepository().load().then((acc) {
      if (mounted) setState(() => _pointsBalance = acc.totalBalance);
    }).catchError((_) {});
    WidgetsBinding.instance.addPostFrameCallback((_) {
      final provider = Provider.of<BookingProvider>(context, listen: false);
      final rawVId = widget.data?['vehicleId'] as String?;
      final sId = widget.data?['serviceId'] as String? ?? provider.selectedService?.id;
      final vehicleType = (widget.data?['vehicleType'] as String?)?.toLowerCase();
      final serviceCategory = (widget.data?['serviceCategory'] as String?)?.toUpperCase();
      final vehicleCategory = (widget.data?['vehicleCategory'] as String?)?.toLowerCase();

      String? vId = (rawVId != null && rawVId.isNotEmpty) ? rawVId : null;
      if (vId == null && provider.selectedVehicle != null) {
        final isBike = vehicleType == 'bike' || serviceCategory == 'BIKE';
        final vehicleIsBike = provider.selectedVehicle!.isBike;
        if (isBike == vehicleIsBike) {
          vId = provider.selectedVehicle!.id;
        }
      }

      if (sId != null && sId.isNotEmpty) {
        provider.getQuote(
          vehicleId: vId,
          serviceId: sId,
          vehicleCategory: vehicleCategory,
        );
      }
    });
  }

  @override
  Widget build(BuildContext context) {
    final provider = Provider.of<BookingProvider>(context);
    final quote = provider.currentQuote;

    final serviceTitle = quote?.serviceName.isNotEmpty == true
        ? quote!.serviceName
        : (widget.data?['serviceTitle'] ?? provider.selectedService?.name ?? 'Service');
    final servicePrice = widget.data?['servicePrice'];
    final vehicleCategory = (widget.data?['vehicleCategory'] as String?)?.toLowerCase();
    final rawVId = widget.data?['vehicleId'] as String?;
    final vehicleLabel = widget.data?['vehicleLabel'] ?? 'Vehicle';
    final vehiclePlate = widget.data?['vehiclePlate'] ?? 'Plate';

    final String vehicleDisplayText;
    if (_addedVehicle != null && (rawVId == null || rawVId.isEmpty)) {
      vehicleDisplayText = '${_addedVehicle!.displayName} · ${_addedVehicle!.registrationNumber.toUpperCase()}';
    } else if (rawVId != null && rawVId.isNotEmpty) {
      vehicleDisplayText = '$vehicleLabel · $vehiclePlate';
    } else if (provider.selectedVehicle != null) {
      vehicleDisplayText = '${provider.selectedVehicle!.make} ${provider.selectedVehicle!.model} · ${provider.selectedVehicle!.licensePlate ?? ''}';
    } else {
      vehicleDisplayText = '${(vehicleCategory ?? 'Vehicle').toUpperCase()} · Details required';
    }
    final date = widget.data?['date'] as DateTime?;
    final time = widget.data?['time'] ?? '--';
    final locationLabel = widget.data?['locationLabel'] ?? 'Location';
    final locationAddress = widget.data?['locationAddress'] ?? '';

    final priceValue = quote != null
        ? quote.basePrice.toInt()
        : (servicePrice != null
            ? (int.tryParse(servicePrice.toString().replaceAll(RegExp(r'[^0-9]'), '')) ?? 0)
            : 0);
    final addonsVal = quote != null ? quote.addonsTotal.toInt() : 0;
    final subtotal = priceValue + addonsVal;
    const convenienceFee = 0;

    // Dynamic 30% maximum discount rule (1 point = ₹1)
    final maxDiscountAllowed = (subtotal * 30) ~/ 100;
    final maxRedeemable = _pointsBalance < maxDiscountAllowed ? _pointsBalance : maxDiscountAllowed;
    final discountAmount = _redeemPointsSelected ? maxRedeemable : 0;
    final finalPayableTotal = (subtotal + convenienceFee - discountAmount) < 0 ? 0 : (subtotal + convenienceFee - discountAmount);
    final points = pointsForAmount(finalPayableTotal);

    final scheduledDate = date != null ? IstDateTime.toIst(date) : null;
    final dateStr = scheduledDate != null
        ? '${scheduledDate.day} ${_monthShort(scheduledDate.month)}, ${scheduledDate.year}'
        : 'Not selected';

    return Scaffold(
      backgroundColor: Colors.white,
      body: SafeArea(
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Padding(
              padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 12),
              child: Row(
                children: [
                  IconButton(
                    onPressed: () => context.pop(),
                    icon: Icon(Icons.arrow_back_ios_new,
                        size: 18, color: AppColors.textDark),
                  ),
                  const SizedBox(width: 4),
                  Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Text('Booking Summary', style: AppTextStyles.subheading),
                      Text('Review your booking details', style: AppTextStyles.body),
                    ],
                  ),
                ],
              ),
            ),
            const Divider(height: 1),
            Expanded(
              child: SingleChildScrollView(
                padding: const EdgeInsets.all(16),
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Container(
                      padding: const EdgeInsets.all(16),
                      decoration: BoxDecoration(
                        border: Border.all(color: Colors.grey.shade200),
                        borderRadius: BorderRadius.circular(14),
                      ),
                      child: Column(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [
                          _row(Icons.directions_car_outlined, 'vehicle',
                              vehicleDisplayText),
                          const SizedBox(height: 12),
                          _row(Icons.auto_awesome, 'service', serviceTitle),
                          const SizedBox(height: 12),
                          _row(Icons.calendar_today_outlined, 'date & time',
                              '$dateStr · $time'),
                          const SizedBox(height: 12),
                          _row(Icons.location_on_outlined, 'location',
                              '$locationLabel\n$locationAddress'),
                        ],
                      ),
                    ),
                    const SizedBox(height: 16),
                    Text('Price Breakdown', style: AppTextStyles.subheading),
                    const SizedBox(height: 10),
                    _priceRow(serviceTitle.toString().toLowerCase(), '₹$priceValue'),
                    if (quote != null && quote.addonsTotal > 0) ...[
                      const SizedBox(height: 8),
                      _priceRow('add-ons', '₹${quote.addonsTotal.toInt()}'),
                    ],
                    if (discountAmount > 0) ...[
                      const SizedBox(height: 8),
                      _priceRow(
                        'STARQ points discount (30% max)',
                        '-₹$discountAmount',
                        color: const Color(0xFF15803D),
                        isBold: true,
                      ),
                    ],
                    const SizedBox(height: 8),
                    _priceRow('convenience fee', '₹$convenienceFee'),
                    const Divider(height: 24),
                    Row(
                      mainAxisAlignment: MainAxisAlignment.spaceBetween,
                      children: [
                        Text('Total', style: AppTextStyles.subheading),
                        Text('₹$finalPayableTotal',
                            style: AppTextStyles.subheading
                                .copyWith(color: AppColors.primary)),
                      ],
                    ),
                    const SizedBox(height: 16),
                    // STARQ Points Checkout Redemption Card
                    Container(
                      padding: const EdgeInsets.all(14),
                      decoration: BoxDecoration(
                        color: _pointsBalance > 0 ? const Color(0xFFF0FDF4) : Colors.grey.shade50,
                        border: Border.all(
                          color: _redeemPointsSelected
                              ? const Color(0xFF16A34A)
                              : (_pointsBalance > 0 ? const Color(0xFFBBF7D0) : Colors.grey.shade200),
                          width: _redeemPointsSelected ? 1.5 : 1,
                        ),
                        borderRadius: BorderRadius.circular(12),
                      ),
                      child: Column(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [
                          Row(
                            children: [
                              Icon(
                                Icons.stars_rounded,
                                color: _pointsBalance > 0 ? const Color(0xFF15803D) : Colors.amber.shade700,
                                size: 26,
                              ),
                              const SizedBox(width: 10),
                              Expanded(
                                child: Column(
                                  crossAxisAlignment: CrossAxisAlignment.start,
                                  children: [
                                    Text(
                                      'Redeem STARQ Points (1 pt = ₹1)',
                                      style: TextStyle(
                                        fontWeight: FontWeight.bold,
                                        fontSize: 13,
                                        color: _pointsBalance > 0 ? const Color(0xFF166534) : AppColors.textDark,
                                      ),
                                    ),
                                    const SizedBox(height: 2),
                                    Text(
                                      'Balance: $_pointsBalance pts • Max 30% discount: ₹$maxDiscountAllowed',
                                      style: TextStyle(
                                        fontSize: 11,
                                        color: _pointsBalance > 0 ? const Color(0xFF15803D) : Colors.grey.shade600,
                                      ),
                                    ),
                                  ],
                                ),
                              ),
                              if (maxRedeemable > 0)
                                Switch.adaptive(
                                  value: _redeemPointsSelected,
                                  activeColor: const Color(0xFF16A34A),
                                  onChanged: (val) {
                                    setState(() {
                                      _redeemPointsSelected = val;
                                    });
                                  },
                                )
                              else
                                Container(
                                  padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 4),
                                  decoration: BoxDecoration(
                                    color: Colors.grey.shade200,
                                    borderRadius: BorderRadius.circular(6),
                                  ),
                                  child: Text(
                                    _pointsBalance <= 0 ? '0 pts' : 'Need more pts',
                                    style: TextStyle(fontSize: 10, color: Colors.grey.shade600, fontWeight: FontWeight.bold),
                                  ),
                                ),
                            ],
                          ),
                          if (_redeemPointsSelected && discountAmount > 0) ...[
                            const SizedBox(height: 8),
                            Container(
                              width: double.infinity,
                              padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 6),
                              decoration: BoxDecoration(
                                color: const Color(0xFFDCFCE7),
                                borderRadius: BorderRadius.circular(6),
                              ),
                              child: Row(
                                children: [
                                  const Icon(Icons.check_circle_outline, size: 14, color: Color(0xFF15803D)),
                                  const SizedBox(width: 6),
                                  Text(
                                    'Applying $discountAmount points for ₹$discountAmount discount',
                                    style: const TextStyle(
                                      fontSize: 11.5,
                                      fontWeight: FontWeight.w600,
                                      color: Color(0xFF15803D),
                                    ),
                                  ),
                                ],
                              ),
                            ),
                          ],
                        ],
                      ),
                    ),
                    const SizedBox(height: 10),
                    Container(
                      padding: const EdgeInsets.all(12),
                      decoration: BoxDecoration(
                        color: AppColors.primaryLight.withValues(alpha: 0.3),
                        borderRadius: BorderRadius.circular(10),
                      ),
                      child: Row(
                        children: [
                          const Icon(Icons.card_giftcard, color: AppColors.primary),
                          const SizedBox(width: 10),
                          Expanded(
                            child: Column(
                              crossAxisAlignment: CrossAxisAlignment.start,
                              children: [
                                Text.rich(
                                  TextSpan(
                                    style: AppTextStyles.body,
                                    children: [
                                      const TextSpan(text: "Estimated Earning: "),
                                      TextSpan(
                                        text: '~$points STARQ points',
                                        style: const TextStyle(
                                            color: AppColors.primary,
                                            fontWeight: FontWeight.bold),
                                      ),
                                    ],
                                  ),
                                ),
                                const SizedBox(height: 2),
                                Text(
                                  '5 points per ₹100 paid • Awarded after service completion and payment',
                                  style: AppTextStyles.body.copyWith(
                                    fontSize: 11,
                                    color: AppColors.textLight,
                                  ),
                                ),
                              ],
                            ),
                          ),
                        ],
                      ),
                    ),
                    const SizedBox(height: 14),
                    // Test Mode Guidance Banner
                    Container(
                      width: double.infinity,
                      padding: const EdgeInsets.all(12),
                      decoration: BoxDecoration(
                        color: Colors.amber.shade50,
                        border: Border.all(color: Colors.amber.shade400),
                        borderRadius: BorderRadius.circular(10),
                      ),
                      child: Column(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [
                          Row(
                            children: [
                              Icon(Icons.info_outline, size: 16, color: Colors.amber.shade900),
                              const SizedBox(width: 6),
                              Text(
                                'Razorpay Test Mode Active',
                                style: TextStyle(
                                  fontWeight: FontWeight.bold,
                                  fontSize: 12,
                                  color: Colors.amber.shade900,
                                ),
                              ),
                            ],
                          ),
                          const SizedBox(height: 4),
                          Text(
                            '• For UPI: enter "success@razorpay"\n• For Card: enter "4111 1111 1111 1111" (any date/cvv)\n(Do not use real bank UPI IDs in test mode)',
                            style: TextStyle(fontSize: 11, color: Colors.amber.shade900),
                          ),
                        ],
                      ),
                    ),
                    const SizedBox(height: 14),
                    Center(
                      child: Row(
                        mainAxisSize: MainAxisSize.min,
                        children: [
                          Icon(Icons.shield_outlined,
                              size: 16, color: AppColors.textLight),
                          const SizedBox(width: 6),
                          Text('100% Secure Payment · encrypted checkout',
                              style: AppTextStyles.body.copyWith(fontSize: 11)),
                        ],
                      ),
                    ),
                  ],
                ),
              ),
            ),
            Padding(
              padding: const EdgeInsets.all(16),
              child: AppButton(
                text: _isSubmitting ? 'Processing...' : 'Continue to Payment',
                isLoading: _isSubmitting,
                onPressed: _continueToPayment = () async {
                  if (_isSubmitting) return;
                  final provider = Provider.of<BookingProvider>(context, listen: false);
                  final dataParams = widget.data ?? {};
                  final rawAddressId = dataParams['addressId'] as String?;
                  final addressId = (rawAddressId != null && rawAddressId.trim().isNotEmpty) ? rawAddressId.trim() : null;

                  if (addressId == null) {
                    ScaffoldMessenger.of(context).showSnackBar(
                      const SnackBar(
                        content: Text('Please select a valid service address to continue'),
                        backgroundColor: Colors.red,
                      ),
                    );
                    return;
                  }

                  final date = dataParams['date'] as DateTime?;
                  if (date == null || !date.isAfter(DateTime.now())) {
                    ScaffoldMessenger.of(context).showSnackBar(
                      SnackBar(
                        content: Text(date == null
                            ? 'Please select a date and time before continuing.'
                            : 'Cannot book a service slot in the past. Please select an upcoming date and time.'),
                        backgroundColor: Colors.red,
                      ),
                    );
                    return;
                  }

                  String? serviceId = (dataParams['serviceId'] as String?)?.trim();
                  if (serviceId == null || serviceId.isEmpty) {
                    serviceId = provider.selectedService?.id.trim();
                  }
                  if (serviceId == null || serviceId.isEmpty) {
                    ScaffoldMessenger.of(context).showSnackBar(
                      const SnackBar(
                        content: Text('Please select a valid service to continue'),
                        backgroundColor: Colors.red,
                      ),
                    );
                    return;
                  }

                  setState(() => _isSubmitting = true);
                  try {
                    final rawVId = dataParams['vehicleId'] as String?;
                    final vehicleType = (dataParams['vehicleType'] as String?)?.toLowerCase();
                    final serviceCategory = (dataParams['serviceCategory'] as String?)?.toUpperCase();
                    final vehicleCategory = (dataParams['vehicleCategory'] as String?)?.toLowerCase();
                    String? vId = (rawVId != null && rawVId.isNotEmpty) ? rawVId : _addedVehicle?.id;
                    if (vId == null && provider.selectedVehicle != null) {
                      final isBike = vehicleType == 'bike' || serviceCategory == 'BIKE';
                      final vehicleIsBike = provider.selectedVehicle!.isBike;
                      if (isBike == vehicleIsBike) {
                        vId = provider.selectedVehicle!.id;
                      }
                    }

                    final rawPlate = dataParams['vehiclePlate'] as String?;
                    final hasVehicleDetails = (vId != null && vId.isNotEmpty) || (rawPlate != null && rawPlate.trim().isNotEmpty);

                    if (!hasVehicleDetails) {
                      setState(() => _isSubmitting = false);
                      ScaffoldMessenger.of(context).showSnackBar(
                        SnackBar(
                          content: Text('Please add your ${vehicleCategory?.toUpperCase() ?? 'vehicle'} details to complete booking'),
                          backgroundColor: Colors.orange.shade800,
                        ),
                      );
                      final added = await context.push<Object?>('/add-vehicle', extra: {
                        'category': (serviceCategory == 'BIKE' || vehicleType == 'bike') ? 'bike' : vehicleCategory,
                      });
                      if (!mounted) return;
                      if (added is dv.Vehicle) {
                        // Vehicle saved – go straight on to payment with it.
                        setState(() => _addedVehicle = added);
                        WidgetsBinding.instance.addPostFrameCallback((_) => _continueToPayment?.call());
                      }
                      return;
                    }

                    final bookingRes = await provider.createBooking(
                      addressId,
                      date,
                      vehicleId: vId,
                      serviceId: serviceId,
                      vehicleCategory: vehicleCategory,
                      idempotencyKey: _checkoutIdempotencyKey,
                      pointsToRedeem: _redeemPointsSelected ? discountAmount : 0,
                    );
                    if (!context.mounted) return;

                    if (bookingRes == null || bookingRes['orderId'] == null) {
                      ScaffoldMessenger.of(context).showSnackBar(
                        SnackBar(
                          content: Text(provider.error ?? 'Failed to create booking. Please verify service and address.'),
                          backgroundColor: Colors.red,
                        ),
                      );
                      return;
                    }

                    final orderId = bookingRes['orderId'].toString();
                    final bookingMap = bookingRes['booking'] is Map ? bookingRes['booking'] as Map : const {};
                    // Always charge the amount the server put on the Razorpay order.
                    final payAmount = ((bookingMap['totalAmount'] as num?)?.toDouble() ?? finalPayableTotal.toDouble());

                    // Development only: server has no Razorpay keys and returned a mock order.
                    if (orderId.startsWith('order_mock_')) {
                      final ok = await provider.verifyPayment(
                        orderId,
                        'pay_test_${DateTime.now().millisecondsSinceEpoch}',
                        'sig_test_mock',
                      );
                      if (!context.mounted) return;
                      if (ok) {
                        context.go('/order-confirmed', extra: {
                          'bookingId': bookingMap['id']?.toString(),
                          'amount': payAmount,
                          'date': date,
                          'timeSlot': dataParams['time']?.toString() ?? time,
                          'vehicleTitle': vehicleDisplayText,
                          'serviceTitle': serviceTitle,
                          'addressStr': locationAddress.isNotEmpty ? locationAddress : locationLabel,
                        });
                      } else {
                        ScaffoldMessenger.of(context).showSnackBar(SnackBar(
                          content: Text(provider.error ?? 'Payment could not be completed'),
                          backgroundColor: Colors.red,
                        ));
                      }
                      return;
                    }

                    // Use the key the SERVER is configured with, so app and server never mismatch (test vs live).
                    final serverKey = bookingRes['razorpayKeyId']?.toString();
                    final keyId = (serverKey != null && serverKey.isNotEmpty) ? serverKey : EnvConfig.razorpayKeyId;
                    AuthProvider? auth;
                    try {
                      auth = Provider.of<AuthProvider>(context, listen: false);
                    } catch (_) {}
                    final me = auth?.currentUser;

                    _paymentService?.dispose();
                    final paymentService = PaymentService();
                    _paymentService = paymentService;
                    paymentService.onSuccess = (response) async {
                      if (mounted) setState(() => _isSubmitting = true);
                      final ok = await provider.verifyPayment(
                        response.orderId ?? orderId,
                        response.paymentId ?? '',
                        response.signature ?? '',
                      );
                      if (mounted) setState(() => _isSubmitting = false);
                      if (!context.mounted) return;
                      if (ok) {
                        context.go('/order-confirmed', extra: {
                          'bookingId': bookingMap['id']?.toString(),
                          'amount': payAmount,
                          'date': date,
                          'timeSlot': dataParams['time']?.toString() ?? time,
                          'vehicleTitle': vehicleDisplayText,
                          'serviceTitle': serviceTitle,
                          'addressStr': locationAddress.isNotEmpty ? locationAddress : locationLabel,
                        });
                      } else {
                        showDialog(
                          context: context,
                          builder: (ctx) => AlertDialog(
                            title: const Text('Payment received, verification pending'),
                            content: Text(
                              '${provider.error ?? 'We could not verify the payment right now.'}\n\n'
                              'If money was debited, your booking will be confirmed automatically, or refunded. '
                              'You can check it in My Bookings or contact Help & Support.',
                            ),
                            actions: [
                              TextButton(
                                onPressed: () {
                                  Navigator.pop(ctx);
                                  context.go('/bookings');
                                },
                                child: const Text('My Bookings'),
                              ),
                            ],
                          ),
                        );
                      }
                    };
                    paymentService.onFailure = (response) {
                      if (!context.mounted) return;
                      final cancelled = response.code == 2 || (response.message ?? '').toLowerCase().contains('cancel');
                      showDialog(
                        context: context,
                        builder: (ctx) => AlertDialog(
                          title: const Row(
                            children: [
                              Icon(Icons.error_outline, color: Colors.red),
                              SizedBox(width: 8),
                              Text('Payment not completed'),
                            ],
                          ),
                          content: Text(
                            cancelled
                                ? 'You closed the payment window. No money was charged. Tap Pay again to retry.'
                                : (response.message ?? 'Payment failed. If money was debited it will be auto-refunded in 3–5 days.'),
                          ),
                          actions: [
                            TextButton(
                              onPressed: () => Navigator.pop(ctx),
                              child: const Text('OK'),
                            ),
                          ],
                        ),
                      );
                    };
                    paymentService.openCheckout(
                      orderId: orderId,
                      amount: payAmount,
                      keyId: keyId,
                      description: serviceTitle.toString(),
                      prefillEmail: me?.email,
                      prefillContact: me?.phone,
                    );
                  } finally {
                    if (mounted) {
                      setState(() => _isSubmitting = false);
                    }
                  }
                },
              ),
            ),
          ],
        ),
      ),
    );
  }

  Widget _row(IconData icon, String label, String value) {
    return Row(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Icon(icon, size: 18, color: AppColors.textLight),
        const SizedBox(width: 10),
        Expanded(
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Text(label, style: AppTextStyles.body.copyWith(fontSize: 12)),
              Text(value,
                  style: const TextStyle(
                      fontWeight: FontWeight.w600, color: AppColors.textDark)),
            ],
          ),
        ),
      ],
    );
  }

  Widget _priceRow(String label, String value, {Color? color, bool isBold = false}) {
    return Row(
      mainAxisAlignment: MainAxisAlignment.spaceBetween,
      children: [
        Text(
          label,
          style: AppTextStyles.body.copyWith(
            color: color,
            fontWeight: isBold ? FontWeight.bold : FontWeight.normal,
          ),
        ),
        Text(
          value,
          style: TextStyle(
            color: color ?? AppColors.textDark,
            fontWeight: isBold ? FontWeight.bold : FontWeight.normal,
          ),
        ),
      ],
    );
  }

  String _monthShort(int month) {
    const names = [
      'Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun',
      'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'
    ];
    return names[month - 1];
  }
}