import { randomUUID } from 'crypto';
import { BookingStatus } from '@prisma/client';
import { AdminService } from '../admin/admin.service';
import { AssignmentsService } from '../assignments/assignments.service';
import { NotificationsService } from '../notifications/notifications.service';
import { PartnersService } from '../partners/partners.service';
import { PaymentsService } from '../payments/payments.service';
import * as razorpay from '../payments/razorpay.config';
import { PrismaService } from '../prisma/prisma.service';
import { ReviewsService } from '../reviews/reviews.service';
import { RewardsService } from '../rewards/rewards.service';

const testUrl = process.env.STARQ_TEST_DATABASE_URL;
const suite = testUrl ? describe : describe.skip;
const hours = (n: number) => new Date(Date.now() + n * 3_600_000);

suite('Booking lifecycle and notifications against PostgreSQL', () => {
  let prisma: PrismaService;
  let notifications: NotificationsService;
  let payments: PaymentsService;
  let admin: AdminService;
  let partners: PartnersService;
  let reviews: ReviewsService;
  let typeId: string;
  let variantId: string;
  let adminId: string;
  let customerId: string;
  const push = { isConfigured: () => true, send: jest.fn() };
  const sms = { isConfigured: () => true, send: jest.fn() };
  const mail = { isConfigured: () => true, send: jest.fn() };

  beforeAll(async () => {
    prisma = new PrismaService({ datasources: { db: { url: testUrl } } });
    notifications = new NotificationsService(prisma, push as any, sms as any, mail as any);
    const rewards = new RewardsService(prisma);
    payments = new PaymentsService(prisma, new AssignmentsService(prisma, notifications), notifications, rewards);
    admin = new AdminService(prisma, notifications, undefined, undefined, rewards);
    partners = new PartnersService(prisma, rewards, notifications);
    reviews = new ReviewsService(prisma, rewards);
    typeId = (await prisma.vehicleType.create({ data: { name: `T-${randomUUID()}` } })).id;
    const service = await prisma.service.create({
      data: { name: 'Lifecycle wash', category: 'CAR', variants: { create: { price: 299, durationMins: 60 } } }, include: { variants: true },
    });
    variantId = service.variants[0].id;
  });

  beforeEach(async () => {
    jest.clearAllMocks();
    push.send.mockResolvedValue([]);
    sms.send.mockResolvedValue(true);
    mail.send.mockResolvedValue(true);
    jest.spyOn(razorpay, 'mockPaymentsAllowed').mockReturnValue(false);
    // Partners and admins left by earlier tests must not take part in this one.
    await prisma.partner.updateMany({ data: { status: 'OFFLINE' } });
    await prisma.user.updateMany({ where: { role: 'ADMIN' }, data: { role: 'CUSTOMER', roles: ['CUSTOMER'] } });
    adminId = (await prisma.user.create({ data: { email: `${randomUUID()}@example.com`, role: 'ADMIN', roles: ['ADMIN'] } })).id;
    customerId = await customer();
  });

  afterEach(async () => { await notifications.onModuleDestroy(); jest.restoreAllMocks(); });
  afterAll(async () => { await prisma?.$disconnect(); });

  async function customer() {
    const phone = `9${Math.floor(Math.random() * 1e9).toString().padStart(9, '0')}`;
    const { id } = await prisma.user.create({ data: { email: `${randomUUID()}@example.com`, phone } });
    await prisma.deviceToken.create({ data: { userId: id, token: `tok-${id}` } });
    return id;
  }

  async function partner(status: 'AVAILABLE' | 'BUSY' | 'OFFLINE' = 'AVAILABLE', serviceArea: string | null = null) {
    const user = await prisma.user.create({ data: { email: `${randomUUID()}@example.com`, role: 'PARTNER', roles: ['PARTNER'] } });
    return prisma.partner.create({ data: { userId: user.id, status, isActive: true, serviceArea } });
  }

  async function booking(status: BookingStatus = 'PENDING_PAYMENT', scheduledAt = hours(5), partnerId?: string, paid = status !== 'PENDING_PAYMENT') {
    const address = await prisma.address.create({ data: { userId: customerId, line1: 'Sector 62', city: 'Noida' } });
    const vehicle = await prisma.vehicle.create({ data: { userId: customerId, vehicleTypeId: typeId, make: 'Test', model: 'Car' } });
    const orderId = `order_${randomUUID()}`;
    const row = await prisma.booking.create({ data: {
      userId: customerId, addressId: address.id, vehicleId: vehicle.id, status, scheduledAt, totalAmount: 299, partnerId,
      items: { create: { serviceVariantId: variantId, priceAtBooking: 299 } },
      payments: { create: {
        amount: 299, amountPaise: 29900, status: paid ? 'captured' : 'created', providerOrderId: orderId,
        ...(paid ? { providerPaymentId: `pay_${orderId}`, capturedAmountPaise: 29900 } : {}),
      } },
    } });
    return { ...row, orderId };
  }

  const capture = (orderId: string) => payments.handleWebhook({ event: 'payment.captured', payload: { payment: { entity: {
    id: `pay_${orderId}`, order_id: orderId, status: 'captured', amount: 29900, currency: 'INR',
  } } } });
  const sent = (userId: string, bookingId: string) => prisma.notification.findMany({ where: { userId, bookingId }, orderBy: { createdAt: 'asc' } });
  const types = async (userId: string, bookingId: string) => (await sent(userId, bookingId)).map((n) => n.type).sort();
  /** Auto-assignment runs after the webhook has answered. */
  async function settled(id: string, status: BookingStatus) {
    for (let i = 0; i < 100; i++) {
      const row = await prisma.booking.findUniqueOrThrow({ where: { id } });
      if (row.status === status) { await new Promise((done) => setTimeout(done, 50)); return row; }
      await new Promise((done) => setTimeout(done, 20));
    }
    throw new Error(`Booking never reached ${status}`);
  }

  it('repeated webhooks confirm once and message the customer and admin once', async () => {
    const b = await booking();
    await Promise.all([capture(b.orderId), capture(b.orderId), capture(b.orderId)]);
    await capture(b.orderId);
    await settled(b.id, 'ASSIGNMENT_PENDING');
    await notifications.onModuleDestroy();
    expect(await types(customerId, b.id)).toEqual(['CONFIRMED', 'PAYMENT_RECEIVED']);
    expect((await sent(customerId, b.id)).find((n) => n.type === 'PAYMENT_RECEIVED')?.body)
      .toBe(`Payment of ₹299 received for booking STQ-${b.id.slice(0, 8).toUpperCase()}.`);
    expect(await types(adminId, b.id)).toEqual(['ADMIN_NEW_BOOKING']);
    expect(sms.send).toHaveBeenCalledTimes(1);
    expect(mail.send).toHaveBeenCalledTimes(1);
  });

  it('a retry sends the confirmation when the first request stopped after saving the payment', async () => {
    const b = await booking('CONFIRMED');
    await capture(b.orderId);
    expect(await types(customerId, b.id)).toEqual(['CONFIRMED', 'PAYMENT_RECEIVED']);
  });

  it('confirms the booking while push, SMS and email are all down', async () => {
    for (const channel of [push, sms, mail]) channel.send.mockRejectedValue(new Error('provider down'));
    const b = await booking();
    await capture(b.orderId);
    await settled(b.id, 'ASSIGNMENT_PENDING');
    expect(await types(customerId, b.id)).toEqual(['CONFIRMED', 'PAYMENT_RECEIVED']);
  });

  it('auto-assign skips partners who are busy then or serve another city, and tells both sides', async () => {
    const busy = await partner();
    const elsewhere = await partner('AVAILABLE', 'Jaipur');
    const free = await partner('BUSY', 'Noida, Ghaziabad');
    await booking('PARTNER_ASSIGNED', hours(5), busy.id);
    await booking('PARTNER_ASSIGNED', hours(48), free.id);
    const b = await booking();
    await capture(b.orderId);
    const row = await settled(b.id, 'PARTNER_ASSIGNED');
    expect(row.partnerId).toBe(free.id);
    expect(row.partnerId).not.toBe(elsewhere.id);
    expect(await types(free.userId, b.id)).toEqual(['JOB_ASSIGNED']);
    expect(await types(customerId, b.id)).toEqual(['CONFIRMED', 'PARTNER_ASSIGNED', 'PAYMENT_RECEIVED']);
  });

  it('two bookings paid together never go to one partner for the same slot', async () => {
    await partner();
    const [a, b] = [await booking(), await booking()];
    await Promise.all([capture(a.orderId), capture(b.orderId)]);
    await new Promise((done) => setTimeout(done, 600));
    const rows = await prisma.booking.findMany({ where: { id: { in: [a.id, b.id] } } });
    expect(rows.map((r) => r.status).sort()).toEqual(['ASSIGNMENT_PENDING', 'PARTNER_ASSIGNED']);
  });

  it('an overdue request can be rescheduled and then assigned', async () => {
    const b = await booking('ASSIGNMENT_PENDING', hours(-2));
    const p = await partner();
    await expect(admin.manualAssignPartner(b.id, p.id)).rejects.toThrow(/Reschedule it first/);
    expect((await admin.getBookingDetails(b.id)).adminActions).toEqual(['RESCHEDULE', 'CANCEL']);
    await expect(admin.rescheduleBooking(b.id, hours(-1).toISOString())).rejects.toThrow(/future/);
    await admin.rescheduleBooking(b.id, hours(6).toISOString());
    const details = await admin.manualAssignPartner(b.id, p.id);
    expect(details).toMatchObject({ status: 'PARTNER_ASSIGNED', paymentStatus: 'PAID' });
    expect(await types(customerId, b.id)).toEqual(['PARTNER_ASSIGNED', 'RESCHEDULED']);
  });

  it('rescheduling refuses a time when the assigned partner is busy', async () => {
    const p = await partner('BUSY');
    await booking('PARTNER_ASSIGNED', hours(10), p.id);
    const b = await booking('PARTNER_ASSIGNED', hours(5), p.id);
    await expect(admin.rescheduleBooking(b.id, hours(10).toISOString())).rejects.toThrow(/Partner already has booking/);
  });

  it('a late job can move to another partner and each partner is told', async () => {
    const [old, next] = [await partner('BUSY'), await partner()];
    const b = await booking('PARTNER_ON_THE_WAY', hours(-0.2), old.id);
    await expect(admin.reassignPartner(b.id, old.id)).rejects.toThrow(/already has the job/);
    await admin.reassignPartner(b.id, next.id);
    expect(await types(old.userId, b.id)).toEqual(['JOB_REMOVED']);
    expect(await types(next.userId, b.id)).toEqual(['JOB_ASSIGNED']);
    expect((await prisma.partner.findUniqueOrThrow({ where: { id: old.id } })).status).toBe('AVAILABLE');
  });

  it('cancelling one job leaves a partner with another job busy, and an offline partner offline', async () => {
    const [busy, offline] = [await partner('BUSY'), await partner('OFFLINE')];
    await booking('PARTNER_ASSIGNED', hours(30), busy.id);
    const [a, b] = [await booking('PARTNER_ASSIGNED', hours(5), busy.id), await booking('PARTNER_ASSIGNED', hours(5), offline.id)];
    const cancelled = await admin.cancelBooking(a.id);
    await admin.cancelBooking(b.id);
    expect(cancelled).toMatchObject({ status: 'REFUND_PENDING', paymentStatus: 'REFUND_PENDING', adminActions: ['REFUND'] });
    expect((await sent(customerId, a.id))[0].body).toContain('refund of ₹299');
    expect((await prisma.partner.findUniqueOrThrow({ where: { id: busy.id } })).status).toBe('BUSY');
    expect((await prisma.partner.findUniqueOrThrow({ where: { id: offline.id } })).status).toBe('OFFLINE');
  });

  it('cancelling returns redeemed points exactly once', async () => {
    const b = await booking('ASSIGNMENT_PENDING');
    await prisma.pointsLedger.create({ data: { userId: customerId, points: -40, type: 'redeemed', description: 'x', idempotencyKey: `redeem_booking_${b.id}` } });
    await admin.cancelBooking(b.id);
    await expect(admin.cancelBooking(b.id)).rejects.toThrow(/Cannot cancel/);
    expect((await prisma.pointsLedger.aggregate({ _sum: { points: true }, where: { userId: customerId } }))._sum.points).toBe(0);
  });

  it('an admin can finish a stuck job, then close it', async () => {
    process.env.PARTNER_EARNING_PERCENT = '70';
    try {
      const p = await partner('BUSY');
      const b = await booking('SERVICE_IN_PROGRESS', hours(-1), p.id);
      expect(await admin.completeBooking(b.id)).toMatchObject({ status: 'SERVICE_COMPLETED', adminActions: ['CLOSE'] });
      expect((await sent(p.userId, b.id))[0]).toMatchObject({ title: 'Earnings added', body: expect.stringContaining('₹209.30') });
      expect(await admin.completeBooking(b.id)).toMatchObject({ status: 'COMPLETED', adminActions: [] });
      await expect(admin.completeBooking(b.id)).rejects.toThrow(/Cannot complete/);
      expect(await types(customerId, b.id)).toEqual(['SERVICE_COMPLETED']);
      expect(await partners.getMe(p.userId)).toMatchObject({ todayCompleted: 1, todayEarnings: 209.3, status: 'AVAILABLE' });
    } finally {
      delete process.env.PARTNER_EARNING_PERCENT;
    }
  });

  it('location updates go to the job being travelled to, never one that is only assigned', async () => {
    const p = await partner('BUSY');
    await booking('PARTNER_ASSIGNED', hours(1), p.id);
    await expect(partners.updateLocation(p.userId, { latitude: 28, longitude: 77 })).rejects.toThrow('No active booking');
    const travelling = await booking('PARTNER_ON_THE_WAY', hours(4), p.id);
    expect((await partners.updateLocation(p.userId, { latitude: 28, longitude: 77 })).bookingId).toBe(travelling.id);
  });

  it('strangers cannot read job photos or reviews; the customer sees their own payments only', async () => {
    const p = await partner();
    const b = await booking('SERVICE_COMPLETED', hours(-1), p.id);
    const stranger = await customer();
    await expect(partners.assertCanViewPhotos({ id: stranger, role: 'CUSTOMER' }, b.id)).rejects.toThrow('do not have access');
    await expect(partners.assertCanViewPhotos({ id: p.userId, role: 'PARTNER' }, b.id)).resolves.toBeDefined();
    await reviews.createReview(customerId, { bookingId: b.id, rating: 5 });
    expect((await reviews.getBookingReview({ id: stranger }, b.id)).isReviewed).toBe(false);
    expect((await reviews.getBookingReview({ id: customerId }, b.id)).isReviewed).toBe(true);
    expect(await payments.history(stranger)).toEqual([]);
    expect(await payments.history(customerId)).toMatchObject([{ status: 'PAID', amountPaise: 29900, bookingId: b.id, serviceName: 'Lifecycle wash' }]);
  });

  it('suspending or rejecting a partner returns jobs not yet started and removes the role', async () => {
    for (const remove of [
      (id: string) => admin.suspendPartner(id, adminId),
      (id: string) => admin.rejectPartnerApplication(id, adminId, 'ID expired'),
    ]) {
      const p = await partner();
      const application = await prisma.partnerApplication.create({ data: {
        applicationId: randomUUID(), userId: p.userId, fullName: 'Test', email: 'p@example.com', phone: '9000000000', address: 'A', city: 'Noida',
        pinCode: '201309', profilePhotoPath: 'x', idDocumentType: 'AADHAAR', idDocumentPath: 'x', status: 'APPROVED',
      } });
      const waiting = await booking('PARTNER_ASSIGNED', hours(6), p.id);
      const started = await booking('SERVICE_IN_PROGRESS', hours(-1), p.id);
      await remove(application.id);
      expect(await prisma.booking.findUnique({ where: { id: waiting.id } })).toMatchObject({ status: 'ASSIGNMENT_PENDING', partnerId: null });
      expect(await prisma.booking.findUnique({ where: { id: started.id } })).toMatchObject({ status: 'SERVICE_IN_PROGRESS', partnerId: p.id });
      expect(await prisma.user.findUnique({ where: { id: p.userId } })).toMatchObject({ role: 'CUSTOMER', roles: ['CUSTOMER'] });
      expect(await types(p.userId, waiting.id)).toEqual(['JOB_REMOVED']);
    }
  });

  it('two redemptions at once cannot spend the same points', async () => {
    const rewards = new RewardsService(prisma as any);
    const userId = await customer();
    await prisma.pointsLedger.create({ data: { userId, points: 60, type: 'earned_referral', description: 'Test' } });
    const results = await Promise.allSettled([1, 2, 3].map((n) => rewards.redeemReward(userId, 'rew_discount_50', `${userId}-${n}`)));
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect((await rewards.getPointsSummary(userId)).balance).toBe(10);
  });
});
