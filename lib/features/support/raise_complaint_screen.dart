import 'package:flutter/material.dart';
import 'package:go_router/go_router.dart';
import 'package:starq_app/app/theme/app_theme.dart';
import 'package:starq_app/core/errors/app_exception.dart';
import 'package:starq_app/core/network/api_client.dart';
import 'package:starq_app/features/booking/domain/booking_model.dart' as bm;
import 'package:starq_app/features/support/complaint_model.dart';

class RaiseComplaintScreen extends StatefulWidget {
  final String? bookingId;
  const RaiseComplaintScreen({super.key, this.bookingId});

  @override
  State<RaiseComplaintScreen> createState() => _RaiseComplaintScreenState();
}

class _RaiseComplaintScreenState extends State<RaiseComplaintScreen> {
  final _api = ApiClient();
  final _formKey = GlobalKey<FormState>();
  final _subject = TextEditingController();
  final _description = TextEditingController();
  String _category = 'SERVICE_QUALITY';
  String? _bookingId;
  List<bm.Booking> _bookings = [];
  bool _loadingBookings = true;
  bool _submitting = false;

  @override
  void initState() {
    super.initState();
    _bookingId = widget.bookingId;
    _loadBookings();
  }

  @override
  void dispose() {
    _subject.dispose();
    _description.dispose();
    super.dispose();
  }

  Future<void> _loadBookings() async {
    try {
      final res = await _api.get('/bookings');
      final list = (res.data as List)
          .map((e) => bm.Booking.fromJson(Map<String, dynamic>.from(e as Map)))
          .where((b) => b.status != bm.BookingStatus.draft)
          .toList();
      if (!mounted) return;
      setState(() => _bookings = list);
    } catch (_) {
      // Booking link is optional, ignore failures.
    } finally {
      if (mounted) setState(() => _loadingBookings = false);
    }
  }

  Future<void> _submit() async {
    if (!_formKey.currentState!.validate()) return;
    setState(() => _submitting = true);
    try {
      await _api.post('/complaints', data: {
        'category': _category,
        'subject': _subject.text.trim(),
        'description': _description.text.trim(),
        if (_bookingId != null && _bookingId!.isNotEmpty) 'bookingId': _bookingId,
      });
      if (!mounted) return;
      ScaffoldMessenger.of(context).showSnackBar(
        const SnackBar(content: Text('Complaint registered. Our team will get back to you soon.')),
      );
      context.pop(true);
    } on AppException catch (e) {
      if (!mounted) return;
      ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(e.message), backgroundColor: Colors.red));
    } catch (_) {
      if (!mounted) return;
      ScaffoldMessenger.of(context).showSnackBar(
        const SnackBar(content: Text('Could not submit complaint. Please try again.'), backgroundColor: Colors.red),
      );
    } finally {
      if (mounted) setState(() => _submitting = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final hasPreselected = _bookingId != null && !_bookings.any((b) => b.id == _bookingId);
    return Scaffold(
      backgroundColor: Colors.white,
      appBar: AppBar(
        leading: IconButton(
          icon: const Icon(Icons.arrow_back_ios_new, size: 18),
          onPressed: () => context.canPop() ? context.pop() : context.go('/help'),
        ),
        title: const Text('Raise a complaint'),
      ),
      body: Form(
        key: _formKey,
        child: ListView(
          padding: const EdgeInsets.all(20),
          children: [
            Text('Tell us what went wrong. We usually respond within 24 hours.', style: AppTextStyles.body),
            const SizedBox(height: 18),
            DropdownButtonFormField<String>(
              value: _category,
              decoration: const InputDecoration(labelText: 'Category'),
              items: complaintCategoryLabels.entries
                  .map((e) => DropdownMenuItem(value: e.key, child: Text(e.value)))
                  .toList(),
              onChanged: (v) => setState(() => _category = v ?? 'OTHER'),
            ),
            const SizedBox(height: 14),
            if (_loadingBookings)
              const LinearProgressIndicator(minHeight: 2)
            else
              DropdownButtonFormField<String?>(
                value: hasPreselected ? null : _bookingId,
                isExpanded: true,
                decoration: const InputDecoration(labelText: 'Related booking (optional)'),
                items: [
                  const DropdownMenuItem<String?>(value: null, child: Text('Not related to a booking')),
                  ..._bookings.map((b) => DropdownMenuItem<String?>(
                        value: b.id,
                        child: Text(
                          '${b.bookingNumber} · ${b.service?.name ?? 'Wash'} · ${b.statusDisplay}',
                          overflow: TextOverflow.ellipsis,
                        ),
                      )),
                ],
                onChanged: (v) => setState(() => _bookingId = v),
              ),
            const SizedBox(height: 14),
            TextFormField(
              controller: _subject,
              maxLength: 120,
              decoration: const InputDecoration(labelText: 'Subject', hintText: 'e.g. Car not cleaned properly'),
              validator: (v) => (v == null || v.trim().isEmpty) ? 'Please add a subject' : null,
            ),
            const SizedBox(height: 6),
            TextFormField(
              controller: _description,
              maxLines: 6,
              maxLength: 2000,
              decoration: const InputDecoration(
                labelText: 'Describe the issue',
                alignLabelWithHint: true,
                hintText: 'What happened, when, and what would you like us to do?',
              ),
              validator: (v) =>
                  (v == null || v.trim().length < 10) ? 'Please write at least 10 characters' : null,
            ),
            const SizedBox(height: 20),
            ElevatedButton(
              onPressed: _submitting ? null : _submit,
              child: _submitting
                  ? const SizedBox(width: 20, height: 20, child: CircularProgressIndicator(strokeWidth: 2, color: Colors.white))
                  : const Text('Submit complaint'),
            ),
          ],
        ),
      ),
    );
  }
}
