import {
  Injectable, BadRequestException, ForbiddenException, Logger, NotFoundException, ServiceUnavailableException,
} from '@nestjs/common';
import { Booking, BookingStatus, Payment, Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { AssignmentsService } from '../assignments/assignments.service';
import { NotificationsService } from '../notifications/notifications.service';
import { bookingNumber, notifyAdmins, notifyCustomer, rupees, slotText } from '../notifications/booking-events';
import { RewardsService } from '../rewards/rewards.service';
import * as crypto from 'crypto';
import { mockPaymentsAllowed, razorpayClient, razorpayKeys } from './razorpay.config';
import { isPastScheduledTime } from '../common/time.util';
import { lockBooking } from '../bookings/booking-lock';
import { unpaidStatuses, paymentUnderReview, receiptView } from '../bookings/booking-payment-view';

const nonServiceStatuses: BookingStatus[] = ['DRAFT', 'CANCELLED', 'REFUND_PENDING', 'REFUNDED'];
const uncertainOrder = 'Razorpay order creation requires reconciliation by booking receipt';
// Longer than any request that could still be creating an order for the reservation.
const staleReservationMs = 10 * 60_000;

type CheckoutState = 'payable' | 'pending' | 'confirmed' | 'closed' | 'review';
export type CheckoutSnapshot = {
  booking: { id: string; status: BookingStatus; scheduledAt: Date; totalAmount: number };
  bookingId: string; checkoutState: CheckoutState; amountPaise: number; canRebook: boolean; canStartNew: boolean;
  orderId: string | null | undefined; razorpayKeyId: string | null;
};
type ProviderPayment = { id: string; orderId: string; amount: number; currency: string; status: string };
type ProviderOrder = { id: string; amount: number; currency: string; receipt: string; status: string };
type BookingWithPayments = Booking & { payments: Payment[] };

function record(value: unknown) {
  return value && typeof value === 'object' ? value as Record<string, unknown> : {};
}

function providerPayment(value: unknown): ProviderPayment | undefined {
  const p = record(value);
  if (typeof p.id === 'string' && p.id && typeof p.order_id === 'string' && p.order_id &&
      typeof p.amount === 'number' && Number.isSafeInteger(p.amount) && p.amount > 0 &&
      typeof p.currency === 'string' && typeof p.status === 'string') {
    return { id: p.id, orderId: p.order_id, amount: p.amount, currency: p.currency, status: p.status };
  }
}

function providerOrder(value: unknown): ProviderOrder | undefined {
  const o = record(value);
  if (typeof o.id === 'string' && o.id && typeof o.amount === 'number' &&
      Number.isSafeInteger(o.amount) && typeof o.currency === 'string' &&
      typeof o.receipt === 'string' && typeof o.status === 'string') {
    return { id: o.id, amount: o.amount, currency: o.currency, receipt: o.receipt, status: o.status };
  }
}

function rejectedByProvider(error: unknown) {
  const { statusCode } = record(error);
  return statusCode === 400 && record(record(error).error).code === 'BAD_REQUEST_ERROR';
}

function canPay(booking: Booking) {
  return unpaidStatuses.includes(booking.status) && !isPastScheduledTime(booking.scheduledAt);
}

function orderPayment(booking: BookingWithPayments, orderId: string) {
  const matches = booking.payments.filter((p) => p.providerOrderId === orderId);
  return matches.find((p) => ['captured', 'refunded'].includes(p.status)) ?? matches[0];
}

function safeEqualHex(a: string, b: string) {
  const ab = Buffer.from(a || '', 'utf8');
  const bb = Buffer.from(b || '', 'utf8');
  return ab.length === bb.length && crypto.timingSafeEqual(ab, bb);
}

@Injectable()
export class PaymentsService {
  private readonly logger = new Logger(PaymentsService.name);

  constructor(
    private prisma: PrismaService,
    private assignments: AssignmentsService,
    private notificationsService: NotificationsService,
    private rewardsService: RewardsService,
  ) {}

  /** Public config the app needs to open checkout. Never exposes the secret. */
  getPublicConfig() {
    const { keyId, configured, isLive } = razorpayKeys();
    return {
      provider: 'razorpay',
      keyId: configured ? keyId : null,
      mode: configured ? (isLive ? 'live' : 'test') : 'mock',
      mockAllowed: mockPaymentsAllowed(),
    };
  }

  /** Every payment attempt the customer made, newest first, with a status they can read. */
  async history(userId: string) {
    const payments = await this.prisma.payment.findMany({
      where: { booking: { userId } },
      include: { booking: { select: {
        id: true, status: true, scheduledAt: true,
        items: { select: { serviceVariant: { select: { service: { select: { name: true } } } } } },
      } } },
      orderBy: { createdAt: 'desc' },
      take: 100,
    });
    return payments.map((p) => ({
      ...receiptView(p, p.booking.status),
      bookingId: p.booking.id,
      bookingNumber: bookingNumber(p.booking.id),
      serviceName: p.booking.items[0]?.serviceVariant.service.name ?? 'Wash service',
      scheduledAt: p.booking.scheduledAt,
    }));
  }

  verifySignature(body: string | Buffer, signature: string): boolean {
    const secret = process.env.RAZORPAY_WEBHOOK_SECRET;
    if (!secret || secret.startsWith('YOUR_') || secret.startsWith('your_')) {
      throw new BadRequestException('Webhook secret is not configured.');
    }
    if (!signature) return false;
    const expected = crypto.createHmac('sha256', secret).update(body).digest('hex');
    return safeEqualHex(expected, signature);
  }

  private async markCaptured(bookingId: string, proof: ProviderPayment, recoveredOrder?: ProviderOrder) {
    const outcome = await this.prisma.$transaction(async (tx) => {
      await lockBooking(tx, bookingId);
      const booking = await tx.booking.findUniqueOrThrow({
        where: { id: bookingId }, include: { payments: true },
      });
      const replay = booking.payments.find((p) => p.providerPaymentId === proof.id);
      if (replay) {
        // Rows stranded by earlier releases: a provider-verified capture on a booking that is not
        // in a paid state goes to the staff refund queue instead of being treated as settled.
        const stranded = unpaidStatuses.includes(booking.status) ? 'Capture recorded without booking confirmation'
          : booking.status === 'CANCELLED' ? 'Capture on a cancelled booking'
          : null;
        if (replay.providerOrderId === proof.orderId && replay.status === 'captured' &&
            !replay.reconciliationReason && stranded) {
          await tx.payment.update({
            where: { id: replay.id },
            data: { capturedAmountPaise: proof.amount, currency: proof.currency, reconciliationReason: stranded },
          });
          return { status: 'reconciliation' as const, booking };
        }
        // The provider redelivers for a day. Repeat the notices then, in case the first request died after
        // committing the capture; their once-only keys keep a normal replay silent.
        const notify = replay.status === 'captured' && !replay.reconciliationReason &&
          ['CONFIRMED', 'ASSIGNMENT_PENDING', 'PARTNER_ASSIGNED'].includes(booking.status) &&
          Date.now() - new Date(replay.updatedAt).getTime() < 24 * 3_600_000;
        return { status: 'already_processed' as const, booking, notify };
      }
      let payment = orderPayment(booking, proof.orderId);
      if (!payment && recoveredOrder) {
        const amountPaise = Math.round(booking.totalAmount * 100);
        payment = await tx.payment.create({ data: {
          bookingId, amount: booking.totalAmount, amountPaise, currency: 'INR',
          status: 'created', provider: 'razorpay', providerOrderId: proof.orderId,
        } });
      }
      if (!payment) throw new NotFoundException('Payment order not found');

      if (payment.status === 'captured' || payment.status === 'refunded') {
        await tx.payment.create({ data: {
          bookingId, amount: proof.amount / 100, amountPaise: proof.amount, currency: proof.currency,
          status: 'captured', provider: 'razorpay', providerOrderId: proof.orderId,
          providerPaymentId: proof.id, transactionId: proof.id, capturedAmountPaise: proof.amount,
          reconciliationReason: `Additional capture on order ${proof.orderId}`,
        } });
        return { status: 'reconciliation' as const, booking };
      }

      const differentCapture = booking.payments.some((p) => p.id !== payment.id && p.status === 'captured');
      const reason = proof.amount !== payment.amountPaise || proof.currency !== payment.currency
        ? 'Captured amount or currency differs from the booking'
        : proof.status === 'refunded'
          ? 'Razorpay reports this payment was already refunded'
          : !canPay(booking) || differentCapture ||
            (booking.paymentReviewReason !== null && booking.paymentReviewReason !== uncertainOrder) ||
            (!!recoveredOrder && (booking.payments.length > 0 ||
              recoveredOrder.currency !== payment.currency || recoveredOrder.amount !== payment.amountPaise))
            ? `Unexpected capture for booking in ${booking.status}`
            : null;

      await tx.payment.update({
        where: { id: payment.id },
        data: {
          status: 'captured', providerPaymentId: proof.id, transactionId: proof.id,
          capturedAmountPaise: proof.amount, reconciliationReason: reason,
        },
      });
      if (reason) {
        if (booking.paymentReviewReason === uncertainOrder) {
          await tx.booking.update({ where: { id: booking.id }, data: { paymentReviewReason: null } });
        }
        return { status: 'reconciliation' as const, booking };
      }

      await tx.booking.update({
        where: { id: booking.id },
        data: { status: 'CONFIRMED', ...(booking.paymentReviewReason === uncertainOrder && { paymentReviewReason: null }) },
      });
      await tx.bookingStatusHistory.create({
        data: { bookingId: booking.id, status: 'CONFIRMED', notes: 'Payment confirmed' },
      });
      await tx.checkoutAttempt.updateMany({ where: { bookingId: booking.id, closedAt: null }, data: { closedAt: new Date() } });
      return { status: 'success' as const, booking };
    });

    const { booking, status } = outcome;
    const amountPaise = proof.amount;
    if (status === 'reconciliation') {
      this.logger.warn(`Capture needs reconciliation for booking ${booking.id}`);
      if (proof.status === 'captured') {
        await notifyCustomer(this.notificationsService, booking, { type: 'PAYMENT_REVIEW', paymentId: proof.id, amountPaise });
      }
      await notifyAdmins(this.prisma, this.notificationsService, 'Payment needs review',
        `${rupees(amountPaise)} was captured for ${bookingNumber(booking.id)} but does not match an open booking. Refund or resolve it.`,
        'ADMIN_PAYMENT_REVIEW', booking.id, proof.id);
    }
    if (status === 'success' || ('notify' in outcome && outcome.notify)) {
      await notifyCustomer(this.notificationsService, booking, { type: 'PAYMENT_RECEIVED', paymentId: proof.id, amountPaise });
      await notifyCustomer(this.notificationsService, booking, { type: 'CONFIRMED' });
      await notifyAdmins(this.prisma, this.notificationsService, 'New paid booking',
        `${bookingNumber(booking.id)} for ${slotText(booking.scheduledAt)} is paid (${rupees(amountPaise)}). Check that a partner is assigned.`,
        'ADMIN_NEW_BOOKING', booking.id, 'once');
    }
    if (status === 'success') {
      this.assignments.autoAssign(booking.id)
        .catch((error: unknown) => this.logger.warn(`Auto-assign failed for ${booking.id}: ${error}`));
      await this.rewardsService.awardReferralRewardIfEligible(booking.id)
        .catch((error: unknown) => this.logger.warn(`Referral reward failed for ${booking.id}: ${error}`));
      try {
        const pendingHistory = await this.prisma.bookingStatusHistory.findFirst({
          where: { bookingId: booking.id, status: 'PENDING_PAYMENT' },
          orderBy: { createdAt: 'desc' },
        });
        const points = pendingHistory?.notes?.startsWith('{')
          ? record(JSON.parse(pendingHistory.notes)).pointsToRedeem : undefined;
        if (typeof points === 'number' && points > 0) {
          await this.rewardsService.deductBookingPoints(booking.userId, booking.id, points);
        }
      } catch (error) {
        this.logger.warn(`Points deduction failed for ${booking.id}: ${error}`);
      }
    }
    return { status, bookingId: booking.id };
  }

  async handleWebhook(event: unknown) {
    const { event: name, payload } = record(event);
    const proof = providerPayment(record(record(payload).payment).entity);
    if (!proof) return { status: 'ignored' };
    if ((name === 'payment.captured' || name === 'order.paid') && proof.status === 'captured') {
      const orderId = record(record(record(payload).order).entity).id;
      if (orderId !== undefined && orderId !== proof.orderId) return { status: 'ignored' };
      const located = await this.prisma.payment.findFirst({ where: { providerOrderId: proof.orderId } });
      if (located) return this.markCaptured(located.bookingId, proof);

      // An older release could create a provider order without persisting its ID.
      const signedOrder = providerOrder(record(record(payload).order).entity);
      const client = razorpayClient();
      const recovered = signedOrder ?? (client ? providerOrder(await client.orders.fetch(proof.orderId)) : undefined);
      if (!recovered || recovered.id !== proof.orderId) return { status: 'ignored' };
      const booking = await this.prisma.booking.findUnique({
        where: { id: recovered.receipt }, select: { id: true },
      });
      if (!booking) return { status: 'ignored' };
      return this.markCaptured(booking.id, proof, recovered);
    }

    if (name === 'payment.failed' && proof.status === 'failed') {
      const located = await this.prisma.payment.findFirst({ where: { providerOrderId: proof.orderId } });
      if (!located) return { status: 'ignored' };
      await this.prisma.$transaction(async (tx) => {
        await lockBooking(tx, located.bookingId);
        const booking = await tx.booking.findUniqueOrThrow({
          where: { id: located.bookingId }, include: { payments: true },
        });
        const payment = orderPayment(booking, proof.orderId);
        if (payment?.status !== 'created' || proof.amount !== payment.amountPaise ||
            proof.currency !== payment.currency || booking.status !== 'PENDING_PAYMENT') return;
        await tx.payment.update({ where: { id: payment.id }, data: { status: 'failed' } });
        await tx.booking.update({ where: { id: booking.id }, data: { status: 'PAYMENT_FAILED' } });
      });
      return { status: 'recorded' };
    }
    return { status: 'ignored' };
  }

  /** Called by the app after Razorpay checkout success. */
  async verifyPayment(userId: string, orderId: string, paymentId: string, signature: string) {
    if (typeof orderId !== 'string' || !orderId) throw new BadRequestException('razorpay_order_id is required');
    const payment = await this.prisma.payment.findFirst({
      where: { providerOrderId: orderId }, include: { booking: true },
    });
    if (!payment) throw new NotFoundException('Payment order not found');
    const { booking } = payment;
    if (booking.userId !== userId) throw new ForbiddenException('This payment does not belong to you');

    if (orderId.startsWith('order_mock_')) {
      if (!mockPaymentsAllowed()) throw new BadRequestException('Mock payments are disabled on this server');
      await this.markCaptured(booking.id, {
        id: `pay_mock_${booking.id}`, orderId, amount: payment.amountPaise, currency: 'INR', status: 'captured',
      });
    } else {
      const { keySecret } = razorpayKeys();
      const client = razorpayClient();
      if (!client) throw new BadRequestException('Razorpay is not configured on the server');
      if (typeof paymentId !== 'string' || !paymentId || typeof signature !== 'string' || !signature) {
        throw new BadRequestException('Payment id and signature are required');
      }
      const expected = crypto.createHmac('sha256', keySecret).update(`${orderId}|${paymentId}`).digest('hex');
      if (!safeEqualHex(expected, signature)) throw new BadRequestException('Payment verification failed');

      let proof: ProviderPayment | undefined;
      try {
        proof = providerPayment(await client.payments.fetch(paymentId));
        if (proof?.id === paymentId && proof.orderId === orderId && proof.amount === payment.amountPaise &&
            proof.currency === payment.currency && proof.status === 'authorized' && canPay(booking)) {
          proof = providerPayment(await client.payments.capture(paymentId, payment.amountPaise, payment.currency));
        }
      } catch (error) {
        // A timeout can happen after capture. Webhook or retry will reconcile it.
        this.logger.warn(`Capture is not yet verified for booking ${booking.id}`);
      }
      if (proof?.id === paymentId && proof.orderId === orderId &&
          (proof.status === 'captured' || proof.status === 'refunded')) {
        await this.markCaptured(booking.id, proof);
      }
    }
    const snapshot = await this.checkoutSnapshot(userId, booking.id);
    return { ...snapshot, success: snapshot.checkoutState === 'confirmed', bookingId: booking.id };
  }

  private async ownedBooking(userId: string, bookingId: string, db: Prisma.TransactionClient = this.prisma) {
    const booking = await db.booking.findFirst({ where: { id: bookingId, userId }, include: { payments: true } });
    if (!booking) throw new NotFoundException('Booking not found');
    return booking;
  }

  private async checkoutSnapshot(userId: string, bookingId: string, payableOrderId?: string, clearedOrderId?: string) {
    const booking = await this.ownedBooking(userId, bookingId);
    const payment = payableOrderId ? orderPayment(booking, payableOrderId) : undefined;
    const checkoutState: CheckoutState = paymentUnderReview(booking) ? 'review'
      : nonServiceStatuses.includes(booking.status) ? 'closed'
      : !unpaidStatuses.includes(booking.status) ? 'confirmed'
      : !canPay(booking) ? 'closed'
      : payment && ['created', 'failed', 'signature_failed'].includes(payment.status) ? 'payable'
      : 'pending';
    // Nothing can still move money: no order was ever requested, or Razorpay just confirmed that every
    // payment on the booking's only order failed or was fully refunded and no local capture is open.
    const neverOrdered = !booking.orderCreationStartedAt && !booking.payments.length;
    const cleared = clearedOrderId !== undefined &&
      booking.payments.every((p) => p.providerOrderId === clearedOrderId && p.status !== 'captured');
    const canRebook = checkoutState === 'closed' && (neverOrdered || cleared);
    const canStartNew = canRebook || checkoutState === 'payable' || (checkoutState === 'pending' && neverOrdered);
    const amountPaise = payment?.amountPaise ?? Math.round(booking.totalAmount * 100);
    return {
      booking: { id: booking.id, status: booking.status, scheduledAt: booking.scheduledAt, totalAmount: booking.totalAmount },
      bookingId: booking.id, checkoutState, amountPaise, canRebook, canStartNew,
      orderId: checkoutState === 'payable' ? payableOrderId : null,
      razorpayKeyId: this.getPublicConfig().keyId,
    };
  }

  /** Reconcile an order on the same booking; a committed reservation permits only one create call. */
  async retryOrder(userId: string, bookingId: string, reissued = false): Promise<CheckoutSnapshot> {
    await this.ownedBooking(userId, bookingId);
    const client = razorpayClient();
    const mock = mockPaymentsAllowed();
    if (!client && !mock) return this.checkoutSnapshot(userId, bookingId);

    const { booking, create } = await this.prisma.$transaction(async (tx) => {
      await lockBooking(tx, bookingId);
      const booking = await this.ownedBooking(userId, bookingId, tx);
      if (!canPay(booking) || booking.orderCreationStartedAt || booking.payments.length) return { booking, create: false };
      await tx.booking.update({
        where: { id: bookingId }, data: { orderCreationStartedAt: new Date() },
      });
      return { booking, create: true };
    });

    const knownIds = new Set(booking.payments.map((p) => p.providerOrderId).filter(Boolean));
    if (knownIds.size > 1) {
      await this.prisma.booking.update({
        where: { id: bookingId }, data: { paymentReviewReason: 'Multiple possible Razorpay orders for this booking' },
      });
      return this.checkoutSnapshot(userId, bookingId);
    }
    if (!create && !booking.orderCreationStartedAt && !knownIds.size) return this.checkoutSnapshot(userId, bookingId);
    const amount = Math.round(booking.totalAmount * 100);
    let order: ProviderOrder | undefined;
    try {
      if (mock) {
        const id = `order_mock_${bookingId}`;
        if (create || knownIds.has(id)) order = { id, amount, currency: 'INR', receipt: bookingId, status: 'created' };
      } else if (create) {
        order = providerOrder(await client.orders.create({ amount, currency: 'INR', receipt: bookingId, notes: { bookingId } }));
      } else if (knownIds.size === 1 && !knownIds.has(`order_mock_${bookingId}`) &&
                 await this.prisma.checkoutAttempt.findUnique({ where: { bookingId }, select: { bookingId: true } })) {
        order = providerOrder(await client.orders.fetch([...knownIds][0]));
        if (order && !knownIds.has(order.id)) order = undefined;
      } else {
        const listed = record(await client.orders.all({ receipt: bookingId, count: 2 })).items;
        const candidates = Array.isArray(listed) ? listed.map(providerOrder) : [];
        if (candidates.length > 1) {
          await this.prisma.booking.update({
            where: { id: bookingId }, data: { paymentReviewReason: 'Multiple possible Razorpay orders for this booking' },
          });
          return this.checkoutSnapshot(userId, bookingId);
        }
        if (candidates.length === 1) order = candidates[0];
        // The order ID reaches the app only after it is stored, so an order lost by a request that ended
        // long ago cannot be paid and a replacement cannot cause a second charge. Bookings from releases
        // before checkout drafts returned unstored order IDs to the app and keep the hold.
        else if (!candidates.length && !knownIds.size && !reissued && booking.orderCreationStartedAt &&
                 Date.now() - booking.orderCreationStartedAt.getTime() > staleReservationMs &&
                 await this.prisma.checkoutAttempt.findUnique({ where: { bookingId }, select: { bookingId: true } }) &&
                 await this.expireReservation(bookingId, booking.orderCreationStartedAt)) {
          return this.retryOrder(userId, bookingId, true);
        }
      }
    } catch (error) {
      this.logger.warn(`Could not verify Razorpay order for booking ${bookingId}`);
      if (create && rejectedByProvider(error)) {
        await this.releaseOrderReservation(bookingId);
        throw new ServiceUnavailableException('Payment could not be started. Please try again.');
      }
      if (!knownIds.size) await this.flagUnboundOrder(bookingId);
      return this.checkoutSnapshot(userId, bookingId);
    }

    if (!order || order.receipt !== bookingId || order.amount !== amount || order.currency !== 'INR') {
      if (!knownIds.size || order) await this.flagUnboundOrder(bookingId);
      return this.checkoutSnapshot(userId, bookingId);
    }
    if (knownIds.size === 1 && !knownIds.has(order.id)) {
      await this.prisma.booking.update({
        where: { id: bookingId }, data: { paymentReviewReason: 'Multiple possible Razorpay orders for this booking' },
      });
      return this.checkoutSnapshot(userId, bookingId);
    }

    const recovered = order;
    await this.prisma.$transaction(async (tx) => {
      await lockBooking(tx, bookingId);
      const current = await this.ownedBooking(userId, bookingId, tx);
      if (!orderPayment(current, recovered.id)) {
        await tx.payment.create({ data: {
          bookingId, amount: amount / 100, amountPaise: amount, currency: 'INR',
          status: 'created', provider: 'razorpay', providerOrderId: recovered.id,
        } });
      }
      await tx.booking.updateMany({
        where: { id: bookingId, paymentReviewReason: uncertainOrder }, data: { paymentReviewReason: null },
      });
    });

    if (mock || (create && recovered.status === 'created')) {
      return this.checkoutSnapshot(userId, bookingId, recovered.id, recovered.id);
    }

    let items: unknown;
    try {
      items = record(await client.orders.fetchPayments(recovered.id)).items;
    } catch {
      this.logger.warn(`Could not reconcile payments for booking ${bookingId}`);
      return this.checkoutSnapshot(userId, bookingId);
    }
    if (!Array.isArray(items)) return this.checkoutSnapshot(userId, bookingId);

    let mayPay = ['created', 'attempted'].includes(recovered.status);
    let cleared = true;
    const refundedIds = new Set<string>();
    for (const item of items) {
      const proof = providerPayment(item);
      if (!proof || proof.orderId !== recovered.id) {
        mayPay = cleared = false;
        continue;
      }
      if (proof.status === 'captured' || proof.status === 'refunded') {
        await this.markCaptured(bookingId, proof);
        mayPay = false;
      } else if (proof.status !== 'failed') {
        mayPay = false;
      }
      if (proof.status === 'refunded') refundedIds.add(proof.id);
      else if (proof.status !== 'failed') cleared = false;
    }
    if (cleared) {
      // Every charge this server recorded must be one Razorpay now reports as fully refunded.
      const current = await this.ownedBooking(userId, bookingId);
      cleared = current.payments.every((p) => !p.providerPaymentId || refundedIds.has(p.providerPaymentId));
    }
    return this.checkoutSnapshot(userId, bookingId, mayPay ? recovered.id : undefined, cleared ? recovered.id : undefined);
  }

  /**
   * Close the customer's open checkout draft so a distinct booking can start. Refused unless the
   * provider-backed snapshot shows nothing on the draft can still be charged.
   */
  async closeDraft(userId: string, bookingId: string) {
    const snapshot = await this.retryOrder(userId, bookingId);
    if (snapshot.checkoutState !== 'confirmed' && !snapshot.canStartNew) return { closed: false, snapshot };
    await this.prisma.$transaction(async (tx) => {
      await lockBooking(tx, bookingId);
      const booking = await this.ownedBooking(userId, bookingId, tx);
      if (unpaidStatuses.includes(booking.status) && !booking.payments.some((p) => p.status === 'captured')) {
        await tx.booking.update({ where: { id: bookingId }, data: { status: 'CANCELLED' } });
        await tx.bookingStatusHistory.create({ data: { bookingId, status: 'CANCELLED', notes: 'Replaced by a new booking' } });
      }
      await tx.checkoutAttempt.updateMany({ where: { bookingId, closedAt: null }, data: { closedAt: new Date() } });
    });
    return { closed: true, snapshot };
  }

  private async expireReservation(bookingId: string, startedAt: Date) {
    const { count } = await this.prisma.booking.updateMany({
      where: {
        id: bookingId, orderCreationStartedAt: startedAt, payments: { none: {} },
        OR: [{ paymentReviewReason: null }, { paymentReviewReason: uncertainOrder }],
      },
      data: { orderCreationStartedAt: null, paymentReviewReason: null },
    });
    return count === 1;
  }

  private releaseOrderReservation(bookingId: string) {
    return this.prisma.$transaction(async (tx) => {
      await lockBooking(tx, bookingId);
      await tx.booking.updateMany({
        where: { id: bookingId, payments: { none: {} }, paymentReviewReason: uncertainOrder },
        data: { paymentReviewReason: null },
      });
      await tx.booking.updateMany({
        where: { id: bookingId, payments: { none: {} } }, data: { orderCreationStartedAt: null },
      });
    });
  }

  private flagUnboundOrder(bookingId: string) {
    return this.prisma.$transaction(async (tx) => {
      await lockBooking(tx, bookingId);
      await tx.booking.updateMany({
        where: { id: bookingId, paymentReviewReason: null, orderCreationStartedAt: { not: null }, payments: { none: {} } },
        data: { paymentReviewReason: uncertainOrder },
      });
    });
  }
}
