# Booking Lifecycle

## Engine
- Checkout identity is server-owned: each user has at most one open checkout draft (`CheckoutAttempt` with `closedAt` null, enforced by a partial unique index). While one is open, `POST /bookings` returns that draft with `resumed: true` and its saved details (`draft`: service, add-ons, vehicle, address, time, points) on any device, whatever form was submitted. Double taps and concurrent devices converge on the same booking and order.
- A distinct booking starts only when the request sets `startNew: true` and `replacesBookingId` to the open draft the customer was shown, and the response's `canStartNew` was true: no order was ever requested, the order is payable with every Razorpay payment failed, or Razorpay confirms every charge failed or was fully refunded. The replaced unpaid booking is cancelled; a late capture on it goes to staff review. A paid or settled draft closes automatically, and payment confirmation closes it.
- `GET /bookings/checkout/active` returns the open draft (or `{ active: false }`) after reconciling it with Razorpay.
- The booking, quote and draft are stored in one transaction.
- The server calculates the charge from its quote and sends an integer `amountPaise` to checkout. Client-supplied amounts are not trusted.
- `POST /payments/retry/:bookingId` reconciles any existing Razorpay order before allowing checkout. The API sends `orderId` only when that order is payable; other responses report the current `checkoutState`.

## Address Validation
- Addresses are managed by `AddressesModule` and strict scoped checks are enforced for read/write paths.

## Capture and cancellation
- Signed checkout callbacks identify the payment; only provider-confirmed capture with the correct order, currency and amount can confirm the booking. Payment, booking and booking history change together. Replays do not re-confirm it. The customer is told once, on every channel that is set up ([Notifications](PUSH_NOTIFICATIONS.md)). Customer booking responses include `receipts`.
- Customers may cancel in the app only when more than 90 minutes remain. Paid cancellations and unexpected captures go to staff for [refund or reconciliation](REFUND_RUNBOOK.md).

## Checkout integrity tests
- `backend/src/bookings/booking-lifecycle.integration.spec.ts` uses the same variable and covers assignment, notifications, rescheduling, completion and removal of partners.
- `backend/src/payments/checkout.integrity.spec.ts` runs against a real migrated PostgreSQL and is skipped unless `STARQ_TEST_DATABASE_URL` is set: run `npx prisma migrate deploy` against a disposable database, then `STARQ_TEST_DATABASE_URL=<that url> npm --prefix backend test -- checkout.integrity`.
