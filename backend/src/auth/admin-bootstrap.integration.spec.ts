import { INestApplication } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { execFile } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { PrismaService } from '../prisma/prisma.service';

// Use the same freshly migrated disposable DB as the OTP integration spec.
const databaseUrl = process.env.STARQ_TEST_DATABASE_URL;
const integration = databaseUrl ? describe : describe.skip;
const run = promisify(execFile);

integration('create-admin CLI and admin authorization', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let storage: string;
  let base: string;
  const emails: string[] = [];

  beforeAll(async () => {
    storage = await mkdtemp(join(tmpdir(), 'starq-admin-test-'));
    jest.replaceProperty(process, 'env', {
      ...process.env, NODE_ENV: 'test', DATABASE_URL: databaseUrl, PLAY_REVIEW_MODE: 'false',
      SECURE_DOCS_DIR: storage, JWT_SECRET: randomBytes(32).toString('hex'), FIREBASE_PROJECT_ID: '',
    });
    // AppModule reads DATABASE_URL and other environment values when it is imported.
    const { AppModule } = await import('../app.module');
    app = await NestFactory.create(AppModule, { logger: false });
    prisma = app.get(PrismaService);
    await app.listen(0, '127.0.0.1');
    base = await app.getUrl();
  }, 15000);

  afterAll(async () => {
    try {
      if (prisma) await prisma.user.deleteMany({ where: { email: { in: emails } } });
    } finally {
      await app?.close();
      await prisma?.$disconnect();
      if (storage) await rm(storage, { recursive: true });
      jest.restoreAllMocks();
    }
  });

  it('grants admin access to a fresh dedicated identity', async () => {
    const email = `test-${randomUUID()}@operator.example`;
    emails.push(email);
    const password = randomBytes(24).toString('hex');
    await run(process.execPath, ['-r', 'ts-node/register', 'scripts/create-admin.ts', email], {
      env: { ...process.env, ADMIN_PASSWORD: password },
    });

    const login = await fetch(`${base}/auth/login`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email, password }),
    });
    expect(login.status).toBe(201);
    const { accessToken, user } = await login.json();
    expect(user.roles).toEqual(['ADMIN']);
    const stats = await fetch(`${base}/admin/stats`, { headers: { Authorization: `Bearer ${accessToken}` } });
    expect(stats.status).toBe(200);
  }, 15000);

  it('rejects a matching email without changing the existing identity', async () => {
    const email = `test-${randomUUID()}@operator.example`;
    emails.push(email);
    const existing = await prisma.user.create({ data: { email, roles: ['CUSTOMER', 'PARTNER'] } });
    await expect(run(process.execPath, ['-r', 'ts-node/register', 'scripts/create-admin.ts', email.toUpperCase()], {
      env: { ...process.env, ADMIN_PASSWORD: randomBytes(24).toString('hex') },
    })).rejects.toMatchObject({ code: 1, stderr: expect.stringContaining('already in use') });
    expect(await prisma.user.findUnique({ where: { id: existing.id } })).toEqual(existing);
  }, 15000);
});
