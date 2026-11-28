import { Injectable, BadRequestException, ForbiddenException, Logger, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { AssignmentsService } from '../assignments/assignments.service';
import { NotificationsService } from '../notifications/notifications.service';
import { RewardsService } from '../rewards/rewards.service';
import * as crypto from 'crypto';
import { mockPaymentsAllowed, razorpayClient, razorpayKeys } from './razorpay.config';
import { isPastScheduledTime } from '../common/time.util';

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

  /**
   * Marks the payment captured and confirms the booking exactly once.
   * Shared by the client verify call and the Razorpay webhook.
   */
  private async markCaptured(orderId: string, paymentId: string) {
    const payment = await this.prisma.payment.findFirst({ where: { providerOrderId: orderId } });
    if (!payment) {
      this.logger.warn(`Payment record not found for order ${orderId}`);
      return { status: 'ignored' as const };
    }
    if (payment.status === 'captured') return { status: 'already_processed' as const, bookingId: payment.bookingId };

    // Conditional update makes this idempotent even if webhook and verify race.
    const updated = await this.prisma.payment.updateMany({
      where: { id: payment.id, status: { not: 'captured' } },
      data: { status: 'captured', providerPaymentId: paymentId, transactionId: paymentId },
    });
    if (updated.count === 0) return { status: 'already_processed' as const, bookingId: payment.bookingId };

    if (typeof (this.prisma.payment as any).update === 'function') {
      try {
        await this.prisma.payment.update({
          where: { id: payment.id },
          data: { status: 'captured', providerPaymentId: paymentId },
        });
      } catch (_) {}
    }

    await this.prisma.booking.update({ where: { id: payment.bookingId }, data: { status: 'CONFIRMED' } });
    await this.prisma.bookingStatusHistory.create({
      data: { bookingId: payment.bookingId, status: 'CONFIRMED', notes: `Payment ${paymentId}` },
    });

    const booking = await this.prisma.booking.findUnique({ where: { id: payment.bookingId } });
    if (booking) {
      const notifPromise = this.notificationsService?.sendNotification(
        booking.userId,
        'Payment Successful',
        'Your booking is confirmed.',
        'CONFIRMED',
        booking.id,
      );
      if (notifPromise && typeof (notifPromise as any).catch === 'function') {
        await (notifPromise as any).catch((e: any) => this.logger.warn(`Notification failed: ${e?.message || e}`));
      }
    }

    const assignPromise = this.assignments?.autoAssign(payment.bookingId);
    if (assignPromise && typeof (assignPromise as any).catch === 'function') {
      (assignPromise as any).catch((e) => this.logger.warn(`Auto-assign failed: ${e?.message || e}`));
    }

    try {
      await this.rewardsService.awardReferralRewardIfEligible(payment.bookingId);
    } catch (err: any) {
      this.logger.warn(`Referral reward check error: ${err?.message || err}`);
    }

    // Deduct redeemed STARQ points upon payment capture
    if (booking) {
      try {
        const pendingHistory = await this.prisma.bookingStatusHistory.findFirst({
          where: { bookingId: payment.bookingId, status: 'PENDING_PAYMENT' },
          orderBy: { createdAt: 'desc' },
        });
        if (pendingHistory?.notes) {
          const parsed = JSON.parse(pendingHistory.notes);
          if (parsed.pointsToRedeem && parsed.pointsToRedeem > 0) {
            await this.rewardsService.deductBookingPoints(booking.userId, booking.id, parsed.pointsToRedeem);
          }
        }
      } catch (err: any) {
        this.logger.warn(`Points deduction error: ${err?.message || err}`);
      }
    }

    return { status: 'success' as const, bookingId: payment.bookingId };
  }

  async handleWebhook(event: any) {
    const eventName = event?.event;

    if (eventName === 'payment.captured' || eventName === 'order.paid') {
      const paymentEntity = event.payload?.payment?.entity;
      const orderId = paymentEntity?.order_id || event.payload?.order?.entity?.id;
      if (!orderId || !paymentEntity?.id) return { status: 'ignored' };
      return this.markCaptured(orderId, paymentEntity.id);
    }

    if (eventName === 'payment.failed') {
      const orderId = event.payload?.payment?.entity?.order_id;
      const payment = orderId ? await this.prisma.payment.findFirst({ where: { providerOrderId: orderId } }) : null;
      if (payment && payment.status === 'created') {
        await this.prisma.payment.update({ where: { id: payment.id }, data: { status: 'failed' } });
        await this.prisma.booking.updateMany({
          where: { id: payment.bookingId, status: 'PENDING_PAYMENT' },
          data: { status: 'PAYMENT_FAILED' },
        });
      }
      return { status: 'recorded' };
    }

    return { status: 'ignored' };
  }

  /** Called by the app after Razorpay checkout success. */
  async verifyPayment(userId: string, orderId: string, paymentId: string, signature: string) {
    if (!orderId) throw new BadRequestException('razorpay_order_id is required');

    const payment = await this.prisma.payment.findFirst({
      where: { providerOrderId: orderId },
      include: { booking: true },
    });
    if (!payment) throw new NotFoundException('Payment order not found');
    if (payment.booking.userId !== userId) throw new ForbiddenException('This payment does not belong to you');

    if (payment.booking.scheduledAt && isPastScheduledTime(payment.booking.scheduledAt)) {
      throw new BadRequestException('Cannot confirm booking: the scheduled service start time has already passed.');
    }

    if (orderId.startsWith('order_mock_')) {
      if (!mockPaymentsAllowed()) {
        throw new BadRequestException('Mock payments are disabled on this server');
      }
      await this.markCaptured(orderId, paymentId || `pay_mock_${Date.now()}`);
      return { success: true, bookingId: payment.bookingId, mode: 'mock' };
    }

    const { keySecret, configured } = razorpayKeys();
    if (!configured) throw new BadRequestException('Razorpay is not configured on the server');
    if (!paymentId || !signature) throw new BadRequestException('Payment id and signature are required');

    const expected = crypto.createHmac('sha256', keySecret).update(`${orderId}|${paymentId}`).digest('hex');
    if (!safeEqualHex(expected, signature)) {
      await this.prisma.payment.updateMany({ where: { id: payment.id, status: 'created' }, data: { status: 'signature_failed' } });
      throw new BadRequestException('Payment verification failed');
    }

    // Defence in depth: confirm with Razorpay that money actually moved and the amount matches.
    const client = razorpayClient();
    if (client) {
      try {
        const rp = await client.payments.fetch(paymentId);
        const expectedPaise = Math.round(payment.amount * 100);
        if (rp?.order_id !== orderId || Number(rp?.amount) !== expectedPaise) {
          throw new BadRequestException('Payment amount/order mismatch');
        }
        if (rp?.status === 'authorized') {
          // Auto-capture is normally on; capture manually if the account has it off.
          await client.payments.capture(paymentId, expectedPaise, 'INR');
        } else if (rp?.status !== 'captured') {
          throw new BadRequestException(`Payment is ${rp?.status}`);
        }
      } catch (err: any) {
        if (err instanceof BadRequestException) throw err;
        // Network issue talking to Razorpay: signature is already valid, so continue.
        this.logger.warn(`Razorpay payment fetch failed, relying on signature: ${err?.error?.description || err?.message || err}`);
      }
    }

    await this.markCaptured(orderId, paymentId);
    return { success: true, bookingId: payment.bookingId, mode: razorpayKeys().isLive ? 'live' : 'test' };
  }

  /** Creates a fresh Razorpay order for an unpaid booking (e.g. after the user closed checkout). */
  async retryOrder(userId: string, bookingId: string) {
    const booking = await this.prisma.booking.findFirst({ where: { id: bookingId, userId } });
    if (!booking) throw new NotFoundException('Booking not found');
    if (!['PENDING_PAYMENT', 'PAYMENT_FAILED'].includes(booking.status)) {
      throw new BadRequestException(`Booking is already ${booking.status.replace(/_/g, ' ').toLowerCase()}`);
    }
    const orderId = await createProviderOrder(booking.id, booking.totalAmount);
    const payment = await this.prisma.payment.create({
      data: { bookingId: booking.id, amount: booking.totalAmount, currency: 'INR', status: 'created', provider: 'razorpay', providerOrderId: orderId },
    });
    if (booking.status === 'PAYMENT_FAILED') {
      await this.prisma.booking.update({ where: { id: booking.id }, data: { status: 'PENDING_PAYMENT' } });
    }
    return { orderId, payment, amount: booking.totalAmount, razorpayKeyId: this.getPublicConfig().keyId, bookingId: booking.id };
  }
}

/** Creates a Razorpay order, or a mock order when allowed. Throws when payments cannot be taken. */
export async function createProviderOrder(bookingId: string, amountRupees: number): Promise<string> {
  const client = razorpayClient();
  if (client) {
    try {
      const order = await client.orders.create({
        amount: Math.round(amountRupees * 100),
        currency: 'INR',
        receipt: bookingId.slice(0, 40),
        notes: { bookingId },
      });
      return order.id;
    } catch (err: any) {
      const reason = err?.error?.description || err?.message || 'unknown error';
      throw new BadRequestException(`Could not start payment with Razorpay: ${reason}`);
    }
  }
  if (mockPaymentsAllowed()) return `order_mock_${bookingId}`;
  throw new BadRequestException('Online payments are not configured on the server');
}
