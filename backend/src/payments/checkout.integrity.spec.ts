import { createHmac, randomUUID } from 'crypto';
import { BookingStatus } from '@prisma/client';
import { AdminService } from '../admin/admin.service';
import { AssignmentsService } from '../assignments/assignments.service';
import { BookingsService } from '../bookings/bookings.service';
import { PartnersService } from '../partners/partners.service';
import { NotificationsService } from '../notifications/notifications.service';
import { PricingService } from '../pricing/pricing.service';
import { PrismaService } from '../prisma/prisma.service';
import { RewardsService } from '../rewards/rewards.service';
import { PaymentsService } from './payments.service';
import * as razorpay from './razorpay.config';

const testUrl = process.env.STARQ_TEST_DATABASE_URL;
const suite = testUrl ? describe : describe.skip;

suite('Checkout integrity against migrated PostgreSQL', () => {
  let prisma: PrismaService;
  let payments: PaymentsService;
  let bookings: BookingsService;
  let admin: AdminService;
  let userId: string;
  let otherUserId: string;
  let addressId: string;
  let otherAddressId: string;
  let vehicleId: string;
  let otherVehicleId: string;
  let serviceId: string;
  let addonId: string;
  let carTypeId: string;
  const notify = jest.fn().mockResolvedValue(undefined);
  const assign = jest.fn().mockResolvedValue(undefined);
  const rewards = jest.fn().mockResolvedValue(undefined);
  const orderCreate = jest.fn();
  const orderFetch = jest.fn();
  const orderList = jest.fn();
  const orderPayments = jest.fn();
  const paymentFetch = jest.fn();
  const capture = jest.fn();
  const fetchRefund = jest.fn();
  const previousSecret = process.env.RAZORPAY_KEY_SECRET;
  const scheduledAt = new Date(Date.now() + 3 * 3_600_000).toISOString();

  beforeAll(async () => {
    prisma = new PrismaService({ datasources: { db: { url: testUrl } } });
    const notifications = { sendNotification: notify } as unknown as NotificationsService;
    payments = new PaymentsService(prisma, { autoAssign: assign } as unknown as AssignmentsService,
      notifications, { awardReferralRewardIfEligible: rewards, deductBookingPoints: rewards } as unknown as RewardsService);
    bookings = new BookingsService(prisma, new PricingService(prisma), payments, undefined, notifications);
    admin = new AdminService(prisma, notifications);
    const first = await prisma.user.create({ data: { email: `${randomUUID()}@example.invalid` } });
    const second = await prisma.user.create({ data: { email: `${randomUUID()}@example.invalid` } });
    userId = first.id;
    otherUserId = second.id;
    const type = await prisma.vehicleType.create({ data: { name: 'CAR' } });
    carTypeId = type.id;
    const vehicle = (owner: string) => prisma.vehicle.create({
      data: { userId: owner, vehicleTypeId: type.id, make: 'Test', model: 'Car' },
    });
    const address = (owner: string) => prisma.address.create({
      data: { userId: owner, line1: 'Test address', city: 'Noida' },
    });
    [addressId, otherAddressId, vehicleId, otherVehicleId] = (await Promise.all([
      address(userId), address(otherUserId), vehicle(userId), vehicle(otherUserId),
    ])).map(({ id }) => id);
    serviceId = (await prisma.service.create({ data: {
      name: 'Test Wash', category: 'CAR', variants: { create: { price: 249.67 } },
    } })).id;
    addonId = (await prisma.serviceAddon.create({ data: { name: 'Test addon', price: 50.28 } })).id;
  });

  beforeEach(async () => {
    // One open checkout draft per customer: every test starts with a customer who has none.
    const customer = await prisma.user.create({ data: { email: `${randomUUID()}@example.invalid` } });
    userId = customer.id;
    addressId = (await prisma.address.create({ data: { userId, line1: 'Test address', city: 'Noida' } })).id;
    vehicleId = (await prisma.vehicle.create({ data: { userId, vehicleTypeId: carTypeId, make: 'Test', model: 'Car' } })).id;
    jest.clearAllMocks();
    process.env.RAZORPAY_KEY_SECRET = 'test-only-secret';
    jest.spyOn(razorpay, 'razorpayClient').mockReturnValue({
      orders: { create: orderCreate, fetch: orderFetch, all: orderList, fetchPayments: orderPayments },
      payments: { fetch: paymentFetch, capture, fetchRefund },
    });
    jest.spyOn(razorpay, 'mockPaymentsAllowed').mockReturnValue(false);
    orderCreate.mockImplementation(async ({ amount, receipt }) => ({
      id: `order_${receipt}`, receipt, amount, currency: 'INR', status: 'created',
    }));
    orderFetch.mockImplementation(async (id: string) => ({
      id, receipt: id.slice('order_'.length), amount: 29995, currency: 'INR', status: 'attempted',
    }));
    orderList.mockResolvedValue({ items: [] });
    orderPayments.mockResolvedValue({ items: [] });
    // Stand-in for Razorpay reporting a recorded charge as fully refunded.
    paymentFetch.mockImplementation(async (id: string) => {
      const row = await prisma.payment.findFirstOrThrow({ where: { providerPaymentId: id } });
      const amount = row.capturedAmountPaise ?? row.amountPaise;
      return { id, order_id: row.providerOrderId, amount, amount_refunded: amount, currency: row.currency, status: 'refunded' };
    });
  });

  afterEach(() => {
    jest.restoreAllMocks();
    if (previousSecret === undefined) delete process.env.RAZORPAY_KEY_SECRET;
    else process.env.RAZORPAY_KEY_SECRET = previousSecret;
  });

  afterAll(async () => {
    await prisma?.$disconnect();
  });

  function request() {
    return { addressId, vehicleId, serviceId, addonIds: [addonId], scheduledAt };
  }

  function entity(orderId: string, status = 'captured', amount = 29995) {
    return { id: `pay_${orderId}`, order_id: orderId, status, amount, currency: 'INR' };
  }

  function webhook(orderId: string, status = 'captured', amount = 29995, name = `payment.${status}`) {
    return payments.handleWebhook({ event: name, payload: { payment: { entity: entity(orderId, status, amount) } } });
  }

  async function getBooking(id: string) {
    return prisma.booking.findUniqueOrThrow({ where: { id }, include: { payments: true, history: true } });
  }

  it('double tap and re-entry keep one booking and exact paise; a changed form resumes the saved draft', async () => {
    const input = request();
    const [first, second] = await Promise.all([bookings.create(userId, input), bookings.create(userId, input)]);
    expect(first.bookingId).toBe(second.bookingId);
    const reentry = await bookings.create(userId, input);
    expect(reentry).toMatchObject({ bookingId: first.bookingId, checkoutState: 'payable', amountPaise: 29995, resumed: true });
    expect(reentry.orderId).toBe(`order_${first.bookingId}`);
    expect(orderCreate).toHaveBeenCalledTimes(1);
    expect((await getBooking(first.bookingId)).payments).toHaveLength(1);
    for (const changed of [{ ...input, addonIds: [] }, { ...input, pointsToRedeem: 1 }]) {
      const resumed = await bookings.create(userId, changed);
      expect(resumed).toMatchObject({ bookingId: first.bookingId, resumed: true, amountPaise: 29995 });
      expect(resumed.draft.addons).toEqual([{ id: addonId, name: 'Test addon' }]);
      expect(resumed.draft.pointsToRedeem).toBe(0);
    }
    expect(orderCreate).toHaveBeenCalledTimes(1);
    await expect(bookings.create(otherUserId, input)).rejects.toThrow(/does not belong/);
    const other = await bookings.create(otherUserId, { ...input, addressId: otherAddressId, vehicleId: otherVehicleId });
    expect(other.bookingId).not.toBe(first.bookingId);
    await expect(payments.retryOrder(otherUserId, first.bookingId)).rejects.toThrow('Booking not found');
  });

  it('stores an inline address once and charges the exact add-on total after a point discount', async () => {
    const input = { ...request(), addressId: undefined, addressData: { line1: 'New test address', city: 'Noida' }, pointsToRedeem: 3 };
    const [first, second] = await Promise.all([bookings.create(userId, input), bookings.create(userId, input)]);
    expect(first.bookingId).toBe(second.bookingId);
    expect(first.amountPaise).toBe(29695);
    expect(orderCreate).toHaveBeenCalledWith(expect.objectContaining({ amount: 29695 }));
    expect(await prisma.address.count({ where: { userId, line1: 'New test address' } })).toBe(1);
  });

  it('resumes a failed UPI order and reconciles a capture after app death', async () => {
    const first = await bookings.create(userId, request());
    await webhook(first.orderId, 'failed');
    expect((await getBooking(first.bookingId)).status).toBe('PAYMENT_FAILED');
    orderPayments.mockResolvedValueOnce({ items: [entity(first.orderId, 'failed')] });
    expect(await payments.retryOrder(userId, first.bookingId)).toMatchObject({ orderId: first.orderId, checkoutState: 'payable' });
    orderPayments.mockResolvedValueOnce({ items: [entity(first.orderId, 'authorized')] });
    expect(await payments.retryOrder(userId, first.bookingId)).toMatchObject({ orderId: null, checkoutState: 'pending' });
    orderPayments.mockResolvedValueOnce({ items: [entity(first.orderId)] });
    expect(await payments.retryOrder(userId, first.bookingId)).toMatchObject({ orderId: null, checkoutState: 'confirmed' });
    expect(orderCreate).toHaveBeenCalledTimes(1);
  });

  it('never creates a replacement when order creation timed out, and recovers the original order by receipt', async () => {
    let original: unknown;
    orderCreate.mockImplementationOnce(async ({ amount, receipt }) => {
      original = { id: `order_${receipt}`, receipt, amount, currency: 'INR', status: 'created' };
      throw new Error('provider timed out after creating order');
    });
    const first = await bookings.create(userId, request());
    expect(first).toMatchObject({ orderId: null, checkoutState: 'review' });
    expect(await payments.retryOrder(userId, first.bookingId)).toMatchObject({ orderId: null, checkoutState: 'review' });
    orderList.mockResolvedValueOnce({ items: [original] });
    expect(await payments.retryOrder(userId, first.bookingId)).toMatchObject({
      orderId: `order_${first.bookingId}`, checkoutState: 'payable', amountPaise: 29995,
    });
    expect(orderCreate).toHaveBeenCalledTimes(1);
  });

  it('releases a provider-rejected order create so the same checkout can issue exactly one order', async () => {
    const input = request();
    orderCreate.mockRejectedValueOnce({ statusCode: 400, error: { code: 'BAD_REQUEST_ERROR' } });
    await expect(bookings.create(userId, input)).rejects.toThrow(/could not be started/);
    const attempt = await prisma.checkoutAttempt.findFirstOrThrow({ where: { userId, closedAt: null } });
    expect(await prisma.booking.findUnique({ where: { id: attempt.bookingId } }))
      .toMatchObject({ orderCreationStartedAt: null, paymentReviewReason: null });
    await expect(admin.getBookings('payment-review', 500)).resolves
      .not.toEqual(expect.arrayContaining([expect.objectContaining({ id: attempt.bookingId })]));
    expect(await bookings.create(userId, input)).toMatchObject({
      bookingId: attempt.bookingId, orderId: `order_${attempt.bookingId}`, checkoutState: 'payable',
    });
    expect(await payments.retryOrder(userId, attempt.bookingId)).toMatchObject({ orderId: `order_${attempt.bookingId}` });
    expect(orderCreate).toHaveBeenCalledTimes(2);
    expect((await getBooking(attempt.bookingId)).payments).toHaveLength(1);
  });

  it('keeps the hold when order creation fails without a provider response', async () => {
    orderCreate.mockRejectedValueOnce(new TypeError("Cannot read properties of undefined (reading 'status')"));
    const first = await bookings.create(userId, request());
    expect(first).toMatchObject({ orderId: null, checkoutState: 'review' });
    expect(await payments.retryOrder(userId, first.bookingId)).toMatchObject({ orderId: null, checkoutState: 'review' });
    expect(orderCreate).toHaveBeenCalledTimes(1);
  });

  it('records an additional capture for manual refund without reconfirming the booking', async () => {
    const first = await bookings.create(userId, request());
    await webhook(first.orderId);
    const extra = { ...entity(first.orderId), id: `pay_extra_${first.bookingId.replace(/-/g, '')}` };
    const capture = () => payments.handleWebhook({ event: 'payment.captured', payload: { payment: { entity: extra } } });
    await expect(capture()).resolves.toMatchObject({ status: 'reconciliation' });
    await expect(capture()).resolves.toMatchObject({ status: 'already_processed' });
    const held = await getBooking(first.bookingId);
    expect(held).toMatchObject({ status: 'CONFIRMED', paymentReviewReason: null });
    expect(held.payments).toHaveLength(2);
    const added = held.payments.find((p) => p.providerPaymentId === extra.id);
    expect(added).toMatchObject({ status: 'captured', amountPaise: 29995, reconciliationReason: expect.any(String) });
    expect(await payments.retryOrder(userId, first.bookingId)).toMatchObject({ orderId: null, checkoutState: 'review' });
    expect(await admin.getBookings('payment-review', 500)).toEqual(expect.arrayContaining([expect.objectContaining({ id: first.bookingId })]));

    const refund = { id: `rfnd_${randomUUID().replace(/-/g, '')}`, payment_id: extra.id, amount: 29995, currency: 'INR', status: 'processed' };
    fetchRefund.mockResolvedValueOnce(refund);
    await admin.completeRefund(first.bookingId, added.id, refund.id, otherUserId);
    const settled = await getBooking(first.bookingId);
    expect(settled.status).toBe('CONFIRMED');
    expect(settled.payments.filter((p) => p.status === 'captured')).toMatchObject([{ providerPaymentId: `pay_${first.orderId}` }]);
    expect(await payments.retryOrder(userId, first.bookingId)).toMatchObject({ checkoutState: 'confirmed' });
    await expect(admin.getBookings('payment-review', 500)).resolves
      .not.toEqual(expect.arrayContaining([expect.objectContaining({ id: first.bookingId })]));
    expect(assign).toHaveBeenCalledTimes(1);
  });

  it('rolls back capture and booking together on a database failure between writes, then accepts replay', async () => {
    const first = await bookings.create(userId, request());
    // Fail the booking advance after the payment update, without mocking Prisma transactions.
    await prisma.$executeRaw`ALTER TABLE "Booking" ADD CONSTRAINT "test_no_confirm" CHECK (status <> 'CONFIRMED') NOT VALID`;
    try {
      await expect(webhook(first.orderId)).rejects.toThrow(/test_no_confirm/);
      expect(await getBooking(first.bookingId)).toMatchObject({ status: 'PENDING_PAYMENT', payments: [{ status: 'created' }] });
    } finally {
      await prisma.$executeRaw`ALTER TABLE "Booking" DROP CONSTRAINT "test_no_confirm"`;
    }
    await expect(webhook(first.orderId)).resolves.toMatchObject({ status: 'success' });
  });

  it('deduplicates order.paid, capture webhook and verification; a failed event cannot undo capture', async () => {
    const first = await bookings.create(userId, request());
    await webhook(first.orderId, 'failed');
    const proof = entity(first.orderId);
    paymentFetch.mockResolvedValueOnce(proof);
    const signature = createHmac('sha256', 'test-only-secret').update(`${first.orderId}|${proof.id}`).digest('hex');
    const [, , verified] = await Promise.all([
      webhook(first.orderId), webhook(first.orderId, 'captured', 29995, 'order.paid'),
      payments.verifyPayment(userId, first.orderId, proof.id, signature),
    ]);
    expect(verified).toMatchObject({ success: true, checkoutState: 'confirmed' });
    await webhook(first.orderId, 'failed');
    const booking = await getBooking(first.bookingId);
    expect(booking.status).toBe('CONFIRMED');
    expect(booking.history.filter((h) => h.status === 'CONFIRMED')).toHaveLength(1);
    expect(booking.payments).toMatchObject([{ status: 'captured', providerPaymentId: proof.id }]);
    expect(assign).toHaveBeenCalledTimes(1);
    expect(rewards).toHaveBeenCalledTimes(1);
  });

  it.each<BookingStatus>(['CANCELLED', 'REFUNDED'])('flags a late capture on %s without reviving the booking', async (status) => {
    const first = await bookings.create(userId, request());
    await prisma.booking.update({ where: { id: first.bookingId }, data: { status } });
    await expect(webhook(first.orderId)).resolves.toMatchObject({ status: 'reconciliation' });
    expect(await getBooking(first.bookingId)).toMatchObject({ status, payments: [{ status: 'captured', reconciliationReason: expect.any(String) }] });
    expect(assign).not.toHaveBeenCalled();
  });

  it('flags a wrong amount and never serves the order for another charge', async () => {
    const first = await bookings.create(userId, request());
    await expect(webhook(first.orderId, 'captured', 29996)).resolves.toMatchObject({ status: 'reconciliation' });
    expect(await payments.retryOrder(userId, first.bookingId)).toMatchObject({ orderId: null, checkoutState: 'review' });
    expect(assign).not.toHaveBeenCalled();
  });

  it('retains a cancellation with an unverified or authorized charge', async () => {
    const first = await bookings.create(userId, request());
    await bookings.cancelCustomerBooking(userId, first.bookingId);
    orderFetch.mockRejectedValueOnce(new Error('provider unavailable'));
    await expect(payments.retryOrder(userId, first.bookingId))
      .resolves.toMatchObject({ checkoutState: 'closed', canRebook: false });
    orderPayments.mockResolvedValueOnce({ items: [entity(first.orderId, 'authorized')] });
    await expect(payments.retryOrder(userId, first.bookingId))
      .resolves.toMatchObject({ checkoutState: 'closed', canRebook: false });
    expect(orderCreate).toHaveBeenCalledTimes(1);
  });

  it('escalates a committed reservation with no provider order and never replaces it', async () => {
    jest.mocked(razorpay.razorpayClient).mockReturnValue(null);
    const first = await bookings.create(userId, request());
    await prisma.booking.update({ where: { id: first.bookingId }, data: { orderCreationStartedAt: new Date() } });
    jest.mocked(razorpay.razorpayClient).mockReturnValue({
      orders: { create: orderCreate, fetch: orderFetch, all: orderList, fetchPayments: orderPayments },
    });
    await expect(payments.retryOrder(userId, first.bookingId))
      .resolves.toMatchObject({ checkoutState: 'review', canRebook: false, orderId: null });
    expect(orderCreate).not.toHaveBeenCalled();
    expect(await admin.getBookings('payment-review', 500))
      .toEqual(expect.arrayContaining([expect.objectContaining({ id: first.bookingId })]));
  });

  it.each(['decline', 'start'])('rejects a stale partner %s after paid cancellation', async (action) => {
    const first = await bookings.create(userId, request());
    await webhook(first.orderId);
    const worker = await prisma.user.create({ data: { email: `${randomUUID()}@example.invalid` } });
    const partner = await prisma.partner.create({ data: { userId: worker.id, status: 'BUSY' } });
    const assigned = await prisma.booking.update({
      where: { id: first.bookingId }, data: { partnerId: partner.id, status: 'PARTNER_ASSIGNED' },
    });
    const partners = new PartnersService(prisma, {} as RewardsService, { sendNotification: notify } as unknown as NotificationsService);
    const job = (await partners.getAssignedBookings(worker.id)).find((booking) => booking.id === assigned.id);
    expect(job).not.toHaveProperty('orderCreationStartedAt');
    expect(job?.history).toEqual([]);
    await bookings.cancelCustomerBooking(userId, first.bookingId);
    jest.spyOn(prisma.booking, 'findFirst').mockResolvedValueOnce(assigned);
    const transition = action === 'decline'
      ? partners.rejectBooking(worker.id, assigned.id)
      : partners.updateBookingStatus(worker.id, assigned.id, 'PARTNER_ON_THE_WAY');
    await expect(transition).rejects.toThrow(/changed or cancelled/);
    expect((await getBooking(assigned.id)).status).toBe('REFUND_PENDING');
  });

  it('queues a legacy capture, closes it after a verified refund, and requires a settled order to rebook', async () => {
    const first = await bookings.create(userId, request());
    const [created] = (await getBooking(first.bookingId)).payments;
    const proof = entity(first.orderId);
    await prisma.payment.update({
      where: { id: created.id },
      data: { status: 'captured', providerPaymentId: proof.id },
    });
    expect(await admin.getBookings('payment-review', 500))
      .toEqual(expect.arrayContaining([expect.objectContaining({ id: first.bookingId })]));
    await expect(webhook(first.orderId)).resolves.toMatchObject({ status: 'reconciliation' });
    await expect(webhook(first.orderId)).resolves.toMatchObject({ status: 'already_processed' });
    expect((await getBooking(first.bookingId)).status).toBe('PENDING_PAYMENT');

    const id = `rfnd_${randomUUID().replace(/-/g, '')}`;
    fetchRefund.mockResolvedValueOnce({
      id, payment_id: proof.id, amount: proof.amount, currency: proof.currency, status: 'processed',
    });
    await admin.completeRefund(first.bookingId, created.id, id, otherUserId);
    expect((await getBooking(first.bookingId)).status).toBe('REFUNDED');
    await expect(payments.retryOrder(userId, first.bookingId))
      .resolves.toMatchObject({ checkoutState: 'closed', canRebook: false });
    orderFetch.mockResolvedValueOnce({
      id: first.orderId, receipt: first.bookingId, amount: 29995, currency: 'INR', status: 'paid',
    });
    orderPayments.mockResolvedValueOnce({ items: [entity(first.orderId, 'refunded')] });
    await expect(payments.retryOrder(userId, first.bookingId))
      .resolves.toMatchObject({ checkoutState: 'closed', canRebook: true });
  });

  it('serializes customer cancellation with capture, verifies the real refund record, and exposes the completed status', async () => {
    const first = await bookings.create(userId, request());
    await Promise.all([bookings.cancelCustomerBooking(userId, first.bookingId), webhook(first.orderId)]);
    const cancelled = await getBooking(first.bookingId);
    expect(['CANCELLED', 'REFUND_PENDING']).toContain(cancelled.status);
    expect(cancelled.payments).toMatchObject([{ status: 'captured' }]);
    expect(await admin.getBookings('payment-review', 100)).toEqual(expect.arrayContaining([expect.objectContaining({ id: first.bookingId })]));
    const [payment] = cancelled.payments;
    const refund = { id: `rfnd_${randomUUID().replace(/-/g, '')}`, payment_id: payment.providerPaymentId, amount: 29995, currency: 'INR', status: 'processed' };
    fetchRefund.mockResolvedValueOnce({ ...refund, amount: 100 });
    await expect(admin.completeRefund(first.bookingId, payment.id, refund.id, otherUserId)).rejects.toThrow(/processed full refund/);
    fetchRefund.mockResolvedValueOnce(refund);
    await admin.completeRefund(first.bookingId, payment.id, refund.id, otherUserId);
    await admin.completeRefund(first.bookingId, payment.id, refund.id, otherUserId);
    await webhook(first.orderId);
    // Razorpay confirms the only charge on the old draft was refunded, so a new booking can start.
    orderFetch.mockResolvedValueOnce({ id: first.orderId, receipt: first.bookingId, amount: 29995, currency: 'INR', status: 'paid' });
    orderPayments.mockResolvedValueOnce({ items: [entity(first.orderId, 'refunded')] });
    const second = await bookings.create(userId, request());
    expect(second.bookingId).not.toBe(first.bookingId);
    await webhook(second.orderId);
    await bookings.cancelCustomerBooking(userId, second.bookingId);
    const [secondPayment] = (await getBooking(second.bookingId)).payments;
    fetchRefund.mockResolvedValueOnce({ ...refund, payment_id: secondPayment.providerPaymentId });
    await expect(admin.completeRefund(second.bookingId, secondPayment.id, refund.id, otherUserId))
      .rejects.toThrow(/already recorded on another payment/);
    const finished = await getBooking(first.bookingId);
    expect(finished.status).toBe('REFUNDED');
    expect(finished.payments).toMatchObject([{ status: 'refunded', providerRefundId: refund.id }]);
    const customerList = await bookings.findAll(userId);
    const customerDetail = await bookings.findOne(first.bookingId, userId);
    for (const view of [customerList.find((b) => b.id === first.bookingId), customerDetail]) {
      expect(view).toMatchObject({ status: 'REFUNDED', hasProcessedRefund: true });
      expect(view).not.toHaveProperty('payments');
      expect(view).not.toHaveProperty('paymentReviewReason');
      expect(view).not.toHaveProperty('orderCreationStartedAt');
    }
    expect(JSON.stringify(customerDetail.history)).not.toContain(refund.id);
    expect(await prisma.payment.findUnique({ where: { id: payment.id } })).toMatchObject({ refundedById: otherUserId });
    expect(finished.history.filter((h) => h.status === 'REFUNDED')).toHaveLength(1);
  });

  it('resumes the same payable order from a second device instead of creating a second booking', async () => {
    const phone = await bookings.create(userId, request());
    const tablet = await bookings.create(userId, { ...request(), addonIds: [], scheduledAt: new Date(Date.now() + 5 * 3_600_000).toISOString() });
    expect(tablet).toMatchObject({ bookingId: phone.bookingId, orderId: phone.orderId, resumed: true, checkoutState: 'payable' });
    expect(tablet.draft).toMatchObject({
      bookingId: phone.bookingId, service: { id: serviceId, name: 'Test Wash' },
      addons: [{ id: addonId, name: 'Test addon' }], vehicle: { id: vehicleId }, address: { id: addressId },
    });
    expect(new Date(tablet.draft.scheduledAt).toISOString()).toBe(scheduledAt);
    expect(await bookings.activeCheckout(userId)).toMatchObject({ active: true, bookingId: phone.bookingId, orderId: phone.orderId });
    expect(orderCreate).toHaveBeenCalledTimes(1);
    expect(await prisma.booking.count({ where: { userId } })).toBe(1);
  });

  it('starts a new booking only on an explicit request naming the open draft, and closes the old one', async () => {
    const first = await bookings.create(userId, request());
    expect(first.canStartNew).toBe(true);
    const stale = await bookings.create(userId, { ...request(), startNew: true, replacesBookingId: randomUUID() });
    expect(stale).toMatchObject({ bookingId: first.bookingId, resumed: true });
    const next = await bookings.create(userId, { ...request(), addonIds: [], startNew: true, replacesBookingId: first.bookingId });
    expect(next).toMatchObject({ resumed: false, checkoutState: 'payable', amountPaise: 24967 });
    expect(next.bookingId).not.toBe(first.bookingId);
    expect(await getBooking(first.bookingId)).toMatchObject({ status: 'CANCELLED' });
    expect(await prisma.checkoutAttempt.count({ where: { userId, closedAt: null } })).toBe(1);
    // A late capture on the replaced order is held for a staff refund, never confirmed.
    await expect(webhook(first.orderId)).resolves.toMatchObject({ status: 'reconciliation' });
    expect(await getBooking(first.bookingId)).toMatchObject({ status: 'CANCELLED' });
  });

  it('refuses a new booking while the open draft may still be charged', async () => {
    const first = await bookings.create(userId, request());
    orderPayments.mockResolvedValueOnce({ items: [entity(first.orderId, 'authorized')] });
    const held = await bookings.create(userId, { ...request(), startNew: true, replacesBookingId: first.bookingId });
    expect(held).toMatchObject({ bookingId: first.bookingId, checkoutState: 'pending', canStartNew: false, resumed: true });
    await bookings.cancelCustomerBooking(userId, first.bookingId);
    orderFetch.mockRejectedValueOnce(new Error('provider unavailable'));
    expect(await bookings.create(userId, request())).toMatchObject({ bookingId: first.bookingId, checkoutState: 'closed', canStartNew: false });
    orderPayments.mockResolvedValueOnce({ items: [entity(first.orderId, 'authorized')] });
    expect(await bookings.create(userId, request())).toMatchObject({ bookingId: first.bookingId, canStartNew: false });
    orderPayments.mockResolvedValueOnce({ items: [entity(first.orderId, 'failed')] });
    const next = await bookings.create(userId, request());
    expect(next.bookingId).not.toBe(first.bookingId);
    expect(orderCreate).toHaveBeenCalledTimes(2);
  });

  it('closes the draft on confirmation so the next booking is distinct, even for the same slot', async () => {
    const first = await bookings.create(userId, request());
    await webhook(first.orderId);
    expect(await bookings.activeCheckout(userId)).toEqual({ active: false });
    const second = await bookings.create(userId, request());
    expect(second).toMatchObject({ resumed: false, checkoutState: 'payable' });
    expect(second.bookingId).not.toBe(first.bookingId);
    expect(await getBooking(first.bookingId)).toMatchObject({ status: 'CONFIRMED' });
  });

  it('reissues an order once for a stale draft reservation that Razorpay has no order for', async () => {
    jest.mocked(razorpay.razorpayClient).mockReturnValue(null);
    const first = await bookings.create(userId, request());
    jest.mocked(razorpay.razorpayClient).mockReturnValue({
      orders: { create: orderCreate, fetch: orderFetch, all: orderList, fetchPayments: orderPayments },
      payments: { fetch: paymentFetch, capture, fetchRefund },
    });
    const reserve = (minutesAgo: number) => prisma.booking.update({
      where: { id: first.bookingId }, data: { orderCreationStartedAt: new Date(Date.now() - minutesAgo * 60_000) },
    });
    await reserve(3);
    expect(await payments.retryOrder(userId, first.bookingId)).toMatchObject({ checkoutState: 'review', orderId: null });
    await reserve(11);
    const [a, b] = await Promise.all([payments.retryOrder(userId, first.bookingId), payments.retryOrder(userId, first.bookingId)]);
    expect([a.orderId, b.orderId]).toContain(`order_${first.bookingId}`);
    expect(orderCreate).toHaveBeenCalledTimes(1);
    expect(await getBooking(first.bookingId)).toMatchObject({ paymentReviewReason: null, payments: [{ status: 'created' }] });
  });

  it('keeps the hold on a stale reservation from before checkout drafts', async () => {
    jest.mocked(razorpay.razorpayClient).mockReturnValue(null);
    const first = await bookings.create(userId, request());
    await prisma.checkoutAttempt.delete({ where: { bookingId: first.bookingId } });
    await prisma.booking.update({ where: { id: first.bookingId }, data: { orderCreationStartedAt: new Date(Date.now() - 3_600_000) } });
    jest.mocked(razorpay.razorpayClient).mockReturnValue({
      orders: { create: orderCreate, fetch: orderFetch, all: orderList, fetchPayments: orderPayments },
    });
    expect(await payments.retryOrder(userId, first.bookingId)).toMatchObject({ checkoutState: 'review', orderId: null });
    expect(orderCreate).not.toHaveBeenCalled();
  });

  it('treats a failed UPI attempt plus a fully refunded charge as settled', async () => {
    const first = await bookings.create(userId, request());
    await webhook(first.orderId, 'failed');
    await webhook(first.orderId);
    await bookings.cancelCustomerBooking(userId, first.bookingId);
    const [payment] = (await getBooking(first.bookingId)).payments;
    const refund = { id: `rfnd_${randomUUID().replace(/-/g, '')}`, payment_id: payment.providerPaymentId, amount: 29995, currency: 'INR', status: 'processed' };
    fetchRefund.mockResolvedValueOnce(refund);
    await admin.completeRefund(first.bookingId, payment.id, refund.id, otherUserId);
    orderFetch.mockResolvedValueOnce({ id: first.orderId, receipt: first.bookingId, amount: 29995, currency: 'INR', status: 'paid' });
    orderPayments.mockResolvedValueOnce({ items: [{ ...entity(first.orderId, 'failed'), id: 'pay_failed_upi' }, entity(first.orderId, 'refunded')] });
    expect(await payments.retryOrder(userId, first.bookingId)).toMatchObject({ checkoutState: 'closed', canRebook: true });
  });

  it('routes a legacy capture on a cancelled booking to the staff refund flow on provider replay', async () => {
    const first = await bookings.create(userId, request());
    const [created] = (await getBooking(first.bookingId)).payments;
    const proof = entity(first.orderId);
    await prisma.payment.update({ where: { id: created.id }, data: { status: 'captured', providerPaymentId: proof.id } });
    await prisma.booking.update({ where: { id: first.bookingId }, data: { status: 'CANCELLED' } });
    expect(await admin.getBookings('payment-review', 500)).toEqual(expect.arrayContaining([expect.objectContaining({ id: first.bookingId })]));
    expect(await bookings.findOne(first.bookingId, userId)).toMatchObject({ paymentUnderReview: true });
    await expect(webhook(first.orderId)).resolves.toMatchObject({ status: 'reconciliation' });
    expect((await getBooking(first.bookingId)).payments).toMatchObject([{ reconciliationReason: 'Capture on a cancelled booking' }]);
    const refund = { id: `rfnd_${randomUUID().replace(/-/g, '')}`, payment_id: proof.id, amount: 29995, currency: 'INR', status: 'processed' };
    fetchRefund.mockResolvedValueOnce(refund);
    await admin.completeRefund(first.bookingId, created.id, refund.id, otherUserId);
    expect(await getBooking(first.bookingId)).toMatchObject({ status: 'REFUNDED', payments: [{ status: 'refunded' }] });
  });

  it('records a refund only against the capture amount Razorpay reports', async () => {
    const first = await bookings.create(userId, request());
    await webhook(first.orderId, 'captured', 39995);
    const [payment] = (await getBooking(first.bookingId)).payments;
    await prisma.payment.update({ where: { id: payment.id }, data: { capturedAmountPaise: null } });
    const refund = { id: `rfnd_${randomUUID().replace(/-/g, '')}`, payment_id: payment.providerPaymentId, amount: 29995, currency: 'INR', status: 'processed' };
    paymentFetch.mockResolvedValueOnce({
      id: payment.providerPaymentId, order_id: first.orderId, amount: 39995, amount_refunded: 29995, currency: 'INR', status: 'captured',
    });
    fetchRefund.mockResolvedValueOnce(refund);
    await expect(admin.completeRefund(first.bookingId, payment.id, refund.id, otherUserId)).rejects.toThrow(/fully refunded/);
    paymentFetch.mockResolvedValueOnce({
      id: payment.providerPaymentId, order_id: first.orderId, amount: 39995, amount_refunded: 39995, currency: 'INR', status: 'refunded',
    });
    fetchRefund.mockResolvedValueOnce(refund);
    await expect(admin.completeRefund(first.bookingId, payment.id, refund.id, otherUserId)).rejects.toThrow(/processed full refund/);
    expect(await getBooking(first.bookingId)).toMatchObject({ status: 'PENDING_PAYMENT', payments: [{ status: 'captured' }] });
    const full = { ...refund, id: `rfnd_${randomUUID().replace(/-/g, '')}`, amount: 39995 };
    paymentFetch.mockResolvedValueOnce({
      id: payment.providerPaymentId, order_id: first.orderId, amount: 39995, amount_refunded: 39995, currency: 'INR', status: 'refunded',
    });
    fetchRefund.mockResolvedValueOnce(full);
    await admin.completeRefund(first.bookingId, payment.id, full.id, otherUserId);
    // The refunded wrong-amount charge was the booking's only one: it closes and a new booking can start.
    expect(await getBooking(first.bookingId)).toMatchObject({ status: 'REFUNDED', payments: [{ capturedAmountPaise: 39995 }] });
    orderFetch.mockResolvedValueOnce({ id: first.orderId, receipt: first.bookingId, amount: 29995, currency: 'INR', status: 'paid' });
    orderPayments.mockResolvedValueOnce({ items: [entity(first.orderId, 'refunded', 39995)] });
    const next = await bookings.create(userId, request());
    expect(next.bookingId).not.toBe(first.bookingId);
  });
});
