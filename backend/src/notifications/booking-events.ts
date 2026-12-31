import { Logger } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { NotificationsService, NotifyOptions } from './notifications.service';

const logger = new Logger('BookingEvents');

type Sender = Pick<NotificationsService, 'sendNotification'>;
type BookingRef = { id: string; userId: string; scheduledAt?: Date | string | null };

export const bookingNumber = (id: string) => `STQ-${id.substring(0, 8).toUpperCase()}`;

export function rupees(paise: number) {
  return `₹${(paise / 100).toLocaleString('en-IN', {
    minimumFractionDigits: paise % 100 ? 2 : 0, maximumFractionDigits: 2,
  })}`;
}

export function slotText(scheduledAt?: Date | string | null) {
  if (!scheduledAt) return '';
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Kolkata', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit', hour12: true,
  }).formatToParts(new Date(scheduledAt));
  const part = (type: string) => parts.find((p) => p.type === type)?.value ?? '';
  return `${part('day')} ${part('month').slice(0, 3)}, ${part('hour')}:${part('minute')} ${part('dayPeriod').toUpperCase()}`;
}

async function send(sender: Sender | undefined, ...args: Parameters<NotificationsService['sendNotification']>) {
  try {
    await sender?.sendNotification(...args);
  } catch (error) {
    logger.warn(`Notification ${args[3]} failed for booking ${args[4]}: ${error instanceof Error ? error.name : 'error'}`);
  }
}

export type CustomerEvent =
  | { type: 'CONFIRMED' }
  | { type: 'PAYMENT_RECEIVED' | 'PAYMENT_REVIEW'; paymentId: string; amountPaise: number }
  | { type: 'PARTNER_ASSIGNED' | 'PARTNER_ON_THE_WAY' | 'PARTNER_ARRIVED' | 'SERVICE_STARTED' | 'SERVICE_COMPLETED'
      | 'RESCHEDULED' | 'CANCELLED'; eventId: string }
  | { type: 'REFUND_PENDING'; eventId: string; amountPaise: number }
  | { type: 'REFUNDED'; paymentId: string; amountPaise: number };

/** The one place that words customer booking updates and picks their channels. Never throws. */
export async function notifyCustomer(sender: Sender | undefined, booking: BookingRef, event: CustomerEvent) {
  const number = bookingNumber(booking.id);
  const slot = slotText(booking.scheduledAt);
  const at = slot ? ` for ${slot}` : '';
  // [title, body, short SMS status when the event is worth a text and an email]
  const [title, body, sms]: [string, string, string?] = (() => {
    switch (event.type) {
      case 'CONFIRMED':
        return ['Booking confirmed', `Booking ${number} is confirmed${at}. We will tell you when a partner is assigned.`, `Confirmed${at}`];
      case 'PAYMENT_RECEIVED':
        return ['Payment received', `Payment of ${rupees(event.amountPaise)} received for booking ${number}.`];
      case 'PAYMENT_REVIEW':
        return ['Payment being checked', `We received a payment of ${rupees(event.amountPaise)} for booking ${number}. Our team is checking it. Please do not pay again.`];
      case 'PARTNER_ASSIGNED':
        return ['Partner assigned', `A STARQ partner is assigned to booking ${number}${at}.`, 'Partner assigned'];
      case 'PARTNER_ON_THE_WAY':
        return ['Partner on the way', `Your STARQ partner is on the way for booking ${number}.`, 'Partner on the way'];
      case 'PARTNER_ARRIVED':
        return ['Partner arrived', `Your STARQ partner has reached your location for booking ${number}.`];
      case 'SERVICE_STARTED':
        return ['Wash started', `Your vehicle wash has started for booking ${number}.`];
      case 'SERVICE_COMPLETED':
        return ['Wash completed', `Your vehicle is ready. Booking ${number} is complete. Please rate your experience.`, 'Service completed'];
      case 'RESCHEDULED':
        return ['Booking rescheduled', `Booking ${number} is now scheduled${at}.`, `Moved to ${slot}`];
      case 'CANCELLED':
        return ['Booking cancelled', `Booking ${number} has been cancelled.`, 'Cancelled'];
      case 'REFUND_PENDING':
        return ['Booking cancelled, refund started',
          `Booking ${number} has been cancelled. Your refund of ${rupees(event.amountPaise)} is being processed.`, 'Cancelled, refund started'];
      case 'REFUNDED':
        return ['Refund processed',
          `Refund of ${rupees(event.amountPaise)} for booking ${number} was sent to your original payment method. Your bank may take longer to show it.`,
          'Refund processed'];
    }
  })();
  const eventId = event.type === 'CONFIRMED' ? 'once' : 'paymentId' in event ? event.paymentId : event.eventId;
  const options: NotifyOptions = {
    dedupeKey: `${booking.id}:${event.type}:${eventId}:${booking.userId}`,
    ...(sms ? { sms: { bookingNumber: number, status: sms }, email: true } : {}),
  };
  await send(sender, booking.userId, title, body, event.type, booking.id, undefined, options);
}

export type PartnerEvent = 'JOB_ASSIGNED' | 'JOB_REMOVED' | 'JOB_CANCELLED' | 'JOB_RESCHEDULED' | 'JOB_COMPLETED';

/** In-app and push message to a partner about one of their jobs. Never throws. */
export async function notifyPartner(
  sender: Sender | undefined, partnerUserId: string, booking: BookingRef, type: PartnerEvent, eventId: string,
  earningPaise?: number,
) {
  const number = bookingNumber(booking.id);
  const slot = slotText(booking.scheduledAt);
  const at = slot ? ` for ${slot}` : '';
  const text: Record<PartnerEvent, [string, string]> = {
    JOB_ASSIGNED: ['New job assigned', `You have a new job: ${number}${at}. Open it to see the address and start on time.`],
    JOB_REMOVED: ['Job reassigned', `Job ${number}${at} was given to another partner. You do not need to go.`],
    JOB_CANCELLED: ['Job cancelled', `Job ${number}${at} was cancelled. You do not need to go.`],
    JOB_RESCHEDULED: ['Job rescheduled', `Job ${number} is now${at || ' rescheduled'}.`],
    JOB_COMPLETED: earningPaise
      ? ['Earnings added', `You earned ${rupees(earningPaise)} for job ${number}.`]
      : ['Job completed', `Job ${number} is complete and added to your completed jobs.`],
  };
  await send(sender, partnerUserId, ...text[type], type, booking.id, undefined, {
    dedupeKey: `${booking.id}:${type}:${eventId}:${partnerUserId}`,
  });
}

/** Partner share of a job in paise, or undefined until the owner sets PARTNER_EARNING_PERCENT (1-100). */
export function partnerEarningPaise(totalAmount: number) {
  const percent = Number(process.env.PARTNER_EARNING_PERCENT);
  return percent > 0 && percent <= 100 ? Math.round(totalAmount * percent) : undefined;
}

/** Tells every admin. Never throws. */
export async function notifyAdmins(
  prisma: PrismaService, sender: Sender | undefined, title: string, body: string, type: string, bookingId: string, eventId: string,
) {
  try {
    const admins = await prisma.user.findMany({
      where: { deletedAt: null, OR: [{ role: 'ADMIN' }, { roles: { has: 'ADMIN' } }] }, select: { id: true },
    });
    for (const { id } of admins) {
      await send(sender, id, title, body, type, bookingId, undefined, { dedupeKey: `${bookingId}:${type}:${eventId}:${id}` });
    }
  } catch (error) {
    logger.warn(`Could not notify admins of ${type}: ${error instanceof Error ? error.name : 'error'}`);
  }
}
