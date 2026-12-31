import 'package:flutter/material.dart';
import 'package:go_router/go_router.dart';
import 'package:intl/intl.dart';
import 'package:provider/provider.dart';
import 'package:starq_app/app/theme/app_theme.dart';
import 'package:starq_app/features/admin/admin_dashboard_screen.dart';
import 'package:starq_app/features/auth/presentation/auth_provider.dart';
import 'notification_provider.dart';

/// Opens what a notification is about, for the role the user is in now.
Future<void> openNotificationTarget(BuildContext context, {required String type, String? bookingId}) async {
  final role = context.read<AuthProvider>().currentUser?.role;
  if (bookingId == null || bookingId.isEmpty) return;
  if (role == 'ADMIN') return showBookingDetailsById(context, bookingId);
  if (type.startsWith('JOB_')) {
    if (role == 'PARTNER') context.go('/partner-dashboard');
    return;
  }
  await context.push('/booking-details', extra: bookingId);
}

IconData _icon(String type) {
  if (type.contains('REFUND')) return Icons.currency_exchange;
  if (type.contains('CANCEL') || type == 'JOB_REMOVED') return Icons.event_busy;
  if (type.contains('PAYMENT')) return Icons.receipt_long;
  if (type.contains('COMPLETED')) return Icons.task_alt;
  if (type == 'CONFIRMED') return Icons.event_available;
  if (type.contains('RESCHEDULED')) return Icons.update;
  if (type.contains('COMPLAINT')) return Icons.support_agent;
  return Icons.local_car_wash;
}

class NotificationsScreen extends StatefulWidget {
  const NotificationsScreen({super.key});

  @override
  State<NotificationsScreen> createState() => _NotificationsScreenState();
}

class _NotificationsScreenState extends State<NotificationsScreen> {
  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (mounted) context.read<NotificationProvider>().refresh();
    });
  }

  @override
  Widget build(BuildContext context) {
    final p = context.watch<NotificationProvider>();
    return Scaffold(
      appBar: AppBar(
        title: const Text('Notifications'),
        leading: BackButton(onPressed: () => context.canPop() ? context.pop() : context.go('/home')),
        actions: [
          if (p.unread > 0) TextButton(onPressed: p.markAllRead, child: const Text('Mark all read')),
        ],
      ),
      body: RefreshIndicator(
        onRefresh: p.refresh,
        child: p.items.isEmpty
            ? ListView(
                padding: const EdgeInsets.fromLTRB(32, 96, 32, 32),
                children: [
                  if (p.isLoading)
                    const Center(child: CircularProgressIndicator())
                  else ...[
                    Icon(p.error == null ? Icons.notifications_none : Icons.cloud_off, size: 48, color: AppColors.textLight),
                    const SizedBox(height: 12),
                    Text(
                      p.error ?? 'No notifications yet. Booking and payment updates will appear here.',
                      textAlign: TextAlign.center,
                      style: AppTextStyles.body,
                    ),
                    if (p.error != null) TextButton(onPressed: p.refresh, child: const Text('Try again')),
                  ],
                ],
              )
            : ListView.separated(
                itemCount: p.items.length,
                separatorBuilder: (_, __) => const Divider(height: 1),
                itemBuilder: (context, i) {
                  final n = p.items[i];
                  return ListTile(
                    tileColor: n.isRead ? null : AppColors.primaryLight.withValues(alpha: 0.35),
                    leading: Icon(_icon(n.type), color: AppColors.primary),
                    title: Text(n.title, style: TextStyle(fontWeight: n.isRead ? FontWeight.w500 : FontWeight.w700)),
                    subtitle: Text('${n.body}\n${DateFormat('d MMM, h:mm a').format(n.createdAt.toLocal())}'),
                    isThreeLine: true,
                    onTap: () {
                      p.markRead(n);
                      openNotificationTarget(context, type: n.type, bookingId: n.bookingId);
                    },
                  );
                },
              ),
      ),
    );
  }
}
