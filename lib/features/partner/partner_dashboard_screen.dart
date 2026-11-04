import 'dart:async';

import 'package:flutter/material.dart';
import 'package:intl/intl.dart';
import 'package:provider/provider.dart';
import 'package:url_launcher/url_launcher.dart';
import 'package:starq_app/app/theme/app_theme.dart';
import 'package:starq_app/core/widgets/starq_logo.dart';
import 'package:starq_app/features/auth/presentation/auth_provider.dart';
import 'package:starq_app/features/providers/partner_provider.dart';

/// Service-person (partner) app: availability, assigned jobs, step-by-step job flow, history.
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
    // New jobs are assigned by admin / auto-assign; poll so they show up without pull-to-refresh.
    _poll = Timer.periodic(const Duration(seconds: 30), (_) {
      if (mounted) context.read<PartnerProvider>().refreshAll();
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
      length: 2,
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
            IconButton(
              tooltip: 'Refresh',
              icon: const Icon(Icons.refresh),
              onPressed: provider.isLoading ? null : () => provider.refreshAll(),
            ),
            IconButton(tooltip: 'Log out', icon: const Icon(Icons.logout), onPressed: _logout),
          ],
          bottom: TabBar(
            labelColor: AppColors.primary,
            indicatorColor: AppColors.primary,
            unselectedLabelColor: AppColors.textLight,
            tabs: [
              Tab(text: 'My Jobs (${provider.activeJobs.length})'),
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
                  _JobsList(jobs: provider.activeJobs, emptyText: 'No active jobs right now.\nStay online to receive new jobs.', active: true),
                  _JobsList(jobs: provider.historyJobs, emptyText: 'No completed jobs yet.', active: false),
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
    final online = provider.status == 'AVAILABLE' || provider.status == 'BUSY';
    final busy = provider.status == 'BUSY' || provider.activeJobs.isNotEmpty;
    Color dot = online ? Colors.green : Colors.grey;
    if (busy) dot = Colors.orange;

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
                    Row(children: [
                      Icon(Icons.circle, size: 10, color: dot),
                      const SizedBox(width: 6),
                      Text(busy ? 'On a job' : (online ? 'Online – accepting jobs' : 'Offline'),
                          style: AppTextStyles.body.copyWith(fontSize: 12.5)),
                    ]),
                  ],
                ),
              ),
              Switch(
                value: online || busy,
                activeThumbColor: AppColors.primary,
                onChanged: (!provider.isActiveAccount || busy || provider.isUpdating)
                    ? null
                    : (val) async {
                        final ok = await provider.setStatus(val ? 'AVAILABLE' : 'OFFLINE');
                        if (!ok && context.mounted) {
                          ScaffoldMessenger.of(context).showSnackBar(
                            SnackBar(content: Text(provider.error ?? 'Could not update status')),
                          );
                        }
                      },
              ),
            ],
          ),
          if (!provider.isActiveAccount)
            const Padding(
              padding: EdgeInsets.only(top: 6),
              child: Text('Your account is deactivated. Please contact STARQ admin.',
                  style: TextStyle(color: Colors.red, fontSize: 12.5)),
            ),
          const SizedBox(height: 12),
          Row(
            children: [
              _stat('Today', '${provider.todayCompleted}', Icons.today),
              const SizedBox(width: 10),
              _stat('Earned today', '₹${provider.todayEarnings.toStringAsFixed(0)}', Icons.currency_rupee),
              const SizedBox(width: 10),
              _stat('Total jobs', '${provider.totalCompleted}', Icons.check_circle_outline),
            ],
          ),
          if (provider.locationWarning != null)
            Container(
              margin: const EdgeInsets.only(top: 10),
              padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 6),
              decoration: BoxDecoration(color: const Color(0xFFFFFBEB), borderRadius: BorderRadius.circular(10)),
              child: Row(children: [
                const Icon(Icons.location_off, color: Color(0xFF92400E), size: 18),
                const SizedBox(width: 8),
                Expanded(child: Text(provider.locationWarning!, style: const TextStyle(fontSize: 12.5, color: Color(0xFF92400E)))),
                TextButton(onPressed: provider.retryTracking, child: const Text('Retry')),
              ]),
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
              Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text(value, style: const TextStyle(fontWeight: FontWeight.w700, fontSize: 15)),
                  Text(label, style: const TextStyle(fontSize: 11, color: AppColors.textLight)),
                ],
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

