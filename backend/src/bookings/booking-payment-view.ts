import { Booking, BookingStatus, Payment } from '@prisma/client';

export const unpaidStatuses: BookingStatus[] = ['PENDING_PAYMENT', 'PAYMENT_FAILED', 'PAYMENT_PROCESSING'];

export function paymentUnderReview(booking: Pick<Booking, 'paymentReviewReason' | 'status'> & {
  payments: Pick<Payment, 'status' | 'reconciliationReason'>[];
}) {
  return !!booking.paymentReviewReason || booking.payments.some((payment) =>
    payment.status === 'captured' &&
      (!!payment.reconciliationReason || unpaidStatuses.includes(booking.status) || booking.status === 'CANCELLED'));
}

export function withoutPaymentMetadata<T extends Pick<Booking, 'paymentReviewReason' | 'orderCreationStartedAt'>>(booking: T) {
  const { paymentReviewReason, orderCreationStartedAt, ...view } = booking;
  return view;
}

/** What a customer may see of one payment: amount, plain status and their Razorpay payment ID. */
export function receiptView(
  payment: Pick<Payment, 'id' | 'status' | 'amountPaise' | 'capturedAmountPaise' | 'reconciliationReason' |
    'providerPaymentId' | 'createdAt' | 'refundedAt'>,
  bookingStatus: BookingStatus,
) {
  const status = payment.status === 'refunded' ? 'REFUNDED'
    : payment.status !== 'captured' ? (payment.status === 'failed' ? 'FAILED' : 'NOT_COMPLETED')
    : bookingStatus === 'REFUND_PENDING' ? 'REFUND_PENDING'
    : payment.reconciliationReason || unpaidStatuses.includes(bookingStatus) || bookingStatus === 'CANCELLED' ? 'UNDER_REVIEW'
    : 'PAID';
  return {
    id: payment.id,
    status,
    amountPaise: payment.capturedAmountPaise ?? payment.amountPaise,
    reference: payment.providerPaymentId,
    createdAt: payment.createdAt,
    refundedAt: payment.refundedAt,
  };
}

/** One payment label for a whole booking, for the admin panel. */
export function bookingPaymentStatus(booking: Pick<Booking, 'status' | 'paymentReviewReason'> & {
  payments: Pick<Payment, 'status' | 'reconciliationReason'>[];
}) {
  const has = (status: string) => booking.payments.some((p) => p.status === status);
  if (booking.status === 'REFUND_PENDING') return 'REFUND_PENDING';
  if (paymentUnderReview(booking)) return 'UNDER_REVIEW';
  if (has('captured')) return 'PAID';
  if (has('refunded')) return 'REFUNDED';
  return booking.status === 'PAYMENT_FAILED' || has('failed') ? 'FAILED' : 'UNPAID';
}

/** What an admin can do next, most useful first. The app shows the first one as the main button. */
export function adminActions(booking: Pick<Booking, 'status' | 'scheduledAt'>, now = Date.now()): string[] {
  const overdue = new Date(booking.scheduledAt).getTime() <= now;
  switch (booking.status) {
    case 'PENDING_PAYMENT': case 'PAYMENT_PROCESSING': case 'PAYMENT_FAILED':
      return ['CANCEL'];
    case 'CONFIRMED': case 'ASSIGNMENT_PENDING':
      return overdue ? ['RESCHEDULE', 'CANCEL'] : ['ASSIGN', 'RESCHEDULE', 'CANCEL'];
    case 'PARTNER_ASSIGNED':
      return ['REASSIGN', 'RESCHEDULE', 'CANCEL'];
    case 'PARTNER_ON_THE_WAY':
      return ['REASSIGN', 'CANCEL'];
    case 'PARTNER_ARRIVED':
      return ['COMPLETE', 'REASSIGN', 'CANCEL'];
    case 'SERVICE_STARTED': case 'SERVICE_IN_PROGRESS':
      return ['COMPLETE'];
    case 'SERVICE_COMPLETED': case 'CUSTOMER_FEEDBACK_PENDING':
      return ['CLOSE'];
    case 'REFUND_PENDING':
      return ['REFUND'];
    default:
      return [];
  }
}
