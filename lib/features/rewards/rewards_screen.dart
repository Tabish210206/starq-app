import 'package:flutter/material.dart';
import 'package:provider/provider.dart';
import 'package:starq_app/core/errors/app_exception.dart';
import 'package:starq_app/features/rewards/data/rewards_repository.dart';
import 'package:starq_app/features/rewards/domain/rewards_model.dart';
import 'package:starq_app/app/theme/app_theme.dart';
import 'package:starq_app/core/widgets/bottom_nav_bar.dart';
import 'package:starq_app/features/providers/booking_provider.dart';

class RewardsScreen extends StatefulWidget {
  const RewardsScreen({super.key});

  @override
  State<RewardsScreen> createState() => _RewardsScreenState();
}

class _RewardsScreenState extends State<RewardsScreen> {
  final _repo = RewardsRepository();
  RewardAccount? _account;
  String? _error;

  @override
  void initState() {
    super.initState();
    _load();
  }

  Future<void> _load() async {
    try {
      final account = await _repo.load();
      if (mounted) {
        setState(() => _account = account);
        context.read<BookingProvider>().fetchPendingReviews();
      }
    } catch (e) {
      if (mounted) setState(() => _error = e.toString());
    }
  }

  Future<void> _openReviewDialog(BuildContext context, Map<String, dynamic> item) async {
    int selectedRating = 5;
    final commentController = TextEditingController();
    bool isSubmitting = false;
    String? submitError;

    await showDialog(
      context: context,
      builder: (ctx) => StatefulBuilder(
        builder: (ctx, setDialogState) {
          final bookingId = item['id']?.toString() ?? item['bookingId']?.toString() ?? '';
          final orderNum = item['orderNumber']?.toString() ?? item['bookingNumber']?.toString() ?? 'Wash';
          final partner = item['partnerName']?.toString() ?? 'STARQ Partner';
          final service = item['serviceName']?.toString() ?? 'Wash Service';

          return AlertDialog(
            shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(16)),
            title: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text('Rate $orderNum', style: const TextStyle(fontSize: 18, fontWeight: FontWeight.bold)),
                const SizedBox(height: 2),
                Text('$service by $partner', style: const TextStyle(fontSize: 13, color: AppColors.textLight)),
              ],
            ),
            content: SingleChildScrollView(
              child: Column(
                mainAxisSize: MainAxisSize.min,
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  const Text('How was your experience?', style: TextStyle(fontWeight: FontWeight.w600, fontSize: 14)),
                  const SizedBox(height: 10),
                  Row(
                    mainAxisAlignment: MainAxisAlignment.center,
                    children: List.generate(5, (index) {
                      final star = index + 1;
                      return IconButton(
                        iconSize: 32,
                        icon: Icon(
                          star <= selectedRating ? Icons.star : Icons.star_border,
                          color: Colors.amber,
                        ),
                        onPressed: isSubmitting
                            ? null
                            : () => setDialogState(() => selectedRating = star),
                      );
                    }),
                  ),
                  const SizedBox(height: 10),
                  TextField(
                    controller: commentController,
                    maxLines: 2,
                    decoration: InputDecoration(
                      hintText: 'Share feedback (optional)...',
                      hintStyle: const TextStyle(fontSize: 12.5),
                      filled: true,
                      fillColor: const Color(0xFFF9FAFB),
                      border: OutlineInputBorder(borderRadius: BorderRadius.circular(10)),
                      contentPadding: const EdgeInsets.all(10),
                    ),
                  ),
                  if (submitError != null) ...[
                    const SizedBox(height: 8),
                    Text(submitError!, style: const TextStyle(color: Colors.red, fontSize: 12, fontWeight: FontWeight.bold)),
                  ],
                ],
              ),
            ),
            actions: [
              TextButton(
                onPressed: isSubmitting ? null : () => Navigator.pop(ctx),
                child: const Text('Later'),
              ),
              ElevatedButton(
                style: ElevatedButton.styleFrom(
                  backgroundColor: AppColors.primary,
                  shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(8)),
                ),
                onPressed: isSubmitting
                    ? null
                    : () async {
                        setDialogState(() {
                          isSubmitting = true;
                          submitError = null;
                        });

                        final bp = context.read<BookingProvider>();
                        final ok = await bp.submitReview(bookingId, selectedRating, commentController.text.trim());

                        if (!ctx.mounted) return;
                        if (ok) {
                          Navigator.pop(ctx);
                          ScaffoldMessenger.of(context).showSnackBar(
                            const SnackBar(
                              content: Text('Thank you! 10 STARQ Points awarded to your balance.'),
                              backgroundColor: Colors.green,
                            ),
                          );
                          await _load();
                        } else {
                          setDialogState(() {
                            isSubmitting = false;
                            submitError = bp.error ?? 'Could not submit review.';
                          });
                        }
                      },
                child: isSubmitting
                    ? const SizedBox(width: 16, height: 16, child: CircularProgressIndicator(color: Colors.white, strokeWidth: 2))
                    : const Text('Submit (+10 pts)', style: TextStyle(color: Colors.white, fontWeight: FontWeight.bold)),
              ),
            ],
          );
        },
      ),
    );
  }

  Widget _buildPendingReviewsSection(List<Map<String, dynamic>> pending) {
    if (pending.isEmpty) return const SizedBox.shrink();

    return Container(
      margin: const EdgeInsets.only(bottom: 20),
      padding: const EdgeInsets.all(16),
      decoration: BoxDecoration(
        color: const Color(0xFFFFFBEB),
        borderRadius: BorderRadius.circular(16),
        border: Border.all(color: const Color(0xFFFDE68A)),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Row(
            children: [
              const Icon(Icons.rate_review_outlined, color: Color(0xFFB45309), size: 22),
              const SizedBox(width: 8),
              Expanded(
                child: Text(
                  'Pending Reviews (${pending.length})',
                  style: const TextStyle(fontWeight: FontWeight.bold, fontSize: 16, color: Color(0xFF92400E)),
                ),
              ),
              Container(
                padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 3),
                decoration: BoxDecoration(
                  color: const Color(0xFFF59E0B),
                  borderRadius: BorderRadius.circular(12),
                ),
                child: const Text(
                  '+10 pts each',
                  style: TextStyle(color: Colors.white, fontSize: 11, fontWeight: FontWeight.bold),
                ),
              ),
            ],
          ),
          const SizedBox(height: 6),
          const Text(
            'Rate your completed services to earn 10 STARQ Points per review!',
            style: TextStyle(fontSize: 12.5, color: Color(0xFF78350F)),
          ),
          const Divider(height: 18),
          ...pending.map((item) {
            final orderNum = item['orderNumber']?.toString() ?? item['bookingNumber']?.toString() ?? 'Wash';
            final partner = item['partnerName']?.toString() ?? 'STARQ Partner';
            final service = item['serviceName']?.toString() ?? 'Wash Service';

            return Container(
              margin: const EdgeInsets.only(bottom: 8),
              padding: const EdgeInsets.all(12),
              decoration: BoxDecoration(
                color: Colors.white,
                borderRadius: BorderRadius.circular(12),
                border: Border.all(color: Colors.amber.shade200),
              ),
              child: Row(
                children: [
                  Expanded(
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        Text(orderNum, style: const TextStyle(fontWeight: FontWeight.bold, fontSize: 14)),
                        Text('$service · $partner', style: const TextStyle(fontSize: 12, color: AppColors.textLight)),
                      ],
                    ),
                  ),
                  ElevatedButton(
                    style: ElevatedButton.styleFrom(
                      backgroundColor: const Color(0xFFF59E0B),
                      shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(8)),
                      padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 8),
                    ),
                    onPressed: () => _openReviewDialog(context, item),
                    child: const Text('Rate Now', style: TextStyle(color: Colors.white, fontWeight: FontWeight.bold, fontSize: 12)),
                  ),
                ],
              ),
            );
          }),
        ],
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    final account = _account;
    final bp = context.watch<BookingProvider>();

    return Scaffold(
      backgroundColor: Colors.white,
      appBar: AppBar(title: const Text('STARQ Points')),
      body: account == null
          ? Center(child: _error != null ? Text(_error!) : const CircularProgressIndicator())
          : RefreshIndicator(
              onRefresh: _load,
              child: ListView(
                padding: const EdgeInsets.all(20),
                children: [
                  // Pending Reviews (Deferred Reviews section)
                  _buildPendingReviewsSection(bp.pendingReviews),

                  Container(
                    padding: const EdgeInsets.all(20),
                    decoration: BoxDecoration(color: AppColors.primary, borderRadius: BorderRadius.circular(16)),
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        Text('Balance', style: AppTextStyles.body.copyWith(color: Colors.white70)),
                        Text('${account.totalBalance}', style: AppTextStyles.heading.copyWith(color: Colors.white, fontSize: 36)),
                        Text('Auditable ledger — 5 pts per ₹100 spent on completed washes',
                            style: AppTextStyles.body.copyWith(color: Colors.white70, fontSize: 12)),
                      ],
                    ),
                  ),
                  const SizedBox(height: 20),
                  Text('Redeem Rewards', style: AppTextStyles.subheading),
                  const SizedBox(height: 8),
                  if (account.rewards.isEmpty)
                    const Padding(
                      padding: EdgeInsets.symmetric(vertical: 8),
                      child: Text('No redeemable rewards available at this time.', style: TextStyle(color: Colors.grey, fontSize: 13)),
                    )
                  else
                    ...account.rewards.map((r) {
                      final canRedeem = account.totalBalance >= r.pointsCost;
                      final needed = r.pointsCost - account.totalBalance;
                      return Container(
                        margin: const EdgeInsets.only(bottom: 10),
                        padding: const EdgeInsets.all(12),
                        decoration: BoxDecoration(
                          color: Colors.white,
                          borderRadius: BorderRadius.circular(12),
                          border: Border.all(color: canRedeem ? Colors.green.shade200 : Colors.grey.shade200),
                          boxShadow: [
                            BoxShadow(
                              color: Colors.black.withValues(alpha: 0.02),
                              blurRadius: 4,
                              offset: const Offset(0, 1),
                            ),
                          ],
                        ),
                        child: Row(
                          children: [
                            Container(
                              padding: const EdgeInsets.all(10),
                              decoration: BoxDecoration(
                                color: canRedeem ? const Color(0xFFDCFCE7) : Colors.grey.shade100,
                                shape: BoxShape.circle,
                              ),
                              child: Icon(
                                Icons.card_giftcard,
                                color: canRedeem ? const Color(0xFF15803D) : Colors.grey.shade500,
                                size: 22,
                              ),
                            ),
                            const SizedBox(width: 12),
                            Expanded(
                              child: Column(
                                crossAxisAlignment: CrossAxisAlignment.start,
                                children: [
                                  Text(r.name, style: const TextStyle(fontWeight: FontWeight.bold, fontSize: 14)),
                                  const SizedBox(height: 2),
                                  Text(r.description, style: TextStyle(fontSize: 11.5, color: Colors.grey.shade600)),
                                  const SizedBox(height: 6),
                                  Row(
                                    children: [
                                      Text(
                                        '${r.pointsCost} pts',
                                        style: const TextStyle(fontWeight: FontWeight.bold, fontSize: 12, color: AppColors.primary),
                                      ),
                                      const SizedBox(width: 8),
                                      Container(
                                        padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 2),
                                        decoration: BoxDecoration(
                                          color: canRedeem ? const Color(0xFFDCFCE7) : const Color(0xFFFEF3C7),
                                          borderRadius: BorderRadius.circular(4),
                                        ),
                                        child: Text(
                                          canRedeem ? 'Eligible' : 'Need $needed more pts',
                                          style: TextStyle(
                                            fontSize: 10,
                                            fontWeight: FontWeight.w600,
                                            color: canRedeem ? const Color(0xFF15803D) : const Color(0xFFB45309),
                                          ),
                                        ),
                                      ),
                                    ],
                                  ),
                                ],
                              ),
                            ),
                            const SizedBox(width: 8),
                            ElevatedButton(
                              style: ElevatedButton.styleFrom(
                                backgroundColor: canRedeem ? AppColors.primary : Colors.grey.shade200,
                                foregroundColor: canRedeem ? Colors.white : Colors.grey.shade500,
                                elevation: canRedeem ? 1 : 0,
                                padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 8),
                                shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(8)),
                              ),
                              onPressed: canRedeem
                                  ? () async {
                                      try {
                                        final idemKey = 'redeem_${r.id}_${DateTime.now().millisecondsSinceEpoch}';
                                        await _repo.redeem(r.id, idempotencyKey: idemKey);
                                        await _load();
                                        if (context.mounted) {
                                          ScaffoldMessenger.of(context).showSnackBar(
                                            SnackBar(
                                              content: Text('Successfully redeemed ${r.name}!'),
                                              backgroundColor: Colors.green,
                                            ),
                                          );
                                        }
                                      } catch (e) {
                                        if (context.mounted) {
                                          final msg = e is AppException ? e.message : e.toString().replaceAll('Exception: ', '');
                                          ScaffoldMessenger.of(context).showSnackBar(
                                            SnackBar(
                                              content: Text(msg),
                                              backgroundColor: Colors.red,
                                            ),
                                          );
                                        }
                                      }
                                    }
                                  : null,
                              child: const Text('Redeem', style: TextStyle(fontWeight: FontWeight.bold, fontSize: 12)),
                            ),
                          ],
                        ),
                      );
                    }),
                  const SizedBox(height: 12),
                  Text('Ledger', style: AppTextStyles.subheading),
                  ...account.transactions.map((t) => ListTile(
                        contentPadding: EdgeInsets.zero,
                        title: Text(t.description),
                        subtitle: Text(t.createdAt.toLocal().toString()),
                        trailing: Text(t.pointsDelta > 0 ? '+${t.pointsDelta}' : '${t.pointsDelta}',
                            style: TextStyle(color: t.pointsDelta > 0 ? Colors.green : AppColors.primary, fontWeight: FontWeight.bold)),
                      )),
                ],
              ),
            ),
      bottomNavigationBar: const AppBottomNav(currentIndex: 2, items: customerNavItems),
    );
  }
}
