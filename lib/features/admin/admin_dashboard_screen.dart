import 'dart:typed_data';
import 'dart:async';

import 'package:flutter/material.dart';
import 'package:intl/intl.dart';
import 'package:provider/provider.dart';
import 'package:url_launcher/url_launcher.dart';
import 'package:share_plus/share_plus.dart';
import 'package:starq_app/core/utils/ist_date_time.dart';
import 'package:starq_app/app/theme/app_theme.dart';
import 'package:starq_app/core/widgets/starq_logo.dart';
import 'package:starq_app/features/auth/presentation/auth_provider.dart';
import 'package:starq_app/features/notifications/notification_bell.dart';
import 'package:starq_app/features/notifications/notification_provider.dart';
import 'package:starq_app/features/providers/admin_provider.dart';
import 'package:starq_app/features/support/complaint_model.dart';

final _money = NumberFormat.currency(locale: 'en_IN', symbol: '₹', decimalDigits: 0);
final _when = DateFormat('d MMM, h:mm a');

Color _statusColor(String s) {
  if (s == 'CONFIRMED' || s == 'ASSIGNMENT_PENDING') return Colors.orange.shade800;
  if (s.startsWith('PARTNER_') || s.startsWith('SERVICE_STARTED') || s == 'SERVICE_IN_PROGRESS') return Colors.blue.shade700;
  if (s == 'SERVICE_COMPLETED' || s == 'COMPLETED' || s == 'RESOLVED') return Colors.green.shade700;
  if (s.contains('CANCEL') || s.contains('FAIL') || s.contains('REFUND')) return Colors.red.shade700;
  if (s == 'OPEN') return Colors.orange.shade800;
  if (s == 'IN_PROGRESS') return Colors.blue.shade700;
  return Colors.grey.shade700;
}

Widget _chip(String label, Color color) => Container(
      padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 3),
      decoration: BoxDecoration(color: color.withValues(alpha: 0.12), borderRadius: BorderRadius.circular(20)),
      child: Text(label, style: TextStyle(color: color, fontSize: 11, fontWeight: FontWeight.w700)),
    );

Future<void> _call(BuildContext context, String phone) async {
  if (phone.isEmpty) return;
  try {
    await launchUrl(Uri(scheme: 'tel', path: phone), mode: LaunchMode.externalApplication);
  } catch (_) {
    if (context.mounted) {
      ScaffoldMessenger.of(context).showSnackBar(const SnackBar(content: Text('Could not start call')));
    }
  }
}

void _toast(BuildContext context, String? error, String success) {
  ScaffoldMessenger.of(context).showSnackBar(SnackBar(
    content: Text(error ?? success),
    backgroundColor: error == null ? null : Colors.red.shade700,
  ));
}

class AdminDashboardScreen extends StatefulWidget {
  const AdminDashboardScreen({super.key});

  @override
  State<AdminDashboardScreen> createState() => _AdminDashboardScreenState();
}

class _AdminDashboardScreenState extends State<AdminDashboardScreen> with SingleTickerProviderStateMixin {
  late final TabController _tabController;
  Timer? _poll;

  @override
  void initState() {
    super.initState();
    _tabController = TabController(length: 6, vsync: this);
    WidgetsBinding.instance.addPostFrameCallback((_) => context.read<AdminProvider>().refreshAll());
    _poll = Timer.periodic(const Duration(seconds: 45), (_) {
      if (!mounted) return;
      final p = context.read<AdminProvider>();
      p.fetchStats();
      p.fetchRequests();
      p.fetchBookings();
      p.fetchComplaints();
      context.read<NotificationProvider?>()?.refresh();
    });
  }

  @override
  void dispose() {
    _tabController.dispose();
    _poll?.cancel();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final p = context.watch<AdminProvider>();
    final reqCount = p.requests.length;
    final openComplaints = p.complaints.where((c) => c.status == "OPEN" || c.status == "IN_PROGRESS").length;
    final pendingApps = p.pendingApplicationsCount;

    return Scaffold(
      backgroundColor: const Color(0xFFF7F7F8),
      appBar: AppBar(
        backgroundColor: Colors.white,
        title: Row(
          mainAxisSize: MainAxisSize.min,
          children: [
            const StarqLogo(height: 24),
            const SizedBox(width: 8),
            Flexible(
              child: Text(
                "Admin",
                style: TextStyle(color: AppColors.primary, fontWeight: FontWeight.bold, fontSize: 18),
                overflow: TextOverflow.ellipsis,
              ),
            ),
          ],
        ),
        actions: [
          const NotificationBell(),
          IconButton(
            tooltip: "Refresh",
            icon: p.isLoading
                ? const SizedBox(width: 18, height: 18, child: CircularProgressIndicator(strokeWidth: 2))
                : const Icon(Icons.refresh),
            onPressed: p.isLoading ? null : p.refreshAll,
          ),
          IconButton(
            tooltip: "Log out",
            icon: const Icon(Icons.logout),
            onPressed: () => context.read<AuthProvider>().logout(),
          ),
        ],
        bottom: TabBar(
          controller: _tabController,
          isScrollable: true,
          tabAlignment: TabAlignment.start,
          labelColor: AppColors.primary,
          indicatorColor: AppColors.primary,
          unselectedLabelColor: AppColors.textLight,
          tabs: [
            const Tab(text: "Overview"),
            Tab(text: pendingApps > 0 ? "Applications ($pendingApps)" : "Applications"),
            Tab(text: reqCount > 0 ? "Requests ($reqCount)" : "Requests"),
            const Tab(text: "Bookings"),
            Tab(text: openComplaints > 0 ? "Complaints ($openComplaints)" : "Complaints"),
            const Tab(text: "Partners"),
          ],
        ),
      ),
      body: TabBarView(
        controller: _tabController,
        children: const [
          _OverviewTab(),
          _ApplicationsTab(),
          _RequestsTab(),
          _BookingsTab(),
          _ComplaintsTab(),
          _PartnersTab(),
        ],
      ),
    );
  }
}

// ───────────────────────── Overview ─────────────────────────
class _OverviewTab extends StatelessWidget {
  const _OverviewTab();

  @override
  Widget build(BuildContext context) {
    final p = context.watch<AdminProvider>();
    final s = p.stats;
    num n(String k) => (s[k] as num?) ?? 0;

    final tiles = [
      ('Booking requests', '${n('bookingRequests')}', Icons.inbox, Colors.orange.shade800, 'Waiting for a partner'),
      ('Open complaints', '${n('openComplaints')}', Icons.report_problem_outlined, Colors.red.shade700, 'Need a response'),
      ('Active jobs', '${n('activeJobs')}', Icons.local_car_wash, Colors.blue.shade700, 'Partner on the job'),
      ('Today\'s bookings', '${n('todayBookings')}', Icons.today, AppColors.primary, 'Created today'),
      ('Revenue today', _money.format(n('revenueToday')), Icons.currency_rupee, Colors.green.shade700, 'Captured payments'),
      ('Total revenue', _money.format(n('revenueTotal')), Icons.account_balance_wallet_outlined, Colors.green.shade700, 'All time'),
      ('Partners online', '${n('partnersAvailable')}/${n('partnersTotal')}', Icons.people_outline, Colors.teal.shade700, 'Available now'),
      ('Completed', '${n('completedJobs')}', Icons.check_circle_outline, Colors.green.shade700, 'All time'),
      ('Awaiting payment', '${n('pendingPayment')}', Icons.hourglass_bottom, Colors.grey.shade700, 'Checkout not finished'),
    ];

    return RefreshIndicator(
      onRefresh: p.refreshAll,
      child: ListView(
        padding: const EdgeInsets.all(16),
        children: [
          if (p.error != null)
            Container(
              margin: const EdgeInsets.only(bottom: 12),
              padding: const EdgeInsets.all(10),
              decoration: BoxDecoration(color: const Color(0xFFFEF2F2), borderRadius: BorderRadius.circular(10)),
              child: Text(p.error!, style: const TextStyle(color: Color(0xFF991B1B), fontSize: 12.5)),
            ),
          LayoutBuilder(builder: (ctx, c) {
            final cols = c.maxWidth > 700 ? 3 : 2;
            return GridView.count(
              crossAxisCount: cols,
              shrinkWrap: true,
              physics: const NeverScrollableScrollPhysics(),
              mainAxisSpacing: 10,
              crossAxisSpacing: 10,
              childAspectRatio: c.maxWidth < 360 ? 0.78 : 1.12,
              children: tiles
                  .map((t) => Container(
                        padding: const EdgeInsets.all(12),
                        decoration: BoxDecoration(color: Colors.white, borderRadius: BorderRadius.circular(14)),
                        child: Column(
                          crossAxisAlignment: CrossAxisAlignment.start,
                          mainAxisAlignment: MainAxisAlignment.spaceBetween,
                          children: [
                            Icon(t.$3, color: t.$4, size: 22),
                            FittedBox(
                              fit: BoxFit.scaleDown,
                              alignment: Alignment.centerLeft,
                              child: Text(t.$2, style: const TextStyle(fontSize: 22, fontWeight: FontWeight.w800)),
                            ),
                            Text(t.$1, style: const TextStyle(fontWeight: FontWeight.w600, fontSize: 12.5)),
                            Text(t.$5, style: const TextStyle(fontSize: 10.5, color: AppColors.textLight)),
                          ],
                        ),
                      ))
                  .toList(),
            );
          }),
          const SizedBox(height: 18),
          Text('Latest requests', style: AppTextStyles.subheading.copyWith(fontSize: 16)),
          const SizedBox(height: 8),
          if (p.requests.isEmpty)
            Text('No pending requests 👍', style: AppTextStyles.body)
          else
            ...p.requests.take(3).map((b) => _BookingCard(b: b)),
          const SizedBox(height: 14),
          Text('Latest complaints', style: AppTextStyles.subheading.copyWith(fontSize: 16)),
          const SizedBox(height: 8),
          if (p.complaints.where((c) => c.status == 'OPEN').isEmpty)
            Text('No open complaints 👍', style: AppTextStyles.body)
          else
            ...p.complaints.where((c) => c.status == 'OPEN').take(3).map((c) => _ComplaintCard(c: c)),
        ],
      ),
    );
  }
}

