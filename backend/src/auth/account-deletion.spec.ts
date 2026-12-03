import { INestApplication } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { Test } from '@nestjs/testing';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { BookingStatus, Role } from '@prisma/client';
import { AuthModule } from './auth.module';
import { PrismaModule } from '../prisma/prisma.module';
import { PrismaService } from '../prisma/prisma.service';
import { StorageModule } from '../storage/storage.module';
import { PrivateStorageService } from '../storage/private-storage.service';
import { PartnersModule } from '../partners/partners.module';

// This suite exercises the real migration and is opt-in: never point it at a live database.
const database = process.env.ACCOUNT_DELETION_TEST_DATABASE_URL;
(database ? describe : describe.skip)('DELETE /auth/me (PostgreSQL)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let jwt: JwtService;
  let storage: PrivateStorageService;
  let directory: string;
  let origin: string;
  const previousStorageDir = process.env.SECURE_DOCS_DIR;

  function request(method: string, accessToken: string, path = '/auth/me', body?: FormData) {
    return fetch(`${origin}${path}`, {
      method, body,
      headers: { Authorization: `Bearer ${accessToken}` },
    });
  }

  beforeAll(async () => {
    directory = await mkdtemp(join(tmpdir(), 'starq-account-deletion-'));
    process.env.SECURE_DOCS_DIR = directory;
    const module = await Test.createTestingModule({
      imports: [ConfigModule.forRoot({ isGlobal: true, ignoreEnvFile: true }), PrismaModule, StorageModule, AuthModule, PartnersModule],
    }).overrideProvider(PrismaService).useValue(new PrismaService({ datasourceUrl: database })).compile();
    app = module.createNestApplication({ logger: false });
    prisma = app.get(PrismaService);
    jwt = app.get(JwtService);
    storage = app.get(PrivateStorageService);
    await app.listen(0, '127.0.0.1');
    origin = await app.getUrl();
  });

  afterAll(async () => {
    await app?.close();
    await prisma?.$disconnect();
    if (directory) await rm(directory, { recursive: true, force: true });
    if (previousStorageDir === undefined) delete process.env.SECURE_DOCS_DIR;
    else process.env.SECURE_DOCS_DIR = previousStorageDir;
  });

  async function account(roles: Role[]) {
    const user = await prisma.user.create({
      data: { email: `${crypto.randomUUID()}@example.test`, fullName: 'Fixture User', role: roles[0], roles },
    });
    return { user, token: jwt.sign({ sub: user.id }), otherSession: jwt.sign({ sub: user.id, session: 'other' }) };
  }

  async function booking(userId: string, status: BookingStatus, partnerId?: string) {
    const address = await prisma.address.create({ data: {
      userId, line1: '123 Private Lane', line2: 'Unit 2', city: 'Pune', latitude: 18.5, longitude: 73.8,
    } });
    const type = await prisma.vehicleType.create({ data: { name: 'Car' } });
    const vehicle = await prisma.vehicle.create({ data: {
      userId, vehicleTypeId: type.id, make: 'Private make', model: 'Private model', licensePlate: 'TEST PLATE',
    } });
    return prisma.booking.create({ data: {
      userId, partnerId, status, addressId: address.id, vehicleId: vehicle.id,
      scheduledAt: new Date(), totalAmount: 99,
    } });
  }

  async function upload(token: string, kind: 'photo' | 'id-proof') {
    const body = new FormData();
    body.set('documentType', kind);
    body.set('file', new Blob(['fixture only'], { type: kind === 'photo' ? 'image/jpeg' : 'application/pdf' }), `${kind}.fixture`);
    const response = await request('POST', token, '/partners/upload-document', body);
    expect(response.status).toBe(201);
    return (await response.json()).storedFilename as string;
  }

  function applicationBody(profilePhotoPath: string, idDocumentPath: string, idDocumentType: string) {
    const body = new FormData();
    for (const [key, value] of Object.entries({
      profilePhotoPath, idDocumentPath, idDocumentType, fullName: 'Applicant Fixture',
      email: 'applicant@example.test', address: 'Fixture Lane', city: 'Pune', pinCode: '411001',
    })) body.set(key, value);
    return body;
  }

  it.each([[Role.CUSTOMER], [Role.PARTNER], [Role.PARTNER, Role.CUSTOMER]].map(roles => ({ roles })))
  ('revokes all existing sessions for $roles', async ({ roles }) => {
    const { user, token, otherSession } = await account(roles);
    expect((await request('GET', otherSession)).status).toBe(200);
    expect((await request('DELETE', token)).status).toBe(200);
    expect((await request('GET', token)).status).toBe(401);
    expect((await request('GET', otherSession)).status).toBe(401);
    expect(await prisma.user.findUnique({ where: { id: user.id } })).toBeNull();
  });

  it('erases customer data and keeps only necessary booking and financial records', async () => {
    const { user, token } = await account([Role.CUSTOMER]);
    const other = await account([Role.CUSTOMER]);
    const retained = await booking(user.id, 'REFUND_PENDING');
    const draft = await booking(user.id, 'DRAFT');
    const payment = await prisma.payment.create({ data: {
      bookingId: retained.id, amount: 99, status: 'captured', providerPaymentId: 'synthetic-fixture-reference',
    } });
    await prisma.bookingStatusHistory.create({ data: {
      bookingId: retained.id, status: 'REFUND_PENDING', notes: 'Private cancellation reason',
    } });
    await prisma.review.create({ data: { userId: user.id, bookingId: retained.id, rating: 4, comment: 'Private review' } });
    await prisma.complaint.create({ data: { userId: user.id, bookingId: retained.id, category: 'other', subject: 'Private', description: 'Private' } });
    const otherComplaint = await prisma.complaint.create({ data: {
      userId: other.user.id, category: 'other', subject: 'Unrelated', description: 'Keep',
    } });
    await prisma.deviceToken.create({ data: { userId: user.id, token: crypto.randomUUID() } });
    await prisma.notification.create({ data: { userId: user.id, bookingId: retained.id, title: 'Private', body: 'Private', type: 'fixture' } });
    await prisma.pointsLedger.create({ data: { userId: user.id, points: 25 } });
    await prisma.referral.create({ data: { referrerId: user.id, refereeId: other.user.id, referralCode: 'STARQFIXTURE' } });

    expect((await request('DELETE', token)).status).toBe(200);
    const archive = await prisma.booking.findUniqueOrThrow({ where: { id: retained.id }, include: {
      user: true, vehicle: true, address: true, history: true, payments: true, reviews: true, complaints: true,
    } });
    expect(archive).toMatchObject({
      status: 'REFUND_PENDING', totalAmount: 99,
      user: { fullName: null, phone: null, password: null, referralCode: null },
      vehicle: { make: 'Removed', model: 'Removed', licensePlate: null },
      address: { line1: 'Removed', line2: null, latitude: null, longitude: null },
      history: [{ status: 'REFUND_PENDING', notes: null }], reviews: [], complaints: [],
      payments: [{ id: payment.id, providerPaymentId: payment.providerPaymentId, amount: 99 }],
    });
    expect(archive.userId).not.toBe(user.id);
    expect((await request('GET', jwt.sign({ sub: archive.userId }))).status).toBe(401);
    expect(await prisma.booking.findUnique({ where: { id: draft.id } })).toBeNull();
    expect(await prisma.vehicle.findUnique({ where: { id: retained.vehicleId } })).toBeNull();
    expect(await prisma.address.findUnique({ where: { id: retained.addressId } })).toBeNull();
    expect(await prisma.notification.count({ where: { userId: user.id } })).toBe(0);
    expect(await prisma.deviceToken.count({ where: { userId: user.id } })).toBe(0);
    expect(await prisma.pointsLedger.count({ where: { userId: user.id } })).toBe(0);
    expect(await prisma.referral.findUnique({ where: { refereeId: other.user.id } })).toBeNull();
    expect(await prisma.complaint.findUnique({ where: { id: otherComplaint.id } })).not.toBeNull();
  });

  it.each(['AADHAAR', 'PAN'])('removes %s and staged files, photos and GPS without deleting another account', async (documentType) => {
    const { user, token, otherSession } = await account([Role.PARTNER, Role.CUSTOMER]);
    const customer = await account([Role.CUSTOMER]);
    const partner = await prisma.partner.create({ data: { userId: user.id } });
    await prisma.partnerAvailability.create({ data: { partnerId: partner.id, dayOfWeek: 1, startTime: '08:00', endTime: '09:00' } });
    const job = await booking(customer.user.id, 'COMPLETED', partner.id);
    await prisma.partnerLocation.create({ data: { partnerId: partner.id, bookingId: job.id, latitude: 18.5, longitude: 73.8 } });
    const photo = await upload(token, 'photo');
    const proof = await upload(token, 'id-proof');
    const staged = await upload(token, 'id-proof');
    const strangersProof = await upload(customer.token, 'id-proof');
    expect((await request('POST', token, '/partners/apply', applicationBody(photo, strangersProof, documentType))).status).toBe(400);
    expect((await request('POST', token, '/partners/apply', applicationBody(photo, proof, documentType))).status).toBe(201);

    const servicePhoto = new FormData();
    servicePhoto.set('photo', new Blob([Uint8Array.from([255, 216, 255, 224])], { type: 'image/jpeg' }), 'fixture.jpg');
    const uploaded = await request('POST', token, `/partners/bookings/${job.id}/before-photo`, servicePhoto);
    expect(uploaded.status).toBe(201);
    const { storedFilename } = await uploaded.json();
    expect([photo, proof, staged, storedFilename].every(filename => storage.hasPrivateFile(filename))).toBe(true);

    expect((await request('DELETE', token)).status).toBe(200);
    expect((await request('GET', otherSession)).status).toBe(401);
    expect([photo, proof, staged, storedFilename].some(filename => storage.hasPrivateFile(filename))).toBe(false);
    expect(storage.hasPrivateFile(strangersProof)).toBe(true);
    expect(await prisma.partnerApplication.findUnique({ where: { userId: user.id } })).toBeNull();
    expect(await prisma.partnerLocation.count({ where: { bookingId: job.id } })).toBe(0);
    expect(await prisma.bookingStatusHistory.count({ where: { bookingId: job.id } })).toBe(0);
    expect(await prisma.booking.findUnique({ where: { id: job.id } })).toMatchObject({
      userId: customer.user.id, partnerId: null, addressId: job.addressId, vehicleId: job.vehicleId,
    });
    expect((await request('GET', customer.token)).status).toBe(200);
  });

  it('preserves active work and unresolved payment orders instead of erasing fulfilment details', async () => {
    const partnerUser = await account([Role.PARTNER]);
    const partner = await prisma.partner.create({ data: { userId: partnerUser.user.id } });
    const { user, token } = await account([Role.CUSTOMER]);
    const active = await booking(user.id, 'PARTNER_ASSIGNED', partner.id);
    expect((await request('DELETE', partnerUser.token)).status).toBe(409);
    expect((await request('DELETE', token)).status).toBe(409);
    await prisma.booking.update({ where: { id: active.id }, data: { status: 'CANCELLED' } });
    const checkout = await booking(user.id, 'PENDING_PAYMENT');
    await prisma.payment.create({ data: { bookingId: checkout.id, amount: 99, status: 'created', providerOrderId: 'fixture-order' } });
    expect((await request('DELETE', token)).status).toBe(409);
    expect((await request('GET', token)).status).toBe(200);
    expect(await prisma.address.findUnique({ where: { id: active.addressId } })).toMatchObject({ line1: '123 Private Lane' });
  });

  it('does not report success when the file cannot be removed, and can retry', async () => {
    const { user, token } = await account([Role.PARTNER]);
    const filename = await upload(token, 'id-proof');
    await rm(join(directory, filename));
    await mkdir(join(directory, filename));

    expect((await request('DELETE', token)).status).toBe(500);
    expect((await request('GET', token)).status).toBe(200);
    expect(await prisma.partnerUpload.findUnique({ where: { filename } })).toMatchObject({ userId: user.id });
    await rm(join(directory, filename), { recursive: true });
    expect((await request('DELETE', token)).status).toBe(200);
    expect((await request('GET', token)).status).toBe(401);
  });
});
