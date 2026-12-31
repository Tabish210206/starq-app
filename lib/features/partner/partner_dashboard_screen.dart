import 'dart:async';
import 'package:flutter/material.dart';
import 'package:image_picker/image_picker.dart';
import 'package:go_router/go_router.dart';
import 'package:intl/intl.dart';
import 'package:provider/provider.dart';
import 'package:url_launcher/url_launcher.dart';
import 'package:starq_app/app/theme/app_theme.dart';
import 'package:starq_app/core/widgets/starq_logo.dart';
import 'package:starq_app/features/auth/presentation/auth_provider.dart';
import 'package:starq_app/features/notifications/notification_bell.dart';
import 'package:starq_app/features/notifications/notification_provider.dart';
import 'package:starq_app/features/profile/account_deletion.dart';
import 'package:starq_app/features/providers/partner_provider.dart';

/// Service-partner app: schedule calendar, active job workflow, vehicle photo verification, ratings & history.
class PartnerDashboardScreen extends StatefulWidget {
  const PartnerDashboardScreen({super.key});

  @override
  State<PartnerDashboardScreen> createState() => _PartnerDashboardScreenState();
}

class _PartnerDashboardScreenState extends State<PartnerDashboardScreen> {
  Timer? _poll;

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addPostFrameCallback((_) {
      context.read<PartnerProvider>().refreshAll();
    });
    // Poll for newly assigned jobs every 30 seconds
    _poll = Timer.periodic(const Duration(seconds: 30), (_) {
      if (!mounted) return;
      context.read<PartnerProvider>().refreshAll();
      context.read<NotificationProvider?>()?.refresh();
    });
  }

  @override
  void dispose() {
    _poll?.cancel();
    super.dispose();
  }

  Future<void> _logout() async {
    final ok = await showDialog<bool>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: const Text('Log out?'),
        actions: [
          TextButton(onPressed: () => Navigator.pop(ctx, false), child: const Text('Cancel')),
          TextButton(onPressed: () => Navigator.pop(ctx, true), child: const Text('Log out')),
        ],
      ),
    );
    if (ok != true || !mounted) return;
    context.read<PartnerProvider>().clear();
    await context.read<AuthProvider>().logout();
  }

  @override
  Widget build(BuildContext context) {
    final provider = context.watch<PartnerProvider>();
    final auth = context.watch<AuthProvider>();
    final name = auth.currentUser?.fullName ?? 'Partner';

    return DefaultTabController(
      length: 4,
      child: Scaffold(
        backgroundColor: const Color(0xFFF7F7F8),
        appBar: AppBar(
          backgroundColor: Colors.white,
          title: Row(
            mainAxisSize: MainAxisSize.min,
            children: [
              const StarqLogo(height: 24),
              const SizedBox(width: 8),
              Text('Partner', style: AppTextStyles.subheading.copyWith(color: AppColors.primary, fontWeight: FontWeight.bold)),
            ],
          ),
          actions: [
            TextButton.icon(
              onPressed: () async {
                final auth = context.read<AuthProvider>();
                final ok = await auth.switchMode('CUSTOMER');
                if (context.mounted && ok) {
                  context.go('/home');
                }
              },
              icon: const Icon(Icons.swap_horiz, size: 18, color: Color(0xFFE50914)),
              label: const Text(
                'Customer Mode',
                style: TextStyle(fontSize: 12, fontWeight: FontWeight.bold, color: Color(0xFFE50914)),
              ),
            ),
            IconButton(
              tooltip: 'Refresh',
              icon: const Icon(Icons.refresh),
              onPressed: provider.isLoading ? null : () => provider.refreshAll(),
            ),
            const NotificationBell(),
            PartnerAccountMenu(onDeleted: provider.clear),
            IconButton(tooltip: 'Log out', icon: const Icon(Icons.logout), onPressed: _logout),
          ],
          bottom: TabBar(
            isScrollable: true,
            tabAlignment: TabAlignment.start,
            labelColor: AppColors.primary,
            indicatorColor: AppColors.primary,
            unselectedLabelColor: AppColors.textLight,
            tabs: [
              Tab(text: 'Active Jobs (${provider.activeJobs.length})'),
              const Tab(text: 'Schedule'),
              Tab(text: 'My Ratings (${provider.reviewCount})'),
              const Tab(text: 'History'),
            ],
          ),
        ),
        body: Column(
          children: [
            _Header(name: name, provider: provider),
            if (provider.error != null)
              Container(
                width: double.infinity,
                color: const Color(0xFFFEF2F2),
                padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 8),
                child: Text(provider.error!, style: const TextStyle(color: Color(0xFF991B1B), fontSize: 12.5)),
              ),
            Expanded(
              child: TabBarView(
                children: [
                  _JobsList(
                    jobs: provider.activeJobs,
                    emptyText: 'No active jobs right now.\nAssigned bookings will appear here.',
                    active: true,
                  ),
                  _ScheduleView(jobs: provider.jobs),
                  _RatingsView(provider: provider),
                  _JobsList(
                    jobs: provider.historyJobs,
                    emptyText: 'No completed jobs yet.',
                    active: false,
                  ),
                ],
              ),
            ),
          ],
        ),
      ),
    );
  }
}

class _Header extends StatelessWidget {
  final String name;
  final PartnerProvider provider;
  const _Header({required this.name, required this.provider});

