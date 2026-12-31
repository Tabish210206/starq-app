import 'dart:async';

import 'package:url_launcher/url_launcher.dart';
import 'package:flutter/material.dart';
import 'package:go_router/go_router.dart';
import 'package:intl/intl.dart';
import 'package:provider/provider.dart';
import 'package:starq_app/core/widgets/custom_button.dart';
import 'package:starq_app/app/theme/app_theme.dart';
import 'package:starq_app/features/providers/booking_provider.dart';
import 'package:starq_app/features/booking/domain/booking_model.dart' as bm;
import 'package:starq_app/features/payments/payment_receipt.dart';
import 'widgets/customer_tracking_map.dart';

class BookingDetailsScreen extends StatefulWidget {
  final String? bookingId;
  const BookingDetailsScreen({super.key, this.bookingId});

  @override
  State<BookingDetailsScreen> createState() => _BookingDetailsScreenState();
}

class _BookingDetailsScreenState extends State<BookingDetailsScreen> {
  bool _checkedReview = false;
  bool _isReviewed = false;
  bool _skippedForNow = false;
  int _existingRating = 0;
  String? _existingComment;

  int _selectedRating = 5;
  final TextEditingController _commentController = TextEditingController();
  bool _isSubmittingReview = false;
  String? _reviewError;
  Timer? _poll;
  bool _loadedOnce = false;

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addPostFrameCallback((_) async {
      final bp = context.read<BookingProvider>();
      if (widget.bookingId != null && widget.bookingId!.isNotEmpty) {
        await bp.fetchBookingById(widget.bookingId!);
      } else {
        await bp.fetchActiveBooking();
      }

      if (!mounted) return;
      setState(() => _loadedOnce = true);
    });
    // Keep the status current while the screen is open, until nothing more can change.
    _poll = Timer.periodic(const Duration(seconds: 20), (_) {
      final booking = _shown(context.read<BookingProvider>());
      if (booking != null && (booking.isActive || booking.canCheckPayment || booking.status == bm.BookingStatus.refundPending)) {
        context.read<BookingProvider>().fetchBookingById(booking.id, quiet: true);
      }
    });
  }

  /// The provider keeps one booking for the whole app; never show a different one than was opened.
  bm.Booking? _shown(BookingProvider provider) {
    final booking = provider.activeBooking;
    final wanted = widget.bookingId ?? '';
    return wanted.isEmpty || booking?.id == wanted ? booking : null;
  }

  Future<void> _reload() {
    final provider = context.read<BookingProvider>();
    return (widget.bookingId ?? '').isEmpty ? provider.fetchActiveBooking() : provider.fetchBookingById(widget.bookingId!);
  }

  void _back() => context.canPop() ? context.pop() : context.go('/bookings');

  @override
  void dispose() {
    _poll?.cancel();
    _commentController.dispose();
    super.dispose();
  }

  Future<void> _checkReviewStatus(String bookingId) async {
    _checkedReview = true; // Ask once; build runs often.
    try {
      final d = await context.read<BookingProvider>().checkReviewStatus(bookingId);
      if (!mounted) return;
      if (d != null) {
        setState(() {
          _checkedReview = true;
          _isReviewed = d['isReviewed'] == true;
          if (d['review'] is Map) {
            _existingRating = (d['review']['rating'] as num?)?.toInt() ?? 5;
            _existingComment = d['review']['comment']?.toString();
          }
        });
      }
    } catch (_) {
      if (mounted) setState(() => _checkedReview = true);
    }
  }

  Future<void> _submitReview(String bookingId) async {
    setState(() {
      _isSubmittingReview = true;
      _reviewError = null;
    });

    try {
      final success = await context.read<BookingProvider>().submitReview(
        bookingId,
        _selectedRating,
        _commentController.text.trim(),
      );

      if (!mounted) return;
      if (success) {
        setState(() {
          _isReviewed = true;
          _existingRating = _selectedRating;
          _existingComment = _commentController.text.trim();
          _isSubmittingReview = false;
        });
        ScaffoldMessenger.of(context).showSnackBar(
          const SnackBar(
            content: Text('Thank you! Your rating has been submitted successfully.'),
            backgroundColor: Colors.green,
          ),
        );
      } else {
        setState(() {
          _reviewError = 'Could not submit rating. Please try again.';
          _isSubmittingReview = false;
        });
      }
    } catch (e) {
      if (!mounted) return;
      setState(() {
        _reviewError = e.toString().contains('already')
            ? 'This booking has already been rated.'
            : 'Failed to submit review. Please try again.';
        _isSubmittingReview = false;
      });
    }
  }

  Future<void> _cancelBooking(BuildContext context, BookingProvider provider, bm.Booking booking) async {
    final cutoff = booking.scheduledDate.subtract(const Duration(minutes: 90));
    final now = DateTime.now();
    final bool canCancel = now.isBefore(cutoff);

    if (!canCancel) {
      showDialog(
        context: context,
        builder: (ctx) => AlertDialog(
          title: const Text('Cancellation Window Closed'),
          content: const Text(
            'You can cancel in the app only when more than 90 minutes remain before the scheduled start.',
          ),
          actions: [
            TextButton(onPressed: () => Navigator.pop(ctx), child: const Text('OK')),
          ],
        ),
      );
      return;
    }

    final confirmed = await showDialog<bool>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: const Text('Cancel Booking?'),
        content: Text(
          'Cancel booking ${booking.bookingNumber}? If your payment was captured, STARQ staff will process the refund manually through Razorpay. Check this booking for updates.',
        ),
        actions: [
          TextButton(onPressed: () => Navigator.pop(ctx, false), child: const Text('Keep Booking')),
          TextButton(
            onPressed: () => Navigator.pop(ctx, true),
            style: TextButton.styleFrom(foregroundColor: Colors.red),
            child: const Text('Cancel Booking'),
          ),
        ],
      ),
    );

    if (confirmed != true) return;

    final success = await provider.cancelBooking(booking.id, reason: 'Customer requested cancellation');
    if (!context.mounted) return;
    if (success) {
      ScaffoldMessenger.of(context).showSnackBar(
        const SnackBar(
          content: Text('Booking cancelled successfully.'),
          backgroundColor: Colors.green,
        ),
      );
    } else {
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(
          content: Text(provider.error ?? 'Could not cancel booking.'),
          backgroundColor: Colors.red,
        ),
      );
    }
  }

  Widget _buildCancellationBadge(bm.Booking booking) {
    final cutoff = booking.scheduledDate.subtract(const Duration(minutes: 90));
    final now = DateTime.now();
    final bool isBeforeCutoff = now.isBefore(cutoff);
    final cutoffStr = DateFormat('h:mm a, d MMM').format(cutoff.toLocal());

    return Container(
      margin: const EdgeInsets.only(top: 12),
      padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 10),
      decoration: BoxDecoration(
        color: isBeforeCutoff ? const Color(0xFFF0FDF4) : const Color(0xFFFEF2F2),
        borderRadius: BorderRadius.circular(10),
        border: Border.all(
          color: isBeforeCutoff ? const Color(0xFF86EFAC) : const Color(0xFFFECACA),
        ),
      ),
      child: Row(
        children: [
          Icon(
            isBeforeCutoff ? Icons.check_circle_outline : Icons.access_time,
            color: isBeforeCutoff ? const Color(0xFF16A34A) : const Color(0xFFDC2626),
            size: 20,
          ),
          const SizedBox(width: 8),
          Expanded(
            child: Text(
              isBeforeCutoff
                  ? 'Free cancellation available until $cutoffStr (90m cutoff)'
                  : 'Cancellation window closed (cutoff was 90m before service)',
              style: TextStyle(
                fontSize: 12,
                fontWeight: FontWeight.w600,
                color: isBeforeCutoff ? const Color(0xFF166534) : const Color(0xFF991B1B),
              ),
            ),
          ),
        ],
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    final provider = context.watch<BookingProvider>();
    final booking = _shown(provider);

    if (booking == null) {
      final done = _loadedOnce && !provider.isLoading;
      return Scaffold(
        appBar: AppBar(title: const Text('Booking Details'), leading: BackButton(onPressed: _back)),
        body: Center(
          child: !done
              ? const CircularProgressIndicator()
              : Padding(
                  padding: const EdgeInsets.all(32),
                  child: Column(
                    mainAxisSize: MainAxisSize.min,
                    children: [
                      Text(provider.error ?? 'No booking to show yet.', textAlign: TextAlign.center, style: AppTextStyles.body),
                      const SizedBox(height: 12),
                      TextButton(onPressed: _reload, child: const Text('Try again')),
                    ],
                  ),
                ),
        ),
      );
    }

    // Trigger review check if booking is completed and not checked yet
    if (booking.isCompleted && !_checkedReview) {
      WidgetsBinding.instance.addPostFrameCallback((_) {
        if (mounted && !_checkedReview) _checkReviewStatus(booking.id);
      });
    }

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
                    onPressed: _back,
                    icon: Icon(Icons.arrow_back_ios_new,
                        size: 18, color: AppColors.textDark),
                  ),
                  const SizedBox(width: 4),
                  Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Text('Booking Details', style: AppTextStyles.subheading),
                      Text(
                        booking.bookingNumber.startsWith('STQ-')
                            ? booking.bookingNumber
                            : 'STQ-${booking.id.substring(0, 8).toUpperCase()}',
                        style: AppTextStyles.body.copyWith(fontWeight: FontWeight.w600),
                      ),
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
                    _buildProgressIndicator(booking),
                    if (booking.status == bm.BookingStatus.refundPending || booking.paymentUnderReview)
                      const Text('STARQ staff are reviewing this payment. Check here for refund updates.'),
                    if (booking.status == bm.BookingStatus.refunded || booking.hasProcessedRefund)
                      const Text('Refund processed to your original payment method. Your bank may take longer to show the credit.'),
                    if (booking.status == bm.BookingStatus.confirmed ||
                        booking.canCheckPayment ||
                        booking.status == bm.BookingStatus.partnerAssigned ||
                        booking.status == bm.BookingStatus.assignmentPending) ...[
                      _buildCancellationBadge(booking),
                    ],
                    const SizedBox(height: 16),
                    if (booking.partner != null &&
                        const [
                          bm.BookingStatus.partnerAssigned,
                          bm.BookingStatus.providerOnTheWay,
                          bm.BookingStatus.arrived,
                          bm.BookingStatus.serviceStarted,
                          bm.BookingStatus.serviceInProgress,
                        ].contains(booking.status))
                      SizedBox(
                        height: 250,
                        child: ClipRRect(
                          borderRadius: BorderRadius.circular(14),
                          child: CustomerTrackingMap(
                            bookingId: booking.id,
                            destLat: booking.address?.latitude ?? 0.0,
                            destLng: booking.address?.longitude ?? 0.0,
                          ),
                        ),
                      ),
                    const SizedBox(height: 20),
                    Container(
                      padding: const EdgeInsets.all(16),
                      decoration: BoxDecoration(
                        border: Border.all(color: Colors.grey.shade200),
                        borderRadius: BorderRadius.circular(14),
                      ),
                      child: Column(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [
                          Row(
                            children: [
                              ClipRRect(
                                borderRadius: BorderRadius.circular(10),
                                child: Container(
                                  width: 56,
                                  height: 56,
                                  color: Colors.grey.shade200,
                                  child: const Icon(Icons.directions_car),
                                ),
                              ),
                              const SizedBox(width: 12),
                              Expanded(
                                child: Column(
                                  crossAxisAlignment: CrossAxisAlignment.start,
                                  children: [
                                    Text(
                                      '${booking.vehicle?.brand ?? ''} ${booking.vehicle?.model ?? ''}',
                                      style: const TextStyle(fontWeight: FontWeight.w700),
                                    ),
                                    Text(
                                      booking.vehicle?.registrationNumber ?? '',
                                      style: const TextStyle(color: AppColors.textLight),
                                    ),
                                  ],
                                ),
                              ),
                            ],
                          ),
                          const Divider(height: 28),
                          _row(Icons.auto_awesome, 'service', booking.service?.name ?? 'Wash'),
                          const SizedBox(height: 12),
                          _row(Icons.location_on_outlined, 'location',
                              '${booking.address?.addressLine ?? ''}\n${booking.address?.city ?? ''}'),
                        ],
                      ),
                    ),
                    const SizedBox(height: 16),
                    Row(
                      mainAxisAlignment: MainAxisAlignment.spaceBetween,
                      children: [
                        Text('Total Amount', style: AppTextStyles.subheading),
                        Text(
                          moneyFromPaise((booking.finalTotalAmount * 100).round()),
                          style: AppTextStyles.subheading.copyWith(color: AppColors.primary),
                        ),
                      ],
                    ),
                    for (final receipt in booking.receipts) ...[
                      const SizedBox(height: 8),
                      Text(
                        '${receipt.statusLabel} ${receipt.amount} on ${DateFormat('d MMM yyyy, h:mm a').format(receipt.createdAt.toLocal())}',
                        style: const TextStyle(fontWeight: FontWeight.w600),
                      ),
                      if (receipt.reference != null)
                        SelectableText('Payment ID ${receipt.reference}', style: AppTextStyles.body.copyWith(fontSize: 12.5)),
                    ],
                    const SizedBox(height: 16),
                    if (booking.partner != null)
                      Container(
                        padding: const EdgeInsets.all(14),
                        decoration: BoxDecoration(
                          color: Colors.grey.shade100,
                          borderRadius: BorderRadius.circular(12),
                        ),
                        child: Row(
                          children: [
                            const CircleAvatar(
                              backgroundColor: AppColors.primaryLight,
                              child: Icon(Icons.person, color: AppColors.primary),
                            ),
                            const SizedBox(width: 12),
                            Expanded(
                              child: Column(
                                crossAxisAlignment: CrossAxisAlignment.start,
                                children: [
                                  Text(
                                    booking.partner!.name,
                                    style: const TextStyle(fontWeight: FontWeight.w700),
                                  ),
                                  Row(
                                    children: [
                                      const Icon(Icons.star, color: Colors.amber, size: 14),
                                      const SizedBox(width: 4),
                                      Text(booking.partner!.rating > 0 ? booking.partner!.rating.toStringAsFixed(1) : 'New partner',
                                          style: AppTextStyles.body),
                                    ],
                                  ),
                                ],
                              ),
                            ),
                            IconButton(
                              onPressed: () {
                                final phone = booking.partner?.phone.trim() ?? '';
                                if (phone.isEmpty) {
                                  ScaffoldMessenger.of(context).showSnackBar(
                                    const SnackBar(
                                      content: Text('Partner phone number is not available at this moment'),
                                      backgroundColor: Colors.orange,
                                    ),
                                  );
                                  return;
                                }
                                final uri = Uri(scheme: 'tel', path: phone);
                                launchUrl(uri, mode: LaunchMode.externalApplication).catchError((_) {
                                  if (context.mounted) {
                                    ScaffoldMessenger.of(context).showSnackBar(
                                      SnackBar(
                                        content: Text('Could not open dialer for ' + phone),
                                        backgroundColor: Colors.red,
                                      ),
                                    );
                                  }
                                  return false;
                                });
                              },
                              icon: const Icon(Icons.call_outlined, color: AppColors.primary),
                              tooltip: 'Call Partner',
                            ),
                          ],
                        ),
                      ),

                    // CUSTOMER RATING AND REVIEW SECTION (Only shown when booking is COMPLETED)
                    if (booking.isCompleted) ...[
                      const SizedBox(height: 20),
                      _buildRatingSection(booking.id),
                    ],
                  ],
                ),
              ),
            ),
            Padding(
              padding: const EdgeInsets.fromLTRB(16, 8, 16, 16),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.stretch,
                children: [
                  TextButton.icon(
                    onPressed: () => context.push('/raise-complaint', extra: booking.id),
                    icon: const Icon(Icons.support_agent, color: AppColors.primary),
                    label: const Text('Need help with this booking?', style: TextStyle(color: AppColors.primary)),
                  ),
                  if (booking.canCheckPayment)
                    AppButton(
                      text: 'Check payment and continue',
                      onPressed: () async {
                        await context.push('/booking-summary', extra: {
                          'resumeBookingId': booking.id,
                          'serviceTitle': booking.service?.name,
                          'servicePrice': booking.finalTotalAmount,
                          'date': booking.scheduledDate,
                          'time': booking.scheduledTimeSlot,
                          'vehicleTitle': booking.vehicle?.displayName,
                          'locationAddress': booking.address?.fullAddress,
                        });
                        if (context.mounted) await provider.fetchBookingById(booking.id);
                      },
                    ),
                  if (booking.status == bm.BookingStatus.confirmed ||
                      booking.canCheckPayment ||
                      booking.status == bm.BookingStatus.partnerAssigned ||
                      booking.status == bm.BookingStatus.assignmentPending) ...[
                    const SizedBox(height: 4),
                    OutlinedButton.icon(
                      style: OutlinedButton.styleFrom(
                        foregroundColor: Colors.red,
                        side: BorderSide(color: Colors.red.shade300),
                        minimumSize: const Size.fromHeight(44),
                        shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(10)),
                      ),
                      onPressed: provider.isLoading ? null : () => _cancelBooking(context, provider, booking),
                      icon: const Icon(Icons.cancel_outlined, size: 18),
                      label: const Text('Cancel Booking', style: TextStyle(fontWeight: FontWeight.w600)),
                    ),
                  ],
                  const SizedBox(height: 6),
                  AppButton(
                    text: 'Refresh',
                    onPressed: _reload,
                  ),
                ],
              ),
            ),
          ],
        ),
      ),
    );
  }

  Widget _buildRatingSection(String bookingId) {
    if (_isReviewed) {
      return Container(
        padding: const EdgeInsets.all(16),
        decoration: BoxDecoration(
          color: const Color(0xFFF0FDF4),
          borderRadius: BorderRadius.circular(14),
          border: Border.all(color: const Color(0xFFBBF7D0)),
        ),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Row(
              children: [
                const Icon(Icons.check_circle, color: Colors.green, size: 22),
                const SizedBox(width: 8),
                const Text(
                  'Service Rated',
                  style: TextStyle(fontWeight: FontWeight.bold, fontSize: 15, color: Color(0xFF166534)),
                ),
              ],
            ),
            const SizedBox(height: 6),
            Row(
              children: List.generate(5, (index) {
                return Icon(
                  index < _existingRating ? Icons.star : Icons.star_border,
                  color: Colors.amber,
                  size: 20,
                );
              }),
            ),
            if (_existingComment != null && _existingComment!.isNotEmpty) ...[
              const SizedBox(height: 6),
              Text(
                '"$_existingComment"',
                style: const TextStyle(fontSize: 13, color: Color(0xFF15803D), fontStyle: FontStyle.italic),
              ),
            ],
            const SizedBox(height: 4),
            const Text(
              'Thank you for your rating and feedback!',
              style: TextStyle(fontSize: 12, color: Color(0xFF166534)),
            ),
          ],
        ),
      );
    }

    if (_skippedForNow) {
      return Container(
        padding: const EdgeInsets.all(16),
        decoration: BoxDecoration(
          color: const Color(0xFFEFF6FF),
          borderRadius: BorderRadius.circular(14),
          border: Border.all(color: const Color(0xFFBFDBFE)),
        ),
        child: Row(
          children: [
            const Icon(Icons.stars_rounded, color: Color(0xFF2563EB), size: 28),
            const SizedBox(width: 12),
            Expanded(
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  const Text('Rate later (+10 points)',
                      style: TextStyle(fontWeight: FontWeight.bold, color: Color(0xFF1E40AF))),
                  const SizedBox(height: 2),
                  const Text('You can rate this service anytime from the Rewards tab to earn 10 STARQ Points.',
                      style: TextStyle(fontSize: 12, color: Color(0xFF1E3A8A))),
                ],
              ),
            ),
            TextButton(
              onPressed: () => setState(() => _skippedForNow = false),
              child: const Text('Rate Now'),
            ),
          ],
        ),
      );
    }

    return Container(
      padding: const EdgeInsets.all(16),
      decoration: BoxDecoration(
        color: Colors.white,
        borderRadius: BorderRadius.circular(14),
        border: Border.all(color: Colors.amber.shade200),
        boxShadow: [
          BoxShadow(
            color: Colors.amber.withValues(alpha: 0.08),
            blurRadius: 10,
            offset: const Offset(0, 3),
          ),
        ],
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          const Text(
            'Rate Your Service Experience',
            style: TextStyle(fontWeight: FontWeight.bold, fontSize: 16),
          ),
          const SizedBox(height: 4),
          const Text(
            'How was your STARQ wash? Tap a star to rate your service partner.',
            style: TextStyle(fontSize: 12.5, color: AppColors.textLight),
          ),
          const SizedBox(height: 12),
          // Interactive Star Picker (1 to 5 stars)
          Row(
            mainAxisAlignment: MainAxisAlignment.center,
            children: List.generate(5, (index) {
              final star = index + 1;
              return IconButton(
                iconSize: 34,
                icon: Icon(
                  star <= _selectedRating ? Icons.star : Icons.star_border,
                  color: Colors.amber,
                ),
                onPressed: _isSubmittingReview
                    ? null
                    : () {
                        setState(() => _selectedRating = star);
                      },
              );
            }),
          ),
          const SizedBox(height: 10),
          TextField(
            controller: _commentController,
            maxLines: 2,
            decoration: InputDecoration(
              hintText: 'Share any comments about the service (optional)...',
              hintStyle: const TextStyle(fontSize: 12.5),
              filled: true,
              fillColor: const Color(0xFFF9FAFB),
              border: OutlineInputBorder(
                borderRadius: BorderRadius.circular(10),
                borderSide: BorderSide(color: Colors.grey.shade300),
              ),
              contentPadding: const EdgeInsets.all(12),
            ),
          ),
          if (_reviewError != null) ...[
            const SizedBox(height: 8),
            Text(
              _reviewError!,
              style: const TextStyle(color: Colors.red, fontSize: 12, fontWeight: FontWeight.w600),
            ),
          ],
          const SizedBox(height: 12),
          SizedBox(
            width: double.infinity,
            height: 44,
            child: ElevatedButton(
              style: ElevatedButton.styleFrom(
                backgroundColor: AppColors.primary,
                shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(10)),
              ),
              onPressed: _isSubmittingReview ? null : () => _submitReview(bookingId),
              child: _isSubmittingReview
                  ? const SizedBox(width: 18, height: 18, child: CircularProgressIndicator(color: Colors.white, strokeWidth: 2))
                  : const Text('Submit Rating', style: TextStyle(fontWeight: FontWeight.bold, color: Colors.white)),
            ),
          ),
          const SizedBox(height: 8),
          Center(
            child: TextButton(
              onPressed: () {
                setState(() => _skippedForNow = true);
                ScaffoldMessenger.of(context).showSnackBar(
                  const SnackBar(
                    content: Text('You can rate this service later in the Rewards tab (+10 points).'),
                  ),
                );
              },
              child: const Text(
                'Skip for now · Rate later in Rewards (+10 pts)',
                style: TextStyle(fontSize: 12.5, color: AppColors.textLight),
              ),
            ),
          ),
        ],
      ),
    );
  }

  Widget _buildProgressIndicator(bm.Booking booking) {
    return Container(
      padding: const EdgeInsets.all(16),
      decoration: BoxDecoration(
        color: AppColors.primaryLight.withValues(alpha: 0.3),
        borderRadius: BorderRadius.circular(12),
      ),
      child: Row(
        children: [
          const Icon(Icons.info_outline, color: AppColors.primary),
          const SizedBox(width: 10),
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(
                  booking.paymentUnderReview ? 'Payment being checked' : booking.statusDisplay,
                  style: AppTextStyles.subheading.copyWith(color: AppColors.primary),
                ),
                const SizedBox(height: 2),
                Text(booking.nextStep, style: AppTextStyles.body.copyWith(color: AppColors.textDark)),
              ],
            ),
          ),
        ],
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
              Text(
                value,
                style: const TextStyle(fontWeight: FontWeight.w600, color: AppColors.textDark),
              ),
            ],
          ),
        ),
      ],
    );
  }
}
