import 'package:flutter_test/flutter_test.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'package:starq_app/core/utils/validators.dart';
import 'package:starq_app/features/auth/presentation/auth_provider.dart';

import 'auth_test.dart' show FakeApiClient, FakeSecureStorage;

// Must match backend/src/auth/play-review-accounts.ts.
const reviewers = {
  'customer@review.starq.test': 'CUSTOMER',
  'partner@review.starq.test': 'PARTNER',
  'admin@review.starq.test': 'ADMIN',
};

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();
  setUp(() => SharedPreferences.setMockInitialValues({}));

  test('the release sign-in validator accepts every Play reviewer fixture email', () {
    for (final email in reviewers.keys) {
      expect(AppValidators.email(email), isNull, reason: email);
    }
    // Why the fixtures do not use the reserved .invalid suffix: the client rejects it before any request.
    expect(AppValidators.email('customer@review.starq.invalid'), isNotNull);
  });

  for (final MapEntry(key: email, value: role) in reviewers.entries) {
    test('$email signs in through the app API contract as $role', () async {
      final api = FakeApiClient()
        ..mockResponseData = {
          'accessToken': 'review-token',
          'user': {'id': 'play-review', 'email': email, 'fullName': 'Play Review', 'role': role},
        };
      final storage = FakeSecureStorage();
      final auth = AuthProvider(api, storage);
      expect(await auth.login(' ${email.toUpperCase()} ', 'fixture-password'), isTrue);
      expect(api.lastPath, '/auth/login');
      expect(api.lastData, {'email': email, 'password': 'fixture-password'});
      expect(storage.token, 'review-token');
      expect(auth.currentUser?.role, role);
    });
  }

  test('the partner reviewer can switch back to Partner Mode after Customer Mode was saved', () async {
    final api = FakeApiClient()
      ..mockResponseData = {
        'accessToken': 'customer-mode',
        'user': {'id': 'play-review-partner', 'email': 'partner@review.starq.test', 'fullName': 'Play Review Partner', 'role': 'CUSTOMER'},
      };
    final auth = AuthProvider(api, FakeSecureStorage());
    expect(await auth.login('partner@review.starq.test', 'fixture-password'), isTrue);
    expect(auth.currentUser?.role, 'CUSTOMER');
    api.mockResponseData = {
      'accessToken': 'partner-mode',
      'user': {'id': 'play-review-partner', 'email': 'partner@review.starq.test', 'fullName': 'Play Review Partner', 'role': 'PARTNER'},
    };
    expect(await auth.switchMode('PARTNER'), isTrue);
    expect(api.lastPath, '/auth/switch-mode');
    expect(api.lastData, {'role': 'PARTNER'});
    expect(auth.currentUser?.role, 'PARTNER');
  });
}
