# Payments & Razorpay

## Architecture
We use a **Server-to-Server Webhook + Client Checkout** model to ensure payment tampering is impossible.

1. **Order Generation (`backend/src/bookings`)**
   - The backend SDK generates an `order_id` using `RAZORPAY_KEY_ID` and `RAZORPAY_KEY_SECRET`.
   - The key secret is strictly maintained on the server.
2. **Client Initialization (`lib/features/booking/payment_service.dart`)**
   - Flutter initializes `Razorpay()` using *only* the public `key_id` and the generated `order_id`.
   - On completion, it routes the user based on success or failure but **does not dictate actual database state**.
3. **Webhook Verification (`backend/src/payments/`)**
   - Razorpay fires events to `POST /payments/webhook`.
   - **Signature Verification:** The payload is verified using HMAC SHA256 against `RAZORPAY_WEBHOOK_SECRET`.
   - **Capture proof:** Only a provider-confirmed capture (webhook entity, or the `/payments/verify` fetch/capture result) with the booking's order, currency and integer paise amount can confirm a booking. A checkout signature alone never does.
   - **State Update:** Under a booking row lock, `Payment` becomes `captured` and an unpaid `Booking` becomes `CONFIRMED` in one transaction. Replays of the same capture are no-ops; a capture on a cancelled, refunded or otherwise unpayable booking is recorded for staff reconciliation instead (see `docs/REFUND_RUNBOOK.md`).

4. **Receipts:** `GET /payments/history` lists the customer's payments with a status (`PAID`, `REFUND_PENDING`, `REFUNDED`, `UNDER_REVIEW`, `FAILED`, `NOT_COMPLETED`) and Razorpay payment ID.

## Security Rules
- NEVER check in `.env` containing live secrets.
- NEVER embed `RAZORPAY_KEY_SECRET` in Dart code.
- Always run webhook signature checks.
