import { ValidationPipe } from '@nestjs/common';
import { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import { trustProxy } from '../config/runtime-config';
import { PrismaService } from '../prisma/prisma.service';
import { AccountDeletionService } from './account-deletion.service';
import { AuthController } from './auth.controller';
import { AuthService } from './auth.service';

describe.each([
  { hops: '1', direct: '127.0.0.1', clientA: '198.51.100.7', clientB: '198.51.100.8' },
  { hops: '0', direct: '127.0.0.1', clientA: '127.0.0.1', clientB: '127.0.0.1' },
])('OTP client attribution with OTP_TRUST_PROXY_HOPS=$hops', ({ hops, direct, clientA, clientB }) => {
  let app: NestExpressApplication;
  let url: string;
  const sendOtp = jest.fn().mockResolvedValue({ success: true });

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      controllers: [AuthController],
      providers: [
        { provide: AuthService, useValue: { sendOtp } },
        { provide: PrismaService, useValue: {} },
        { provide: AccountDeletionService, useValue: {} },
      ],
    }).compile();
    app = moduleRef.createNestApplication<NestExpressApplication>();
    app.setGlobalPrefix('api/v1');
    app.set('trust proxy', trustProxy({ OTP_TRUST_PROXY_HOPS: hops }));
    app.useGlobalPipes(new ValidationPipe({ whitelist: true }));
    await app.listen(0, '127.0.0.1');
    url = `${await app.getUrl()}/api/v1/auth/otp/send`;
  });
  afterAll(() => app.close());
  beforeEach(() => sendOtp.mockClear());

  async function attributedIp(forwardedFor?: string) {
    const response = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...(forwardedFor ? { 'x-forwarded-for': forwardedFor } : {}) },
      body: JSON.stringify({ phone: '9876543210', purpose: 'LOGIN' }),
    });
    expect(response.status).toBe(200);
    return sendOtp.mock.lastCall![1] as string;
  }

  it('keys a request without forwarding headers on the socket address', async () => {
    expect(await attributedIp()).toBe(direct);
  });

  it('attributes the client address appended by the trusted ingress', async () => {
    expect(await attributedIp('198.51.100.7')).toBe(clientA);
    expect(await attributedIp('198.51.100.8')).toBe(clientB);
  });

  it('ignores client-supplied forwarding entries before the trusted hop', async () => {
    expect(await attributedIp('203.0.113.9, 198.51.100.7')).toBe(clientA);
    expect(await attributedIp('203.0.113.10, 203.0.113.11, 198.51.100.7')).toBe(clientA);
  });
});