  @override
  Widget build(BuildContext context) {
    final busy = provider.activeJobs.isNotEmpty;

    return Container(
      color: Colors.white,
      padding: const EdgeInsets.fromLTRB(16, 12, 16, 14),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Row(
            children: [
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text('Hello, $name', style: AppTextStyles.subheading, overflow: TextOverflow.ellipsis),
                    const SizedBox(height: 2),
                    Row(
                      children: [
                        Icon(Icons.circle, size: 10, color: busy ? Colors.orange : Colors.green),
                        const SizedBox(width: 6),
                        Text(
                          busy ? 'Active on job' : 'Active & Ready for assignments',
                          style: AppTextStyles.body.copyWith(fontSize: 12.5),
                        ),
                      ],
                    ),
                  ],
                ),
              ),
            ],
          ),
          if (!provider.isActiveAccount)
            const Padding(
              padding: EdgeInsets.only(top: 6),
              child: Text(
                'Your account is deactivated. Please contact STARQ admin.',
                style: TextStyle(color: Colors.red, fontSize: 12.5),
              ),
            ),
          const SizedBox(height: 12),
          Row(
            children: [
              _stat('Today', '${provider.todayCompleted} jobs', Icons.today),
              const SizedBox(width: 10),
              _stat(
                'My Rating',
                provider.rating > 0 ? '${provider.rating.toStringAsFixed(1)} ★' : 'New',
                Icons.star,
              ),
              const SizedBox(width: 10),
              _stat('Completed', '${provider.totalCompleted}', Icons.check_circle_outline),
            ],
          ),
          if (provider.locationWarning != null)
            Container(
              margin: const EdgeInsets.only(top: 10),
              padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 6),
              decoration: BoxDecoration(color: const Color(0xFFFFFBEB), borderRadius: BorderRadius.circular(10)),
              child: Row(
                children: [
                  const Icon(Icons.location_off, color: Color(0xFF92400E), size: 18),
                  const SizedBox(width: 8),
                  Expanded(
                    child: Text(
                      provider.locationWarning!,
                      style: const TextStyle(fontSize: 12.5, color: Color(0xFF92400E)),
                    ),
                  ),
                  TextButton(onPressed: provider.retryTracking, child: const Text('Retry')),
                ],
              ),
            ),
        ],
      ),
    );
  }

  Widget _stat(String label, String value, IconData icon) => Expanded(
        child: Container(
          padding: const EdgeInsets.symmetric(vertical: 10, horizontal: 10),
          decoration: BoxDecoration(color: const Color(0xFFF7F7F8), borderRadius: BorderRadius.circular(12)),
          child: Row(
            children: [
              Icon(icon, size: 18, color: AppColors.primary),
              const SizedBox(width: 8),
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text(value, style: const TextStyle(fontWeight: FontWeight.w700, fontSize: 14), overflow: TextOverflow.ellipsis),
                    Text(label, style: const TextStyle(fontSize: 11, color: AppColors.textLight), overflow: TextOverflow.ellipsis),
                  ],
                ),
              ),
            ],
          ),
        ),
      );
}

class _JobsList extends StatelessWidget {
  final List<PartnerJob> jobs;
  final String emptyText;
  final bool active;
  const _JobsList({required this.jobs, required this.emptyText, required this.active});

  @override
  Widget build(BuildContext context) {
    final provider = context.read<PartnerProvider>();
    return RefreshIndicator(
      onRefresh: provider.refreshAll,
      child: jobs.isEmpty
          ? ListView(
              physics: const AlwaysScrollableScrollPhysics(),
              children: [
                const SizedBox(height: 80),
                Icon(active ? Icons.local_car_wash_outlined : Icons.history, size: 56, color: Colors.grey.shade400),
                const SizedBox(height: 12),
                Text(emptyText, textAlign: TextAlign.center, style: AppTextStyles.body),
              ],
            )
          : ListView.builder(
              physics: const AlwaysScrollableScrollPhysics(),
              padding: const EdgeInsets.all(16),
              itemCount: jobs.length,
              itemBuilder: (ctx, i) => active ? _ActiveJobCard(job: jobs[i]) : _HistoryTile(job: jobs[i]),
            ),
    );
  }
}

/// Steps the partner moves through, in order.
const _steps = [
  ('PARTNER_ASSIGNED', 'Assigned'),
  ('PARTNER_ON_THE_WAY', 'On the way'),
  ('PARTNER_ARRIVED', 'Arrived'),
  ('SERVICE_STARTED', 'Started'),
  ('SERVICE_IN_PROGRESS', 'Washing'),
  ('SERVICE_COMPLETED', 'Done'),
];

const _nextAction = {
  'PARTNER_ASSIGNED': ('PARTNER_ON_THE_WAY', 'Start journey', Icons.directions_bike),
  'PARTNER_ON_THE_WAY': ('PARTNER_ARRIVED', 'I have arrived', Icons.location_on),
  'PARTNER_ARRIVED': ('SERVICE_STARTED', 'Start service', Icons.play_arrow),
  'SERVICE_STARTED': ('SERVICE_IN_PROGRESS', 'Mark washing in progress', Icons.water_drop),
  'SERVICE_IN_PROGRESS': ('SERVICE_COMPLETED', 'Complete service', Icons.check_circle),
};

class _ActiveJobCard extends StatefulWidget {
  final PartnerJob job;
  const _ActiveJobCard({required this.job});

  @override
  State<_ActiveJobCard> createState() => _ActiveJobCardState();
}

class _ActiveJobCardState extends State<_ActiveJobCard> {
  final ImagePicker _picker = ImagePicker();
  String? _uploadError;

