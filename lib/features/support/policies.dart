/// In-app copies of STARQ's policies (source: docs/legal/*.md).
/// Keep these in sync with the published legal pages.
class PolicySection {
  final String heading;
  final List<String> points;
  const PolicySection(this.heading, this.points);
}

class Policy {
  final String id;
  final String title;
  final String summary;
  final List<PolicySection> sections;
  const Policy({required this.id, required this.title, required this.summary, required this.sections});
}

const List<Policy> starqPolicies = [
  Policy(
    id: 'terms',
    title: 'Terms & Conditions',
    summary: 'Rules for booking and using STARQ doorstep services.',
    sections: [
      PolicySection('1. Service scope & eligibility', [
        'STARQ provides doorstep car and bike cleaning services.',
        'By using the app you agree to these Terms. You must be at least 18 years old to book a service.',
      ]),
      PolicySection('2. Bookings, pricing & payment', [
        'Prices depend on your vehicle type, selected service and add-ons. The final price is calculated by our server.',
        'Payments are processed securely via Razorpay. A booking is confirmed only after the payment is verified.',
      ]),
      PolicySection('3. Availability & delays', [
        'We try to assign a service partner immediately after your booking is confirmed.',
        'Availability and timing depend on your location and which partners are available. Contact support for help with delays or changes.',
      ]),
      PolicySection('4. Customer responsibilities', [
        'Provide an accurate location and make sure our partner can legally access the vehicle at the scheduled time.',
        'Remove all valuables from the vehicle before the service begins.',
      ]),
      PolicySection('5. Vehicle condition & photos', [
        'STARQ is not responsible for pre-existing scratches, dents or mechanical faults.',
        'Partners may photograph the vehicle before and after service for quality and dispute resolution.',
      ]),
      PolicySection('6. Complaints & support', [
        'Report service-quality issues via Help & Support → Raise a complaint.',
      ]),
      PolicySection('7. Consumer rights', [
        'Subject to mandatory consumer rights, STARQ is not responsible for damage that was present before the service.',
      ]),
      PolicySection('8. Disputes & changes', [
        'These Terms are governed by the laws of India.',
        'We may update these terms; changes take effect once published in the app.',
      ]),
    ],
  ),
  Policy(
    id: 'refund',
    title: 'Cancellation & Refund Policy',
    summary: 'When you can cancel, and how refunds work.',
    sections: [
      PolicySection('1. Customer cancellations', [
        'You can cancel free of charge if more than 90 minutes remain before your scheduled service start time.',
        'At exactly 90 minutes or less before service, cancellations are strictly blocked in the app.',
        'Once the service has started, the booking cannot be cancelled in the app.',
      ]),
      PolicySection('2. Refund processing', [
        'Paid bookings cancelled within the allowed window show "Refund Pending". STARQ staff manually process captured payments in Razorpay.',
        'My Bookings shows "Refunded" after Razorpay processes the refund to your original payment method. Your bank may take longer to show the credit.',
      ]),
      PolicySection('3. Failed payments', [
        'If you were debited but the booking is not confirmed, check the payment from My Bookings before retrying. Contact Help & Support if the debit remains unresolved.',
      ]),
      PolicySection('4. Rescheduling', [
        'To change your time slot, cancel the booking (if more than 90 minutes remain) and create a new one, or contact support.',
      ]),
      PolicySection('5. Disputes', [
        'For cancellation or refund disputes, contact support with the booking reference.',
      ]),
    ],
  ),
  Policy(
    id: 'privacy',
    title: 'Privacy Policy',
    summary: 'What data we collect and how we protect it.',
    sections: [
      PolicySection('1. Information we collect', [
        'Account and service data includes your name, email, mobile number, vehicle details, addresses, booking and rewards history.',
        'We keep payment references, not full card numbers. Payment details entered at checkout are handled by Razorpay.',
        'Partner applications include contact information, a profile photo and an Aadhaar or PAN file for verification.',
        'We process reviews, complaints and, where supported, device tokens for booking updates.',
      ]),
      PolicySection('2. Location', [
        'Partners: live GPS is collected only during an active, assigned booking and stops when it ends.',
        'Customers: we do not track your live location. Location permission is used only to pick your service address.',
      ]),
      PolicySection('3. Vehicle photos', [
        'We may photograph your vehicle before and after service to document its condition.',
      ]),
      PolicySection('4. How we use your data', [
        'To confirm and assign bookings, process payments and refunds, send booking notifications and resolve complaints.',
      ]),
      PolicySection('5. Sharing', [
        'We do not sell your data.',
        'Assigned partners and customers receive details needed for their booking. Our providers include hosting, Google Maps, OpenStreetMap Nominatim for address lookup, Razorpay and the SMS provider; Firebase is used if push notifications are enabled.',
      ]),
      PolicySection('6. Retention & deletion', [
        'Delete your account in Profile or the partner Account options. Deletion signs you out on all devices and removes your saved addresses, vehicles, support records, reviews, GPS, and partner application files. Required booking and payment records are kept without your profile details.',
        'Resolve active bookings, jobs and pending payments before deletion. Use the account deletion page linked from the full privacy policy if you cannot use the app.',
      ]),
      PolicySection('7. Your rights', [
        'You can access, correct or request deletion of your data by contacting our Grievance Officer through Help & Support.',
      ]),
    ],
  ),
  Policy(
    id: 'consent',
    title: 'Vehicle Condition & Service Consent',
    summary: 'What you agree to when a partner works on your vehicle.',
    sections: [
      PolicySection('By booking, you agree that', [
        'The assigned STARQ partner may access your vehicle at the given address.',
        'You have removed all personal belongings, cash and valuables. STARQ is not liable for lost items.',
        'The partner may document (including photos) the vehicle\'s condition before the wash. STARQ is not responsible for pre-existing scratches, dents, peeling paint or mechanical faults.',
        'The service is limited to the package and add-ons you selected.',
      ]),
    ],
  ),
];

Policy policyById(String id) =>
    starqPolicies.firstWhere((p) => p.id == id, orElse: () => starqPolicies.first);

class FaqItem {
  final String q;
  final String a;
  const FaqItem(this.q, this.a);
}

const List<FaqItem> starqFaqs = [
  FaqItem('How long does a wash take?', 'Most services take 30–90 minutes depending on the package and vehicle size.'),
  FaqItem('Do I need to provide water or electricity?', 'No. Our partners carry their own water and equipment for doorstep washes.'),
  FaqItem('When is my booking confirmed?', 'Once STARQ verifies that Razorpay captured your payment. Check My Bookings for the current status.'),
  FaqItem('Money got debited but booking failed. What now?', 'Check the payment from My Bookings before retrying. If it is unresolved, raise a complaint with category "Payment".'),
  FaqItem('Can I track my service partner?', 'Yes. Once a partner is assigned and on the way, open the booking and tap "Track partner".'),
  FaqItem('How do I cancel?', 'You can cancel your booking as long as more than 90 minutes remain before your scheduled service start time. Within 90 minutes, cancellation is strictly blocked.'),
];
