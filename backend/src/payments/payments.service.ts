import {
  Injectable, BadRequestException, ForbiddenException, Logger, NotFoundException, ServiceUnavailableException,
} from '@nestjs/common';
import { Booking, BookingStatus, Payment, Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { AssignmentsService } from '../assignments/assignments.service';
import { NotificationsService } from '../notifications/notifications.service';
import { RewardsService } from '../rewards/rewards.service';
import * as crypto from 'crypto';
import { mockPaymentsAllowed, razorpayClient, razorpayKeys } from './razorpay.config';
import { isPastScheduledTime } from '../common/time.util';
import { lockBooking } from '../bookings/booking-lock';
import { unpaidStatuses, paymentUnderReview } from '../bookings/booking-payment-view';

const nonServiceStatuses: BookingStatus[] = ['DRAFT', 'CANCELLED', 'REFUND_PENDING', 'REFUNDED'];
const uncertainOrder = 'Razorpay order creation requires reconciliation by booking receipt';

type CheckoutState = 'payable' | 'pending' | 'confirmed' | 'closed' | 'review';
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
        if (replay.providerOrderId === proof.orderId && replay.status === 'captured' &&
            !replay.reconciliationReason && unpaidStatuses.includes(booking.status)) {
          await tx.payment.update({
            where: { id: replay.id },
            data: {
              capturedAmountPaise: proof.amount, currency: proof.currency,
              reconciliationReason: 'Capture recorded without booking confirmation',
            },
          });
          return { status: 'reconciliation' as const, booking };
        }
        return { status: 'already_processed' as const, booking };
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
      return { status: 'success' as const, booking };
    });

    const { booking, status } = outcome;
    if (status === 'reconciliation') this.logger.warn(`Capture needs reconciliation for booking ${booking.id}, payment ${proof.id}`);
    if (status === 'success') {
      await this.notificationsService.sendNotification(
        booking.userId, 'Payment Successful', 'Your booking is confirmed.', 'CONFIRMED', booking.id,
      ).catch((error: unknown) => this.logger.warn(`Notification failed for ${booking.id}: ${error}`));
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
        this.logger.warn(`Capture is not yet verified for booking ${booking.id}, order ${orderId}`);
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

  private async checkoutSnapshot(userId: string, bookingId: string, payableOrderId?: string, settledOrderId?: string) {
    const booking = await this.ownedBooking(userId, bookingId);
    const payment = payableOrderId ? orderPayment(booking, payableOrderId) : undefined;
    const checkoutState: CheckoutState = paymentUnderReview(booking) ? 'review'
      : nonServiceStatuses.includes(booking.status) ? 'closed'
      : !unpaidStatuses.includes(booking.status) ? 'confirmed'
      : !canPay(booking) ? 'closed'
      : payment && ['created', 'failed', 'signature_failed'].includes(payment.status) ? 'payable'
      : 'pending';
    const canRebook = checkoutState === 'closed' && (
      (settledOrderId !== undefined && booking.payments.length > 0 &&
        booking.payments.every((p) => p.providerOrderId === settledOrderId && p.status === 'refunded')) ||
      (!booking.orderCreationStartedAt && !booking.payments.length &&
        !!await this.prisma.checkoutAttempt.findUnique({ where: { bookingId }, select: { bookingId: true } }))
    );
    const amountPaise = payment?.amountPaise ?? Math.round(booking.totalAmount * 100);
    return {
      booking: { id: booking.id, status: booking.status, scheduledAt: booking.scheduledAt, totalAmount: booking.totalAmount },
      bookingId: booking.id, checkoutState, amountPaise, canRebook,
      orderId: checkoutState === 'payable' ? payableOrderId : null,
      razorpayKeyId: this.getPublicConfig().keyId,
    };
  }

  /** Reconcile an order on the same booking; a committed reservation permits only one create call. */
  async retryOrder(userId: string, bookingId: string) {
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
      return this.checkoutSnapshot(userId, bookingId, recovered.id);
    }

    let items: unknown;
    try {
      items = record(await client.orders.fetchPayments(recovered.id)).items;
    } catch {
      this.logger.warn(`Could not reconcile payments for booking ${bookingId}, order ${recovered.id}`);
      return this.checkoutSnapshot(userId, bookingId);
    }
    if (!Array.isArray(items)) return this.checkoutSnapshot(userId, bookingId);

    let mayPay = ['created', 'attempted'].includes(recovered.status);
    for (const item of items) {
      const proof = providerPayment(item);
      if (!proof || proof.orderId !== recovered.id) {
        mayPay = false;
      } else if (proof.status === 'captured' || proof.status === 'refunded') {
        await this.markCaptured(bookingId, proof);
        mayPay = false;
      } else if (proof.status !== 'failed') {
        mayPay = false;
      }
    }
    const settledOrderId = recovered.status === 'paid' && items.length > 0 &&
      items.every((item) => {
        const proof = providerPayment(item);
        return proof?.orderId === recovered.id && proof.status === 'refunded';
      }) ? recovered.id : undefined;
    return this.checkoutSnapshot(userId, bookingId, mayPay ? recovered.id : undefined, settledOrderId);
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
