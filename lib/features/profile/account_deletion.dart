import 'package:flutter/material.dart';
import 'package:go_router/go_router.dart';
import 'package:provider/provider.dart';
import 'package:starq_app/features/auth/presentation/auth_provider.dart';

Future<void> confirmAccountDeletion(
  BuildContext context, {
  VoidCallback? onDeleted,
}) async {
  final auth = context.read<AuthProvider>();
  if (auth.isLoading) return;
  final confirmed = await showDialog<bool>(
    context: context,
    builder: (dialogContext) => AlertDialog(
      title: const Text('Delete Account'),
      scrollable: true,
      content: const Text(
        'This permanently deletes your customer and partner account data, '
        'including saved addresses and vehicles, support messages, reviews, '
        'partner applications and ID files, service photos and tracking data. '
        'You will be signed out on all devices.\n\n'
        'Required booking and payment records are kept without your profile '
        'details for accounting and refunds. Resolve active bookings, jobs '
        'or pending payments before deleting your account.',
      ),
      actions: [
        TextButton(
          onPressed: () => Navigator.of(dialogContext).pop(false),
          child: const Text('Cancel'),
        ),
        TextButton(
          onPressed: () => Navigator.of(dialogContext).pop(true),
          child: const Text('Delete', style: TextStyle(color: Colors.red)),
        ),
      ],
    ),
  );
  if (confirmed != true || !context.mounted || auth.isLoading) return;

  final deleted = await auth.deleteAccount();
  if (deleted) onDeleted?.call();
  if (!context.mounted) return;
  ScaffoldMessenger.of(context).showSnackBar(SnackBar(
    content: Text(
        deleted ? 'Account deleted' : auth.error ?? 'Failed to delete account'),
  ));
  if (deleted) context.go('/onboarding');
}

class PartnerAccountMenu extends StatelessWidget {
  const PartnerAccountMenu({super.key, this.onDeleted});

  final VoidCallback? onDeleted;

  @override
  Widget build(BuildContext context) {
    return PopupMenuButton<bool>(
      tooltip: 'Account options',
      onSelected: (delete) {
        if (delete) {
          confirmAccountDeletion(context, onDeleted: onDeleted);
        } else {
          context.push('/legal-privacy');
        }
      },
      itemBuilder: (_) => const [
        PopupMenuItem(value: false, child: Text('Privacy Policy')),
        PopupMenuItem(value: true, child: Text('Delete Account')),
      ],
    );
  }
}
