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

  it('does not permit live keys in review mode', () => {
    const review = { ...production, FAST2SMS_API_KEY: '', PLAY_REVIEW_MODE: 'true' };
    expect(validateEnvironment(review)).toEqual(review);
    expect(() => validateEnvironment({ ...review, RAZORPAY_KEY_ID: 'rzp_live_fixture' })).toThrow('RAZORPAY_KEY_ID');
  });
});
