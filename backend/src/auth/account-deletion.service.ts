import { ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { BookingStatus, Prisma, User } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { PrismaService } from '../prisma/prisma.service';
import { PrivateStorageService } from '../storage/private-storage.service';
import { playReviewAccounts } from './play-review-accounts';
import { normalizeIndianPhone, phoneLookupVariants } from './phone.util';

const bookingDisposition: Partial<Record<BookingStatus, 'draft' | 'closed' | 'retain'>> = {
  DRAFT: 'draft',
  PENDING_PAYMENT: 'draft',
  PAYMENT_FAILED: 'closed',
  CANCELLED: 'closed',
  SERVICE_COMPLETED: 'retain',
  CUSTOMER_FEEDBACK_PENDING: 'retain',
  COMPLETED: 'retain',
  REFUND_PENDING: 'retain',
  REFUNDED: 'retain',
};
const servicePhoto = /^(?:BEFORE|AFTER)_SERVICE_PHOTO:([^|]+)/;

export async function lockAccount(tx: Prisma.TransactionClient, userId: string) {
  const [user] = await tx.$queryRaw<Pick<User, 'id' | 'phone' | 'email' | 'deletedAt'>[]>`
    SELECT "id", "phone", "email", "deletedAt" FROM "User" WHERE "id" = ${userId} FOR UPDATE
  `;
  return user;
}

@Injectable()
export class AccountDeletionService {
  constructor(private readonly prisma: PrismaService, private readonly storage: PrivateStorageService) {}

  async deleteAccount(userId: string) {
    if (process.env.PLAY_REVIEW_MODE === 'true' && playReviewAccounts.some(({ id }) => id === userId)) {
      throw new ForbiddenException('Play review accounts are kept available for repeat review.');
    }

    await this.prisma.$transaction(async (tx) => {
      const user = await lockAccount(tx, userId);
      if (!user || (user.deletedAt && user.email.endsWith('@deleted.invalid'))) {
        throw new NotFoundException('Account not found');
      }

      // Keep assignment and upload writes from changing the selected records during erasure.
      const [partner] = await tx.$queryRaw<{ id: string }[]>`
        SELECT "id" FROM "Partner" WHERE "userId" = ${userId} FOR UPDATE
      `;
      await tx.$queryRaw`
        SELECT "id" FROM "Booking"
        WHERE "userId" = ${userId} OR "partnerId" = ${partner?.id ?? null}
        ORDER BY "id" FOR UPDATE
      `;
      const bookings = await tx.booking.findMany({
        where: { OR: [{ userId }, ...(partner ? [{ partnerId: partner.id }] : [])] },
        select: {
          id: true, userId: true, status: true,
          vehicle: { select: { vehicleTypeId: true } },
          payments: {
            where: { OR: [{ providerOrderId: { not: null } }, { providerPaymentId: { not: null } }, { status: 'captured' }] },
            select: { id: true },
            take: 1,
          },
        },
      });
      if (bookings.some(b => !bookingDisposition[b.status] ||
        (b.payments.length > 0 && bookingDisposition[b.status] === 'draft'))) {
        throw new ConflictException('Resolve active bookings, partner jobs or pending payments before deleting your account. Contact support if you need help.');
      }
      const owned = bookings.filter(b => b.userId === userId);
      const ownedIds = owned.map(b => b.id);
      const retained = owned.filter(b => b.payments.length > 0 || bookingDisposition[b.status] === 'retain');
      const retainedIds = new Set(retained.map(b => b.id));
      const abandoned = ownedIds.filter(id => !retainedIds.has(id));
      const notes = await tx.bookingStatusHistory.findMany({
        where: {
          OR: [
            { actorUserId: userId },
            { bookingId: { in: ownedIds } },
          ],
          notes: { not: null },
        },
        select: { id: true, notes: true },
      });
      const files = new Set<string>();
      const photos: string[] = [];
      for (const note of notes) {
        const filename = note.notes?.match(servicePhoto)?.[1]?.trim();
        if (filename) {
          files.add(filename);
          photos.push(note.id);
        }
      }
      const application = await tx.partnerApplication.findUnique({
        where: { userId },
        select: { profilePhotoPath: true, idDocumentPath: true },
      });
      if (application) {
        files.add(application.profilePhotoPath);
        files.add(application.idDocumentPath);
      }
      for (const upload of await tx.partnerUpload.findMany({ where: { userId }, select: { filename: true } })) {
        files.add(upload.filename);
      }

      await tx.partnerApplication.deleteMany({ where: { userId } });
      await tx.partnerUpload.deleteMany({ where: { userId } });
      await tx.checkoutAttempt.deleteMany({ where: { userId } });
      await tx.deviceToken.deleteMany({ where: { userId } });
      await tx.notification.deleteMany({ where: { OR: [{ userId }, { bookingId: { in: ownedIds } }] } });
      await tx.complaint.deleteMany({ where: { OR: [{ userId }, { bookingId: { in: ownedIds } }] } });
      await tx.review.deleteMany({ where: { OR: [{ userId }, { bookingId: { in: ownedIds } }] } });
      await tx.pointsLedger.deleteMany({ where: { userId } });
      await tx.referral.deleteMany({ where: { refereeId: userId } });
      await tx.referral.updateMany({ where: { referrerId: userId }, data: { referrerId: null, referralCode: null } });
      if (user.phone) {
        const phone = normalizeIndianPhone(user.phone);
        await tx.otpCode.deleteMany({ where: { phone: { in: phone ? phoneLookupVariants(phone) : [user.phone] } } });
      }
      await tx.partnerLocation.deleteMany({ where: { OR: [
        { bookingId: { in: ownedIds } }, ...(partner ? [{ partnerId: partner.id }] : []),
      ] } });
      if (partner) {
        await tx.booking.updateMany({ where: { partnerId: partner.id }, data: { partnerId: null } });
        await tx.partnerAvailability.deleteMany({ where: { partnerId: partner.id } });
        await tx.partner.delete({ where: { id: partner.id } });
      }
      await tx.bookingStatusHistory.deleteMany({ where: { OR: [
        { id: { in: photos } }, { bookingId: { in: abandoned } },
      ] } });
      await tx.bookingStatusHistory.updateMany({
        where: { actorUserId: userId }, data: { notes: null, actorUserId: null },
      });
      await tx.bookingStatusHistory.updateMany({
        where: { bookingId: { in: ownedIds }, actorUserId: null, NOT: { notes: { startsWith: 'Declined by partner' } } },
        data: { notes: null },
      });

      if (abandoned.length) {
        const where = { bookingId: { in: abandoned } };
        await tx.payment.deleteMany({ where });
        await tx.bookingItem.deleteMany({ where });
        await tx.bookingAddon.deleteMany({ where });
        await tx.booking.deleteMany({ where: { id: { in: abandoned } } });
      }
      if (retained.length) {
        // Required booking relations get new, non-login placeholders, without the original IDs or details.
        const archive = await tx.user.create({
          data: { email: `retained-${randomUUID()}@deleted.invalid`, deletedAt: new Date() },
          select: { id: true },
        });
        const address = await tx.address.create({
          data: { userId: archive.id, line1: 'Removed', city: 'Removed' }, select: { id: true },
        });
        for (const vehicleTypeId of new Set(retained.map(b => b.vehicle.vehicleTypeId))) {
          const vehicle = await tx.vehicle.create({
            data: { userId: archive.id, vehicleTypeId, make: 'Removed', model: 'Removed' }, select: { id: true },
          });
          await tx.booking.updateMany({
            where: { id: { in: retained.filter(b => b.vehicle.vehicleTypeId === vehicleTypeId).map(b => b.id) } },
            data: { userId: archive.id, addressId: address.id, vehicleId: vehicle.id },
          });
        }
      }
      await tx.address.deleteMany({ where: { userId } });
      await tx.vehicle.deleteMany({ where: { userId } });
      await tx.user.delete({ where: { id: userId } });

      // Files are private, but erasure still must finish before returning success. On failure,
      // the database rolls back so remaining files can be found on retry; missing files are OK.
      for (const filename of files) await this.storage.deletePrivateFile(filename);
    }, { timeout: 30_000 });
    return { success: true, message: 'Account deleted. Required booking and payment records retained without your profile details.' };
  }
}
