import 'package:flutter/material.dart';
import 'package:go_router/go_router.dart';
import 'package:provider/provider.dart';
import 'package:starq_app/core/widgets/custom_button.dart';
import 'package:starq_app/app/theme/app_theme.dart';
import 'package:starq_app/features/providers/booking_provider.dart';
import 'package:starq_app/features/booking/payment_service.dart';
import 'package:starq_app/features/vehicles/domain/vehicle.dart' as dv;
import 'package:starq_app/core/errors/app_exception.dart';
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
  bool _isCheckingOrder = false;
  bool _isCheckoutOpen = false;
  bool _isVerifying = false;
  bool get _isBusy => _isSubmitting || _isCheckingOrder || _isCheckoutOpen || _isVerifying;
  String? _bookingId;
  int? _amountPaise;
  // Vehicle added from this screen (when the user had none for this service type).
  dv.Vehicle? _addedVehicle;
  Future<void> Function()? _continueToPayment;
  int _pointsBalance = 0;
  bool _redeemPointsSelected = false;

  static String _money(int paise) =>
      '₹${paise ~/ 100}${paise % 100 == 0 ? '' : '.${(paise % 100).toString().padLeft(2, '0')}'}';

  @override
  void initState() {
    super.initState();
    _bookingId = widget.data?['resumeBookingId'] as String?;
    if (_bookingId != null) return;
    RewardsRepository().load().then((acc) {
      if (mounted) setState(() => _pointsBalance = acc.totalBalance);
    }).catchError((_) {});
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (!mounted) return;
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
    final resuming = widget.data?['resumeBookingId'] != null;
    final quote = resuming ? null : provider.currentQuote;

    final serviceTitle = quote?.serviceName.isNotEmpty == true
        ? quote!.serviceName
        : (widget.data?['serviceTitle'] ?? provider.selectedService?.name ?? 'Service');
    final servicePrice = widget.data?['servicePrice'];
    final vehicleCategory = (widget.data?['vehicleCategory'] as String?)?.toLowerCase();
    final rawVId = widget.data?['vehicleId'] as String?;
    final vehicleLabel = widget.data?['vehicleLabel'] ?? 'Vehicle';
    final vehiclePlate = widget.data?['vehiclePlate'] ?? 'Plate';

    final String vehicleDisplayText;
    if (resuming) {
      vehicleDisplayText = widget.data?['vehicleTitle']?.toString() ?? 'Registered vehicle';
    } else if (_addedVehicle != null && (rawVId == null || rawVId.isEmpty)) {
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

    final price = servicePrice is num
        ? servicePrice.toDouble()
        : double.tryParse(servicePrice?.toString().replaceAll(RegExp(r'[^0-9.]'), '') ?? '');
    final pricePaise = ((quote?.basePrice ?? price ?? 0) * 100).round();
    final addonsPaise = ((quote?.addonsTotal ?? 0) * 100).round();
    final maxDiscountAllowed = ((quote?.subtotal ?? 0) * 30 / 100).floor();
    final maxRedeemable = _pointsBalance < maxDiscountAllowed ? _pointsBalance : maxDiscountAllowed;
    final discountAmount = _redeemPointsSelected ? maxRedeemable : 0;
    final estimatedPaise = ((quote?.total ?? price ?? 0) * 100).round() - discountAmount * 100;
    final points = pointsForAmount((_amountPaise ?? estimatedPaise) ~/ 100);

    final scheduledDate = date != null ? IstDateTime.toIst(date) : null;
    final dateStr = scheduledDate != null
        ? '${scheduledDate.day} ${_monthShort(scheduledDate.month)}, ${scheduledDate.year}'
        : 'Not selected';

    return PopScope(
      canPop: !_isBusy,
      child: Scaffold(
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
                    onPressed: _isBusy ? null : () => context.pop(),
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
                    if (!resuming) _priceRow(serviceTitle.toString().toLowerCase(), _money(pricePaise)),
                    if (addonsPaise > 0) ...[
                      const SizedBox(height: 8),
                      _priceRow('add-ons', _money(addonsPaise)),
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
                    if (!resuming) ...[
                      const SizedBox(height: 8),
                      _priceRow('convenience fee', '₹0'),
                    ],
                    const Divider(height: 24),
                    Row(
                      mainAxisAlignment: MainAxisAlignment.spaceBetween,
                      children: [
                        Text('Total', style: AppTextStyles.subheading),
                        Text(_money(_amountPaise ?? estimatedPaise),
                            style: AppTextStyles.subheading
                                .copyWith(color: AppColors.primary)),
                      ],
                    ),
                    const SizedBox(height: 16),
                    // STARQ Points Checkout Redemption Card
                    if (!resuming) Container(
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
                                  onChanged: _isBusy || _bookingId != null ? null : (val) {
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
                    if (_bookingId != null) Center(
                      child: TextButton(
                        onPressed: _isBusy ? null : () => context.go('/bookings'),
                        child: const Text('My Bookings'),
                      ),
                    ),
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
                text: _isVerifying ? 'Verifying payment...' : _isBusy ? 'Processing...' : _bookingId == null
                    ? 'Continue to Payment' : 'Check payment and continue',
                isLoading: _isBusy,
                onPressed: _continueToPayment = () async {
                  if (_isBusy) return;
                  final existingId = _bookingId;
                  if (existingId != null) {
                    await _checkout(
                      () => context.read<BookingProvider>().retryCheckout(existingId),
                      serviceTitle: serviceTitle.toString(), vehicleTitle: vehicleDisplayText,
                      address: (locationAddress.isNotEmpty ? locationAddress : locationLabel).toString(),
                      time: time.toString(), estimatedPaise: _amountPaise ?? estimatedPaise,
                    );
                    return;
                  }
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

                    Future<Map<String, dynamic>> submit([String? replacesBookingId]) async {
                      final response = await provider.createBooking(
                        addressId, date, vehicleId: vId, serviceId: serviceId,
                        vehicleCategory: vehicleCategory, pointsToRedeem: discountAmount,
                        replacesBookingId: replacesBookingId,
                      );
                      if (response == null) {
                        throw CheckoutException(provider.error ?? 'Could not create or find the booking.');
                      }
                      return response;
                    }
                    await _checkout(
                      submit,
                      startNew: submit,
                      serviceTitle: serviceTitle.toString(), vehicleTitle: vehicleDisplayText,
                      address: (locationAddress.isNotEmpty ? locationAddress : locationLabel).toString(),
                      time: time.toString(), estimatedPaise: estimatedPaise,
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
      ),
    );
  }

  Future<void> _checkout(
    Future<Map<String, dynamic>> Function() load, {
    Future<Map<String, dynamic>> Function(String replacesBookingId)? startNew,
    required String serviceTitle,
    required String vehicleTitle,
    required String address,
    required String time,
    required int estimatedPaise,
  }) async {
    if (!_isSubmitting) setState(() => _isCheckingOrder = true);
    final provider = context.read<BookingProvider>();
    final me = context.read<AuthProvider?>()?.currentUser;
    String? paymentId;
    void message(String text) {
      if (!mounted) return;
      ScaffoldMessenger.of(context)
        ..hideCurrentSnackBar()
        ..showSnackBar(SnackBar(content: Text(text)));
    }
    try {
      var response = await load();
      if (!mounted) return;
      final draft = response['draft'];
      if (response['resumed'] == true && draft is Map) {
        // The account already has an open checkout (perhaps from another device or an earlier
        // session). Show exactly that booking; never pay for it under this form's details.
        final saved = draft.cast<String, dynamic>();
        setState(() {
          _isSubmitting = false;
          _isCheckingOrder = false;
        });
        final choice = await _reviewSavedBooking(response, saved);
        if (!mounted || choice == null) return;
        setState(() => _isCheckingOrder = true);
        if (choice == _SavedBookingChoice.startNew) {
          if (startNew == null) return;
          response = await startNew(response['bookingId'] as String);
          if (!mounted) return;
          if (response['resumed'] == true) {
            message('Your earlier booking cannot be replaced yet. Check My Bookings or try again shortly.');
            return;
          }
        } else {
          final paise = response['amountPaise'];
          serviceTitle = _savedService(saved);
          vehicleTitle = _savedVehicle(saved);
          address = _savedAddress(saved);
          time = _savedTime(saved);
          if (paise is int) estimatedPaise = paise;
        }
      }
      final bookingId = response['bookingId'];
      final paise = response['amountPaise'];
      if (bookingId is! String || bookingId.isEmpty || paise is! int || paise <= 0) {
        throw const CheckoutException('The server did not provide a valid payment amount or booking reference.');
      }
      setState(() {
        _bookingId = bookingId;
        _amountPaise = paise;
      });
      if (response['checkoutState'] == 'payable') {
        if (paise != estimatedPaise) {
          message('The total changed to ${_money(paise)}. Review it before paying.');
          return;
        }
        final orderId = response['orderId'];
        final keyId = response['razorpayKeyId'];
        if (orderId is! String || orderId.isEmpty) {
          throw const CheckoutException('The server did not provide a payment order.');
        }
        if (orderId.startsWith('order_mock_')) {
          setState(() {
            _isSubmitting = false;
            _isCheckingOrder = false;
            _isVerifying = true;
          });
          response = await provider.verifyPayment(orderId, '', '');
        } else {
          if (keyId is! String || keyId.isEmpty) {
            throw const CheckoutException('The server did not provide a Razorpay key.');
          }
          setState(() {
            _isSubmitting = false;
            _isCheckingOrder = false;
            _isCheckoutOpen = true;
          });
          final payment = await PaymentService().openCheckout(
            orderId: orderId, amountPaise: paise, keyId: keyId,
            description: serviceTitle, prefillEmail: me?.email, prefillContact: me?.phone,
          );
          if (!mounted) return;
          setState(() {
            _isCheckoutOpen = false;
            _isVerifying = true;
          });
          paymentId = payment.id;
          response = await provider.verifyPayment(orderId, payment.id, payment.signature);
        }
        if (!mounted) return;
        if (response['bookingId'] != bookingId || response['amountPaise'] != paise ||
            (response['checkoutState'] == 'confirmed' && response['success'] != true)) {
          throw const CheckoutException('Confirmation could not be verified. Check My Bookings before paying again.');
        }
      }

      switch (response['checkoutState']) {
        case 'confirmed':
          final booking = response['booking'];
          final date = booking is Map ? DateTime.tryParse('${booking['scheduledAt']}')?.toLocal() : null;
          context.go('/order-confirmed', extra: {
            'bookingId': bookingId, 'amount': paise / 100, 'date': date ?? widget.data?['date'],
            'timeSlot': time, 'vehicleTitle': vehicleTitle, 'serviceTitle': serviceTitle, 'addressStr': address,
            'paymentId': paymentId,
          });
        case 'closed':
          message('This booking is no longer payable. See My Bookings for its current status.');
        case 'review':
          message('This payment needs review. Check My Bookings or contact support before paying again.');
        case 'pending':
          message('Payment is not yet confirmed. Check this booking before paying again.');
        default:
          throw const CheckoutException('Could not check payment status. Check My Bookings before paying again.');
      }
    } on CheckoutException catch (error) {
      message(error.message);
    } on AppException catch (error) {
      message(error.message);
    } finally {
      if (mounted) {
        setState(() {
          _isSubmitting = false;
          _isCheckingOrder = false;
          _isCheckoutOpen = false;
          _isVerifying = false;
        });
      }
    }
  }

  static String _savedService(Map<String, dynamic> draft) {
    final service = draft['service'];
    final name = service is Map ? '${service['name'] ?? 'Service'}' : 'Service';
    final addons = (draft['addons'] as List? ?? const []).whereType<Map>().map((a) => '${a['name']}').toList();
    return addons.isEmpty ? name : '$name + ${addons.join(', ')}';
  }

  static String _savedVehicle(Map<String, dynamic> draft) {
    final v = draft['vehicle'];
    if (v is! Map) return 'Vehicle';
    final plate = '${v['licensePlate'] ?? ''}'.trim();
    return '${v['make'] ?? ''} ${v['model'] ?? ''}'.trim() + (plate.isEmpty ? '' : ' · ${plate.toUpperCase()}');
  }

  static String _savedAddress(Map<String, dynamic> draft) {
    final a = draft['address'];
    if (a is! Map) return 'Address';
    return [a['line1'], a['city']].where((part) => part != null && '$part'.trim().isNotEmpty).join(', ');
  }

  String _savedTime(Map<String, dynamic> draft) {
    final at = DateTime.tryParse('${draft['scheduledAt']}');
    if (at == null) return '--';
    final ist = IstDateTime.toIst(at);
    final hour = ist.hour % 12 == 0 ? 12 : ist.hour % 12;
    return '${ist.day} ${_monthShort(ist.month)} ${ist.year}, $hour:${ist.minute.toString().padLeft(2, '0')} '
        '${ist.hour < 12 ? 'AM' : 'PM'}';
  }

  Future<_SavedBookingChoice?> _reviewSavedBooking(Map<String, dynamic> response, Map<String, dynamic> draft) {
    final paise = response['amountPaise'];
    final canStartNew = response['canStartNew'] == true;
    return showModalBottomSheet<_SavedBookingChoice>(
      context: context,
      isScrollControlled: true,
      builder: (sheet) => SafeArea(
        child: Padding(
          padding: const EdgeInsets.all(20),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Text('You have an unfinished booking', style: AppTextStyles.subheading),
              const SizedBox(height: 4),
              Text('Review it before paying. These are the details it was booked with.',
                  style: AppTextStyles.body.copyWith(fontSize: 12)),
              const SizedBox(height: 16),
              _row(Icons.local_car_wash_outlined, 'Service', _savedService(draft)),
              const SizedBox(height: 10),
              _row(Icons.directions_car_outlined, 'Vehicle', _savedVehicle(draft)),
              const SizedBox(height: 10),
              _row(Icons.place_outlined, 'Address', _savedAddress(draft)),
              const SizedBox(height: 10),
              _row(Icons.schedule, 'Time', _savedTime(draft)),
              if (paise is int) ...[
                const SizedBox(height: 10),
                _row(Icons.currency_rupee, 'Amount', _money(paise)),
              ],
              const SizedBox(height: 20),
              AppButton(
                text: 'Continue with this booking',
                onPressed: () => Navigator.of(sheet).pop(_SavedBookingChoice.continueSaved),
              ),
              const SizedBox(height: 8),
              if (canStartNew)
                Center(
                  child: TextButton(
                    onPressed: () => Navigator.of(sheet).pop(_SavedBookingChoice.startNew),
                    child: const Text('Start a new booking instead'),
                  ),
                )
              else
                Text(
                  'A payment on this booking may still be in progress, so a new booking cannot start yet.',
                  style: AppTextStyles.body.copyWith(fontSize: 12),
                ),
            ],
          ),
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

enum _SavedBookingChoice { continueSaved, startNew }
