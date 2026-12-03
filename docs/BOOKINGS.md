# Booking Lifecycle

## Engine
- `POST /bookings` requires an `idempotencyKey`. After address and vehicle ownership checks, the same user and key can only replay the original payload. The booking, quote, and token are stored in one transaction.
- The server calculates the charge from its quote and sends an integer `amountPaise` to checkout. Client-supplied amounts are not trusted.
- `POST /payments/retry/:bookingId` reconciles any existing Razorpay order before allowing checkout. The API sends `orderId` only when that order is payable; other responses report the current `checkoutState`.

## Address Validation
- Addresses are managed by `AddressesModule` and strict scoped checks are enforced for read/write paths.

## Capture and cancellation
- Signed checkout callbacks identify the payment; only provider-confirmed capture with the correct order, currency and amount can confirm the booking. Payment, booking and booking history change together. Replays do not re-confirm it.
- Customers may cancel in the app only when more than 90 minutes remain. Paid cancellations and unexpected captures go to staff for [refund or reconciliation](REFUND_RUNBOOK.md).

## Checkout integrity tests
- `backend/src/payments/checkout.integrity.spec.ts` runs against a real migrated PostgreSQL and is skipped unless `STARQ_TEST_DATABASE_URL` is set: run `npx prisma migrate deploy` against a disposable database, then `STARQ_TEST_DATABASE_URL=<that url> npm --prefix backend test -- checkout.integrity`.
