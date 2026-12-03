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
