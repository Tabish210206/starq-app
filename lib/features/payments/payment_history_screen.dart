import 'package:flutter/material.dart';
import 'package:go_router/go_router.dart';
import 'package:intl/intl.dart';
import 'package:provider/provider.dart';
import 'package:starq_app/app/theme/app_theme.dart';
import 'package:starq_app/core/errors/app_exception.dart';
import 'package:starq_app/core/network/api_client.dart';
import 'payment_receipt.dart';

class PaymentHistoryScreen extends StatefulWidget {
  const PaymentHistoryScreen({super.key});

  @override
  State<PaymentHistoryScreen> createState() => _PaymentHistoryScreenState();
}

class _PaymentHistoryScreenState extends State<PaymentHistoryScreen> {
  List<PaymentReceipt>? _items;
  String? _error;

  @override
  void initState() {
    super.initState();
    _load();
  }

  Future<void> _load() async {
    try {
      final res = await context.read<ApiClient>().get('/payments/history');
      final items = (res.data as List)
          .whereType<Map>()
          .map((e) => PaymentReceipt.fromJson(Map<String, dynamic>.from(e)))
          .toList();
      if (!mounted) return;
      setState(() {
        _items = items;
        _error = null;
      });
    } catch (e) {
      if (mounted) setState(() => _error = e is AppException ? e.message : 'Could not load payments.');
    }
  }

  Color _color(String status) => switch (status) {
        'PAID' => Colors.green.shade800,
        'REFUNDED' => Colors.blue.shade800,
        'REFUND_PENDING' || 'UNDER_REVIEW' => Colors.orange.shade900,
        'FAILED' => Colors.red.shade800,
        _ => Colors.grey.shade700,
      };

  @override
  Widget build(BuildContext context) {
    final items = _items;
    return Scaffold(
      appBar: AppBar(
        title: const Text('Payments'),
        leading: BackButton(onPressed: () => context.canPop() ? context.pop() : context.go('/home')),
      ),
      body: RefreshIndicator(
        onRefresh: _load,
        child: items == null || items.isEmpty
            ? ListView(
                padding: const EdgeInsets.fromLTRB(32, 96, 32, 32),
                children: [
                  if (items == null && _error == null)
                    const Center(child: CircularProgressIndicator())
                  else
                    Text(_error ?? 'No payments yet.', textAlign: TextAlign.center, style: AppTextStyles.body),
                  if (_error != null) TextButton(onPressed: _load, child: const Text('Try again')),
                ],
              )
            : ListView.separated(
                padding: const EdgeInsets.symmetric(vertical: 8),
                itemCount: items.length,
                separatorBuilder: (_, __) => const Divider(height: 1),
                itemBuilder: (context, i) {
                  final p = items[i];
                  return ListTile(
                    title: Row(
                      children: [
                        Expanded(child: Text(p.serviceName ?? 'Wash service', overflow: TextOverflow.ellipsis)),
                        const SizedBox(width: 8),
                        Text(p.amount, style: const TextStyle(fontWeight: FontWeight.w700)),
                      ],
                    ),
                    subtitle: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        Text('${p.bookingNumber ?? ''} · ${DateFormat('d MMM yyyy, h:mm a').format(p.createdAt.toLocal())}'),
                        Text(p.statusLabel, style: TextStyle(color: _color(p.status), fontWeight: FontWeight.w700)),
                        if (p.explanation.isNotEmpty) Text(p.explanation),
                        if (p.reference != null) Text('Payment ID ${p.reference}', style: const TextStyle(fontSize: 12)),
                      ],
                    ),
                    onTap: p.bookingId == null ? null : () => context.push('/booking-details', extra: p.bookingId),
                  );
                },
              ),
      ),
    );
  }
}
