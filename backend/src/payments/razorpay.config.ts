// eslint-disable-next-line @typescript-eslint/no-var-requires
const Razorpay = require('razorpay');

/** Central place to decide whether real Razorpay is configured and whether mock payments are allowed. */
export function razorpayKeys() {
  const keyId = (process.env.RAZORPAY_KEY_ID || '').trim();
  const keySecret = (process.env.RAZORPAY_KEY_SECRET || '').trim();
  const configured =
    !!keyId && !!keySecret &&
    !keyId.includes('placeholder') && !keyId.startsWith('dummy') &&
    !keySecret.includes('your_') && !keySecret.startsWith('dummy');
  return { keyId, keySecret, configured, isLive: keyId.startsWith('rzp_live_') };
}

/** Mock (fake) payments are only ever allowed outside production AND when Razorpay keys are absent. */
export function mockPaymentsAllowed() {
  if (process.env.NODE_ENV === 'production' || process.env.PLAY_REVIEW_MODE === 'true') return false;
  if ((process.env.ALLOW_MOCK_PAYMENTS ?? 'true').toLowerCase() === 'false') return false;
  return !razorpayKeys().configured;
}

let client: any = null;
export function razorpayClient(): any | null {
  const { keyId, keySecret, configured } = razorpayKeys();
  if (!configured) return null;
  if (!client) client = new Razorpay({ key_id: keyId, key_secret: keySecret });
  return client;
}
