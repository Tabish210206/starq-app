import 'dart:async';
import 'dart:math' as math;

import 'package:flutter/material.dart';
import 'package:go_router/go_router.dart';
import 'package:provider/provider.dart';
import 'package:starq_app/features/providers/booking_provider.dart';
import 'package:google_maps_flutter/google_maps_flutter.dart';
import 'package:intl/intl.dart';
import 'package:url_launcher/url_launcher.dart';
import 'package:starq_app/app/theme/app_theme.dart';
import 'package:starq_app/core/config/env_config.dart';
import 'package:starq_app/core/utils/json_helpers.dart';
import 'package:starq_app/core/widgets/custom_button.dart';
import 'package:starq_app/features/booking/data/booking_repository.dart';
import 'package:starq_app/features/booking/domain/booking_model.dart';

/// Customer-side live tracking: status timeline + partner GPS (polled every 5 s).
class LiveTrackingScreen extends StatefulWidget {
  final String bookingId;
  const LiveTrackingScreen({super.key, required this.bookingId});

  @override
  State<LiveTrackingScreen> createState() => _LiveTrackingScreenState();
}

const _steps = [
  ('CONFIRMED', 'Booking confirmed', 'Payment received'),
  ('PARTNER_ASSIGNED', 'Partner assigned', 'A STARQ partner is allotted to you'),
  ('PARTNER_ON_THE_WAY', 'On the way', 'Live location visible below'),
  ('PARTNER_ARRIVED', 'Arrived', 'Partner reached your location'),
  ('SERVICE_IN_PROGRESS', 'Washing', 'Your vehicle is being cleaned'),
  ('SERVICE_COMPLETED', 'Completed', 'Vehicle ready!'),
];

int _stepIndex(String status) {
  switch (status) {
    case 'CONFIRMED':
    case 'ASSIGNMENT_PENDING':
      return 0;
    case 'PARTNER_ASSIGNED':
      return 1;
    case 'PARTNER_ON_THE_WAY':
      return 2;
    case 'PARTNER_ARRIVED':
      return 3;
    case 'SERVICE_STARTED':
    case 'SERVICE_IN_PROGRESS':
      return 4;
    case 'SERVICE_COMPLETED':
    case 'COMPLETED':
    case 'CUSTOMER_FEEDBACK_PENDING':
      return 5;
    default:
      return -1;
  }
}

double _distanceKm(double lat1, double lon1, double lat2, double lon2) {
  const r = 6371.0;
  double rad(double d) => d * math.pi / 180;
  final dLat = rad(lat2 - lat1);
  final dLon = rad(lon2 - lon1);
  final a = math.sin(dLat / 2) * math.sin(dLat / 2) +
      math.cos(rad(lat1)) * math.cos(rad(lat2)) * math.sin(dLon / 2) * math.sin(dLon / 2);
  return r * 2 * math.atan2(math.sqrt(a), math.sqrt(1 - a));
}

class _LiveTrackingScreenState extends State<LiveTrackingScreen> {
  final _repo = BookingRepository();
  Map<String, dynamic> _data = {};
  Booking? _full; // full booking (address with lat/lng)
  bool _loading = true;
  String? _error;
  Timer? _pollTimer;
  GoogleMapController? _map;

  @override
  void initState() {
    super.initState();
    _fetch();
    _pollTimer = Timer.periodic(const Duration(seconds: 5), (_) {
      if (mounted) _fetch();
    });
  }

  @override
  void dispose() {
    _pollTimer?.cancel();
    super.dispose();
  }

  Future<void> _loadBooking() async {
    if (widget.bookingId.isEmpty) return;
    try {
      final b = await _repo.getById(widget.bookingId);
      if (mounted) setState(() => _full = b);
    } catch (_) {}
  }