  Future<void> _captureAndUploadPhoto(PartnerProvider provider, {required bool isBefore}) async {
    setState(() => _uploadError = null);
    try {
      final XFile? file = await _picker.pickImage(
        source: ImageSource.camera,
        preferredCameraDevice: CameraDevice.rear,
        imageQuality: 85,
        maxWidth: 1920,
        maxHeight: 1920,
      );

      if (file == null) return;

      final bytes = await file.readAsBytes();
      if (bytes.isEmpty) {
        setState(() => _uploadError = 'Captured photo is empty');
        return;
      }

      final capturedAt = DateTime.now();
      final String fileName = '${isBefore ? "before" : "after"}_${capturedAt.millisecondsSinceEpoch}.jpg';

      final success = isBefore
          ? await provider.uploadBeforePhoto(widget.job.booking.id, bytes, fileName, capturedAt: capturedAt)
          : await provider.uploadAfterPhoto(widget.job.booking.id, bytes, fileName, capturedAt: capturedAt);

      if (!mounted) return;
      if (success) {
        ScaffoldMessenger.of(context).showSnackBar(
          SnackBar(
            content: Text(isBefore
                ? 'Live before-service photo uploaded (${widget.job.beforePhotosCount}/2 verified).'
                : 'Live after-service photo uploaded (${widget.job.afterPhotosCount}/2 verified).'),
            backgroundColor: Colors.green,
          ),
        );
      } else {
        setState(() => _uploadError = provider.error ?? 'Upload failed. Please try again.');
      }
    } catch (e) {
      if (mounted) setState(() => _uploadError = 'Camera error: $e');
    }
  }

  Future<void> _launch(BuildContext context, Uri uri) async {
    try {
      final ok = await launchUrl(uri, mode: LaunchMode.externalApplication);
      if (!ok && context.mounted) {
        ScaffoldMessenger.of(context).showSnackBar(const SnackBar(content: Text('Could not open')));
      }
    } catch (_) {
      if (context.mounted) {
        ScaffoldMessenger.of(context).showSnackBar(const SnackBar(content: Text('Could not open')));
      }
    }
  }