// ───────────────────────── Requests ─────────────────────────
class _RequestsTab extends StatelessWidget {
  const _RequestsTab();

  Widget _buildPriorityCategory({
    required BuildContext context,
    required String title,
    required String subtitle,
    required int count,
    required Color bgColor,
    required Color borderColor,
    required Color titleColor,
    required Color iconColor,
    required IconData icon,
    required List<AdminBooking> items,
  }) {
    if (items.isEmpty) return const SizedBox.shrink();
    return Container(
      margin: const EdgeInsets.only(bottom: 14),
      padding: const EdgeInsets.all(14),
      decoration: BoxDecoration(
        color: bgColor,
        borderRadius: BorderRadius.circular(12),
        border: Border.all(color: borderColor),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Row(
            children: [
              Icon(icon, color: iconColor, size: 22),
              const SizedBox(width: 8),
              Expanded(
                child: Text(
                  '$title ($count)',
                  style: TextStyle(fontWeight: FontWeight.bold, fontSize: 14.5, color: titleColor),
                ),
              ),
            ],
          ),
          const SizedBox(height: 4),
          Text(subtitle, style: TextStyle(fontSize: 12, color: titleColor.withValues(alpha: 0.85))),
          const SizedBox(height: 10),
          ...items.map((u) => Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text(u.timeRemainingText, style: TextStyle(fontSize: 12, fontWeight: FontWeight.bold, color: titleColor)),
                  const SizedBox(height: 4),
                  _BookingCard(b: u),
                ],
              )),
        ],
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    final p = context.watch<AdminProvider>();
    final overdueRequests = p.overdueRequests;
    final urgentRed = p.urgentRedRequests;
    final attentionYellow = p.attentionYellowRequests;
    final normalGreen = p.normalGreenRequests;

    return RefreshIndicator(
      onRefresh: p.refreshAll,
      child: p.requests.isEmpty
          ? ListView(children: [
              const SizedBox(height: 90),
              Icon(Icons.inbox_outlined, size: 56, color: Colors.grey.shade400),
              const SizedBox(height: 10),
              Text('No booking requests waiting for a partner.', textAlign: TextAlign.center, style: AppTextStyles.body),
            ])
          : ListView(
              padding: const EdgeInsets.all(16),
              children: [
                // 1. OVERDUE — ACTION REQUIRED
                _buildPriorityCategory(
                  context: context,
                  title: 'OVERDUE / ACTION REQUIRED',
                  subtitle: 'These bookings have already passed their scheduled start time and remain unassigned:',
                  count: overdueRequests.length,
                  bgColor: const Color(0xFFFFF1F2),
                  borderColor: const Color(0xFFF43F5E),
                  titleColor: const Color(0xFF9F1239),
                  iconColor: const Color(0xFFE11D48),
                  icon: Icons.error_outline,
                  items: overdueRequests,
                ),

                // 2. RED — URGENT (<= 24h)
                _buildPriorityCategory(
                  context: context,
                  title: 'URGENT — 24h or Less Remaining',
                  subtitle: 'Immediate partner assignment required for today / tomorrow:',
                  count: urgentRed.length,
                  bgColor: const Color(0xFFFEF2F2),
                  borderColor: const Color(0xFFFCA5A5),
                  titleColor: const Color(0xFF991B1B),
                  iconColor: const Color(0xFFDC2626),
                  icon: Icons.warning_amber_rounded,
                  items: urgentRed,
                ),

                // 3. YELLOW — ATTENTION (24h - 48h)
                _buildPriorityCategory(
                  context: context,
                  title: 'ATTENTION — 24h to 48h Remaining',
                  subtitle: 'Upcoming bookings that require partner scheduling soon:',
                  count: attentionYellow.length,
                  bgColor: const Color(0xFFFFFBEB),
                  borderColor: const Color(0xFFFCD34D),
                  titleColor: const Color(0xFF92400E),
                  iconColor: const Color(0xFFD97706),
                  icon: Icons.access_time_rounded,
                  items: attentionYellow,
                ),

                // 4. GREEN — NORMAL (49h+)
                _buildPriorityCategory(
                  context: context,
                  title: 'NORMAL — 49h+ Remaining',
                  subtitle: 'Advance bookings scheduled for normal routine allocation:',
                  count: normalGreen.length,
                  bgColor: const Color(0xFFF0FDF4),
                  borderColor: const Color(0xFF86EFAC),
                  titleColor: const Color(0xFF166534),
                  iconColor: const Color(0xFF16A34A),
                  icon: Icons.check_circle_outline,
                  items: normalGreen,
                ),

              ],
            ),
    );
  }
}

// ───────────────────────── Bookings ─────────────────────────
class _BookingsTab extends StatelessWidget {
  const _BookingsTab();

  static const _filters = [
    ('', 'All'),
    ('requests', 'Needs partner'),
    ('active', 'Active'),
    ('completed', 'Completed'),
    ('PENDING_PAYMENT', 'Unpaid'),
    ('cancelled', 'Cancelled'),
    ('payment-review', 'Payment review'),
  ];

  @override
  Widget build(BuildContext context) {
    final p = context.watch<AdminProvider>();
    return Column(
      children: [
        SizedBox(
          height: 52,
          child: ListView(
            scrollDirection: Axis.horizontal,
            padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 8),
            children: _filters
                .map((f) => Padding(
                      padding: const EdgeInsets.only(right: 8),
                      child: ChoiceChip(
                        label: Text(f.$2),
                        selected: p.bookingFilter == f.$1,
                        onSelected: (_) => p.fetchBookings(filter: f.$1),
                      ),
                    ))
                .toList(),
          ),
        ),
        Expanded(
          child: RefreshIndicator(
            onRefresh: () => p.fetchBookings(),
            child: p.bookings.isEmpty
                ? ListView(children: [
                    const SizedBox(height: 80),
                    Text('No bookings found.', textAlign: TextAlign.center, style: AppTextStyles.body),
                  ])
                : ListView.builder(
                    padding: const EdgeInsets.fromLTRB(16, 0, 16, 16),
                    itemCount: p.bookings.length,
                    itemBuilder: (_, i) => _BookingCard(b: p.bookings[i]),
                  ),
          ),
        ),
      ],
    );
  }
}

class _BookingCard extends StatelessWidget {
  final AdminBooking b;
  const _BookingCard({required this.b});

