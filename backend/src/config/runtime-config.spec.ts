import { randomBytes } from 'node:crypto';
import { validateEnvironment } from './runtime-config';

const production = {
  NODE_ENV: 'production', JWT_SECRET: randomBytes(32).toString('hex'),
  FAST2SMS_API_KEY: 'local-unused-fixture', OTP_TRUST_PROXY_HOPS: '0',
};

describe('production environment validation', () => {
  it.each([
    { JWT_SECRET: '' },
    { JWT_SECRET: 'a'.repeat(64) },
    { JWT_SECRET: 'abcdefghijklmnop'.repeat(4) },
    { JWT_SECRET: 'change_me_to_a_long_random_string' },
    { ALLOW_MOCK_PAYMENTS: 'TrUe' },
    { ALLOW_INSECURE_SOCIAL_LOGIN: 'TRUE' },
    { OTP_REQUIRED: 'FaLsE' },
    { OTP_TRUST_PROXY_HOPS: '2' },
  ])('rejects an unsafe %j override', (override) => {
    expect(() => validateEnvironment({ ...production, ...override })).toThrow(Object.keys(override)[0]);
  });

  it('accepts Render-style base64 secrets with 256 bits of random material', () => {
    const config = { ...production, JWT_SECRET: randomBytes(32).toString('base64') };
    expect(validateEnvironment(config)).toEqual(config);
  });

  it('requires a supported SMS configuration, including a template for MSG91', () => {
    const partial = { ...production, FAST2SMS_API_KEY: '', MSG91_AUTH_KEY: 'local-unused-fixture' };
    expect(() => validateEnvironment(partial)).toThrow('MSG91_TEMPLATE_ID');
    const complete = { ...partial, MSG91_TEMPLATE_ID: 'otp-template' };
    expect(validateEnvironment(complete)).toEqual(complete);
  });

  it('requires an explicit ingress trust decision for public OTP', () => {
    expect(() => validateEnvironment({ ...production, OTP_TRUST_PROXY_HOPS: undefined })).toThrow('OTP_TRUST_PROXY_HOPS');
    const proxied = { ...production, OTP_TRUST_PROXY_HOPS: '1' };
    expect(validateEnvironment(proxied)).toEqual(proxied);
  });

  const paid = {
    ...production,
    RAZORPAY_KEY_ID: 'rzp_live_LocalFixture123',
    RAZORPAY_KEY_SECRET: randomBytes(16).toString('hex'),
    RAZORPAY_WEBHOOK_SECRET: randomBytes(32).toString('hex'),
  };

  it.each<[string, string | undefined]>([
    ['RAZORPAY_KEY_ID', 'rzp_live_XXXXXXXXXXXX'],
    ['RAZORPAY_KEY_ID', 'rzp_test_LocalFixture123'],
    ['RAZORPAY_KEY_ID', undefined],
    ['RAZORPAY_KEY_SECRET', undefined],
    ['RAZORPAY_KEY_SECRET', 'XXXXXXXXXXXXXXXXXXXX'],
    ['RAZORPAY_WEBHOOK_SECRET', undefined],
    ['RAZORPAY_WEBHOOK_SECRET', 'choose_a_webhook_secret'],
    ['RAZORPAY_WEBHOOK_SECRET', '1234567890123456'],
    ['RAZORPAY_WEBHOOK_SECRET', '0123456789abcdef'.repeat(4)],
    ['RAZORPAY_WEBHOOK_SECRET', 'f'.repeat(64)],
    ['RAZORPAY_WEBHOOK_SECRET', paid.RAZORPAY_KEY_SECRET],
  ])('rejects unsafe production payment configuration for %s (%s)', (key, value) => {
    expect(() => validateEnvironment({ ...paid, [key]: value })).toThrow(key);
  });

  it('accepts complete live configuration and allows payments to be disabled', () => {
    expect(validateEnvironment(paid)).toEqual(paid);
    expect(validateEnvironment(production)).toEqual(production);
  });

  it('requires a distinct review signing key and a secured upstream origin', () => {
    const origin = 'https://reviews.example.com';
    const secret = randomBytes(32).toString('hex');
    const routing = { ...production, PLAY_REVIEW_ORIGIN: origin, PLAY_REVIEW_JWT_SECRET: secret };
    expect(validateEnvironment(routing)).toEqual(routing);
    expect(() => validateEnvironment({ ...routing, PLAY_REVIEW_ORIGIN: 'http://reviews.example.com' })).toThrow('PLAY_REVIEW_ORIGIN');
    expect(() => validateEnvironment({ ...routing, PLAY_REVIEW_JWT_SECRET: production.JWT_SECRET })).toThrow('PLAY_REVIEW_JWT_SECRET');
    expect(() => validateEnvironment({ ...routing, PLAY_REVIEW_MODE: 'true' })).toThrow('PLAY_REVIEW_ORIGIN');
    expect(() => validateEnvironment({ ...routing, PLAY_REVIEW_JWT_SECRET: '' })).toThrow('PLAY_REVIEW_JWT_SECRET');
  });

  const counting = Buffer.from([...Array(32).keys()]);
  const block = randomBytes(16);
  const nearlyRepeated = Buffer.concat([block, block]);
  nearlyRepeated[31] ^= 0xff;
  const predictableKeys: Array<[string, string]> = [
    ['a repeated 00..0f block', Buffer.concat([counting.subarray(0, 16), counting.subarray(0, 16)]).toString('hex')],
    ['an ascending 00..1f run', counting.toString('hex')],
    ['a descending run', Buffer.from(counting).reverse().toString('hex')],
    ['a stepped run', Buffer.from(counting.map((b) => b * 7)).toString('hex')],
    ['a repeated random block', block.toString('hex').repeat(2)],
    ['a nearly repeated random block', nearlyRepeated.toString('hex')],
    ['a repeated block in base64', block.toString('base64').replace(/=+$/, '').repeat(3)],
    ['an ascending hex text', '0123456789abcdef'.repeat(4)],
  ];
  const routing = {
    ...production, PLAY_REVIEW_ORIGIN: 'https://reviews.example.com', PLAY_REVIEW_JWT_SECRET: randomBytes(32).toString('hex'),
  };
  const callers: Array<[string, Record<string, string | undefined>]> = [
    ['JWT_SECRET', production], ['PLAY_REVIEW_JWT_SECRET', routing], ['RAZORPAY_WEBHOOK_SECRET', paid],
  ];

  describe.each(callers)('%s', (key, base) => {
    it.each(predictableKeys)('rejects %s', (_, value) => {
      expect(() => validateEnvironment({ ...base, [key]: value })).toThrow(key);
    });

    it('accepts generated keys', () => {
      const encodings: BufferEncoding[] = key === 'RAZORPAY_WEBHOOK_SECRET' ? ['hex'] : ['hex', 'base64'];
      for (let i = 0; i < 500; i++) {
        for (const encoding of encodings) {
          const config = { ...base, [key]: randomBytes(32 + (i % 3) * 16).toString(encoding) };
          expect(validateEnvironment(config)).toEqual(config);
        }
      }
    });
  });

  it('requires every Razorpay credential to be unset in review mode', () => {
    const review = { ...production, FAST2SMS_API_KEY: '', PLAY_REVIEW_MODE: 'true' };
    expect(validateEnvironment(review)).toEqual(review);
    expect(() => validateEnvironment({ ...review, RAZORPAY_KEY_ID: 'rzp_test_fixture' })).toThrow('RAZORPAY_KEY_ID');
    expect(() => validateEnvironment({ ...review, RAZORPAY_KEY_SECRET: paid.RAZORPAY_KEY_SECRET })).toThrow('RAZORPAY_KEY_SECRET');
    expect(() => validateEnvironment({ ...review, RAZORPAY_WEBHOOK_SECRET: paid.RAZORPAY_WEBHOOK_SECRET })).toThrow('RAZORPAY_WEBHOOK_SECRET');
  });
});