  @override
  Widget build(BuildContext context) {
    final provider = context.watch<PartnerProvider>();
    final job = widget.job;
    final b = job.booking;
    final stepIndex = _steps.indexWhere((s) => s.$1 == job.rawStatus);
    final next = _nextAction[job.rawStatus];
    final when = DateFormat('EEE, d MMM · h:mm a').format(b.scheduledDate.toLocal());
    final addr = b.address;
    final vehicle = b.vehicle;

    return Container(
      margin: const EdgeInsets.only(bottom: 16),
      decoration: BoxDecoration(
        color: Colors.white,
        borderRadius: BorderRadius.circular(18),
        boxShadow: [BoxShadow(color: Colors.black.withValues(alpha: 0.05), blurRadius: 12, offset: const Offset(0, 4))],
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Container(
            padding: const EdgeInsets.fromLTRB(16, 14, 16, 12),
            decoration: const BoxDecoration(
              color: AppColors.textDark,
              borderRadius: BorderRadius.vertical(top: Radius.circular(18)),
            ),
            child: Row(
              children: [
                Expanded(
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Text(b.service?.name ?? 'Wash service',
                          style: const TextStyle(color: Colors.white, fontWeight: FontWeight.w700, fontSize: 16)),
                      const SizedBox(height: 2),
                      Text('${b.bookingNumber} · $when', style: const TextStyle(color: Colors.white70, fontSize: 12.5)),
                    ],
                  ),
                ),
                Container(
                  padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 4),
                  decoration: BoxDecoration(
                    color: Colors.white.withValues(alpha: 0.15),
                    borderRadius: BorderRadius.circular(8),
                  ),
                  child: Row(
                    children: [
                      const Icon(Icons.timer_outlined, color: Colors.white, size: 14),
                      const SizedBox(width: 4),
                      Text('${job.durationMinutes} min',
                          style: const TextStyle(color: Colors.white, fontWeight: FontWeight.w600, fontSize: 13)),
                    ],
                  ),
                ),
              ],
            ),
          ),
          Padding(
            padding: const EdgeInsets.all(16),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                // Step progress indicator
                Row(
                  children: List.generate(_steps.length, (i) {
                    final done = i <= stepIndex;
                    return Expanded(
                      child: Column(
                        children: [
                          Container(
                            height: 5,
                            margin: const EdgeInsets.symmetric(horizontal: 2),
                            decoration: BoxDecoration(
                              color: done ? AppColors.primary : Colors.grey.shade300,
                              borderRadius: BorderRadius.circular(4),
                            ),
                          ),
                          const SizedBox(height: 4),
                          Text(_steps[i].$2,
                              style: TextStyle(fontSize: 9.5, color: done ? AppColors.primary : AppColors.textLight),
                              overflow: TextOverflow.ellipsis),
                        ],
                      ),
                    );
                  }),
                ),
                const SizedBox(height: 14),
                _infoRow(
                  Icons.person_outline,
                  job.customerName,
                  trailing: job.customerPhone.isEmpty
                      ? null
                      : IconButton.filledTonal(
                          tooltip: 'Call customer',
                          icon: const Icon(Icons.call, size: 18),
                          onPressed: () => _launch(context, Uri(scheme: 'tel', path: job.customerPhone)),
                        ),
                ),
                _infoRow(
                  Icons.location_on_outlined,
                  addr != null ? '${addr.addressLine}, ${addr.city}' : 'Address not available',
                  trailing: addr == null
                      ? null
                      : IconButton.filledTonal(
                          tooltip: 'Navigate',
                          icon: const Icon(Icons.navigation_outlined, size: 18),
                          onPressed: () => _launch(
                            context,
                            Uri.parse('https://www.google.com/maps/dir/?api=1&destination=${addr.latitude},${addr.longitude}&travelmode=driving'),
                          ),
                        ),
                ),
                _infoRow(
                  Icons.directions_car_outlined,
                  vehicle != null ? '${vehicle.brand} ${vehicle.model} · ${vehicle.registrationNumber}' : 'Vehicle details not available',
                ),
                if (job.addons.isNotEmpty) _infoRow(Icons.add_circle_outline, 'Add-ons: ${job.addons.join(', ')}'),
                
                // MANDATORY VEHICLE BEFORE-SERVICE PHOTOS SECTION (>= 2 required)
                if (job.rawStatus == 'PARTNER_ARRIVED') ...[
                  const SizedBox(height: 14),
                  Container(
                    padding: const EdgeInsets.all(14),
                    decoration: BoxDecoration(
                      color: job.canStartService ? const Color(0xFFF0FDF4) : const Color(0xFFFFFBEB),
                      borderRadius: BorderRadius.circular(12),
                      border: Border.all(
                        color: job.canStartService ? const Color(0xFF86EFAC) : const Color(0xFFFDE68A),
                      ),
                    ),
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        Row(
                          children: [
                            Icon(
                              job.canStartService ? Icons.check_circle : Icons.camera_alt,
                              color: job.canStartService ? Colors.green.shade700 : const Color(0xFFB45309),
                              size: 20,
                            ),
                            const SizedBox(width: 8),
                            Expanded(
                              child: Text(
                                job.canStartService
                                    ? 'Vehicle Before-Service Photo Verified ✓'
                                    : 'Mandatory: Upload Vehicle Before-Service Photo (${job.beforePhotosCount}/2)',
                                style: TextStyle(
                                  fontWeight: FontWeight.bold,
                                  fontSize: 13,
                                  color: job.canStartService ? Colors.green.shade800 : const Color(0xFF92400E),
                                ),
                              ),
                            ),
                          ],
                        ),
                        const SizedBox(height: 6),
                        Text(
                          job.canStartService
                              ? 'At least 2 live before photos recorded. You may now start the wash.'
                              : 'Capture at least 2 live vehicle photos using the camera before starting service. Gallery uploads are disabled.',
                          style: TextStyle(
                            fontSize: 12,
                            color: job.canStartService ? Colors.green.shade700 : const Color(0xFF78350F),
                          ),
                        ),
                        if (_uploadError != null)
                          Padding(
                            padding: const EdgeInsets.only(top: 6),
                            child: Text(
                              _uploadError!,
                              style: const TextStyle(fontSize: 12, color: Colors.red, fontWeight: FontWeight.bold),
                            ),
                          ),
                        const SizedBox(height: 10),
                        SizedBox(
                          width: double.infinity,
                          child: OutlinedButton.icon(
                            onPressed: provider.isUploadingPhoto ? null : () => _captureAndUploadPhoto(provider, isBefore: true),
                            icon: provider.isUploadingPhoto
                                ? const SizedBox(width: 16, height: 16, child: CircularProgressIndicator(strokeWidth: 2))
                                : const Icon(Icons.camera_alt, size: 18),
                            label: Text(provider.isUploadingPhoto
                                ? 'Uploading Photo...'
                                : 'Take or Choose Vehicle Photo'),
                            style: OutlinedButton.styleFrom(
                              foregroundColor: const Color(0xFFB45309),
                              side: const BorderSide(color: Color(0xFFF59E0B)),
                              shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(8)),
                            ),
                          ),
                        ),
                      ],
                    ),
                  ),
                ],

                // MANDATORY VEHICLE AFTER-SERVICE PHOTOS SECTION (>= 2 required)
                if (job.rawStatus == 'SERVICE_STARTED' || job.rawStatus == 'SERVICE_IN_PROGRESS') ...[
                  const SizedBox(height: 14),
                  Container(
                    padding: const EdgeInsets.all(14),
                    decoration: BoxDecoration(
                      color: job.canCompleteService ? const Color(0xFFF0FDF4) : const Color(0xFFFFFBEB),
                      borderRadius: BorderRadius.circular(12),
                      border: Border.all(
                        color: job.canCompleteService ? const Color(0xFF86EFAC) : const Color(0xFFFDE68A),
                      ),
                    ),
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        Row(
                          children: [
                            Icon(
                              job.canCompleteService ? Icons.check_circle : Icons.camera_alt,
                              color: job.canCompleteService ? Colors.green.shade700 : const Color(0xFFB45309),
                              size: 20,
                            ),
                            const SizedBox(width: 8),
                            Expanded(
                              child: Text(
                                job.canCompleteService
                                    ? 'After-Service Photos Verified (2/2) ✓'
                                    : 'Mandatory: Live After-Service Photos (${job.afterPhotosCount}/2)',
                                style: TextStyle(
                                  fontWeight: FontWeight.bold,
                                  fontSize: 13,
                                  color: job.canCompleteService ? Colors.green.shade800 : const Color(0xFF92400E),
                                ),
                              ),
                            ),
                          ],
                        ),
                        const SizedBox(height: 6),
                        Text(
                          job.canCompleteService
                              ? 'At least 2 live after photos recorded. You may now complete the service.'
                              : 'Capture at least 2 live vehicle photos using the camera after washing before completing. Gallery uploads are disabled.',
                          style: TextStyle(
                            fontSize: 12,
                            color: job.canCompleteService ? Colors.green.shade700 : const Color(0xFF78350F),
                          ),
                        ),
                        if (_uploadError != null)
                          Padding(
                            padding: const EdgeInsets.only(top: 6),
                            child: Text(
                              _uploadError!,
                              style: const TextStyle(fontSize: 12, color: Colors.red, fontWeight: FontWeight.bold),
                            ),
                          ),
                        const SizedBox(height: 10),
                        SizedBox(
                          width: double.infinity,
                          child: OutlinedButton.icon(
                            onPressed: provider.isUploadingPhoto ? null : () => _captureAndUploadPhoto(provider, isBefore: false),
                            icon: provider.isUploadingPhoto
                                ? const SizedBox(width: 16, height: 16, child: CircularProgressIndicator(strokeWidth: 2))
                                : const Icon(Icons.camera_alt, size: 18),
                            label: Text(provider.isUploadingPhoto
                                ? 'Uploading Photo...'
                                : 'Capture After Photo (${job.afterPhotosCount}/2)'),
                            style: OutlinedButton.styleFrom(
                              foregroundColor: const Color(0xFFB45309),
                              side: const BorderSide(color: Color(0xFFF59E0B)),
                              shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(8)),
                            ),
                          ),
                        ),
                      ],
                    ),
                  ),
                ],

                const SizedBox(height: 12),
                if (job.rawStatus == 'PARTNER_ASSIGNED')
                  Padding(
                    padding: const EdgeInsets.only(bottom: 8),
                    child: OutlinedButton.icon(
                      style: OutlinedButton.styleFrom(
                        minimumSize: const Size.fromHeight(44),
                        side: BorderSide(color: Colors.grey.shade300),
                        shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(12)),
                      ),
                      onPressed: provider.isUpdating ? null : () => _decline(context, provider, b.id),
                      icon: const Icon(Icons.block, color: Colors.red),
                      label: const Text("Can't take this job", style: TextStyle(color: Colors.red)),
                    ),
                  ),
                if (next != null) ...[
                  Builder(
                    builder: (context) {
                      final isStartAction = next.$1 == 'SERVICE_STARTED';
                      final isCompleteAction = next.$1 == 'SERVICE_COMPLETED';
                      final isBlockedByBeforePhotos = isStartAction && !job.canStartService;
                      final isBlockedByAfterPhotos = isCompleteAction && !job.canCompleteService;
                      final isActionDisabled = provider.isUpdating || isBlockedByBeforePhotos || isBlockedByAfterPhotos;

                      String buttonLabel = next.$2;
                      if (isBlockedByBeforePhotos) {
                        buttonLabel = 'Photo Required Before Start';
                      } else if (isBlockedByAfterPhotos) {
                        buttonLabel = 'After Photos Required (${job.afterPhotosCount}/2)';
                      }

                      return SizedBox(
                        height: 50,
                        child: ElevatedButton.icon(
                          style: ElevatedButton.styleFrom(
                            backgroundColor: isActionDisabled
                                ? Colors.grey.shade400
                                : (isCompleteAction ? Colors.green.shade700 : AppColors.primary),
                            shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(12)),
                          ),
                          onPressed: isActionDisabled
                              ? () {
                                  if (isBlockedByBeforePhotos) {
                                    ScaffoldMessenger.of(context).showSnackBar(
                                      const SnackBar(
                                        content: Text('Please upload the mandatory vehicle before-service photo first.'),
                                        backgroundColor: Colors.red,
                                      ),
                                    );
                                  } else if (isBlockedByAfterPhotos) {
                                    ScaffoldMessenger.of(context).showSnackBar(
                                      const SnackBar(
                                        content: Text('At least 2 live after-service photos are required before completing.'),
                                        backgroundColor: Colors.red,
                                      ),
                                    );
                                  }
                                }
                              : () async {
                                  if (isCompleteAction) {
                                    final ok = await showDialog<bool>(
                                      context: context,
                                      builder: (ctx) => AlertDialog(
                                        title: const Text('Complete this job?'),
                                        content: const Text('Make sure the wash is finished and the customer is informed.'),
                                        actions: [
                                          TextButton(onPressed: () => Navigator.pop(ctx, false), child: const Text('Not yet')),
                                          TextButton(onPressed: () => Navigator.pop(ctx, true), child: const Text('Complete')),
                                        ],
                                      ),
                                    );
                                    if (ok != true) return;
                                  }
                                  final success = await provider.updateBookingStatus(b.id, next.$1);
                                  if (!context.mounted) return;
                                  ScaffoldMessenger.of(context).showSnackBar(SnackBar(
                                    content: Text(success
                                        ? (next.$1 == 'SERVICE_COMPLETED' ? 'Great job! Job completed.' : 'Status updated')
                                        : (provider.error ?? 'Could not update status')),
                                  ));
                                },
                          icon: provider.isUpdating
                              ? const SizedBox(width: 18, height: 18, child: CircularProgressIndicator(color: Colors.white, strokeWidth: 2))
                              : Icon(next.$3, color: Colors.white),
                          label: Text(
                            buttonLabel,
                            style: const TextStyle(fontWeight: FontWeight.bold, color: Colors.white),
                          ),
                        ),
                      );
                    },
                  ),
                ],
              ],
            ),
          ),
        ],
      ),
    );
  }

  Future<void> _decline(BuildContext context, PartnerProvider provider, String bookingId) async {
    final reasonCtrl = TextEditingController();
    final ok = await showDialog<bool>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: const Text("Can't take this job?"),
        content: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            const Text('This job will be sent back to admin for re-assignment.'),
            const SizedBox(height: 12),
            TextField(
              controller: reasonCtrl,
              maxLines: 2,
              decoration: const InputDecoration(
                labelText: 'Reason (optional)',
                hintText: 'e.g. Too far, vehicle issue...',
                border: OutlineInputBorder(),
              ),
            ),
          ],
        ),
        actions: [
          TextButton(onPressed: () => Navigator.pop(ctx, false), child: const Text('Keep job')),
          TextButton(
            onPressed: () => Navigator.pop(ctx, true),
            style: TextButton.styleFrom(foregroundColor: Colors.red),
            child: const Text('Decline'),
          ),
        ],
      ),
    );
    if (ok != true) return;
    final success = await provider.rejectBooking(bookingId, reasonCtrl.text);
    if (!context.mounted) return;
    ScaffoldMessenger.of(context).showSnackBar(SnackBar(
      content: Text(success ? 'Job declined and sent back to admin' : (provider.error ?? 'Could not decline')),
    ));
  }
}