  @override
  Widget build(BuildContext context) {
    final bk = b.booking;
    return Card(
      elevation: 0,
      margin: const EdgeInsets.only(bottom: 10),
      shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(14)),
      child: InkWell(
        borderRadius: BorderRadius.circular(14),
        onTap: () => showBookingDetailsSheet(context, b),
        child: Padding(
          padding: const EdgeInsets.all(14),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Row(
                children: [
                  Expanded(
                    child: Text('${bk.service?.name ?? 'Wash'} · ${bk.bookingNumber}',
                        style: const TextStyle(fontWeight: FontWeight.w700, fontSize: 14.5), overflow: TextOverflow.ellipsis),
                  ),
                  _chip(b.statusLabel, _statusColor(b.rawStatus)),
                ],
              ),
              const SizedBox(height: 6),
              Text('${b.customerName}${b.customerPhone.isNotEmpty ? ' · ${b.customerPhone}' : ''}',
                  style: AppTextStyles.body.copyWith(color: AppColors.textDark, fontSize: 13)),
              Text('${_when.format(bk.scheduledDate.toLocal())} · ${bk.address?.city ?? ''}',
                  style: AppTextStyles.body.copyWith(fontSize: 12.5)),
              const SizedBox(height: 6),
              Row(
                children: [
                  Text(_money.format(bk.finalTotalAmount), style: const TextStyle(fontWeight: FontWeight.w700)),
                  const SizedBox(width: 8),
                  _chip(b.paymentLabel, _paymentColor(b.paymentLabel)),
                  const Spacer(),
                  if (b.partnerName != null)
                    Flexible(
                      child: Text('👷 ${b.partnerName}', style: AppTextStyles.body.copyWith(fontSize: 12.5), overflow: TextOverflow.ellipsis),
                    ),
                ],
              ),
              if (b.nextStep.isNotEmpty) ...[
                const SizedBox(height: 8),
                Text(b.nextStep, style: const TextStyle(fontSize: 12.5, color: AppColors.textDark)),
              ],
              if (b.actions.isNotEmpty && b.actions.first != 'CANCEL') ...[
                const SizedBox(height: 10),
                SizedBox(
                  width: double.infinity,
                  child: OutlinedButton.icon(
                    icon: Icon(_actionIcon(b.actions.first), color: AppColors.primary),
                    label: Text(_actionLabel(b.actions.first),
                        style: const TextStyle(color: AppColors.primary, fontWeight: FontWeight.w600)),
                    onPressed: () => _runAction(context, b, b.actions.first),
                  ),
                ),
              ],
            ],
          ),
        ),
      ),
    );
  }
}

String _actionLabel(String action) => switch (action) {
      'ASSIGN' => 'Assign service partner',
      'REASSIGN' => 'Reassign partner',
      'RESCHEDULE' => 'Reschedule',
      'COMPLETE' => 'Mark wash complete',
      'CLOSE' => 'Close booking',
      'REFUND' => 'Open refund',
      _ => 'Cancel booking',
    };

IconData _actionIcon(String action) => switch (action) {
      'ASSIGN' => Icons.person_add_alt_1,
      'REASSIGN' => Icons.swap_horiz,
      'RESCHEDULE' => Icons.edit_calendar,
      'COMPLETE' || 'CLOSE' => Icons.check_circle_outline,
      'REFUND' => Icons.currency_exchange,
      _ => Icons.cancel_outlined,
    };

Color _paymentColor(String label) => switch (label) {
      'Paid' => Colors.green.shade700,
      'Refunded' => Colors.blue.shade700,
      'Refund due' || 'Payment review' => Colors.orange.shade800,
      'Payment failed' => Colors.red.shade700,
      _ => Colors.grey.shade700,
    };

Future<bool> _confirm(BuildContext context, String title, String text, String action) async =>
    await showDialog<bool>(
      context: context,
      builder: (dctx) => AlertDialog(
        title: Text(title),
        content: Text(text),
        actions: [
          TextButton(onPressed: () => Navigator.pop(dctx, false), child: const Text('Go back')),
          TextButton(onPressed: () => Navigator.pop(dctx, true), child: Text(action)),
        ],
      ),
    ) ??
    false;

/// Runs one admin action on a booking. The same buttons and wording are used on cards and in details.
Future<void> _runAction(BuildContext cardContext, AdminBooking b, String action) async {
  // The list refreshes in the background and may drop the card while a picker is open.
  final context = Navigator.of(cardContext).context;
  final p = context.read<AdminProvider>();
  switch (action) {
    case 'ASSIGN' || 'REASSIGN':
      return showAssignDialog(context, b);
    case 'REFUND':
      return showBookingDetailsSheet(context, b);
    case 'RESCHEDULE':
      final now = IstDateTime.nowIst;
      final today = DateTime(now.year, now.month, now.day);
      final current = IstDateTime.toIst(b.booking.scheduledDate);
      final day = DateTime(current.year, current.month, current.day);
      final date = await showDatePicker(
        context: context,
        helpText: 'New date',
        initialDate: day.isBefore(today) ? today : day,
        firstDate: today,
        lastDate: today.add(const Duration(days: 90)),
      );
      if (date == null || !context.mounted) return;
      final time = await showTimePicker(
        context: context,
        helpText: 'New time (India)',
        initialTime: TimeOfDay(hour: current.hour, minute: current.minute),
      );
      if (time == null || !context.mounted) return;
      final when = DateTime.utc(date.year, date.month, date.day, time.hour, time.minute).subtract(IstDateTime.istOffset);
      final error = await p.rescheduleBooking(b.id, when);
      if (context.mounted) _toast(context, error, 'Booking rescheduled. The customer has been told.');
    case 'COMPLETE' || 'CLOSE':
      final finishing = action == 'COMPLETE';
      if (!await _confirm(
        context,
        finishing ? 'Mark this wash complete?' : 'Close this booking?',
        finishing
            ? 'Use this only when the partner cannot finish the job in their app. The photo check is skipped and the customer is told the wash is done.'
            : 'The wash is done and nothing more is needed. The customer can still rate it.',
        finishing ? 'Mark complete' : 'Close booking',
      )) {
        return;
      }
      final error = await p.completeBooking(b.id);
      if (context.mounted) _toast(context, error, finishing ? 'Wash marked complete' : 'Booking closed');
    case 'CANCEL':
      if (!await _confirm(
        context,
        'Cancel booking?',
        b.paymentLabel == 'Paid'
            ? 'The customer has paid. The booking will move to Refund due. Refund it in Razorpay, then record the refund ID here.'
            : 'This booking will be cancelled.',
        'Cancel booking',
      )) {
        return;
      }
      final error = await p.cancelBooking(b.id);
      if (context.mounted) _toast(context, error, 'Booking cancelled');
  }
}

/// Opens a booking that is not on the current list, for example from a notification.
Future<void> showBookingDetailsById(BuildContext context, String bookingId) async {
  final p = context.read<AdminProvider>();
  final details = await p.fetchBookingDetails(bookingId);
  if (!context.mounted) return;
  if (details == null) return _toast(context, p.error ?? 'Could not open this booking', '');
  await showBookingDetailsSheet(context, AdminBooking.fromJson(details));
}

Future<void> showAssignDialog(BuildContext context, AdminBooking b) async {
  final p = context.read<AdminProvider>();
  await p.fetchPartners(bookingId: b.id);
  if (!context.mounted) return;
  final partners = p.partners.where((x) => x.id != b.partnerId).toList()
    ..sort((a, c) => (a.assignable ? 0 : 1).compareTo(c.assignable ? 0 : 1));

  final chosen = await showModalBottomSheet<AdminPartner>(
    context: context,
    showDragHandle: true,
    builder: (ctx) => SafeArea(
      child: partners.isEmpty
          ? const Padding(
              padding: EdgeInsets.all(24),
              child: Text('No partners registered. Add one from the Partners tab.'),
            )
          : ListView(
              shrinkWrap: true,
              children: [
                Padding(
                  padding: const EdgeInsets.fromLTRB(16, 0, 16, 8),
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Text('Select a service partner', style: AppTextStyles.subheading.copyWith(fontSize: 16)),
                      const SizedBox(height: 2),
                      Text(
                        'Booking: ${b.booking.bookingNumber} (${b.booking.scheduledTimeSlot})',
                        style: AppTextStyles.body.copyWith(fontSize: 12, color: AppColors.textLight),
                      ),
                    ],
                  ),
                ),
                ...partners.map((x) {
                  final isAvail = x.assignable;
                  return ListTile(
                    enabled: isAvail,
                    leading: CircleAvatar(
                      backgroundColor: (isAvail ? Colors.green : Colors.orange).withValues(alpha: 0.15),
                      child: Icon(Icons.person, color: isAvail ? Colors.green.shade700 : Colors.orange.shade800),
                    ),
                    title: Text(
                      x.name,
                      style: TextStyle(
                        fontWeight: FontWeight.w600,
                        color: isAvail ? AppColors.textDark : AppColors.textLight,
                      ),
                    ),
                    subtitle: Text(
                      isAvail
                          ? [
                              if ((x.serviceArea ?? '').isNotEmpty) x.serviceArea!,
                              if (!x.coversArea) 'Outside their area',
                              '${x.completedJobs} jobs',
                              if (x.status == 'OFFLINE') 'Offline, call to check',
                            ].join(' · ')
                          : (x.conflictReason ?? 'Unavailable for this time slot'),
                      style: TextStyle(
                        fontSize: 12,
                        color: isAvail ? AppColors.textLight : Colors.red.shade700,
                      ),
                    ),
                    trailing: isAvail
                        ? Container(
                            padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 4),
                            decoration: BoxDecoration(
                              color: Colors.green.shade50,
                              borderRadius: BorderRadius.circular(6),
                              border: Border.all(color: Colors.green.shade300),
                            ),
                            child: Text(
                              'Available',
                              style: TextStyle(fontSize: 11, fontWeight: FontWeight.bold, color: Colors.green.shade800),
                            ),
                          )
                        : Container(
                            padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 4),
                            decoration: BoxDecoration(
                              color: Colors.red.shade50,
                              borderRadius: BorderRadius.circular(6),
                              border: Border.all(color: Colors.red.shade300),
                            ),
                            child: Text(
                              'Conflict',
                              style: TextStyle(fontSize: 11, fontWeight: FontWeight.bold, color: Colors.red.shade800),
                            ),
                          ),
                    onTap: isAvail ? () => Navigator.pop(ctx, x) : null,
                  );
                }),
                const SizedBox(height: 8),
              ],
            ),
    ),
  );
  if (chosen == null || !context.mounted) return;
  final err = await p.assignPartner(b.id, chosen.id, reassign: b.canReassign);
  if (context.mounted) _toast(context, err, '${chosen.name} assigned to ${b.booking.bookingNumber}');
}


