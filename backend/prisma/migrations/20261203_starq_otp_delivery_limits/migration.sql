ALTER TABLE "OtpCode" ADD COLUMN "ipHash" TEXT;

CREATE INDEX "OtpCode_phone_createdAt_idx" ON "OtpCode"("phone", "createdAt");
CREATE INDEX "OtpCode_ipHash_createdAt_idx" ON "OtpCode"("ipHash", "createdAt");
