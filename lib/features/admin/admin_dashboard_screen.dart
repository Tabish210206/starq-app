import 'dart:async';

import 'package:flutter/material.dart';
import 'package:intl/intl.dart';
import 'package:provider/provider.dart';
import 'package:url_launcher/url_launcher.dart';
import 'package:starq_app/app/theme/app_theme.dart';
import 'package:starq_app/core/widgets/starq_logo.dart';
import 'package:starq_app/features/auth/presentation/auth_provider.dart';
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

class _AdminDashboardScreenState extends State<AdminDashboardScreen> {
  Timer? _poll;

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addPostFrameCallback((_) => context.read<AdminProvider>().refreshAll());
    _poll = Timer.periodic(const Duration(seconds: 45), (_) {
      if (!mounted) return;
      final p = context.read<AdminProvider>();
      p.fetchStats();
      p.fetchRequests();
      p.fetchComplaints();
    });
  }

  @override
  void dispose() {
    _poll?.cancel();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final p = context.watch<AdminProvider>();
    final reqCount = p.requests.length;
    final openComplaints = p.complaints.where((c) => c.status == 'OPEN' || c.status == 'IN_PROGRESS').length;

    return DefaultTabController(
      length: 5,
      child: Scaffold(
        backgroundColor: const Color(0xFFF7F7F8),
        appBar: AppBar(
          backgroundColor: Colors.white,
          title: Row(
            mainAxisSize: MainAxisSize.min,
            children: [
              const StarqLogo(height: 24),
              const SizedBox(width: 8),
              Text('Admin', style: TextStyle(color: AppColors.primary, fontWeight: FontWeight.bold, fontSize: 18)),
            ],
          ),
          actions: [
            IconButton(
              tooltip: 'Refresh',
              icon: p.isLoading
                  ? const SizedBox(width: 18, height: 18, child: CircularProgressIndicator(strokeWidth: 2))
                  : const Icon(Icons.refresh),
              onPressed: p.isLoading ? null : p.refreshAll,
            ),
            IconButton(
              tooltip: 'Log out',
              icon: const Icon(Icons.logout),
              // Router redirects to /sign-in once the user is cleared.
              onPressed: () => context.read<AuthProvider>().logout(),
            ),
          ],
          bottom: TabBar(
            isScrollable: true,
            tabAlignment: TabAlignment.start,
            labelColor: AppColors.primary,
            indicatorColor: AppColors.primary,
            unselectedLabelColor: AppColors.textLight,
            tabs: [
              const Tab(text: 'Overview'),
              Tab(text: 'Requests${reqCount > 0 ? ' ($reqCount)' : ''}'),
              const Tab(text: 'Bookings'),
              Tab(text: 'Complaints${openComplaints > 0 ? ' ($openComplaints)' : ''}'),
              const Tab(text: 'Partners'),
            ],
          ),
        ),
        body: const TabBarView(
          children: [
            _OverviewTab(),
            _RequestsTab(),
            _BookingsTab(),
            _ComplaintsTab(),
            _PartnersTab(),
          ],
        ),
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
              childAspectRatio: 1.55,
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

  @override
  Widget build(BuildContext context) {
    final p = context.watch<AdminProvider>();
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
                Text('Paid bookings that still need a service partner. Tap "Assign" to allot one.',
                    style: AppTextStyles.body.copyWith(fontSize: 12.5)),
                const SizedBox(height: 10),
                ...p.requests.map((b) => _BookingCard(b: b)),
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
                  _chip(b.paymentStatus == 'captured' ? 'PAID' : b.paymentStatus.toUpperCase(),
                      b.paymentStatus == 'captured' ? Colors.green.shade700 : Colors.grey.shade700),
                  const Spacer(),
                  if (b.partnerName != null)
                    Flexible(
                      child: Text('👷 ${b.partnerName}', style: AppTextStyles.body.copyWith(fontSize: 12.5), overflow: TextOverflow.ellipsis),
                    ),
                ],
              ),
              if (b.needsAssignment || b.canReassign) ...[
                const SizedBox(height: 10),
                SizedBox(
                  width: double.infinity,
                  child: OutlinedButton.icon(
                    icon: Icon(b.needsAssignment ? Icons.person_add_alt_1 : Icons.swap_horiz, color: AppColors.primary),
                    label: Text(b.needsAssignment ? 'Assign service partner' : 'Reassign partner',
                        style: const TextStyle(color: AppColors.primary, fontWeight: FontWeight.w600)),
                    onPressed: () => showAssignDialog(context, b),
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

Future<void> showAssignDialog(BuildContext context, AdminBooking b) async {
  final p = context.read<AdminProvider>();
  await p.fetchPartners();
  if (!context.mounted) return;
  final partners = p.partners.where((x) => x.isActive && x.id != b.partnerId).toList()
    ..sort((a, c) => (a.assignable ? 0 : 1).compareTo(c.assignable ? 0 : 1));

  final chosen = await showModalBottomSheet<AdminPartner>(
    context: context,
    showDragHandle: true,
    builder: (ctx) => SafeArea(
      child: partners.isEmpty
          ? const Padding(
              padding: EdgeInsets.all(24),
              child: Text('No active partners. Add one from the Partners tab.'),
            )
          : ListView(
              shrinkWrap: true,
              children: [
                Padding(
                  padding: const EdgeInsets.fromLTRB(16, 0, 16, 8),
                  child: Text('Select a service partner', style: AppTextStyles.subheading.copyWith(fontSize: 16)),
                ),
                ...partners.map((x) => ListTile(
                      enabled: x.assignable,
                      leading: CircleAvatar(
                        backgroundColor: _partnerColor(x.status).withValues(alpha: 0.15),
                        child: Icon(Icons.person, color: _partnerColor(x.status)),
                      ),
                      title: Text(x.name),
                      subtitle: Text('${x.status}${x.serviceArea != null ? ' · ${x.serviceArea}' : ''} · ${x.completedJobs} jobs'),
                      trailing: x.assignable ? const Icon(Icons.chevron_right) : const Text('Busy'),
                      onTap: () => Navigator.pop(ctx, x),
                    )),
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

Future<void> showBookingDetailsSheet(BuildContext context, AdminBooking b) async {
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
          return ListView(
            controller: scroll,
            padding: const EdgeInsets.fromLTRB(20, 0, 20, 24),
            children: [
              Row(children: [
                Expanded(child: Text(bk.service?.name ?? 'Wash', style: AppTextStyles.subheading)),
                _chip(b.statusLabel, _statusColor(b.rawStatus)),
              ]),
              Text(bk.bookingNumber, style: AppTextStyles.body),
              const Divider(height: 24),
              _kv('Customer', b.customerName, action: b.customerPhone.isEmpty ? null : () => _call(ctx, b.customerPhone)),
              _kv('Phone', b.customerPhone.isEmpty ? '—' : b.customerPhone),
              _kv('Email', b.customerEmail),
              _kv('Scheduled', _when.format(bk.scheduledDate.toLocal())),
              _kv('Address', bk.address != null ? bk.address!.fullAddress : '—'),
              _kv('Vehicle', bk.vehicle != null ? '${bk.vehicle!.brand} ${bk.vehicle!.model} · ${bk.vehicle!.registrationNumber}' : '—'),
              if (b.addons.isNotEmpty) _kv('Add-ons', b.addons.join(', ')),
              _kv('Amount', _money.format(bk.finalTotalAmount)),
              _kv('Payment', b.paymentStatus == 'captured' ? 'Paid' : b.paymentStatus),
              _kv('Partner', b.partnerName ?? 'Not assigned',
                  action: (b.partnerPhone ?? '').isEmpty ? null : () => _call(ctx, b.partnerPhone!)),
              const SizedBox(height: 12),
              Wrap(spacing: 8, runSpacing: 8, children: [
                if (b.needsAssignment || b.canReassign)
                  ElevatedButton.icon(
                    style: ElevatedButton.styleFrom(minimumSize: const Size(0, 44)),
                    onPressed: () {
                      Navigator.pop(ctx);
                      showAssignDialog(context, b);
                    },
                    icon: const Icon(Icons.person_add_alt_1, color: Colors.white),
                    label: Text(b.needsAssignment ? 'Assign partner' : 'Reassign'),
                  ),
                if (b.canCancel)
                  OutlinedButton.icon(
                    style: OutlinedButton.styleFrom(minimumSize: const Size(0, 44)),
                    onPressed: () async {
                      final ok = await showDialog<bool>(
                        context: ctx,
                        builder: (dctx) => AlertDialog(
                          title: const Text('Cancel booking?'),
                          content: Text(b.paymentStatus == 'captured'
                              ? 'The customer has paid. The booking will move to REFUND PENDING — refund it from your Razorpay dashboard.'
                              : 'This booking will be cancelled.'),
                          actions: [
                            TextButton(onPressed: () => Navigator.pop(dctx, false), child: const Text('Keep')),
                            TextButton(onPressed: () => Navigator.pop(dctx, true), child: const Text('Cancel booking')),
                          ],
                        ),
                      );
                      if (ok != true) return;
                      final err = await p.cancelBooking(b.id);
                      if (ctx.mounted) Navigator.pop(ctx);
                      if (context.mounted) _toast(context, err, 'Booking cancelled');
                    },
                    icon: const Icon(Icons.cancel_outlined, color: Colors.red),
                    label: const Text('Cancel booking', style: TextStyle(color: Colors.red)),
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