Color _partnerColor(String s) =>
    s == 'AVAILABLE' ? Colors.green.shade700 : (s == 'BUSY' ? Colors.orange.shade800 : Colors.grey.shade600);

Future<void> showBookingDetailsSheet(BuildContext cardContext, AdminBooking b) async {
  final context = Navigator.of(cardContext).context;
  final p = context.read<AdminProvider>();
  final bk = b.booking;
  final detailsFuture = p.fetchBookingDetails(b.id); // fetch once, not on every sheet rebuild
  await showModalBottomSheet(
    context: context,
    isScrollControlled: true,
    showDragHandle: true,
    builder: (ctx) => DraggableScrollableSheet(
      expand: false,
      initialChildSize: 0.75,
      maxChildSize: 0.95,
      builder: (ctx, scroll) => FutureBuilder<Map<String, dynamic>?>(
        future: detailsFuture,
        builder: (ctx, snap) {
          final d = snap.data;
          final history = (d?['history'] as List?) ?? const [];
          final complaints = (d?['complaints'] as List?) ?? const [];
          final payments = (d?['payments'] as List?)?.whereType<Map>() ?? const <Map>[];
          return ListView(
            controller: scroll,
            padding: const EdgeInsets.fromLTRB(20, 0, 20, 24),
            children: [
              Row(children: [
                Expanded(child: Text(bk.service?.name ?? 'Wash', style: AppTextStyles.subheading)),
                _chip(b.statusLabel, _statusColor(b.rawStatus)),
              ]),
              Text(bk.bookingNumber, style: AppTextStyles.body),
              if (b.nextStep.isNotEmpty) ...[
                const SizedBox(height: 6),
                Text(b.nextStep, style: const TextStyle(fontWeight: FontWeight.w600)),
              ],
              const Divider(height: 24),
              _kv('Customer', b.customerName, action: b.customerPhone.isEmpty ? null : () => _call(ctx, b.customerPhone)),
              _kv('Phone', b.customerPhone.isEmpty ? '—' : b.customerPhone),
              _kv('Email', b.customerEmail),
              _kv('Scheduled', _when.format(bk.scheduledDate.toLocal())),
              _kv('Address', bk.address != null ? bk.address!.fullAddress : '—'),
              _kv('Vehicle', bk.vehicle != null ? '${bk.vehicle!.brand} ${bk.vehicle!.model} · ${bk.vehicle!.registrationNumber}' : '—'),
              if (b.addons.isNotEmpty) _kv('Add-ons', b.addons.join(', ')),
              _kv('Amount', _money.format(bk.finalTotalAmount)),
              _kv('Payment', b.paymentLabel),
              if (d?['paymentReviewReason'] case final String reason)
                _kv('Payment review', reason),
              for (final payment in payments) ...[
                if (payment['providerOrderId'] case final String order)
                  _kv('Order ID', order),
                if (payment['providerPaymentId'] case final String charge)
                  _kv('Payment ID', charge),
                if (payment['providerRefundId'] case final String refund)
                  _kv('Refund ID', refund),
                if (payment['status'] == 'captured') ...[
                  if (payment['reconciliationReason'] case final String reason)
                    _kv('Payment review', reason),
                  if (payment['id'] is String && payment['providerPaymentId'] is String &&
                      (['REFUND_PENDING', 'CANCELLED', 'PENDING_PAYMENT', 'PAYMENT_FAILED', 'PAYMENT_PROCESSING'].contains(d?['status']) ||
                          payment['reconciliationReason'] != null))
                    OutlinedButton(
                      onPressed: () async {
                        var refundId = '';
                        final enteredId = await showDialog<String>(
                          context: ctx,
                          builder: (dialog) => AlertDialog(
                            title: const Text('Record processed refund'),
                            content: TextField(
                              decoration: const InputDecoration(
                                labelText: 'Razorpay refund ID',
                                helperText: 'Copy from the processed refund in Razorpay.',
                              ),
                              onChanged: (value) => refundId = value.trim(),
                            ),
                            actions: [
                              TextButton(onPressed: () => Navigator.pop(dialog), child: const Text('Cancel')),
                              TextButton(onPressed: () => Navigator.pop(dialog, refundId), child: const Text('Verify and record')),
                            ],
                          ),
                        );
                        if (enteredId == null || !ctx.mounted) return;
                        Navigator.pop(ctx);
                        final error = await p.completeRefund(b.id, payment['id'] as String, enteredId);
                        if (context.mounted) _toast(context, error, 'Refund recorded');
                      },
                      child: const Text('Record processed refund'),
                    ),
                ],
              ],
              _kv('Partner', b.partnerName ?? 'Not assigned',
                  action: (b.partnerPhone ?? '').isEmpty ? null : () => _call(ctx, b.partnerPhone!)),
              const SizedBox(height: 12),
              Wrap(spacing: 8, runSpacing: 8, children: [
                for (final (i, action) in b.actions.where((a) => a != 'REFUND').indexed)
                  i == 0 && action != 'CANCEL'
                      ? ElevatedButton.icon(
                          style: ElevatedButton.styleFrom(minimumSize: const Size(0, 44)),
                          onPressed: () {
                            Navigator.pop(ctx);
                            _runAction(context, b, action);
                          },
                          icon: Icon(_actionIcon(action), color: Colors.white),
                          label: Text(_actionLabel(action)),
                        )
                      : OutlinedButton.icon(
                          style: OutlinedButton.styleFrom(
                            minimumSize: const Size(0, 44),
                            foregroundColor: action == 'CANCEL' ? Colors.red : null,
                          ),
                          onPressed: () {
                            Navigator.pop(ctx);
                            _runAction(context, b, action);
                          },
                          icon: Icon(_actionIcon(action)),
                          label: Text(_actionLabel(action)),
                        ),
              ]),
              const SizedBox(height: 18),
              Text('Status history', style: AppTextStyles.subheading.copyWith(fontSize: 15)),
              const SizedBox(height: 6),
              if (snap.connectionState == ConnectionState.waiting)
                const LinearProgressIndicator(minHeight: 2)
              else if (history.isEmpty)
                Text('—', style: AppTextStyles.body)
              else
                ...history.whereType<Map>().map((h) {
                  final t = DateTime.tryParse(h['createdAt']?.toString() ?? '');
                  return ListTile(
                    dense: true,
                    contentPadding: EdgeInsets.zero,
                    leading: Icon(Icons.circle, size: 10, color: _statusColor(h['status']?.toString() ?? '')),
                    title: Text(h['status']?.toString().replaceAll('_', ' ') ?? ''),
                    subtitle: Text([
                      if (t != null) _when.format(t.toLocal()),
                      if ((h['notes']?.toString() ?? '').isNotEmpty) h['notes'].toString(),
                    ].join(' · ')),
                  );
                }),
              if (complaints.isNotEmpty) ...[
                const SizedBox(height: 12),
                Text('Complaints on this booking', style: AppTextStyles.subheading.copyWith(fontSize: 15)),
                ...complaints.whereType<Map>().map((c) => ListTile(
                      dense: true,
                      contentPadding: EdgeInsets.zero,
                      leading: const Icon(Icons.report_problem_outlined, color: Colors.red),
                      title: Text(c['subject']?.toString() ?? ''),
                      subtitle: Text(complaintStatusLabel(c['status']?.toString() ?? '')),
                    )),
              ],
            ],
          );
        },
      ),
    ),
  );
}

Widget _kv(String k, String v, {VoidCallback? action}) => Padding(
      padding: const EdgeInsets.only(bottom: 8),
      child: Row(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          SizedBox(width: 92, child: Text(k, style: const TextStyle(color: AppColors.textLight, fontSize: 13))),
          Expanded(child: Text(v.isEmpty ? '—' : v, style: const TextStyle(fontSize: 13.5, color: AppColors.textDark))),
          if (action != null)
            InkWell(onTap: action, child: const Padding(padding: EdgeInsets.only(left: 6), child: Icon(Icons.call, size: 18, color: AppColors.primary))),
        ],
      ),
    );

// ───────────────────────── Complaints ─────────────────────────
class _ComplaintsTab extends StatelessWidget {
  const _ComplaintsTab();

