ALTER TABLE "User" ADD COLUMN "deletedAt" TIMESTAMP(3);

-- Lock out accounts anonymized by the old endpoint, before the operator purges their remaining data.
UPDATE "User" SET "deletedAt" = "updatedAt"
WHERE "email" ~ '^del_[0-9]+_.{5}@deleted[.]starq[.]app$'
  AND "password" = '' AND "fullName" = 'Deleted User';

ALTER TABLE "BookingStatusHistory" ADD COLUMN "actorUserId" TEXT;
CREATE INDEX "BookingStatusHistory_actorUserId_idx" ON "BookingStatusHistory"("actorUserId");
ALTER TABLE "BookingStatusHistory" ADD CONSTRAINT "BookingStatusHistory_actorUserId_fkey"
  FOREIGN KEY ("actorUserId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- The old photo format did not record the uploader. Attribute to the assigned partner where known.
UPDATE "BookingStatusHistory" h SET "actorUserId" = p."userId"
FROM "Booking" b JOIN "Partner" p ON p."id" = b."partnerId"
WHERE h."bookingId" = b."id" AND h."notes" ~ '^(BEFORE|AFTER)_SERVICE_PHOTO:';

-- Legacy declines do not identify the partner; keep the event, not the unattributable free text.
UPDATE "BookingStatusHistory" SET "notes" = 'Declined by partner'
WHERE "notes" LIKE 'Declined by partner:%';

CREATE TABLE "PartnerUpload" (
  "filename" TEXT NOT NULL,
  "kind" TEXT NOT NULL,
  "userId" TEXT NOT NULL,
  CONSTRAINT "PartnerUpload_pkey" PRIMARY KEY ("filename"),
  CONSTRAINT "PartnerUpload_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE INDEX "PartnerUpload_userId_idx" ON "PartnerUpload"("userId");
