import 'package:flutter/material.dart';
import 'package:go_router/go_router.dart';
import 'package:intl/intl.dart';
import 'package:url_launcher/url_launcher.dart';
import 'package:starq_app/app/theme/app_theme.dart';
import 'package:starq_app/core/network/api_client.dart';
import 'package:starq_app/core/widgets/bottom_nav_bar.dart';
import 'package:starq_app/features/support/complaint_model.dart';
import 'package:starq_app/features/support/policies.dart';
import 'package:starq_app/features/support/support_config.dart';

class HelpSupportScreen extends StatefulWidget {
  const HelpSupportScreen({super.key});

  @override
  State<HelpSupportScreen> createState() => _HelpSupportScreenState();
}

class _HelpSupportScreenState extends State<HelpSupportScreen> {
  final _api = ApiClient();
  List<Complaint> _complaints = [];
  bool _loading = true;

  @override
  void initState() {
    super.initState();
    _loadComplaints();
  }

  Future<void> _loadComplaints() async {
    setState(() => _loading = true);
    try {
      final res = await _api.get('/complaints');
      final list = (res.data as List).map((e) => Complaint.fromJson(Map<String, dynamic>.from(e as Map))).toList();
      if (mounted) setState(() => _complaints = list);
    } catch (_) {
      // show empty state
    } finally {
      if (mounted) setState(() => _loading = false);
    }
  }

  Future<void> _open(Uri uri) async {
    try {
      final ok = await launchUrl(uri, mode: LaunchMode.externalApplication);
      if (!ok && mounted) {
        ScaffoldMessenger.of(context).showSnackBar(const SnackBar(content: Text('No app found to open this')));
      }
    } catch (_) {
      if (mounted) {
        ScaffoldMessenger.of(context).showSnackBar(const SnackBar(content: Text('Could not open')));
      }
    }
  }