  static const _filters = [('', 'All'), ('OPEN', 'Open'), ('IN_PROGRESS', 'In progress'), ('RESOLVED', 'Resolved'), ('CLOSED', 'Closed')];

  @override
  Widget build(BuildContext context) {
    final p = context.watch<AdminProvider>();
    return Column(
      children: [
        SizedBox(
          height: 52,
          child: ListView(
            scrollDirection: Axis.horizontal,
            padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 8),
            children: _filters
                .map((f) => Padding(
                      padding: const EdgeInsets.only(right: 8),
                      child: ChoiceChip(
                        label: Text(f.$2),
                        selected: p.complaintFilter == f.$1,
                        onSelected: (_) => p.fetchComplaints(filter: f.$1),
                      ),
                    ))
                .toList(),
          ),
        ),
        Expanded(
          child: RefreshIndicator(
            onRefresh: () => p.fetchComplaints(),
            child: p.complaints.isEmpty
                ? ListView(children: [
                    const SizedBox(height: 80),
                    Text('No complaints here.', textAlign: TextAlign.center, style: AppTextStyles.body),
                  ])
                : ListView.builder(
                    padding: const EdgeInsets.fromLTRB(16, 0, 16, 16),
                    itemCount: p.complaints.length,
                    itemBuilder: (_, i) => _ComplaintCard(c: p.complaints[i]),
                  ),
          ),
        ),
      ],
    );
  }
}

class _ComplaintCard extends StatelessWidget {
  final Complaint c;
  const _ComplaintCard({required this.c});

  @override
  Widget build(BuildContext context) {
    return Card(
      elevation: 0,
      margin: const EdgeInsets.only(bottom: 10),
      shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(14)),
      child: InkWell(
        borderRadius: BorderRadius.circular(14),
        onTap: () => _showComplaintSheet(context, c),
        child: Padding(
          padding: const EdgeInsets.all(14),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Row(children: [
                Expanded(child: Text(c.subject, style: const TextStyle(fontWeight: FontWeight.w700), overflow: TextOverflow.ellipsis)),
                _chip(complaintStatusLabel(c.status), _statusColor(c.status)),
              ]),
              const SizedBox(height: 4),
              Text('${complaintCategoryLabels[c.category] ?? c.category} · #${c.shortId} · ${_when.format(c.createdAt.toLocal())}',
                  style: AppTextStyles.body.copyWith(fontSize: 12)),
              const SizedBox(height: 6),
              Text(c.description, maxLines: 2, overflow: TextOverflow.ellipsis, style: const TextStyle(fontSize: 13.5)),
              const SizedBox(height: 6),
              Text('${c.customerName ?? 'Customer'}${c.customerPhone != null ? ' · ${c.customerPhone}' : ''}',
                  style: AppTextStyles.body.copyWith(fontSize: 12.5)),
            ],
          ),
        ),
      ),
    );
  }
}

Future<void> _showComplaintSheet(BuildContext context, Complaint c) async {
  final p = context.read<AdminProvider>();
  final notes = TextEditingController(text: c.adminNotes ?? '');
  String status = c.status;
  await showModalBottomSheet(
    context: context,
    isScrollControlled: true,
    showDragHandle: true,
    builder: (ctx) => Padding(
      padding: EdgeInsets.only(bottom: MediaQuery.of(ctx).viewInsets.bottom),
      child: StatefulBuilder(
        builder: (ctx, setSt) => SingleChildScrollView(
          padding: const EdgeInsets.fromLTRB(20, 0, 20, 24),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Text(c.subject, style: AppTextStyles.subheading),
              const SizedBox(height: 4),
              Text('${complaintCategoryLabels[c.category] ?? c.category} · #${c.shortId}', style: AppTextStyles.body),
              const SizedBox(height: 12),
              Text(c.description, style: const TextStyle(fontSize: 14, height: 1.4)),
              const Divider(height: 24),
              _kv('Customer', c.customerName ?? '—',
                  action: (c.customerPhone ?? '').isEmpty ? null : () => _call(ctx, c.customerPhone!)),
              _kv('Phone', c.customerPhone ?? '—'),
              _kv('Email', c.customerEmail ?? '—'),
              if (c.bookingId != null) _kv('Booking', '#${c.bookingId!.substring(0, 8).toUpperCase()} · ${(c.bookingStatus ?? '').replaceAll('_', ' ')}'),
              if (c.partnerName != null) _kv('Partner', c.partnerName!),
              const SizedBox(height: 10),
              Text('Status', style: AppTextStyles.body.copyWith(fontWeight: FontWeight.w600)),
              const SizedBox(height: 6),
              Wrap(
                spacing: 8,
                children: ['OPEN', 'IN_PROGRESS', 'RESOLVED', 'CLOSED']
                    .map((s) => ChoiceChip(
                          label: Text(complaintStatusLabel(s)),
                          selected: status == s,
                          onSelected: (_) => setSt(() => status = s),
                        ))
                    .toList(),
              ),
              const SizedBox(height: 12),
              TextField(
                controller: notes,
                maxLines: 3,
                decoration: const InputDecoration(labelText: 'Reply / internal note (customer can see this)', alignLabelWithHint: true),
              ),
              const SizedBox(height: 14),
              ElevatedButton(
                onPressed: () async {
                  final err = await p.updateComplaint(c.id, status: status, adminNotes: notes.text.trim());
                  if (ctx.mounted) Navigator.pop(ctx);
                  if (context.mounted) _toast(context, err, 'Complaint updated');
                },
                child: const Text('Save'),
              ),
            ],
          ),
        ),
      ),
    ),
  );
  // Controllers are left to GC: disposing right after the sheet closes can crash
  // while the closing animation still renders the TextField.
}

// ───────────────────────── Partners ─────────────────────────
class _PartnersTab extends StatelessWidget {
  const _PartnersTab();

  @override
  Widget build(BuildContext context) {
    final p = context.watch<AdminProvider>();
    return Scaffold(
      backgroundColor: Colors.transparent,
      floatingActionButton: FloatingActionButton.extended(
        backgroundColor: AppColors.primary,
        onPressed: () => _showAddPartner(context),
        icon: const Icon(Icons.person_add, color: Colors.white),
        label: const Text('Add partner', style: TextStyle(color: Colors.white)),
      ),
      body: RefreshIndicator(
        onRefresh: () => p.fetchPartners(),
        child: p.partners.isEmpty
            ? ListView(children: [
                const SizedBox(height: 80),
                Text('No service partners yet.\nTap "Add partner" to create one.', textAlign: TextAlign.center, style: AppTextStyles.body),
              ])
            : ListView.builder(
                padding: const EdgeInsets.fromLTRB(16, 16, 16, 90),
                itemCount: p.partners.length,
                itemBuilder: (_, i) {
                  final x = p.partners[i];
                  return Card(
                    elevation: 0,
                    margin: const EdgeInsets.only(bottom: 10),
                    shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(14)),
                    child: ListTile(
                      leading: CircleAvatar(
                        backgroundColor: _partnerColor(x.status).withValues(alpha: 0.15),
                        child: Icon(Icons.person, color: _partnerColor(x.status)),
                      ),
                      title: Text(x.name, style: const TextStyle(fontWeight: FontWeight.w600)),
                      subtitle: Text([
                        x.phone,
                        if (x.serviceArea != null && x.serviceArea!.isNotEmpty) x.serviceArea!,
                        '${x.completedJobs} jobs',
                        if (!x.isActive) 'DEACTIVATED',
                      ].join(' · ')),
                      trailing: PopupMenuButton<String>(
                        itemBuilder: (_) => [
                          _chipItem(x.status),
                          if (x.phone.isNotEmpty) const PopupMenuItem(value: 'call', child: Text('Call')),
                          if (x.status == 'BUSY' && x.activeJobs == 0)
                            const PopupMenuItem(value: 'free', child: Text('Mark available (stuck as busy)')),
                          PopupMenuItem(value: 'toggle', child: Text(x.isActive ? 'Deactivate' : 'Activate')),
                        ],
                        onSelected: (v) async {
                          String? err;
                          if (v == 'call') {
                            await _call(context, x.phone);
                            return;
                          } else if (v == 'free') {
                            err = await p.updatePartner(x.id, status: 'AVAILABLE');
                          } else if (v == 'toggle') {
                            err = await p.updatePartner(x.id, isActive: !x.isActive);
                          } else {
                            return;
                          }
                          if (context.mounted) _toast(context, err, 'Partner updated');
                        },
                      ),
                    ),
                  );
                },
              ),
      ),
    );
  }

  PopupMenuItem<String> _chipItem(String status) =>
      PopupMenuItem<String>(enabled: false, value: '_', child: Text('Status: $status'));
}

