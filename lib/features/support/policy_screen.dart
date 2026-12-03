import 'package:flutter/material.dart';
import 'package:go_router/go_router.dart';
import 'package:starq_app/app/theme/app_theme.dart';
import 'package:starq_app/features/support/policies.dart';
import 'package:url_launcher/url_launcher.dart';

const _privacyPolicyUrl = String.fromEnvironment('PRIVACY_POLICY_URL');

Future<void> _openPrivacyPolicy(BuildContext context, Uri uri) async {
  try {
    if (await launchUrl(uri, mode: LaunchMode.externalApplication)) return;
  } on Exception {
    // The policy summary below remains available if no browser can open it.
  }
  if (context.mounted) {
    ScaffoldMessenger.of(context).showSnackBar(
      const SnackBar(content: Text('Could not open the privacy policy.')),
    );
  }
}

class PolicyScreen extends StatelessWidget {
  final String policyId;
  const PolicyScreen({super.key, required this.policyId});

  @override
  Widget build(BuildContext context) {
    final policy = policyById(policyId);
    final privacyUri = policyId == 'privacy' ? Uri.tryParse(_privacyPolicyUrl) : null;
    return Scaffold(
      backgroundColor: Colors.white,
      appBar: AppBar(
        leading: IconButton(
          icon: const Icon(Icons.arrow_back_ios_new, size: 18),
          onPressed: () => context.canPop() ? context.pop() : context.go('/help'),
        ),
        title: Text(policy.title),
      ),
      body: ListView(
        padding: const EdgeInsets.fromLTRB(20, 8, 20, 32),
        children: [
          if (privacyUri != null && privacyUri.scheme == 'https' && privacyUri.host.isNotEmpty)
            TextButton.icon(
              onPressed: () => _openPrivacyPolicy(context, privacyUri),
              icon: const Icon(Icons.open_in_new),
              label: const Text('Open full privacy policy'),
            ),
          Text(policy.summary, style: AppTextStyles.body),
          const SizedBox(height: 16),
          for (final section in policy.sections) ...[
            Text(section.heading, style: AppTextStyles.subheading.copyWith(fontSize: 16)),
            const SizedBox(height: 8),
            for (final point in section.points)
              Padding(
                padding: const EdgeInsets.only(bottom: 8),
                child: Row(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    const Padding(
                      padding: EdgeInsets.only(top: 7),
                      child: Icon(Icons.circle, size: 6, color: AppColors.primary),
                    ),
                    const SizedBox(width: 10),
                    Expanded(child: Text(point, style: AppTextStyles.body.copyWith(height: 1.5, color: AppColors.textDark))),
                  ],
                ),
              ),
            const SizedBox(height: 14),
          ],
          const Divider(),
          Text('Questions about this policy? Go to Help & Support to contact us.',
              style: AppTextStyles.body.copyWith(fontSize: 12.5)),
        ],
      ),
    );
  }
}
