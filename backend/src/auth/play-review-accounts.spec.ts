import { playReviewAccounts } from './play-review-accounts';

// Mirrors AppValidators.email in lib/core/utils/validators.dart: the app sends no other address.
const clientEmail = /^[\w\-.]+@([\w-]+\.)+[\w-]{2,4}$/;

describe('Play review fixture accounts', () => {
  it('use reserved test-domain emails the release app accepts at sign-in', () => {
    expect(playReviewAccounts.map((a) => a.email)).toEqual([
      'customer@review.starq.test', 'partner@review.starq.test', 'admin@review.starq.test',
    ]);
    for (const { email } of playReviewAccounts) expect(email).toMatch(clientEmail);
  });
});