Future<void> _showAddPartner(BuildContext context) async {
  final p = context.read<AdminProvider>();
  final form = GlobalKey<FormState>();
  final name = TextEditingController();
  final email = TextEditingController();
  final phone = TextEditingController();
  final password = TextEditingController();
  final area = TextEditingController();
  bool saving = false;

  await showModalBottomSheet(
    context: context,
    isScrollControlled: true,
    showDragHandle: true,
    builder: (ctx) => Padding(
      padding: EdgeInsets.only(bottom: MediaQuery.of(ctx).viewInsets.bottom),
      child: StatefulBuilder(
        builder: (ctx, setSt) => SingleChildScrollView(
          padding: const EdgeInsets.fromLTRB(20, 0, 20, 24),
          child: Form(
            key: form,
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                Text('Add service partner', style: AppTextStyles.subheading),
                const SizedBox(height: 4),
                Text('They log in to the STARQ app with this email & password and see the partner screen.',
                    style: AppTextStyles.body.copyWith(fontSize: 12.5)),
                const SizedBox(height: 14),
                TextFormField(
                  controller: name,
                  decoration: const InputDecoration(labelText: 'Full name'),
                  validator: (v) => (v == null || v.trim().isEmpty) ? 'Required' : null,
                ),
                const SizedBox(height: 10),
                TextFormField(
                  controller: phone,
                  keyboardType: TextInputType.phone,
                  decoration: const InputDecoration(labelText: 'Mobile number'),
                  validator: (v) => (v == null || v.replaceAll(RegExp(r'\D'), '').length < 10) ? 'Enter a valid number' : null,
                ),
                const SizedBox(height: 10),
                TextFormField(
                  controller: email,
                  keyboardType: TextInputType.emailAddress,
                  decoration: const InputDecoration(labelText: 'Email (login id)'),
                  validator: (v) => (v == null || !v.contains('@')) ? 'Enter a valid email' : null,
                ),
                const SizedBox(height: 10),
                TextFormField(
                  controller: password,
                  decoration: const InputDecoration(labelText: 'Temporary password (min 6)'),
                  validator: (v) => (v == null || v.length < 6) ? 'Min 6 characters' : null,
                ),
                const SizedBox(height: 10),
                TextFormField(
                  controller: area,
                  decoration: const InputDecoration(labelText: 'Service area (optional)', hintText: 'e.g. Andheri West'),
                ),
                const SizedBox(height: 16),
                ElevatedButton(
                  onPressed: saving
                      ? null
                      : () async {
                          if (!form.currentState!.validate()) return;
                          setSt(() => saving = true);
                          final err = await p.createPartner(
                            fullName: name.text.trim(),
                            email: email.text.trim(),
                            phone: phone.text.trim(),
                            password: password.text,
                            serviceArea: area.text.trim(),
                          );
                          if (!ctx.mounted) return;
                          setSt(() => saving = false);
                          if (err == null) Navigator.pop(ctx);
                          _toast(context, err, 'Partner created');
                        },
                  child: saving
                      ? const SizedBox(width: 20, height: 20, child: CircularProgressIndicator(strokeWidth: 2, color: Colors.white))
                      : const Text('Create partner'),
                ),
              ],
            ),
          ),
        ),
      ),
    ),
  );
}

// ───────────────────────── Applications ─────────────────────────
class _ApplicationsTab extends StatelessWidget {
  const _ApplicationsTab();

  static const _filters = [
    ('', 'All'),
    ('PENDING_VERIFICATION', 'Pending'),
    ('APPROVED', 'Approved'),
    ('REJECTED', 'Rejected'),
  ];

  Color _appStatusColor(String status) {
    if (status == 'APPROVED') return Colors.green.shade700;
    if (status == 'REJECTED') return Colors.red.shade700;
    return Colors.orange.shade800;
  }

  String _formatDate(dynamic d) {
    if (d == null) return '';
    try {
      final dt = DateTime.parse(d.toString()).toLocal();
      return DateFormat('d MMM yyyy, h:mm a').format(dt);
    } catch (_) {
      return d.toString();
    }
  }

  @override
  Widget build(BuildContext context) {
    final p = context.watch<AdminProvider>();
    final apps = p.applications;

    return Column(
      children: [
        SizedBox(
          height: 52,
          child: ListView(
            scrollDirection: Axis.horizontal,
            padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 8),
            children: _filters
                .map((f) => Padding(
                      padding: const EdgeInsets.only(right: 8),
                      child: ChoiceChip(
                        label: Text(f.$2),
                        selected: p.applicationFilter == f.$1,
                        onSelected: (selected) {
                          if (selected) {
                            p.setApplicationFilter(f.$1);
                          }
                        },
                      ),
                    ))
                .toList(),
          ),
        ),
        Expanded(
          child: RefreshIndicator(
            onRefresh: () => p.fetchApplications(),
            child: p.isLoading && p.allApplications.isEmpty
                ? const Center(child: CircularProgressIndicator())
                : p.applicationsError != null && p.allApplications.isEmpty
                    ? ListView(
                        children: [
                          const SizedBox(height: 80),
                          Icon(Icons.error_outline, size: 48, color: Colors.red.shade400),
                          const SizedBox(height: 12),
                          Padding(
                            padding: const EdgeInsets.symmetric(horizontal: 24),
                            child: Text(
                              p.applicationsError ?? 'Failed to load applications',
                              textAlign: TextAlign.center,
                              style: AppTextStyles.body.copyWith(color: Colors.red.shade700),
                            ),
                          ),
                          const SizedBox(height: 16),
                          Center(
                            child: OutlinedButton.icon(
                              onPressed: () => p.fetchApplications(),
                              icon: const Icon(Icons.refresh),
                              label: const Text('Retry'),
                            ),
                          ),
                        ],
                      )
                    : apps.isEmpty
                        ? ListView(
                            children: [
                              const SizedBox(height: 80),
                              Icon(Icons.folder_open_outlined, size: 48, color: AppColors.textLight.withValues(alpha: 0.5)),
                              const SizedBox(height: 12),
                              Text(
                                p.applicationFilter.isEmpty
                                    ? 'No partner applications yet.'
                                    : 'No ${p.applicationFilter.replaceAll('_', ' ').toLowerCase()} applications.',
                                textAlign: TextAlign.center,
                                style: AppTextStyles.body.copyWith(color: AppColors.textLight),
                              ),
                            ],
                          )
                        : ListView.builder(
                            physics: const AlwaysScrollableScrollPhysics(),
                            padding: const EdgeInsets.fromLTRB(16, 8, 16, 24),
                            itemCount: apps.length,
                            itemBuilder: (context, i) {
                              final raw = apps[i];
                              final app = raw is Map<String, dynamic>
                                  ? raw
                                  : (raw is Map ? Map<String, dynamic>.from(raw) : <String, dynamic>{});
                              final appId = app['applicationId']?.toString() ?? 'N/A';
                              final name = app['fullName']?.toString() ?? 'Applicant';
                              final phone = app['phone']?.toString() ?? '';
                              final city = app['city']?.toString() ?? '';
                              final status = app['status']?.toString() ?? 'PENDING_VERIFICATION';
                              final dateStr = _formatDate(app['createdAt']);
                              final color = _appStatusColor(status);

                              return Card(
                                  color: Colors.white,
                                  elevation: 1,
                                  margin: const EdgeInsets.only(bottom: 12),
                                  shape: RoundedRectangleBorder(
                                    borderRadius: BorderRadius.circular(14),
                                    side: BorderSide(color: Colors.grey.shade300, width: 1),
                                  ),
                                  child: InkWell(
                                    onTap: () => _showAppDetails(context, app),
                                    borderRadius: BorderRadius.circular(14),
                                    child: Padding(
                                      padding: const EdgeInsets.all(16),
                                      child: Column(
                                        crossAxisAlignment: CrossAxisAlignment.start,
                                        children: [
                                          Row(
                                            mainAxisAlignment: MainAxisAlignment.spaceBetween,
                                            children: [
                                              Expanded(
                                                child: Text(
                                                  appId,
                                                  style: const TextStyle(
                                                    fontSize: 13,
                                                    fontWeight: FontWeight.w700,
                                                    color: AppColors.primary,
                                                  ),
                                                  overflow: TextOverflow.ellipsis,
                                                ),
                                              ),
                                              const SizedBox(width: 8),
                                              _chip(status.replaceAll('_', ' '), color),
                                            ],
                                          ),
                                          const SizedBox(height: 8),
                                          Text(
                                            name,
                                            style: const TextStyle(fontSize: 17, fontWeight: FontWeight.bold, color: Color(0xFF0F172A)),
                                          ),
                                          const SizedBox(height: 4),
                                          Wrap(
                                            spacing: 12,
                                            runSpacing: 4,
                                            children: [
                                              if (phone.isNotEmpty)
                                                Row(
                                                  mainAxisSize: MainAxisSize.min,
                                                  children: [
                                                    const Icon(Icons.phone_outlined, size: 14, color: AppColors.textLight),
                                                    const SizedBox(width: 4),
                                                    Text(phone, style: const TextStyle(fontSize: 13, color: AppColors.textLight)),
                                                  ],
                                                ),
                                              if (city.isNotEmpty)
                                                Row(
                                                  mainAxisSize: MainAxisSize.min,
                                                  children: [
                                                    const Icon(Icons.location_on_outlined, size: 14, color: AppColors.textLight),
                                                    const SizedBox(width: 4),
                                                    Text(city, style: const TextStyle(fontSize: 13, color: AppColors.textLight)),
                                                  ],
                                                ),
                                            ],
                                          ),
                                          const SizedBox(height: 6),
                                          Text(
                                            'Submitted: $dateStr',
                                            style: const TextStyle(fontSize: 12, color: AppColors.textLight),
                                          ),
                                          const SizedBox(height: 12),
                                          Wrap(
                                            spacing: 8,
                                            runSpacing: 8,
                                            alignment: WrapAlignment.end,
                                            crossAxisAlignment: WrapCrossAlignment.center,
                                            children: [
                                              OutlinedButton(
                                                onPressed: () => _showAppDetails(context, app),
                                                style: OutlinedButton.styleFrom(
                                                  minimumSize: const Size(0, 36),
                                                  padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 8),
                                                  visualDensity: VisualDensity.compact,
                                                  shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(8)),
                                                ),
                                                child: Text(status == 'PENDING_VERIFICATION' ? 'Review Application' : 'View Details'),
                                              ),
                                              if (status == 'PENDING_VERIFICATION') ...[
                                                OutlinedButton(
                                                  onPressed: () => _showRejectAppDialog(context, app['id']?.toString() ?? ''),
                                                  style: OutlinedButton.styleFrom(
                                                    minimumSize: const Size(0, 36),
                                                    padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 8),
                                                    foregroundColor: Colors.red.shade700,
                                                    visualDensity: VisualDensity.compact,
                                                    side: BorderSide(color: Colors.red.shade300),
                                                    shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(8)),
                                                  ),
                                                  child: const Text('Reject'),
                                                ),
                                                ElevatedButton(
                                                  onPressed: () => _confirmApproveApp(context, app['id']?.toString() ?? ''),
                                                  style: ElevatedButton.styleFrom(
                                                    minimumSize: const Size(0, 36),
                                                    padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 8),
                                                    backgroundColor: Colors.green.shade700,
                                                    foregroundColor: Colors.white,
                                                    visualDensity: VisualDensity.compact,
                                                    shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(8)),
                                                  ),
                                                  child: const Text('Approve'),
                                                ),
                                              ],
                                            ],
                                          ),
                                        ],
                                      ),
                                    ),
                                  ),
                                );
                            },
                          ),
          ),
        ),
      ],
    );
  }
}

