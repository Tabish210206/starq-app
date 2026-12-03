ALTER TABLE "Booking"
  ADD COLUMN "orderCreationStartedAt" TIMESTAMP(3),
  ADD COLUMN "paymentReviewReason" TEXT;

-- The previous checkout could create an order before persisting its ID. Reconcile by receipt;
-- an empty lookup is not permission to create a replacement for these bookings.
UPDATE "Booking" SET "orderCreationStartedAt" = "createdAt"
WHERE "status" IN ('PENDING_PAYMENT', 'PAYMENT_PROCESSING', 'PAYMENT_FAILED');

ALTER TABLE "Payment"
  ADD COLUMN "amountPaise" INTEGER,
  ADD COLUMN "capturedAmountPaise" INTEGER,
  ADD COLUMN "reconciliationReason" TEXT,
  ADD COLUMN "providerRefundId" TEXT,
  ADD COLUMN "refundedAt" TIMESTAMP(3),
  ADD COLUMN "refundedById" TEXT;

UPDATE "Payment" SET "amountPaise" = floor("amount" * 100 + 0.5)::integer;
ALTER TABLE "Payment" ALTER COLUMN "amountPaise" SET NOT NULL;
CREATE INDEX "Payment_providerOrderId_idx" ON "Payment"("providerOrderId");
CREATE UNIQUE INDEX "Payment_providerRefundId_key" ON "Payment"("providerRefundId");

CREATE TABLE "CheckoutAttempt" (
  "bookingId" TEXT NOT NULL,
  "userId" TEXT NOT NULL,
  "quote" JSONB NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "closedAt" TIMESTAMP(3),
  CONSTRAINT "CheckoutAttempt_pkey" PRIMARY KEY ("bookingId"),
  CONSTRAINT "CheckoutAttempt_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "CheckoutAttempt_bookingId_fkey" FOREIGN KEY ("bookingId") REFERENCES "Booking"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX "CheckoutAttempt_userId_idx" ON "CheckoutAttempt"("userId");
-- Server-owned checkout identity: every device of a user resumes the same open draft.
CREATE UNIQUE INDEX "CheckoutAttempt_one_open_per_user" ON "CheckoutAttempt"("userId") WHERE "closedAt" IS NULL;
