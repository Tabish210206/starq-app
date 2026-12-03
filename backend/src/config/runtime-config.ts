import { randomBytes } from 'node:crypto';

const localJwtSecret = randomBytes(32).toString('hex');

type Environment = Record<string, string | undefined>;

export function jwtSecret(configured?: string): string {
  return configured?.trim() || localJwtSecret;
}

export function smsProvider(env: Environment): 'FAST2SMS' | 'MSG91' | undefined {
  if (env.FAST2SMS_API_KEY?.trim()) return 'FAST2SMS';
  if (env.MSG91_AUTH_KEY?.trim() && env.MSG91_TEMPLATE_ID?.trim()) return 'MSG91';
}

export function trustProxy(env: Environment): 1 | false {
  return env.OTP_TRUST_PROXY_HOPS === '1' ? 1 : false;
}

export function validateEnvironment(env: Environment): Environment {
  if (env.OTP_TRUST_PROXY_HOPS !== undefined && !['0', '1'].includes(env.OTP_TRUST_PROXY_HOPS)) {
    throw new Error('OTP_TRUST_PROXY_HOPS must be 0 (direct) or 1 (one trusted ingress)');
  }
  if (env.PLAY_REVIEW_MODE !== undefined && !['true', 'false'].includes(env.PLAY_REVIEW_MODE)) {
    throw new Error('PLAY_REVIEW_MODE must be true or false');
  }
  if (env.PLAY_REVIEW_MODE === 'true') {
    const keyId = env.RAZORPAY_KEY_ID?.trim();
    if (keyId && !keyId.startsWith('rzp_test_')) {
      throw new Error('PLAY_REVIEW_MODE requires RAZORPAY_KEY_ID to be unset or a Razorpay test key');
    }
  }
  if (env.NODE_ENV !== 'production') return env;

  const secret = env.JWT_SECRET?.trim() ?? '';
  const key = /^(?:[a-f0-9]{2}){32,}$/i.test(secret)
    ? Buffer.from(secret, 'hex')
    : /^[A-Za-z0-9+/_-]+={0,2}$/.test(secret) ? Buffer.from(secret, 'base64') : undefined;
  if (!key || key.length < 32 || new Set(key).size < 16) {
    throw new Error('JWT_SECRET must be a strong random secret; generate one with openssl rand -hex 32');
  }
  if (env.OTP_REQUIRED !== undefined && env.OTP_REQUIRED.toLowerCase() !== 'true') {
    throw new Error('OTP_REQUIRED must be true in production');
  }
  for (const flag of ['ALLOW_MOCK_PAYMENTS', 'ALLOW_INSECURE_SOCIAL_LOGIN']) {
    if (env[flag] !== undefined && env[flag].toLowerCase() !== 'false') {
      throw new Error(`${flag} must be false in production`);
    }
  }
  if (env.PLAY_REVIEW_MODE !== 'true' && !smsProvider(env)) {
    throw new Error('Configure FAST2SMS_API_KEY or both MSG91_AUTH_KEY and MSG91_TEMPLATE_ID in production');
  }
  if (env.PLAY_REVIEW_MODE !== 'true' && env.OTP_TRUST_PROXY_HOPS === undefined) {
    throw new Error('Set OTP_TRUST_PROXY_HOPS in production after verifying the ingress topology (see docs/DEPLOY.md)');
  }
  return env;
}