Future<void> _shareDocument(BuildContext context, List<int> bytes, String title, bool isPdf) async {
  try {
    final ext = isPdf ? 'pdf' : 'jpg';
    final mime = isPdf ? 'application/pdf' : 'image/jpeg';
    final safeName = '${title.replaceAll(RegExp(r'[^a-zA-Z0-9_\-]'), '_')}.$ext';
    await Share.shareXFiles(
      [XFile.fromData(Uint8List.fromList(bytes), name: safeName, mimeType: mime)],
      text: 'STARQ Application Document - $title',
    );
  } catch (e) {
    if (context.mounted) {
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(content: Text('Could not share document: $e')),
      );
    }
  }
}

void _confirmApproveApp(BuildContext context, String applicationId) {
  showDialog(
    context: context,
    builder: (ctx) => AlertDialog(
      title: const Text('Approve Partner Application?'),
      content: const Text(
        'This will verify mandatory documents, activate the service partner account, and grant partner access while preserving existing customer access.',
      ),
      actions: [
        TextButton(onPressed: () => Navigator.pop(ctx), child: const Text('Cancel')),
        ElevatedButton(
          style: ElevatedButton.styleFrom(backgroundColor: Colors.green.shade700, foregroundColor: Colors.white),
          onPressed: () async {
            Navigator.pop(ctx);
            final p = context.read<AdminProvider>();
            final ok = await p.approveApplication(applicationId);
            if (context.mounted) {
              _toast(context, ok ? null : (p.error ?? 'Failed to approve application'), 'Partner application approved successfully');
            }
          },
          child: const Text('Confirm Approve'),
        ),
      ],
    ),
  );
}

void _showRejectAppDialog(BuildContext context, String applicationId) {
  final reasonController = TextEditingController();
  String? errorText;

  showDialog(
    context: context,
    builder: (ctx) => StatefulBuilder(
      builder: (context, setState) => AlertDialog(
        title: const Text('Reject Partner Application'),
        content: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            const Text('A mandatory rejection reason is required to notify the applicant:'),
            const SizedBox(height: 12),
            TextField(
              controller: reasonController,
              maxLines: 3,
              decoration: InputDecoration(
                hintText: 'e.g., Aadhaar card image was blurry and unreadable.',
                errorText: errorText,
                border: const OutlineInputBorder(),
              ),
            ),
          ],
        ),
        actions: [
          TextButton(onPressed: () => Navigator.pop(ctx), child: const Text('Cancel')),
          ElevatedButton(
            style: ElevatedButton.styleFrom(backgroundColor: Colors.red.shade700, foregroundColor: Colors.white),
            onPressed: () async {
              final reason = reasonController.text.trim();
              if (reason.isEmpty) {
                setState(() => errorText = 'Please provide a valid rejection reason.');
                return;
              }
              Navigator.pop(ctx);
              final p = context.read<AdminProvider>();
              final ok = await p.rejectApplication(applicationId, reason);
              if (context.mounted) {
                _toast(context, ok ? null : (p.error ?? 'Failed to reject application'), 'Partner application rejected');
              }
            },
            child: const Text('Confirm Reject'),
          ),
        ],
      ),
    ),
  );
}

