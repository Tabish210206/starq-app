import { OtpPurpose } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { OtpService } from './otp.service';
import { DevMockOtpProvider } from './providers/dev-mock.provider';
import { DiOtpProvider } from './providers/diotp.provider';
import { Fast2SmsOtpProvider } from './providers/fast2sms.provider';
import { Msg91OtpProvider } from './providers/msg91.provider';

// Run against a freshly migrated, disposable PostgreSQL database, never a shared DB.
const databaseUrl = process.env.STARQ_TEST_DATABASE_URL;
const integration = databaseUrl ? describe : describe.skip;
const phone = '9000000000';
const ip = '192.0.2.10';
const { LOGIN, REGISTER } = OtpPurpose;

integration('OTP delivery and durable challenges', () => {
  let prisma: PrismaService;
  let send: jest.SpyInstance;

  beforeAll(() => {
    prisma = new PrismaService({ datasources: { db: { url: databaseUrl } } });
  });
  beforeEach(async () => {
    await prisma.otpCode.deleteMany({ where: { phone: { startsWith: '90000000' } } });
    jest.replaceProperty(process, 'env', {
      ...process.env, NODE_ENV: 'production', PLAY_REVIEW_MODE: 'false',
      DIOTP_API_KEY: '', FAST2SMS_API_KEY: 'local-sms-fixture', MSG91_AUTH_KEY: '', MSG91_TEMPLATE_ID: '',
    });
    send = jest.spyOn(global, 'fetch').mockImplementation(async () => Response.json({ return: true }));
  });
  afterEach(() => jest.restoreAllMocks());
  afterAll(async () => {
    try {
      await prisma.otpCode.deleteMany({ where: { phone: { startsWith: '90000000' } } });
    } finally {
      await prisma.$disconnect();
    }
  });

  function service() {
    return new OtpService(new Fast2SmsOtpProvider(), new Msg91OtpProvider(), new DevMockOtpProvider(), prisma, new DiOtpProvider());
  }

  function dispatchedCode() {
    return JSON.parse(send.mock.lastCall![1].body).variables_values as string;
  }

  it('sends a six-digit code via the configured provider without disclosing it in production', async () => {
    await expect(service().send('123', REGISTER, ip)).rejects.toMatchObject({ status: 400 });
    const result = await service().send(phone, REGISTER, ip);
    expect(result).toMatchObject({ success: true, expiresIn: 300, resendIn: 30 });
    expect(result).not.toHaveProperty('devOtp');
    expect(dispatchedCode()).toMatch(/^\d{6}$/);
  });

  it('binds a registration code to its purpose and consumes it once across service instances', async () => {
    await service().send(phone, REGISTER, ip);
    const code = dispatchedCode();
    await expect(service().verify(phone, LOGIN, code)).rejects.toMatchObject({ status: 400 });
    const attempts = await Promise.allSettled([service().verify(phone, REGISTER, code), service().verify(phone, REGISTER, code)]);
    expect(attempts.map(({ status }) => status).sort()).toEqual(['fulfilled', 'rejected']);
  });

  it('rejects a correct code after three incorrect guesses', async () => {
    const otp = service();
    await otp.send(phone, LOGIN, ip);
    const code = dispatchedCode();
    for (let attempt = 0; attempt < 3; attempt++) {
      await expect(otp.verify(phone, LOGIN, '000000')).rejects.toMatchObject({ status: 400 });
    }
    await expect(otp.verify(phone, LOGIN, code)).rejects.toThrow('Request a new verification code');
  });

  it('rejects an expired code, even if it is correct', async () => {
    const otp = service();
    await otp.send(phone, LOGIN, ip);
    await prisma.otpCode.updateMany({ where: { phone }, data: { expiresAt: new Date(0) } });
    await expect(otp.verify(phone, LOGIN, dispatchedCode())).rejects.toMatchObject({ status: 400 });
  });

  it('reserves phone quota for concurrent sends regardless of purpose or IP', async () => {
    const attempts = await Promise.allSettled([service().send(phone, LOGIN, ip), service().send(phone, REGISTER, '192.0.2.11')]);
    expect(attempts).toContainEqual({ status: 'rejected', reason: expect.objectContaining({ status: 429 }) });
    expect(send).toHaveBeenCalledTimes(1);
  });

  it('caps hourly phone sends even if each request uses a different IP', async () => {
    const otp = service();
    for (let attempt = 0; attempt < 5; attempt++) {
      await otp.send(phone, LOGIN, `192.0.2.${attempt + 1}`);
      await prisma.$executeRaw`UPDATE "OtpCode" SET "createdAt" = "createdAt" - interval '31 seconds' WHERE phone = ${phone}`;
    }
    await expect(otp.send(phone, REGISTER, ip)).rejects.toMatchObject({ status: 429 });
    expect(send).toHaveBeenCalledTimes(5);
  });

  it('caps hourly sends by IP across phone numbers and allows a different IP', async () => {
    const otp = service();
    const numbers = Array.from({ length: 21 }, (_, index) => String(9000000000 + index));
    for (const number of numbers.slice(0, 20)) await otp.send(number, LOGIN, ip);
    await expect(otp.send(numbers[20], LOGIN, ip)).rejects.toMatchObject({ status: 429 });
    expect(send).toHaveBeenCalledTimes(20);
    await expect(otp.send(numbers[20], LOGIN, '192.0.2.11')).resolves.toMatchObject({ success: true });
  });

  it('does not activate a failed delivery or let retries bypass cooldown', async () => {
    send.mockImplementationOnce(async () => Response.json({ return: false }, { status: 503 }));
    const otp = service();
    await expect(otp.send(phone, LOGIN, ip)).rejects.toMatchObject({ status: 503 });
    await expect(otp.verify(phone, LOGIN, dispatchedCode())).rejects.toMatchObject({ status: 400 });
    await expect(otp.send(phone, LOGIN, ip)).rejects.toMatchObject({ status: 429 });
  });

  it.each([false, true])('replaces the current code only on successful resend (success: %s)', async (success) => {
    const otp = service();
    await otp.send(phone, LOGIN, ip);
    const original = dispatchedCode();
    await prisma.$executeRaw`UPDATE "OtpCode" SET "createdAt" = "createdAt" - interval '31 seconds' WHERE phone = ${phone}`;

    if (success) {
      await otp.send(phone, LOGIN, ip);
      const replacement = dispatchedCode();
      await expect(otp.verify(phone, LOGIN, original)).rejects.toMatchObject({ status: 400 });
      await expect(otp.verify(phone, LOGIN, replacement)).resolves.toBeUndefined();
    } else {
      send.mockImplementationOnce(async () => Response.json({ return: false }, { status: 503 }));
      await expect(otp.send(phone, LOGIN, ip)).rejects.toMatchObject({ status: 503 });
      await expect(otp.verify(phone, LOGIN, dispatchedCode())).rejects.toMatchObject({ status: 400 });
      await expect(otp.verify(phone, LOGIN, original)).resolves.toBeUndefined();
      await expect(otp.send(phone, LOGIN, ip)).rejects.toMatchObject({ status: 429 });
    }
  });

  it('uses MSG91 when configured without Fast2SMS', async () => {
    Object.assign(process.env, { FAST2SMS_API_KEY: '', MSG91_AUTH_KEY: 'local-msg91-fixture', MSG91_TEMPLATE_ID: 'review-template' });
    send.mockImplementationOnce(async () => Response.json({ type: 'success' }));
    await expect(service().send(phone, REGISTER, ip)).resolves.toMatchObject({ success: true });
    const delivery = send.mock.lastCall![0] as URL;
    expect(delivery.hostname).toBe('control.msg91.com');
    expect(delivery.searchParams.get('template_id')).toBe('review-template');
    expect(delivery.searchParams.get('otp')).toMatch(/^\d{6}$/);
  });

  it('persists a DiOTP challenge for six-digit verification across service instances', async () => {
    process.env.DIOTP_API_KEY = 'local-diotp-fixture';
    const requestId = 'diotp-integration-challenge';
    send.mockImplementationOnce(async () => Response.json({
      request_id: requestId,
      expires_at: new Date(Date.now() + 300_000).toISOString(),
    })).mockImplementationOnce(async () => Response.json({
      error: { code: 'invalid_code' },
    }, { status: 400 })).mockImplementationOnce(async () => Response.json({
      request_id: requestId, verified: true,
    }));

    const result = await service().send(phone, REGISTER, ip);
    expect(result).toMatchObject({ success: true, resendIn: 30 });
    expect(result).not.toHaveProperty('devOtp');
    expect(send).toHaveBeenNthCalledWith(1, 'https://api-diotp.diorbit.com/v1/otp/send', expect.objectContaining({
      body: JSON.stringify({ to: phone, country_code: 91, channel: 'sms', digits: 6, purpose: 'signup' }),
    }));
    const session = await prisma.otpCode.findFirstOrThrow({ where: { phone, purpose: REGISTER } });
    expect(session.providerRequestId).toBe(requestId);

    await expect(service().verify(phone, LOGIN, '012345')).rejects.toMatchObject({ status: 400 });
    await expect(service().verify(phone, REGISTER, '000000')).rejects.toMatchObject({ status: 400 });
    await expect(service().verify(phone, REGISTER, '012345')).resolves.toBeUndefined();
    expect(send).toHaveBeenNthCalledWith(3, 'https://api-diotp.diorbit.com/v1/otp/verify', expect.objectContaining({
      body: JSON.stringify({ request_id: requestId, code: '012345' }),
    }));
    await expect(service().verify(phone, REGISTER, '012345')).rejects.toMatchObject({ status: 400 });
    expect(send).toHaveBeenCalledTimes(3);
  });
});
