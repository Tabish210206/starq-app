import { randomBytes } from 'node:crypto';

const localJwtSecret = randomBytes(32).toString('hex');

export type Environment = Record<string, string | undefined>;

export function jwtSecret(configured?: string): string {
  return configured?.trim() || localJwtSecret;
}

export function smsProvider(env: Environment): 'DIOTP' | 'FAST2SMS' | 'MSG91' | undefined {
  if (env.DIOTP_API_KEY?.trim()) return 'DIOTP';
  if (env.FAST2SMS_API_KEY?.trim()) return 'FAST2SMS';
  if (env.MSG91_AUTH_KEY?.trim() && env.MSG91_TEMPLATE_ID?.trim()) return 'MSG91';
}

export function trustProxy(env: Environment): 1 | false {
  return env.OTP_TRUST_PROXY_HOPS === '1' ? 1 : false;
}

const razorpayVariables = ['RAZORPAY_KEY_ID', 'RAZORPAY_KEY_SECRET', 'RAZORPAY_WEBHOOK_SECRET'] as const;

// True when the sequence mostly repeats itself at some shift: repeated blocks, and (applied to the
// byte-to-byte deltas) counting runs such as 00 01 02 … or a repeated ascending block. For random
// keys a shifted match has probability 1/256 per byte, so a half-matching shift never happens by chance.
function hasShortPeriod(values: number[]): boolean {
  for (let shift = 1; shift <= values.length / 2; shift++) {
    let matches = 0;
    for (let i = shift; i < values.length; i++) if (values[i] === values[i - shift]) matches++;
    if (matches * 2 >= values.length - shift) return true;
  }
  return false;
}

function looksGenerated(bytes: Uint8Array): boolean {
  const values = [...bytes];
  const deltas = values.slice(1).map((value, i) => (value - values[i] + 256) % 256);
  return !hasShortPeriod(values) && !hasShortPeriod(deltas);
}

// Format and structure only: startup cannot prove randomness, so docs/DEPLOY.md requires generating
// every key with `openssl rand -hex 32` (or the platform's generator).
function hasRandomKeyFormat(secret: string): boolean {
  const key = /^(?:[a-f0-9]{2}){32,}$/i.test(secret)
    ? Buffer.from(secret, 'hex')
    : /^[A-Za-z0-9+/_-]+={0,2}$/.test(secret) ? Buffer.from(secret, 'base64') : undefined;
  return !!key && key.length >= 32 && new Set(key).size >= 16 &&
    looksGenerated(key) && looksGenerated(Buffer.from(secret.toLowerCase()));
}

export function playReviewUpstream(env: Environment) {
  const origin = env.PLAY_REVIEW_ORIGIN;
  const secret = env.PLAY_REVIEW_JWT_SECRET?.trim();
  if (!origin && !secret) return;
  let url: URL;
  try {
    url = new URL(origin ?? '');
  } catch {
    throw new Error('PLAY_REVIEW_ORIGIN must be an HTTPS origin');
  }
  if (env.PLAY_REVIEW_MODE === 'true' || url.username || url.password ||
      url.pathname !== '/' || url.search || url.hash ||
      (url.protocol !== 'https:' && !(env.NODE_ENV === 'test' && url.protocol === 'http:' && url.hostname === '127.0.0.1'))) {
    throw new Error('PLAY_REVIEW_ORIGIN must be an HTTPS origin configured only on the public API');
  }
  if (!secret || !hasRandomKeyFormat(secret) || secret === jwtSecret(env.JWT_SECRET)) {
    throw new Error('PLAY_REVIEW_JWT_SECRET must be the distinct signing key of the review service');
  }
  return { origin: url.origin, secret };
}

function validatePayments(env: Environment) {
  const values = razorpayVariables.map((name) => env[name] ?? '');
  if (env.PLAY_REVIEW_MODE === 'true') {
    const configured = razorpayVariables.find((_, index) => values[index] !== '');
    if (configured) throw new Error(`PLAY_REVIEW_MODE requires ${configured} to be unset`);
    return;
  }
  if (env.NODE_ENV !== 'production' || values.every((value) => value === '')) return;

  const [id, merchantSecret, webhookSecret] = values;
  const placeholder = /placeholder|^dummy|^your_|^change_me|^choose_a_webhook_secret$|^x+$/i;
  if (!/^rzp_live_[a-zA-Z0-9]+$/.test(id) || placeholder.test(id.slice(9))) {
    throw new Error('RAZORPAY_KEY_ID must be a live merchant key');
  }
  if (!/^[a-zA-Z0-9]{16,}$/.test(merchantSecret) || placeholder.test(merchantSecret)) {
    throw new Error('RAZORPAY_KEY_SECRET must be a live merchant secret');
  }
  if (!/^([0-9a-f]{2}){32,}$/i.test(webhookSecret) || !hasRandomKeyFormat(webhookSecret) ||
      placeholder.test(webhookSecret) ||
      webhookSecret === merchantSecret || webhookSecret === id) {
    throw new Error('RAZORPAY_WEBHOOK_SECRET must be a separate strong signing secret');
  }
}

export function validateEnvironment(env: Environment): Environment {
  if (env.OTP_TRUST_PROXY_HOPS !== undefined && !['0', '1'].includes(env.OTP_TRUST_PROXY_HOPS)) {
    throw new Error('OTP_TRUST_PROXY_HOPS must be 0 (direct) or 1 (one trusted ingress)');
  }
  if (env.PLAY_REVIEW_MODE !== undefined && !['true', 'false'].includes(env.PLAY_REVIEW_MODE)) {
    throw new Error('PLAY_REVIEW_MODE must be true or false');
  }
  validatePayments(env);
  playReviewUpstream(env);
  if (env.NODE_ENV !== 'production') return env;

  const secret = env.JWT_SECRET?.trim() ?? '';
  if (!hasRandomKeyFormat(secret)) {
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
    throw new Error('Configure DIOTP_API_KEY, FAST2SMS_API_KEY or both MSG91_AUTH_KEY and MSG91_TEMPLATE_ID in production');
  }
  if (env.PLAY_REVIEW_MODE !== 'true' && env.OTP_TRUST_PROXY_HOPS === undefined) {
    throw new Error('Set OTP_TRUST_PROXY_HOPS in production after verifying the ingress topology (see docs/DEPLOY.md)');
  }
  return env;
}