Widget _infoRow(IconData icon, String text, {Widget? trailing}) => Padding(
      padding: const EdgeInsets.symmetric(vertical: 4),
      child: Row(
        children: [
          Icon(icon, size: 18, color: AppColors.textLight),
          const SizedBox(width: 10),
          Expanded(child: Text(text, style: AppTextStyles.body.copyWith(fontSize: 13.5))),
          if (trailing != null) trailing,
        ],
      ),
    );

class _HistoryTile extends StatelessWidget {
  final PartnerJob job;
  const _HistoryTile({required this.job});

  @override
  Widget build(BuildContext context) {
    final b = job.booking;
    final when = DateFormat('EEE, d MMM · h:mm a').format(b.scheduledDate.toLocal());
    final isDone = job.isDone;

    return Container(
      margin: const EdgeInsets.only(bottom: 12),
      padding: const EdgeInsets.all(14),
      decoration: BoxDecoration(
        color: Colors.white,
        borderRadius: BorderRadius.circular(14),
        border: Border.all(color: Colors.grey.shade200),
      ),
      child: Row(
        children: [
          CircleAvatar(
            backgroundColor: isDone ? Colors.green.shade50 : Colors.red.shade50,
            child: Icon(isDone ? Icons.check : Icons.close, color: isDone ? Colors.green : Colors.red, size: 20),
          ),
          const SizedBox(width: 12),
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(b.service?.name ?? 'Wash service', style: const TextStyle(fontWeight: FontWeight.w700, fontSize: 14)),
                const SizedBox(height: 2),
                Text('${b.bookingNumber} · $when', style: const TextStyle(color: AppColors.textLight, fontSize: 12)),
                const SizedBox(height: 2),
                Text(
                  '${job.customerName} · ${b.vehicle?.brand ?? ''} ${b.vehicle?.model ?? ''}',
                  style: const TextStyle(fontSize: 12, color: AppColors.textLight),
                ),
              ],
            ),
          ),
          Container(
            padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 4),
            decoration: BoxDecoration(
              color: isDone ? Colors.green.shade50 : Colors.grey.shade100,
              borderRadius: BorderRadius.circular(6),
            ),
            child: Text(
              isDone ? 'Completed' : job.rawStatus,
              style: TextStyle(fontSize: 11, fontWeight: FontWeight.w600, color: isDone ? Colors.green.shade700 : AppColors.textLight),
            ),
          ),
        ],
      ),
    );
  }
}