  Future<void> _fetch() async {
    if (widget.bookingId.isEmpty) {
      setState(() {
        _loading = false;
        _error = 'Booking not found. Open it from My Bookings.';
      });
      return;
    }
    try {
      final data = await _repo.tracking(widget.bookingId);
      if (!mounted) return;
      final now = data['booking'] is Map ? asJsonMap(data['booking'])['status'] : null;
      final before = _data['booking'] is Map ? asJsonMap(_data['booking'])['status'] : null;
      if (now != before) _loadBooking(); // The buttons below follow the status.
      setState(() {
        _data = data;
        _loading = false;
        _error = null;
      });
      final loc = data['location'] is Map ? asJsonMap(data['location']) : null;
      if (loc != null && _map != null) {
        _map!.animateCamera(CameraUpdate.newLatLng(LatLng(asDouble(loc['latitude']), asDouble(loc['longitude']))));
      }
    } catch (e) {
      if (mounted) {
        setState(() {
          _loading = false;
          _error = 'Could not load tracking. Pull down to retry.';
        });
      }
    }
  }

  Future<void> _open(Uri uri) async {
    try {
      await launchUrl(uri, mode: LaunchMode.externalApplication);
    } catch (_) {}
  }

  Future<void> _cancelBooking(BuildContext context) async {
    if (_full == null) return;
    final cutoff = _full!.scheduledDate.subtract(const Duration(minutes: 90));
    final now = DateTime.now();
    final bool canCancel = now.isBefore(cutoff);

    if (!canCancel) {
      showDialog(
        context: context,
        builder: (ctx) => AlertDialog(
          title: const Text('Cancellation Window Closed'),
          content: const Text(
            'Bookings can only be cancelled more than 90 minutes before scheduled start time.\n\nSince less than 90 minutes remain, cancellation is no longer available.',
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
          'Are you sure you want to cancel booking ' + _full!.bookingNumber + '?\n\nIf you have already paid, your refund request will be submitted for administrative review.',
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
    if (!mounted) return;

    final bp = context.read<BookingProvider>();
    final success = await bp.cancelBooking(_full!.id, reason: 'Customer requested cancellation from Live Tracking');
    if (!context.mounted) return;
    if (success) {
      ScaffoldMessenger.of(context).showSnackBar(
        const SnackBar(
          content: Text('Booking cancelled successfully.'),
          backgroundColor: Colors.green,
        ),
      );
      _pollTimer?.cancel();
      context.go('/bookings');
    } else {
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(
          content: Text(bp.error ?? 'Could not cancel booking.'),
          backgroundColor: Colors.red,
        ),
      );
    }
  }

  @override
  Widget build(BuildContext context) {
    final bMap = _data['booking'] is Map ? asJsonMap(_data['booking']) : null;
    final status = bMap?['status']?.toString() ?? '';
    final partner = bMap?['partner'] is Map ? asJsonMap(bMap!['partner']) : null;
    final loc = _data['location'] is Map ? asJsonMap(_data['location']) : null;
    final active = _data['tracking_active'] == true;
    final reason = _data['reason']?.toString();
    final step = _stepIndex(status);
    final cancelled = status.contains('CANCEL') || status.contains('REFUND');

    final dest = _full?.address;
    final LatLng? partnerPos = loc != null ? LatLng(asDouble(loc['latitude']), asDouble(loc['longitude'])) : null;
    final LatLng? destPos = (dest != null && dest.latitude != 0) ? LatLng(dest.latitude, dest.longitude) : null;

    double? km;
    if (partnerPos != null && destPos != null) {
      km = _distanceKm(partnerPos.latitude, partnerPos.longitude, destPos.latitude, destPos.longitude);
    }
    final etaMin = km != null ? math.max(1, (km / 20 * 60).round()) : null; // ~20 km/h city speed

    String updatedAgo = '';
    final rec = DateTime.tryParse(loc?['recorded_at']?.toString() ?? '');
    if (rec != null) {
      final s = DateTime.now().difference(rec.toLocal()).inSeconds;
      updatedAgo = s < 60 ? '${math.max(0, s)}s ago' : '${s ~/ 60} min ago';
    }

    final mapsKeySet = EnvConfig.googleMapsApiKey.isNotEmpty;

    return Scaffold(
      backgroundColor: Colors.white,
      appBar: AppBar(
        title: Text(bMap?['bookingNumber']?.toString() ?? 'Live tracking'),
        leading: IconButton(
          icon: const Icon(Icons.arrow_back),
          onPressed: () => context.canPop() ? context.pop() : context.go('/bookings'),
        ),
      ),
      body: _loading
          ? const Center(child: CircularProgressIndicator())
          : RefreshIndicator(
              onRefresh: _fetch,
              child: ListView(
                padding: const EdgeInsets.all(20),
                children: [
                  if (_error != null)
                    Padding(
                      padding: const EdgeInsets.only(bottom: 12),
                      child: Text(_error!, style: const TextStyle(color: Colors.red)),
                    ),

                  // ── GPS banner ──
                  Container(
                    padding: const EdgeInsets.all(12),
                    decoration: BoxDecoration(
                      color: active ? const Color(0xFFE8F5E9) : const Color(0xFFFFF8E1),
                      borderRadius: BorderRadius.circular(10),
                      border: Border.all(color: active ? Colors.green.shade300 : Colors.amber.shade300),
                    ),
                    child: Row(
                      children: [
                        Icon(active ? Icons.gps_fixed : Icons.info_outline,
                            color: active ? Colors.green.shade800 : Colors.amber.shade900, size: 20),
                        const SizedBox(width: 10),
                        Expanded(
                          child: Text(
                            active
                                ? 'Live GPS on · updated $updatedAgo'
                                : (cancelled
                                    ? (_full?.nextStep ?? 'This booking was cancelled.')
                                    : (reason != null && reason.isNotEmpty ? reason : 'Waiting for partner…')),
                            style: TextStyle(
                              fontSize: 13,
                              fontWeight: FontWeight.w600,
                              color: active ? Colors.green.shade900 : Colors.amber.shade900,
                            ),
                          ),
                        ),
                      ],
                    ),
                  ),
                  const SizedBox(height: 14),

                  // ── Map / live location ──
                  if (partnerPos != null) ...[
                    if (mapsKeySet)
                      ClipRRect(
                        borderRadius: BorderRadius.circular(14),
                        child: SizedBox(
                          height: 240,
                          child: GoogleMap(
                            initialCameraPosition: CameraPosition(target: partnerPos, zoom: 15),
                            onMapCreated: (c) => _map = c,
                            myLocationButtonEnabled: false,
                            zoomControlsEnabled: false,
                            markers: {
                              Marker(
                                markerId: const MarkerId('partner'),
                                position: partnerPos,
                                infoWindow: const InfoWindow(title: 'STARQ partner'),
                                icon: BitmapDescriptor.defaultMarkerWithHue(BitmapDescriptor.hueRed),
                              ),
                              if (destPos != null)
                                Marker(
                                  markerId: const MarkerId('home'),
                                  position: destPos,
                                  infoWindow: const InfoWindow(title: 'Your location'),
                                  icon: BitmapDescriptor.defaultMarkerWithHue(BitmapDescriptor.hueAzure),
                                ),
                            },
                          ),
                        ),
                      ),
                    Container(
                      margin: const EdgeInsets.only(top: 10),
                      padding: const EdgeInsets.all(14),
                      decoration: BoxDecoration(color: const Color(0xFFF7F7F8), borderRadius: BorderRadius.circular(14)),
                      child: Row(
                        children: [
                          const Icon(Icons.two_wheeler, color: AppColors.primary, size: 30),
                          const SizedBox(width: 12),
                          Expanded(
                            child: Column(
                              crossAxisAlignment: CrossAxisAlignment.start,
                              children: [
                                Text(
                                  km != null
                                      ? (km < 0.1 ? 'Partner is at your location' : '${km.toStringAsFixed(1)} km away')
                                      : 'Partner location received',
                                  style: const TextStyle(fontWeight: FontWeight.w700, fontSize: 16),
                                ),
                                if (etaMin != null && km != null && km >= 0.1 && status == 'PARTNER_ON_THE_WAY')
                                  Text('Arriving in about $etaMin min', style: AppTextStyles.body),
                              ],
                            ),
                          ),
                          TextButton.icon(
                            onPressed: () => _open(Uri.parse(destPos != null
                                ? 'https://www.google.com/maps/dir/?api=1&origin=${partnerPos.latitude},${partnerPos.longitude}&destination=${destPos.latitude},${destPos.longitude}'
                                : 'https://www.google.com/maps/search/?api=1&query=${partnerPos.latitude},${partnerPos.longitude}')),
                            icon: const Icon(Icons.map_outlined, color: AppColors.primary),
                            label: const Text('Map', style: TextStyle(color: AppColors.primary)),
                          ),
                        ],
                      ),
                    ),
                    const SizedBox(height: 14),
                  ],

                  // ── Partner card ──
                  if (partner != null)
                    Container(
                      padding: const EdgeInsets.all(12),
                      decoration: BoxDecoration(
                        border: Border.all(color: Colors.grey.shade200),
                        borderRadius: BorderRadius.circular(14),
                      ),
                      child: Row(
                        children: [
                          const CircleAvatar(
                            backgroundColor: Color(0xFFFFE4E6),
                            child: Icon(Icons.person, color: AppColors.primary),
                          ),
                          const SizedBox(width: 12),
                          Expanded(
                            child: Column(
                              crossAxisAlignment: CrossAxisAlignment.start,
                              children: [
                                Text(partner['name']?.toString() ?? 'STARQ partner',
                                    style: const TextStyle(fontWeight: FontWeight.w700)),
                                Text('${partner['completedJobs'] ?? 0} washes done', style: AppTextStyles.body.copyWith(fontSize: 12.5)),
                              ],
                            ),
                          ),
                          if ((partner['phone']?.toString() ?? '').isNotEmpty)
                            IconButton.filledTonal(
                              tooltip: 'Call partner',
                              onPressed: () => _open(Uri(scheme: 'tel', path: partner['phone'].toString())),
                              icon: const Icon(Icons.call, color: AppColors.primary),
                            ),
                        ],
                      ),
                    ),
                  const SizedBox(height: 18),

                  // ── Status timeline ──
                  Text('Status', style: AppTextStyles.subheading.copyWith(fontSize: 16)),
                  const SizedBox(height: 8),
                  ...List.generate(_steps.length, (i) {
                    final done = !cancelled && i <= step;
                    final current = !cancelled && i == step;
                    return Row(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        Column(
                          children: [
                            Container(
                              width: 22,
                              height: 22,
                              decoration: BoxDecoration(
                                color: done ? AppColors.primary : Colors.grey.shade300,
                                shape: BoxShape.circle,
                              ),
                              child: done ? const Icon(Icons.check, size: 14, color: Colors.white) : null,
                            ),
                            if (i < _steps.length - 1)
                              Container(width: 2, height: 30, color: i < step && !cancelled ? AppColors.primary : Colors.grey.shade300),
                          ],
                        ),
                        const SizedBox(width: 12),
                        Expanded(
                          child: Column(
                            crossAxisAlignment: CrossAxisAlignment.start,
                            children: [
                              Text(_steps[i].$2,
                                  style: TextStyle(
                                    fontWeight: current ? FontWeight.w800 : FontWeight.w600,
                                    color: done ? AppColors.textDark : AppColors.textLight,
                                  )),
                              Text(
                                i == 1 && step == 0 ? 'We are assigning a partner' : _steps[i].$3,
                                style: const TextStyle(fontSize: 12, color: AppColors.textLight),
                              ),
                              const SizedBox(height: 10),
                            ],
                          ),
                        ),
                      ],
                    );
                  }),

                  if (_full != null) ...[
                    const SizedBox(height: 8),
                    Text(
                      '${_full!.service?.name ?? 'Wash'} · ${DateFormat('EEE, d MMM · h:mm a').format(_full!.scheduledDate.toLocal())}',
                      style: AppTextStyles.body,
                    ),
                    if (dest != null) Text(dest.fullAddress, style: AppTextStyles.body.copyWith(fontSize: 12.5)),
                  ],
                  const SizedBox(height: 16),
                  if (_full != null &&
                      (_full!.status == BookingStatus.confirmed ||
                       _full!.status == BookingStatus.pendingPayment ||
                       _full!.status == BookingStatus.partnerAssigned ||
                       _full!.status == BookingStatus.assignmentPending)) ...[
                    OutlinedButton.icon(
                      style: OutlinedButton.styleFrom(
                        foregroundColor: Colors.red,
                        side: const BorderSide(color: Colors.red),
                        minimumSize: const Size.fromHeight(44),
                        shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(10)),
                      ),
                      onPressed: () => _cancelBooking(context),
                      icon: const Icon(Icons.cancel_outlined, size: 18),
                      label: const Text('Cancel Booking', style: TextStyle(fontWeight: FontWeight.w600)),
                    ),
                    const SizedBox(height: 10),
                  ],
                  if (_full != null && _full!.isCompleted) ...[
                    Container(
                      padding: const EdgeInsets.all(16),
                      decoration: BoxDecoration(
                        color: const Color(0xFFFFFBEB),
                        borderRadius: BorderRadius.circular(14),
                        border: Border.all(color: const Color(0xFFFDE68A)),
                      ),
                      child: Column(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [
                          Row(
                            children: [
                              const Icon(Icons.star_rounded, color: Color(0xFFD97706), size: 24),
                              const SizedBox(width: 8),
                              const Expanded(
                                child: Text(
                                  'Wash Completed! Rate Your Service',
                                  style: TextStyle(fontWeight: FontWeight.bold, fontSize: 15, color: Color(0xFF92400E)),
                                ),
                              ),
                              Container(
                                padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 3),
                                decoration: BoxDecoration(
                                  color: const Color(0xFFF59E0B),
                                  borderRadius: BorderRadius.circular(12),
                                ),
                                child: const Text(
                                  '+10 pts',
                                  style: TextStyle(color: Colors.white, fontSize: 11, fontWeight: FontWeight.bold),
                                ),
                              ),
                            ],
                          ),
                          const SizedBox(height: 6),
                          const Text(
                            'Earn 10 STARQ Points by rating your service partner experience.',
                            style: TextStyle(fontSize: 12.5, color: Color(0xFF78350F)),
                          ),
                          const SizedBox(height: 12),
                          SizedBox(
                            width: double.infinity,
                            child: ElevatedButton.icon(
                              style: ElevatedButton.styleFrom(
                                backgroundColor: const Color(0xFFD97706),
                                foregroundColor: Colors.white,
                                shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(10)),
                                padding: const EdgeInsets.symmetric(vertical: 12),
                              ),
                              icon: const Icon(Icons.rate_review, size: 18),
                              label: const Text('Rate Partner (+10 pts)', style: TextStyle(fontWeight: FontWeight.bold)),
                              onPressed: () => context.push('/booking-details', extra: _full!.id),
                            ),
                          ),
                        ],
                      ),
                    ),
                    const SizedBox(height: 14),
                  ],
                  AppButton(
                    text: 'Need help with this booking?',
                    outlined: true,
                    onPressed: () => context.push('/raise-complaint', extra: widget.bookingId),
                  ),
                  const SizedBox(height: 10),
                  AppButton(
                    text: 'My bookings',
                    onPressed: () => context.go('/bookings'),
                  ),
                ],
              ),
            ),
    );
  }
}