class _ActiveJobCard extends StatelessWidget {
  final PartnerJob job;
  const _ActiveJobCard({required this.job});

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
                Text('₹${b.finalTotalAmount.toStringAsFixed(0)}',
                    style: const TextStyle(color: Colors.white, fontWeight: FontWeight.w700, fontSize: 16)),
              ],
            ),
          ),
          Padding(
            padding: const EdgeInsets.all(16),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                // progress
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
                _infoRow(Icons.person_outline, job.customerName,
                    trailing: job.customerPhone.isEmpty
                        ? null
                        : IconButton.filledTonal(
                            tooltip: 'Call customer',
                            icon: const Icon(Icons.call, size: 18),
                            onPressed: () => _launch(context, Uri(scheme: 'tel', path: job.customerPhone)),
                          )),
                _infoRow(Icons.location_on_outlined, addr != null ? '${addr.addressLine}, ${addr.city}' : 'Address not available',
                    trailing: addr == null
                        ? null
                        : IconButton.filledTonal(
                            tooltip: 'Navigate',
                            icon: const Icon(Icons.navigation_outlined, size: 18),
                            onPressed: () => _launch(
                              context,
                              Uri.parse('https://www.google.com/maps/dir/?api=1&destination=${addr.latitude},${addr.longitude}&travelmode=driving'),
                            ),
                          )),
                _infoRow(Icons.directions_car_outlined,
                    vehicle != null ? '${vehicle.brand} ${vehicle.model} · ${vehicle.registrationNumber}' : 'Vehicle details not available'),
                if (job.addons.isNotEmpty) _infoRow(Icons.add_circle_outline, 'Add-ons: ${job.addons.join(', ')}'),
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
                if (next != null)
                  SizedBox(
                    height: 50,
                    child: ElevatedButton.icon(
                      style: ElevatedButton.styleFrom(
                        backgroundColor: next.$1 == 'SERVICE_COMPLETED' ? Colors.green.shade700 : AppColors.primary,
                        shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(12)),
                      ),
                      onPressed: provider.isUpdating
                          ? null
                          : () async {
                              if (next.$1 == 'SERVICE_COMPLETED') {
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
                          ? const SizedBox(width: 18, height: 18, child: CircularProgressIndicator(strokeWidth: 2, color: Colors.white))
                          : Icon(next.$3, color: Colors.white),
                      label: Text(next.$2, style: const TextStyle(color: Colors.white, fontWeight: FontWeight.w700)),
                    ),
                  ),
              ],
            ),
          ),
        ],
      ),
    );
  }

  Future<void> _decline(BuildContext context, PartnerProvider provider, String bookingId) async {
    const reasons = ['Too far from me', 'Vehicle / equipment issue', 'Personal emergency', 'Other'];
    final reason = await showModalBottomSheet<String>(
      context: context,
      showDragHandle: true,
      builder: (ctx) => SafeArea(
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            const Padding(
              padding: EdgeInsets.fromLTRB(16, 0, 16, 8),
              child: Text('Why can\'t you take this job?', style: TextStyle(fontWeight: FontWeight.w700, fontSize: 16)),
            ),
            ...reasons.map((r) => ListTile(title: Text(r), onTap: () => Navigator.pop(ctx, r))),
            const SizedBox(height: 8),
          ],
        ),
      ),
    );
    if (reason == null || !context.mounted) return;
    final ok = await provider.rejectBooking(bookingId, reason);
    if (!context.mounted) return;
    ScaffoldMessenger.of(context).showSnackBar(SnackBar(
      content: Text(ok ? 'Job returned to admin for re-assignment' : (provider.error ?? 'Could not decline job')),
    ));
  }

  Widget _infoRow(IconData icon, String text, {Widget? trailing}) => Padding(
        padding: const EdgeInsets.only(bottom: 8),
        child: Row(
          children: [
            Icon(icon, size: 19, color: AppColors.textLight),
            const SizedBox(width: 10),
            Expanded(child: Text(text, style: const TextStyle(fontSize: 14, color: AppColors.textDark))),
            if (trailing != null) trailing,
          ],
        ),
      );
}

class _HistoryTile extends StatelessWidget {
  final PartnerJob job;
  const _HistoryTile({required this.job});

  @override
  Widget build(BuildContext context) {
    final b = job.booking;
    final done = job.isDone;
    return Card(
      elevation: 0,
      margin: const EdgeInsets.only(bottom: 10),
      shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(14), side: BorderSide(color: Colors.grey.shade200)),
      child: ListTile(
        leading: CircleAvatar(
          backgroundColor: (done ? Colors.green : Colors.grey).withValues(alpha: 0.12),
          child: Icon(done ? Icons.check : Icons.close, color: done ? Colors.green.shade700 : Colors.grey.shade700),
        ),
        title: Text(b.service?.name ?? 'Wash service', style: const TextStyle(fontWeight: FontWeight.w600)),
        subtitle: Text(
          '${job.customerName} · ${DateFormat('d MMM, h:mm a').format(b.scheduledDate.toLocal())}\n${b.address?.city ?? ''}',
        ),
        isThreeLine: true,
        trailing: Column(
          mainAxisAlignment: MainAxisAlignment.center,
          crossAxisAlignment: CrossAxisAlignment.end,
          children: [
            Text('₹${b.finalTotalAmount.toStringAsFixed(0)}', style: const TextStyle(fontWeight: FontWeight.w700)),
            Text(b.statusDisplay, style: const TextStyle(fontSize: 11, color: AppColors.textLight)),
          ],
        ),
      ),
    );
  }
}