/// Daily and Weekly Schedule View respecting the 30-minute buffer and chronological ordering
class _ScheduleView extends StatefulWidget {
  final List<PartnerJob> jobs;
  const _ScheduleView({required this.jobs});

  @override
  State<_ScheduleView> createState() => _ScheduleViewState();
}

class _ScheduleViewState extends State<_ScheduleView> {
  bool _isDailyView = true;
  DateTime _selectedDate = DateTime.now();

  @override
  Widget build(BuildContext context) {
    // Sort all jobs chronologically
    final sortedJobs = List<PartnerJob>.from(widget.jobs)
      ..sort((a, b) => a.booking.scheduledDate.compareTo(b.booking.scheduledDate));

    return Column(
      children: [
        Container(
          color: Colors.white,
          padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 10),
          child: Row(
            mainAxisAlignment: MainAxisAlignment.spaceBetween,
            children: [
              Text(
                _isDailyView ? 'Daily Schedule' : 'Weekly Calendar',
                style: const TextStyle(fontWeight: FontWeight.bold, fontSize: 16),
              ),
              SegmentedButton<bool>(
                segments: const [
                  ButtonSegment(value: true, label: Text('Daily', style: TextStyle(fontSize: 12))),
                  ButtonSegment(value: false, label: Text('Weekly', style: TextStyle(fontSize: 12))),
                ],
                selected: {_isDailyView},
                onSelectionChanged: (val) {
                  setState(() => _isDailyView = val.first);
                },
              ),
            ],
          ),
        ),
        if (_isDailyView) _buildDailySelector(),
        Expanded(
          child: _isDailyView ? _buildDailyList(sortedJobs) : _buildWeeklyList(sortedJobs),
        ),
      ],
    );
  }

  Widget _buildDailySelector() {
    final now = DateTime.now();
    final today = DateTime(now.year, now.month, now.day);
    final days = List.generate(7, (i) => today.add(Duration(days: i - 1))); // yesterday to +5 days

    return Container(
      color: Colors.white,
      padding: const EdgeInsets.only(bottom: 12),
      child: SingleChildScrollView(
        scrollDirection: Axis.horizontal,
        padding: const EdgeInsets.symmetric(horizontal: 12),
        child: Row(
          children: days.map((day) {
            final isSelected = day.year == _selectedDate.year &&
                day.month == _selectedDate.month &&
                day.day == _selectedDate.day;
            final isToday = day.year == now.year && day.month == now.month && day.day == now.day;

            return Padding(
              padding: const EdgeInsets.symmetric(horizontal: 4),
              child: InkWell(
                onTap: () => setState(() => _selectedDate = day),
                borderRadius: BorderRadius.circular(12),
                child: Container(
                  padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 8),
                  decoration: BoxDecoration(
                    color: isSelected ? AppColors.primary : (isToday ? AppColors.primaryLight.withValues(alpha: 0.3) : const Color(0xFFF7F7F8)),
                    borderRadius: BorderRadius.circular(12),
                    border: Border.all(color: isSelected ? AppColors.primary : Colors.grey.shade300),
                  ),
                  child: Column(
                    children: [
                      Text(
                        DateFormat('EEE').format(day),
                        style: TextStyle(
                          fontSize: 11,
                          fontWeight: FontWeight.w600,
                          color: isSelected ? Colors.white : AppColors.textLight,
                        ),
                      ),
                      const SizedBox(height: 2),
                      Text(
                        DateFormat('d MMM').format(day),
                        style: TextStyle(
                          fontSize: 13,
                          fontWeight: FontWeight.bold,
                          color: isSelected ? Colors.white : AppColors.textDark,
                        ),
                      ),
                    ],
                  ),
                ),
              ),
            );
          }).toList(),
        ),
      ),
    );
  }

  Widget _buildDailyList(List<PartnerJob> allJobs) {
    final dayJobs = allJobs.where((j) {
      final d = j.booking.scheduledDate.toLocal();
      return d.year == _selectedDate.year && d.month == _selectedDate.month && d.day == _selectedDate.day;
    }).toList();

    if (dayJobs.isEmpty) {
      return Center(
        child: Column(
          mainAxisAlignment: MainAxisAlignment.center,
          children: [
            Icon(Icons.event_available, size: 54, color: Colors.grey.shade400),
            const SizedBox(height: 12),
            Text(
              'No jobs scheduled for ${DateFormat('EEE, d MMM').format(_selectedDate)}',
              style: AppTextStyles.body,
            ),
          ],
        ),
      );
    }

    return ListView.builder(
      padding: const EdgeInsets.all(16),
      itemCount: dayJobs.length,
      itemBuilder: (ctx, i) => _buildScheduleSlotCard(dayJobs[i]),
    );
  }

  Widget _buildWeeklyList(List<PartnerJob> allJobs) {
    final now = DateTime.now();
    final today = DateTime(now.year, now.month, now.day);
    // Group jobs by date
    final Map<String, List<PartnerJob>> grouped = {};
    for (int i = 0; i < 7; i++) {
      final day = today.add(Duration(days: i));
      final key = DateFormat('yyyy-MM-dd').format(day);
      grouped[key] = [];
    }

    for (final j in allJobs) {
      final key = DateFormat('yyyy-MM-dd').format(j.booking.scheduledDate.toLocal());
      if (grouped.containsKey(key)) {
        grouped[key]!.add(j);
      }
    }

    return ListView(
      padding: const EdgeInsets.all(16),
      children: grouped.entries.map((entry) {
        final date = DateTime.parse(entry.key);
        final list = entry.value;
        final title = DateFormat('EEEE, d MMM').format(date);

        return Container(
          margin: const EdgeInsets.only(bottom: 16),
          decoration: BoxDecoration(
            color: Colors.white,
            borderRadius: BorderRadius.circular(14),
            border: Border.all(color: Colors.grey.shade200),
          ),
          child: ExpansionTile(
            initiallyExpanded: list.isNotEmpty,
            title: Text(title, style: const TextStyle(fontWeight: FontWeight.bold, fontSize: 14)),
            subtitle: Text(
              list.isEmpty ? 'Free day · No bookings' : '${list.length} job${list.length > 1 ? 's' : ''}',
              style: TextStyle(
                fontSize: 12,
                color: list.isEmpty ? AppColors.textLight : AppColors.primary,
                fontWeight: list.isEmpty ? FontWeight.normal : FontWeight.w600,
              ),
            ),
            children: list.map((job) => Padding(
              padding: const EdgeInsets.fromLTRB(12, 0, 12, 12),
              child: _buildScheduleSlotCard(job),
            )).toList(),
          ),
        );
      }).toList(),
    );
  }

  Widget _buildScheduleSlotCard(PartnerJob job) {
    final b = job.booking;
    final start = b.scheduledDate.toLocal();
    final end = job.scheduledEndTime.toLocal();
    final bufferEnd = job.bufferEndTime.toLocal();
    final startStr = DateFormat('h:mm a').format(start);
    final endStr = DateFormat('h:mm a').format(end);
    final bufferEndStr = DateFormat('h:mm a').format(bufferEnd);

    return Container(
      margin: const EdgeInsets.only(bottom: 12),
      padding: const EdgeInsets.all(14),
      decoration: BoxDecoration(
        color: Colors.white,
        borderRadius: BorderRadius.circular(14),
        border: Border.all(color: Colors.grey.shade200),
        boxShadow: [BoxShadow(color: Colors.black.withValues(alpha: 0.02), blurRadius: 8, offset: const Offset(0, 2))],
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Row(
            mainAxisAlignment: MainAxisAlignment.spaceBetween,
            children: [
              Container(
                padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 4),
                decoration: BoxDecoration(color: AppColors.primaryLight.withValues(alpha: 0.3), borderRadius: BorderRadius.circular(8)),
                child: Text(
                  '$startStr - $endStr (${job.durationMinutes}m)',
                  style: const TextStyle(fontWeight: FontWeight.bold, fontSize: 12, color: AppColors.primary),
                ),
              ),
              Container(
                padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 3),
                decoration: BoxDecoration(
                  color: job.isActive ? Colors.blue.shade50 : (job.isDone ? Colors.green.shade50 : Colors.grey.shade100),
                  borderRadius: BorderRadius.circular(6),
                ),
                child: Text(
                  job.isDone ? 'Completed' : job.rawStatus.replaceAll('_', ' '),
                  style: TextStyle(
                    fontSize: 11,
                    fontWeight: FontWeight.w600,
                    color: job.isDone ? Colors.green.shade700 : (job.isActive ? Colors.blue.shade700 : AppColors.textLight),
                  ),
                ),
              ),
            ],
          ),
          const SizedBox(height: 8),
          Text(b.service?.name ?? 'Wash Service', style: const TextStyle(fontWeight: FontWeight.bold, fontSize: 15)),
          const SizedBox(height: 2),
          Text(
            '${job.customerName} · ${b.vehicle?.brand ?? ''} ${b.vehicle?.model ?? ''}',
            style: const TextStyle(fontSize: 13, color: AppColors.textDark),
          ),
          if (b.address != null) ...[
            const SizedBox(height: 2),
            Text(
              '${b.address!.addressLine}, ${b.address!.city}',
              style: const TextStyle(fontSize: 12, color: AppColors.textLight),
              maxLines: 1,
              overflow: TextOverflow.ellipsis,
            ),
          ],
          const SizedBox(height: 8),
          // 30-minute buffer visual indicator
          Container(
            padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 5),
            decoration: BoxDecoration(
              color: const Color(0xFFF1F5F9),
              borderRadius: BorderRadius.circular(6),
              border: Border.all(color: const Color(0xFFE2E8F0)),
            ),
            child: Row(
              children: [
                const Icon(Icons.shield_outlined, size: 14, color: Color(0xFF64748B)),
                const SizedBox(width: 6),
                Expanded(
                  child: Text(
                    '+30m buffer reserved until $bufferEndStr (next assignment protected)',
                    style: const TextStyle(fontSize: 11, color: Color(0xFF475569), fontWeight: FontWeight.w500),
                  ),
                ),
              ],
            ),
          ),
        ],
      ),
    );
  }
}