void _showAppDetails(BuildContext context, Map<String, dynamic> app) {
  final id = app['id']?.toString() ?? '';
  final appId = app['applicationId']?.toString() ?? 'N/A';
  final name = app['fullName']?.toString() ?? '';
  final email = app['email']?.toString() ?? '';
  final phone = app['phone']?.toString() ?? '';
  final address = app['address']?.toString() ?? '';
  final city = app['city']?.toString() ?? '';
  final pin = app['pinCode']?.toString() ?? '';
  final idType = app['idDocumentType']?.toString() ?? 'AADHAAR';
  final status = app['status']?.toString() ?? 'PENDING_VERIFICATION';
  final reason = app['rejectionReason']?.toString();
  final createdAt = app['createdAt']?.toString();

  bool photoInspected = false;
  bool idInspected = false;

  showModalBottomSheet(
    context: context,
    isScrollControlled: true,
    shape: const RoundedRectangleBorder(borderRadius: BorderRadius.vertical(top: Radius.circular(20))),
    builder: (ctx) => StatefulBuilder(
      builder: (sheetContext, setSheetState) => DraggableScrollableSheet(
        initialChildSize: 0.75,
        maxChildSize: 0.95,
        minChildSize: 0.5,
        expand: false,
        builder: (_, scroll) => ListView(
          controller: scroll,
          padding: const EdgeInsets.all(20),
          children: [
            Row(
              mainAxisAlignment: MainAxisAlignment.spaceBetween,
              children: [
                Text(appId, style: const TextStyle(fontWeight: FontWeight.bold, fontSize: 16, color: AppColors.primary)),
                _chip(
                  status.replaceAll('_', ' '),
                  status == 'APPROVED'
                      ? Colors.green.shade700
                      : (status == 'REJECTED' ? Colors.red.shade700 : Colors.orange.shade800),
                ),
              ],
            ),
            const SizedBox(height: 12),
            Text(name, style: const TextStyle(fontSize: 20, fontWeight: FontWeight.bold)),
            const SizedBox(height: 4),
            if (phone.isNotEmpty)
              Row(
                children: [
                  Text(phone, style: const TextStyle(fontSize: 14, color: AppColors.textLight)),
                  IconButton(
                    icon: const Icon(Icons.call, size: 18, color: Colors.green),
                    onPressed: () => _call(context, phone),
                  ),
                ],
              ),
            if (email.isNotEmpty) Text(email, style: const TextStyle(fontSize: 14, color: AppColors.textLight)),
            const Divider(height: 24),
            _kv('Address', address),
            _kv('City / PIN', '$city - $pin'),
            _kv('ID Type', idType),
            if (createdAt != null) _kv('Submitted', DateFormat('d MMM yyyy, h:mm a').format(DateTime.parse(createdAt).toLocal())),
            if (reason != null && reason.isNotEmpty) ...[
              const SizedBox(height: 12),
              Container(
                padding: const EdgeInsets.all(12),
                decoration: BoxDecoration(
                  color: const Color(0xFFFEF2F2),
                  borderRadius: BorderRadius.circular(10),
                  border: Border.all(color: const Color(0xFFFCA5A5)),
                ),
                child: Text('Rejection Reason: $reason', style: const TextStyle(color: Color(0xFF991B1B), fontSize: 13)),
              ),
            ],
            const SizedBox(height: 20),
            Row(
              mainAxisAlignment: MainAxisAlignment.spaceBetween,
              children: [
                const Text('Verification Documents', style: TextStyle(fontWeight: FontWeight.bold, fontSize: 15)),
                Text(
                  photoInspected && idInspected ? 'All Inspected' : 'Inspection Required',
                  style: TextStyle(
                    fontSize: 12,
                    fontWeight: FontWeight.w600,
                    color: photoInspected && idInspected ? Colors.green.shade700 : Colors.orange.shade800,
                  ),
                ),
              ],
            ),
            const SizedBox(height: 10),
            Container(
              padding: const EdgeInsets.all(12),
              decoration: BoxDecoration(
                color: Colors.grey.shade50,
                borderRadius: BorderRadius.circular(10),
                border: Border.all(color: Colors.grey.shade200),
              ),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Row(
                    children: [
                      Icon(
                        photoInspected ? Icons.check_circle : Icons.radio_button_unchecked,
                        size: 18,
                        color: photoInspected ? Colors.green.shade700 : AppColors.textLight,
                      ),
                      const SizedBox(width: 8),
                      Text(
                        'Profile Photo: ${photoInspected ? "Inspected" : "Not yet inspected"}',
                        style: TextStyle(
                          fontSize: 13,
                          color: photoInspected ? Colors.green.shade800 : AppColors.textDark,
                          fontWeight: photoInspected ? FontWeight.w600 : FontWeight.normal,
                        ),
                      ),
                    ],
                  ),
                  const SizedBox(height: 6),
                  Row(
                    children: [
                      Icon(
                        idInspected ? Icons.check_circle : Icons.radio_button_unchecked,
                        size: 18,
                        color: idInspected ? Colors.green.shade700 : AppColors.textLight,
                      ),
                      const SizedBox(width: 8),
                      Text(
                        '$idType Document: ${idInspected ? "Inspected" : "Not yet inspected"}',
                        style: TextStyle(
                          fontSize: 13,
                          color: idInspected ? Colors.green.shade800 : AppColors.textDark,
                          fontWeight: idInspected ? FontWeight.w600 : FontWeight.normal,
                        ),
                      ),
                    ],
                  ),
                ],
              ),
            ),
            const SizedBox(height: 12),
            Row(
              children: [
                Expanded(
                  child: OutlinedButton.icon(
                    icon: const Icon(Icons.person_pin_outlined),
                    label: const Text('Profile Photo'),
                    onPressed: () => _viewDocBytes(
                      context,
                      id,
                      'photo',
                      'Profile Photo - $name',
                      onVerified: () => setSheetState(() => photoInspected = true),
                    ),
                  ),
                ),
                const SizedBox(width: 12),
                Expanded(
                  child: OutlinedButton.icon(
                    icon: const Icon(Icons.badge_outlined),
                    label: Text('$idType Proof'),
                    onPressed: () => _viewDocBytes(
                      context,
                      id,
                      'id-proof',
                      '$idType Document - $name',
                      onVerified: () => setSheetState(() => idInspected = true),
                    ),
                  ),
                ),
              ],
            ),
            if (status == 'PENDING_VERIFICATION') ...[
              const SizedBox(height: 24),
              Row(
                children: [
                  Expanded(
                    child: OutlinedButton(
                      style: OutlinedButton.styleFrom(
                        foregroundColor: Colors.red.shade700,
                        side: BorderSide(color: Colors.red.shade300),
                        padding: const EdgeInsets.symmetric(vertical: 14),
                      ),
                      onPressed: () {
                        Navigator.pop(ctx);
                        _showRejectAppDialog(context, id);
                      },
                      child: const Text('Reject Application'),
                    ),
                  ),
                  const SizedBox(width: 12),
                  Expanded(
                    child: ElevatedButton(
                      style: ElevatedButton.styleFrom(
                        backgroundColor: Colors.green.shade700,
                        foregroundColor: Colors.white,
                        padding: const EdgeInsets.symmetric(vertical: 14),
                      ),
                      onPressed: () {
                        Navigator.pop(ctx);
                        _confirmApproveApp(context, id);
                      },
                      child: const Text('Approve Partner'),
                    ),
                  ),
                ],
              ),
            ],
          ],
        ),
      ),
    ),
  );
}

void _viewDocBytes(
  BuildContext context,
  String applicationId,
  String type,
  String title, {
  VoidCallback? onVerified,
}) {
  showDialog(
    context: context,
    builder: (ctx) => AlertDialog(
      title: Row(
        children: [
          Expanded(child: Text(title, style: const TextStyle(fontSize: 16, fontWeight: FontWeight.bold))),
          IconButton(
            icon: const Icon(Icons.close),
            onPressed: () => Navigator.pop(ctx),
            padding: EdgeInsets.zero,
            constraints: const BoxConstraints(),
          ),
        ],
      ),
      content: SizedBox(
        width: 340,
        height: 420,
        child: FutureBuilder<List<int>?>(
          future: context.read<AdminProvider>().fetchApplicationDocumentBytes(applicationId, type),
          builder: (context, snapshot) {
            if (snapshot.connectionState == ConnectionState.waiting) {
              return const Center(
                child: Column(
                  mainAxisSize: MainAxisSize.min,
                  children: [
                    CircularProgressIndicator(),
                    SizedBox(height: 12),
                    Text('Fetching secure document...', style: TextStyle(fontSize: 13, color: AppColors.textLight)),
                  ],
                ),
              );
            }
            if (snapshot.hasError || snapshot.data == null || snapshot.data!.isEmpty) {
              return Center(
                child: Column(
                  mainAxisSize: MainAxisSize.min,
                  children: [
                    Icon(Icons.broken_image_outlined, size: 48, color: Colors.red.shade400),
                    const SizedBox(height: 12),
                    const Text('Could not load document or unauthorized.', textAlign: TextAlign.center),
                    const SizedBox(height: 8),
                    const Text(
                      'Document may be missing or access denied.',
                      style: TextStyle(fontSize: 12, color: AppColors.textLight),
                      textAlign: TextAlign.center,
                    ),
                  ],
                ),
              );
            }
            final bytes = snapshot.data!;
            final isPdf = bytes.length >= 4 &&
                bytes[0] == 0x25 &&
                bytes[1] == 0x50 &&
                bytes[2] == 0x44 &&
                bytes[3] == 0x46;

            if (onVerified != null) {
              WidgetsBinding.instance.addPostFrameCallback((_) => onVerified());
            }

            return Column(
              children: [
                Expanded(
                  child: Container(
                    decoration: BoxDecoration(
                      color: Colors.grey.shade100,
                      borderRadius: BorderRadius.circular(10),
                      border: Border.all(color: Colors.grey.shade300),
                    ),
                    clipBehavior: Clip.antiAlias,
                    child: isPdf
                        ? Center(
                            child: Column(
                              mainAxisSize: MainAxisSize.min,
                              children: [
                                const Icon(Icons.picture_as_pdf, color: Colors.red, size: 68),
                                const SizedBox(height: 12),
                                const Text('PDF Document Verified', style: TextStyle(fontWeight: FontWeight.bold, fontSize: 16)),
                                const SizedBox(height: 6),
                                Text(
                                  '${(bytes.length / 1024).toStringAsFixed(1)} KB · Private Secure Storage',
                                  style: const TextStyle(color: AppColors.textLight, fontSize: 12),
                                ),
                              ],
                            ),
                          )
                        : InteractiveViewer(
                            minScale: 0.8,
                            maxScale: 4.0,
                            child: Image.memory(
                              Uint8List.fromList(bytes),
                              fit: BoxFit.contain,
                              errorBuilder: (_, __, ___) => const Center(child: Text('Unsupported image format')),
                            ),
                          ),
                  ),
                ),
                const SizedBox(height: 12),
                Row(
                  mainAxisAlignment: MainAxisAlignment.spaceBetween,
                  children: [
                    Text(
                      '${(bytes.length / 1024).toStringAsFixed(1)} KB (${isPdf ? 'PDF' : 'Image'})',
                      style: const TextStyle(fontSize: 12, color: AppColors.textLight),
                    ),
                    OutlinedButton.icon(
                      icon: const Icon(Icons.share_outlined, size: 16),
                      label: const Text('Export / Share'),
                      style: OutlinedButton.styleFrom(
                        visualDensity: VisualDensity.compact,
                        padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 6),
                      ),
                      onPressed: () => _shareDocument(context, bytes, title, isPdf),
                    ),
                  ],
                ),
              ],
            );
          },
        ),
      ),
      actions: [
        TextButton(onPressed: () => Navigator.pop(ctx), child: const Text('Close')),
      ],
    ),
  );
}
