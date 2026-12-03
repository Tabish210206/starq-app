import { randomBytes } from 'node:crypto';
import { Controller, Get, INestApplication, Post, UseGuards, ValidationPipe } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import * as bcrypt from 'bcryptjs';
import { AccountDeletionService } from './account-deletion.service';
import { AuthController } from './auth.controller';
import { AuthService } from './auth.service';
import { JwtAuthGuard } from './jwt-auth.guard';
import { JwtStrategy } from './jwt.strategy';
import { OtpService } from './otp/otp.service';
import { playReviewAccounts, playReviewIssuer } from './play-review-accounts';
import { playReviewRouting } from './play-review-routing';
import { Roles } from './roles.decorator';
import { RolesGuard } from './roles.guard';
import { PrismaService } from '../prisma/prisma.service';
import { PrivateStorageService } from '../storage/private-storage.service';

@UseGuards(JwtAuthGuard, RolesGuard)
@Controller()
class FixtureReads {
  @Roles('ADMIN')
  @Get('admin/stats')
  stats() { return { fixture: 'admin' }; }

  @Roles('PARTNER')
  @Get('partners/bookings')
  jobs() { return { fixture: 'partner' }; }

  @Get('bookings')
  bookings() { return { fixture: 'customer' }; }
}

@Controller('auth')
class PublicAuthProbe {
  @Post('login')
  login() { return { service: 'public' }; }

  @Post('otp/send')
  otp() { return { service: 'public' }; }

  @Post('register')
  register() { return { service: 'public' }; }
}

describe('Play review routing across disposable HTTP services', () => {
  const secret = randomBytes(32).toString('hex');
  const publicKey = randomBytes(32).toString('hex');
  const password = randomBytes(24).toString('hex');
  const apps: INestApplication[] = [];
  let reviewBase: string;
  let publicBase: string;
  let publicGuard: JwtStrategy;

  async function listen(
    app: NestExpressApplication,
    env: Record<string, string>,
  ): Promise<string> {
    apps.push(app);
    app.setGlobalPrefix('api/v1');
    app.useBodyParser('json');
    app.use(playReviewRouting(env));
    app.useGlobalPipes(new ValidationPipe({ whitelist: true }));
    await app.listen(0, '127.0.0.1');
    return `${await app.getUrl()}/api/v1`;
  }

  beforeAll(async () => {
    jest.replaceProperty(process, 'env', { ...process.env, PLAY_REVIEW_MODE: 'true' });
    publicGuard = new JwtStrategy(
      new ConfigService({ JWT_SECRET: publicKey, PLAY_REVIEW_MODE: 'false' }),
      { user: { findUnique: jest.fn() } } as unknown as PrismaService,
    );
    const hash = await bcrypt.hash(password, 4);
    const users = playReviewAccounts.map((account) => ({ ...account, password: hash, referralCode: 'FIXTURE' }));
    const review = await Test.createTestingModule({
      controllers: [AuthController, FixtureReads],
      providers: [
        AuthService, JwtStrategy, RolesGuard,
        AccountDeletionService,
        { provide: PrivateStorageService, useValue: {} },
        { provide: ConfigService, useValue: new ConfigService({ JWT_SECRET: secret, PLAY_REVIEW_MODE: 'true' }) },
        { provide: JwtService, useValue: new JwtService({ secret, signOptions: { issuer: playReviewIssuer, expiresIn: '5m' } }) },
        { provide: OtpService, useValue: {} },
        { provide: PrismaService, useValue: { user: {
          findUnique: async ({ where }) => users.find((user) => user.id === where.id || user.email === where.email),
          update: async ({ where, data }) => Object.assign(users.find(({ id }) => id === where.id)!, data),
        } } },
      ],
    }).compile();
    reviewBase = await listen(review.createNestApplication<NestExpressApplication>({ rawBody: true }), { PLAY_REVIEW_MODE: 'true' });

    const publicApi = await Test.createTestingModule({
      controllers: [PublicAuthProbe],
    }).compile();
    publicBase = await listen(publicApi.createNestApplication<NestExpressApplication>({ rawBody: true }), {
      NODE_ENV: 'test', JWT_SECRET: publicKey,
      PLAY_REVIEW_ORIGIN: new URL(reviewBase).origin, PLAY_REVIEW_JWT_SECRET: secret,
    });
  });

  afterAll(async () => {
    await Promise.all(apps.map((app) => app.close()));
    jest.restoreAllMocks();
  });

  function request(base: string, path: string, method = 'GET', body?: object, token?: string) {
    return fetch(base + path, {
      method,
      headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
  }

  async function login(role: string) {
    const response = await request(publicBase, '/auth/login', 'POST', { email: `${role}@review.starq.test`, password });
    expect(response.status).toBe(201);
    return response.json();
  }

  it('keeps ordinary password, signup and OTP requests on the public API', async () => {
    for (const path of ['/auth/login', '/auth/register', '/auth/otp/send']) {
      const response = await request(publicBase, path, 'POST', { email: 'customer@example.org', password });
      expect(await response.json()).toEqual({ service: 'public' });
    }
  });

  it('verifies fixture credentials and keeps the three roles isolated', async () => {
    const denied = await request(publicBase, '/auth/login', 'POST', { email: 'admin@review.starq.test', password: 'wrong-password' });
    expect(denied.status).toBe(401);
    for (const [role, path] of [['customer', '/bookings'], ['partner', '/partners/bookings'], ['admin', '/admin/stats']]) {
      const session = await login(role);
      expect(session.user.role).toBe(role.toUpperCase());
      const response = await request(publicBase, path, 'GET', undefined, session.accessToken);
      expect(await response.json()).toEqual({ fixture: role });
      if (role !== 'admin') {
        expect((await request(publicBase, '/admin/stats', 'GET', undefined, session.accessToken)).status).toBe(403);
      }
      await expect(publicGuard.validate(new JwtService().decode(session.accessToken))).rejects.toMatchObject({ status: 401 });
    }
  });

  it('lets the next reviewer reselect Partner Mode after Customer Mode was saved', async () => {
    const partner = await login('partner');
    const customerMode = await request(publicBase, '/auth/switch-mode', 'POST', { role: 'CUSTOMER' }, partner.accessToken);
    expect(customerMode.status).toBe(201);
    const relogin = await login('partner');
    expect(relogin.user.role).toBe('CUSTOMER');
    const restored = await request(publicBase, '/auth/switch-mode', 'POST', { role: 'PARTNER' }, relogin.accessToken);
    expect(restored.status).toBe(201);
    const session = await restored.json();
    expect(session.user.role).toBe('PARTNER');
    expect((await request(publicBase, '/partners/bookings', 'GET', undefined, session.accessToken)).status).toBe(200);
  });

  it('blocks checkout, webhook, admin writes and fixture deletion on both services', async () => {
    const { accessToken } = await login('admin');
    for (const base of [publicBase, reviewBase]) {
      for (const [method, path] of [
        ['POST', '/bookings'], ['POST', '/payments/retry/fixture'], ['POST', '/payments/webhook'],
        ['POST', '/admin/partners'], ['DELETE', '/auth/me'],
      ]) {
        expect((await request(base, path, method, {}, accessToken)).status).toBe(403);
      }
    }
  });
});