/// Ratings & Reviews screen displaying real customer feedback
class _RatingsView extends StatelessWidget {
  final PartnerProvider provider;
  const _RatingsView({required this.provider});

  @override
  Widget build(BuildContext context) {
    if (provider.isLoadingReviews) {
      return const Center(child: CircularProgressIndicator());
    }

    final reviews = provider.reviews;
    final rating = provider.rating;
    final count = provider.reviewCount;

    return RefreshIndicator(
      onRefresh: provider.fetchReviews,
      child: ListView(
        physics: const AlwaysScrollableScrollPhysics(),
        padding: const EdgeInsets.all(16),
        children: [
          // Rating Summary Banner
          Container(
            padding: const EdgeInsets.all(20),
            decoration: BoxDecoration(
              color: Colors.white,
              borderRadius: BorderRadius.circular(16),
              border: Border.all(color: Colors.grey.shade200),
              boxShadow: [BoxShadow(color: Colors.black.withValues(alpha: 0.03), blurRadius: 10, offset: const Offset(0, 3))],
            ),
            child: Column(
              children: [
                Text(
                  rating > 0 ? rating.toStringAsFixed(1) : 'New',
                  style: const TextStyle(fontSize: 42, fontWeight: FontWeight.w900, color: AppColors.primary),
                ),
                const SizedBox(height: 4),
                Row(
                  mainAxisAlignment: MainAxisAlignment.center,
                  children: List.generate(5, (index) {
                    final starVal = index + 1;
                    return Icon(
                      starVal <= rating.round() ? Icons.star : Icons.star_border,
                      color: Colors.amber,
                      size: 26,
                    );
                  }),
                ),
                const SizedBox(height: 8),
                Text(
                  count > 0 ? 'Based on $count customer review${count > 1 ? 's' : ''}' : 'No customer reviews yet',
                  style: const TextStyle(color: AppColors.textLight, fontSize: 13),
                ),
              ],
            ),
          ),
          const SizedBox(height: 18),
          const Text('Customer Feedback', style: TextStyle(fontWeight: FontWeight.bold, fontSize: 16)),
          const SizedBox(height: 10),
          if (reviews.isEmpty)
            Container(
              padding: const EdgeInsets.symmetric(vertical: 40, horizontal: 20),
              decoration: BoxDecoration(
                color: Colors.white,
                borderRadius: BorderRadius.circular(14),
                border: Border.all(color: Colors.grey.shade200),
              ),
              child: Column(
                children: [
                  Icon(Icons.rate_review_outlined, size: 48, color: Colors.grey.shade400),
                  const SizedBox(height: 12),
                  const Text(
                    'No reviews yet',
                    style: TextStyle(fontWeight: FontWeight.bold, fontSize: 15),
                  ),
                  const SizedBox(height: 4),
                  const Text(
                    'Complete assigned bookings to receive feedback and ratings from customers.',
                    textAlign: TextAlign.center,
                    style: TextStyle(fontSize: 12.5, color: AppColors.textLight),
                  ),
                ],
              ),
            )
          else
            ...reviews.map((r) => _buildReviewCard(r)),
        ],
      ),
    );
  }