  Color _statusColor(String s) {
    switch (s) {
      case 'OPEN':
        return Colors.orange.shade700;
      case 'IN_PROGRESS':
        return Colors.blue.shade700;
      case 'RESOLVED':
        return Colors.green.shade700;
      default:
        return Colors.grey.shade700;
    }
  }

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      backgroundColor: Colors.white,
      appBar: AppBar(
        automaticallyImplyLeading: false,
        title: const Text('Help & Support'),
      ),
      body: RefreshIndicator(
        onRefresh: _loadComplaints,
        child: ListView(
          padding: const EdgeInsets.fromLTRB(16, 4, 16, 24),
          children: [
            // Contact row
            Container(
              padding: const EdgeInsets.all(16),
              decoration: BoxDecoration(
                color: AppColors.primaryLight.withValues(alpha: 0.35),
                borderRadius: BorderRadius.circular(16),
              ),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text('Need help? We\'re here.', style: AppTextStyles.subheading),
                  const SizedBox(height: 4),
                  Text(SupportConfig.supportHours, style: AppTextStyles.body.copyWith(fontSize: 12.5)),
                  const SizedBox(height: 14),
                  Row(
                    children: [
                      Expanded(
                        child: _contactButton(Icons.call, 'Call', () => _open(Uri(scheme: 'tel', path: SupportConfig.supportPhone))),
                      ),
                      const SizedBox(width: 10),
                      Expanded(
                        child: _contactButton(Icons.chat, 'WhatsApp',
                            () => _open(Uri.parse('https://wa.me/${SupportConfig.whatsappNumber}?text=${Uri.encodeComponent('Hi STARQ, I need help with ')}'))),
                      ),
                      const SizedBox(width: 10),
                      Expanded(
                        child: _contactButton(Icons.email_outlined, 'Email',
                            () => _open(Uri(scheme: 'mailto', path: SupportConfig.supportEmail, query: 'subject=STARQ%20Support'))),
                      ),
                    ],
                  ),
                ],
              ),
            ),
            const SizedBox(height: 16),
            ElevatedButton.icon(
              onPressed: () async {
                final created = await context.push<bool>('/raise-complaint');
                if (created == true) _loadComplaints();
              },
              icon: const Icon(Icons.report_problem_outlined, color: Colors.white),
              label: const Text('Raise a complaint'),
            ),
            const SizedBox(height: 22),

            // My complaints
            _sectionTitle('My complaints'),
            if (_loading)
              const Padding(padding: EdgeInsets.all(16), child: Center(child: CircularProgressIndicator()))
            else if (_complaints.isEmpty)
              Padding(
                padding: const EdgeInsets.symmetric(vertical: 10),
                child: Text('No complaints raised. 🎉', style: AppTextStyles.body),
              )
            else
              ..._complaints.map((c) => Card(
                    elevation: 0,
                    margin: const EdgeInsets.only(bottom: 10),
                    shape: RoundedRectangleBorder(
                      borderRadius: BorderRadius.circular(12),
                      side: BorderSide(color: Colors.grey.shade200),
                    ),
                    child: ExpansionTile(
                      shape: const Border(),
                      title: Text(c.subject, style: const TextStyle(fontWeight: FontWeight.w600)),
                      subtitle: Text(
                        '#${c.shortId} · ${complaintCategoryLabels[c.category] ?? c.category} · ${DateFormat('d MMM, h:mm a').format(c.createdAt.toLocal())}',
                        style: AppTextStyles.body.copyWith(fontSize: 12),
                      ),
                      trailing: Container(
                        padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 4),
                        decoration: BoxDecoration(
                          color: _statusColor(c.status).withValues(alpha: 0.12),
                          borderRadius: BorderRadius.circular(20),
                        ),
                        child: Text(complaintStatusLabel(c.status),
                            style: TextStyle(color: _statusColor(c.status), fontSize: 12, fontWeight: FontWeight.w600)),
                      ),
                      childrenPadding: const EdgeInsets.fromLTRB(16, 0, 16, 14),
                      expandedCrossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        Text(c.description, style: AppTextStyles.body.copyWith(color: AppColors.textDark)),
                        if (c.adminNotes != null && c.adminNotes!.trim().isNotEmpty) ...[
                          const SizedBox(height: 10),
                          Container(
                            width: double.infinity,
                            padding: const EdgeInsets.all(10),
                            decoration: BoxDecoration(color: Colors.grey.shade100, borderRadius: BorderRadius.circular(8)),
                            child: Text('STARQ team: ${c.adminNotes}', style: AppTextStyles.body.copyWith(fontSize: 13)),
                          ),
                        ],
                      ],
                    ),
                  )),
            const SizedBox(height: 18),

            // FAQs
            _sectionTitle('Frequently asked questions'),
            ...starqFaqs.map((f) => ExpansionTile(
                  tilePadding: EdgeInsets.zero,
                  shape: const Border(),
                  title: Text(f.q, style: const TextStyle(fontWeight: FontWeight.w500, fontSize: 14.5)),
                  childrenPadding: const EdgeInsets.only(bottom: 12),
                  expandedAlignment: Alignment.centerLeft,
                  children: [Text(f.a, style: AppTextStyles.body)],
                )),
            const SizedBox(height: 18),

            // Policies
            _sectionTitle('Policies'),
            ...starqPolicies.map((p) => ListTile(
                  contentPadding: EdgeInsets.zero,
                  leading: const Icon(Icons.description_outlined, color: AppColors.primary),
                  title: Text(p.title, style: const TextStyle(fontWeight: FontWeight.w600)),
                  subtitle: Text(p.summary, style: AppTextStyles.body.copyWith(fontSize: 12.5)),
                  trailing: const Icon(Icons.chevron_right),
                  onTap: () => context.push('/policy', extra: p.id),
                )),
            const SizedBox(height: 10),
            Text('Grievances: ${SupportConfig.grievanceOfficer} · ${SupportConfig.supportEmail}',
                style: AppTextStyles.body.copyWith(fontSize: 12)),
          ],
        ),
      ),
      bottomNavigationBar: const AppBottomNav(currentIndex: 3, items: customerNavItems),
    );
  }

  Widget _sectionTitle(String t) => Padding(
        padding: const EdgeInsets.only(bottom: 8),
        child: Text(t, style: AppTextStyles.subheading.copyWith(fontSize: 16)),
      );

  Widget _contactButton(IconData icon, String label, VoidCallback onTap) {
    return Material(
      color: Colors.white,
      borderRadius: BorderRadius.circular(12),
      child: InkWell(
        borderRadius: BorderRadius.circular(12),
        onTap: onTap,
        child: Padding(
          padding: const EdgeInsets.symmetric(vertical: 12),
          child: Column(
            children: [
              Icon(icon, color: AppColors.primary),
              const SizedBox(height: 4),
              Text(label, style: const TextStyle(fontSize: 12.5, fontWeight: FontWeight.w600)),
            ],
          ),
        ),
      ),
    );
  }
}