  Widget _buildReviewCard(PartnerReviewItem r) {
    final when = DateFormat('d MMM yyyy').format(r.createdAt.toLocal());

    return Container(
      margin: const EdgeInsets.only(bottom: 12),
      padding: const EdgeInsets.all(16),
      decoration: BoxDecoration(
        color: Colors.white,
        borderRadius: BorderRadius.circular(14),
        border: Border.all(color: Colors.grey.shade200),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Row(
            mainAxisAlignment: MainAxisAlignment.spaceBetween,
            children: [
              Text(r.customerName, style: const TextStyle(fontWeight: FontWeight.bold, fontSize: 14)),
              Text(when, style: const TextStyle(color: AppColors.textLight, fontSize: 12)),
            ],
          ),
          const SizedBox(height: 4),
          Row(
            children: [
              ...List.generate(5, (index) {
                return Icon(
                  index < r.rating ? Icons.star : Icons.star_border,
                  color: Colors.amber,
                  size: 16,
                );
              }),
              const SizedBox(width: 8),
              Text(
                r.serviceName,
                style: const TextStyle(fontSize: 12, color: AppColors.textLight, fontWeight: FontWeight.w500),
              ),
            ],
          ),
          if (r.comment != null && r.comment!.trim().isNotEmpty) ...[
            const SizedBox(height: 8),
            Text(
              r.comment!,
              style: const TextStyle(fontSize: 13, color: AppColors.textDark),
            ),
          ],
        ],
      ),
    );
  }
}
