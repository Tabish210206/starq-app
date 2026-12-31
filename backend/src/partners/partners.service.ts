import * as crypto from 'crypto';
import { Injectable, NotFoundException, BadRequestException, ConflictException, ForbiddenException, Optional } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { PartnerStatus, Prisma } from '@prisma/client';
import { RewardsService } from '../rewards/rewards.service';
import { NotificationsService } from '../notifications/notifications.service';
import { PrivateStorageService } from '../storage/private-storage.service';
import { BLOCKING_SCHEDULE_STATUSES, releasePartner } from '../assignments/scheduling';
import { bookingNumber, CustomerEvent, notifyAdmins, notifyCustomer, notifyPartner, partnerEarningPaise } from '../notifications/booking-events';
import { startOfIstDay } from '../common/time.util';
import { withoutPaymentMetadata } from '../bookings/booking-payment-view';
import { ApplyPartnerDto } from './dto/apply-partner.dto';
import { lockAccount } from '../auth/account-deletion.service';

const partnerDocumentMimes = {
  photo: ['image/jpeg', 'image/png'],
  'id-proof': ['image/jpeg', 'image/png', 'application/pdf'],
};


// The status-guarded update fails when a cancellation or reassignment committed after the job was read.
function staleJob(error: unknown): never {
  if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2025') {
    throw new ConflictException('This job was changed or cancelled. Refresh your jobs.');
  }
  throw error;
}

@Injectable()
export class PartnersService {
  constructor(
    private prisma: PrismaService,
    private rewardsService: RewardsService,
    private notifications: NotificationsService,
    @Optional() private storageService?: PrivateStorageService,
  ) {}

  async updateStatus(userId: string, status: PartnerStatus) {
    const partner = await this.prisma.partner.findUnique({
      where: { userId },
    });
    if (!partner) throw new NotFoundException('Partner profile not found');
    if (status === 'BUSY') throw new BadRequestException('BUSY is set automatically when a job is assigned');
    if (partner.isActive === false) throw new BadRequestException('Your partner account is deactivated. Contact admin.');

    const active = await this.prisma.booking.count({
      where: { partnerId: partner.id, status: { in: ['PARTNER_ASSIGNED', 'PARTNER_ON_THE_WAY', 'PARTNER_ARRIVED', 'SERVICE_STARTED', 'SERVICE_IN_PROGRESS'] } },
    });
    if (active > 0) throw new BadRequestException('Finish your current job before changing availability');

    return this.prisma.partner.update({
      where: { id: partner.id },
      data: { status },
    });
  }

  async getMe(userId: string) {
    const partner = await this.prisma.partner.findUnique({
      where: { userId },
      include: { user: { select: { id: true, fullName: true, phone: true, email: true } } },
    });
    if (!partner) throw new NotFoundException('Partner profile not found');
    // Counts by when the wash finished; a later review also touches updatedAt.
    const finishedToday: Prisma.BookingWhereInput = {
      partnerId: partner.id, status: { in: ['SERVICE_COMPLETED', 'CUSTOMER_FEEDBACK_PENDING', 'COMPLETED'] },
      history: { some: { status: 'SERVICE_COMPLETED', createdAt: { gte: startOfIstDay() } } },
    };
    const [todayCompleted, activeCount, todayEarnings] = await Promise.all([
      this.prisma.booking.count({
        where: finishedToday,
      }),
      this.prisma.booking.count({
        where: { partnerId: partner.id, status: { in: ['PARTNER_ASSIGNED', 'PARTNER_ON_THE_WAY', 'PARTNER_ARRIVED', 'SERVICE_STARTED', 'SERVICE_IN_PROGRESS'] } },
      }),
      this.prisma.booking.aggregate({
        _sum: { totalAmount: true },
        where: finishedToday,
      }),
    ]);
    const total = todayEarnings._sum.totalAmount ?? 0;
    const share = partnerEarningPaise(total);
    return { ...partner, todayCompleted, activeCount, todayEarnings: share === undefined ? total : share / 100 };
  }

  /** Partner declines a newly assigned job: it goes back to the admin queue for re-assignment. */
  async rejectBooking(userId: string, bookingId: string, reason?: string) {
    const partner = await this.prisma.partner.findUnique({ where: { userId } });
    if (!partner) throw new NotFoundException('Partner profile not found');
    const booking = await this.prisma.booking.findFirst({ where: { id: bookingId, partnerId: partner.id } });
    if (!booking) throw new NotFoundException('Booking not found or not assigned to you');
    if (booking.status !== 'PARTNER_ASSIGNED') {
      throw new BadRequestException('You can only decline a job before starting the journey. Contact admin.');
    }
    const note = `Declined by partner${reason && reason.trim() ? `: ${reason.trim().slice(0, 200)}` : ''}`;
    await this.prisma.$transaction([
      this.prisma.booking.update({ where: { id: booking.id, partnerId: partner.id, status: booking.status }, data: { status: 'ASSIGNMENT_PENDING', partnerId: null } }),
      releasePartner(this.prisma, partner.id, booking.id),
      this.prisma.bookingStatusHistory.create({
        data: { bookingId: booking.id, status: 'ASSIGNMENT_PENDING', notes: note, actorUserId: userId },
      }),
    ]).catch(staleJob);
    await notifyAdmins(this.prisma, this.notifications, 'Job declined',
      `A partner declined booking ${bookingNumber(booking.id)}. Assign another partner.`, 'PARTNER_DECLINED', booking.id,
      `${partner.id}:${Date.now()}`);
    return { success: true };
  }

  async getAssignedBookings(userId: string) {
    const partner = await this.prisma.partner.findUnique({
      where: { userId },
    });
    if (!partner) throw new NotFoundException('Partner profile not found');

    const bookings = await this.prisma.booking.findMany({
      where: { partnerId: partner.id },
      include: {
        address: true,
        vehicle: true,
        items: { include: { serviceVariant: { include: { service: true } } } },
        addons: { include: { serviceAddon: true } },
        user: { select: { fullName: true, phone: true } },
        history: { where: { OR: [
          { notes: { startsWith: 'BEFORE_SERVICE_PHOTO:' } },
          { notes: { startsWith: 'AFTER_SERVICE_PHOTO:' } },
        ] }, select: { notes: true } },
      },
      orderBy: { scheduledAt: 'asc' },
      take: 100,
    });

    return bookings.map((b) => {
      const num = b.id.length >= 8 ? `STQ-${b.id.substring(0, 8).toUpperCase()}` : `STQ-${b.id.toUpperCase()}`;
      const beforeCount = (b.history || []).filter((h) => (h.notes || '').startsWith('BEFORE_SERVICE_PHOTO:')).length;
      const afterCount = (b.history || []).filter((h) => (h.notes || '').startsWith('AFTER_SERVICE_PHOTO:')).length;
      return {
        ...withoutPaymentMetadata(b),
        orderNumber: num,
        bookingNumber: num,
        beforePhotosCount: beforeCount,
        afterPhotosCount: afterCount,
        canStartService: beforeCount >= 2,
        canCompleteService: afterCount >= 2,
      };
    });
  }

  async updateBookingStatus(userId: string, bookingId: string, status: any) {
    const partner = await this.prisma.partner.findUnique({
      where: { userId },
    });
    if (!partner) throw new NotFoundException('Partner profile not found');

    const booking = await this.prisma.booking.findFirst({
      where: { id: bookingId, partnerId: partner.id },
    });
    if (!booking) throw new NotFoundException('Booking not found or not assigned to you');

    const allowedTransitions: Record<string, string[]> = {
      'PARTNER_ASSIGNED': ['PARTNER_ON_THE_WAY'],
      'PARTNER_ON_THE_WAY': ['PARTNER_ARRIVED'],
      'PARTNER_ARRIVED': ['SERVICE_STARTED'],
      'SERVICE_STARTED': ['SERVICE_IN_PROGRESS'],
      'SERVICE_IN_PROGRESS': ['SERVICE_COMPLETED'],
      'SERVICE_COMPLETED': ['COMPLETED'],
    };

    const allowedNext = allowedTransitions[booking.status] || [];
    if (!allowedNext.includes(status)) {
      throw new BadRequestException(`Invalid state transition from ${booking.status} to ${status}`);
    }

    if (status === 'SERVICE_STARTED') {
      const beforeHistories = await this.prisma.bookingStatusHistory.findMany({
        where: {
          bookingId: booking.id,
          notes: { startsWith: 'BEFORE_SERVICE_PHOTO:' },
        },
      });

      if (beforeHistories.length < 2) {
        throw new BadRequestException(
          `At least 2 before-service vehicle photos must be uploaded before starting service (currently ${beforeHistories.length}/2)`,
        );
      }

      if (this.storageService) {
        for (const h of beforeHistories) {
          const fn = (h.notes || '').replace('BEFORE_SERVICE_PHOTO:', '').split('|')[0].trim();
          try {
            this.storageService.getPrivateFilePath(fn);
          } catch (_) {
            throw new BadRequestException('Mandatory before-service vehicle photo file is missing or corrupted');
          }
        }
      }
    }

    if (status === 'SERVICE_COMPLETED' || status === 'COMPLETED') {
      const afterHistories = await this.prisma.bookingStatusHistory.findMany({
        where: {
          bookingId: booking.id,
          notes: { startsWith: 'AFTER_SERVICE_PHOTO:' },
        },
      });

      if (afterHistories.length < 2) {
        throw new BadRequestException(
          `At least 2 after-service vehicle photos must be uploaded before completing service (currently ${afterHistories.length}/2)`,
        );
      }

      if (this.storageService) {
        for (const h of afterHistories) {
          const fn = (h.notes || '').replace('AFTER_SERVICE_PHOTO:', '').split('|')[0].trim();
          try {
            this.storageService.getPrivateFilePath(fn);
          } catch (_) {
            throw new BadRequestException('Mandatory after-service vehicle photo file is missing or corrupted');
          }
        }
      }
    }

    const { updated, eventId } = await this.prisma.$transaction(async (tx) => {
      const updated = await tx.booking.update({
        where: { id: bookingId, partnerId: partner.id, status: booking.status },
        data: { status },
      });
      const event = await tx.bookingStatusHistory.create({ data: { bookingId, status } });
      if (status === 'SERVICE_COMPLETED') {
        await tx.partner.update({
          where: { id: partner.id },
          data: { totalCompletedJobs: { increment: 1 } },
        });
        await releasePartner(tx, partner.id, bookingId);
      }
      return { updated, eventId: event?.id ?? status };
    }).catch(staleJob);

    // Keep the customer informed at each step.
    if (['PARTNER_ON_THE_WAY', 'PARTNER_ARRIVED', 'SERVICE_STARTED', 'SERVICE_COMPLETED'].includes(status)) {
      await notifyCustomer(this.notifications, booking, { type: status, eventId } as CustomerEvent);
    }
    if (status === 'SERVICE_COMPLETED') {
      await notifyPartner(this.notifications, userId, booking, 'JOB_COMPLETED', 'once', partnerEarningPaise(booking.totalAmount));
    }

    if (status === 'SERVICE_COMPLETED' || status === 'COMPLETED') {
      try {
        await this.rewardsService.awardBookingCompletionPoints(booking.id);
      } catch (err: any) {
        console.warn('Service completion points award error:', err?.message || err);
      }
      try {
        await this.rewardsService.awardReferralRewardIfEligible(booking.id);
      } catch (err: any) {
        console.warn('Referral reward check error on booking completion:', err?.message || err);
      }
    }

    return withoutPaymentMetadata(updated);
  }

  async updateLocation(userId: string, data: { latitude: number; longitude: number; accuracy?: number; heading?: number; speed?: number }) {
    const partner = await this.prisma.partner.findUnique({
      where: { userId },
    });
    if (!partner) throw new NotFoundException('Partner profile not found');

    // Only the job being travelled to or worked on. A job that is merely assigned is not tracked.
    const activeBooking = await this.prisma.booking.findFirst({
      where: { 
        partnerId: partner.id,
        status: {
          in: BLOCKING_SCHEDULE_STATUSES.filter((status) => status !== 'PARTNER_ASSIGNED'),
        }
      },
      orderBy: { updatedAt: 'desc' },
    });

    if (!activeBooking) {
      throw new NotFoundException('No active booking found. Tracking not allowed.');
    }

    // Validate coordinates
    if (typeof data.latitude !== 'number' || typeof data.longitude !== 'number' || 
        data.latitude < -90 || data.latitude > 90 || data.longitude < -180 || data.longitude > 180) {
      throw new BadRequestException('Invalid coordinates');
    }

    return this.prisma.partnerLocation.create({
      data: {
        partnerId: partner.id,
        bookingId: activeBooking.id,
        latitude: data.latitude,
        longitude: data.longitude,
        accuracy: data.accuracy,
        heading: data.heading,
        speed: data.speed,
      }
    });
  }

  async uploadDocument(
    userId: string,
    documentType: 'photo' | 'id-proof',
    file?: { buffer: Buffer; originalname: string; mimetype: string },
  ) {
    if (!file || !file.buffer || file.buffer.length === 0) {
      throw new BadRequestException('No file selected or uploaded file is empty');
    }
    if (documentType !== 'photo' && documentType !== 'id-proof') {
      throw new BadRequestException('Choose a profile photo or identity document');
    }
    const storage = this.storageService;
    if (!storage) {
      throw new BadRequestException('Storage service not initialized');
    }
    let filename: string | undefined;
    try {
      return await this.prisma.$transaction(async (tx) => {
        const user = await lockAccount(tx, userId);
        if (!user || user.deletedAt) throw new NotFoundException('User not found');
        const saved = await storage.savePrivateFile(
          file.buffer, file.originalname, file.mimetype, partnerDocumentMimes[documentType], 5 * 1024 * 1024,
        );
        filename = saved.storedFilename;
        await tx.partnerUpload.create({ data: { filename, userId, kind: documentType } });
        return {
          success: true, documentType, storedFilename: filename, originalName: saved.originalName,
          sizeBytes: saved.sizeBytes, mimeType: saved.mimeType,
        };
      });
    } catch (error) {
      if (filename) await storage.deletePrivateFile(filename);
      throw error;
    }
  }

  async applyPartner(
    userId: string,
    dto: ApplyPartnerDto,
    profilePhotoFile?: { buffer: Buffer; originalname: string; mimetype: string },
    idDocumentFile?: { buffer: Buffer; originalname: string; mimetype: string },
  ) {
    const storage = this.storageService;
    if (!storage) {
      throw new BadRequestException('Storage service not initialized');
    }
    const newFiles: string[] = [];
    try {
      return await this.prisma.$transaction(async (tx) => {
        const user = await lockAccount(tx, userId);
        if (!user || user.deletedAt) throw new NotFoundException('User not found');
        const existing = await tx.partnerApplication.findUnique({ where: { userId } });
        if (existing?.status === 'APPROVED') {
          throw new BadRequestException('Your partner application is already approved');
        }

        const resolveFile = async (
          kind: keyof typeof partnerDocumentMimes,
          file: typeof profilePhotoFile,
          filename: string | undefined,
          existingFilename: string | undefined,
        ) => {
          if (file) {
            const saved = await storage.savePrivateFile(
              file.buffer, file.originalname, file.mimetype, partnerDocumentMimes[kind],
            );
            newFiles.push(saved.storedFilename);
            return saved.storedFilename;
          }
          if (!filename) {
            throw new BadRequestException(kind === 'photo' ? 'Profile photo is required' : 'Identity document (Aadhaar or PAN) is required');
          }
          const staged = filename === existingFilename ||
            await tx.partnerUpload.findFirst({ where: { filename, userId, kind }, select: { filename: true } });
          if (!staged) throw new BadRequestException('Upload this document again before applying.');
          storage.getPrivateFilePath(filename);
          return filename;
        };
        const profilePhotoPath = await resolveFile('photo', profilePhotoFile, dto.profilePhotoPath, existing?.profilePhotoPath);
        const idDocumentPath = await resolveFile('id-proof', idDocumentFile, dto.idDocumentPath, existing?.idDocumentPath);
        const details = {
          fullName: dto.fullName.trim(),
          email: dto.email.trim().toLowerCase(),
          phone: user.phone || '',
          address: dto.address.trim(),
          city: dto.city.trim(),
          pinCode: dto.pinCode.trim(),
          profilePhotoPath,
          idDocumentType: dto.idDocumentType,
          idDocumentPath,
        };
        if (!existing) {
          return tx.partnerApplication.create({
            data: { ...details, userId, applicationId: `STQ-APP-${Math.floor(10000 + Math.random() * 90000)}` },
          });
        }

        const application = await tx.partnerApplication.update({
          where: { userId },
          data: { ...details, status: 'PENDING_VERIFICATION', rejectionReason: null, reviewedAt: null, reviewedById: null },
        });
        const replaced = [existing.profilePhotoPath, existing.idDocumentPath]
          .filter(filename => filename !== profilePhotoPath && filename !== idDocumentPath);
        await tx.partnerUpload.deleteMany({ where: { userId, filename: { in: replaced } } });
        for (const filename of replaced) await storage.deletePrivateFile(filename);
        return application;
      });
    } catch (error) {
      for (const filename of newFiles) await storage.deletePrivateFile(filename);
      throw error;
    }
  }

  async getApplicationStatus(userId: string) {
    const application = await this.prisma.partnerApplication.findUnique({
      where: { userId },
      select: {
        id: true,
        applicationId: true,
        fullName: true,
        email: true,
        phone: true,
        city: true,
        address: true,
        pinCode: true,
        idDocumentType: true,
        status: true,
        rejectionReason: true,
        createdAt: true,
        reviewedAt: true,
      },
    });

    if (!application) {
      return { hasApplication: false, status: null };
    }

    return {
      hasApplication: true,
      ...application,
    };
  }

  private isValidImageContent(buffer: Buffer): boolean {
    if (!buffer || buffer.length < 4) return false;
    const isJpeg = buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff;
    const isPng = buffer[0] === 0x89 && buffer[1] === 0x50 && buffer[2] === 0x4e && buffer[3] === 0x47;
    const isWebp =
      buffer.length >= 12 &&
      buffer.toString('ascii', 0, 4) === 'RIFF' &&
      buffer.toString('ascii', 8, 12) === 'WEBP';
    return isJpeg || isPng || isWebp;
  }

  async uploadServicePhoto(
    userId: string,
    bookingId: string,
    type: 'BEFORE' | 'AFTER',
    file?: { buffer: Buffer; originalname: string; mimetype: string },
    capturedAt?: string,
  ) {
    if (!file || !file.buffer || file.buffer.length === 0) {
      throw new BadRequestException('Vehicle photo file is required');
    }

    if (file.buffer.length > 10 * 1024 * 1024) {
      throw new BadRequestException('Photo file size exceeds 10MB limit');
    }

    const allowedMimes = ['image/jpeg', 'image/png', 'image/webp', 'image/jpg'];
    if (!allowedMimes.includes(file.mimetype.toLowerCase())) {
      throw new BadRequestException('Unsupported photo format. Must be JPEG, PNG, or WebP');
    }

    if (!this.isValidImageContent(file.buffer)) {
      throw new BadRequestException('Invalid image content detected');
    }

    const partner = await this.prisma.partner.findUnique({
      where: { userId },
    });
    if (!partner) throw new NotFoundException('Partner profile not found');

    const booking = await this.prisma.booking.findFirst({
      where: { id: bookingId, partnerId: partner.id },
    });
    if (!booking) throw new NotFoundException('Booking not found or not assigned to you');

    if (!this.storageService) {
      throw new BadRequestException('Storage service is unavailable');
    }

    const photoHash = crypto.createHash('sha256').update(file.buffer).digest('hex');

    const existingHistories = await this.prisma.bookingStatusHistory.findMany({
      where: {
        bookingId: booking.id,
        notes: { contains: '_SERVICE_PHOTO:' },
      },
    });

    for (const hist of existingHistories) {
      const note = hist.notes || '';
      if (note.includes(`hash:${photoHash}`)) {
        if (type === 'AFTER' && note.startsWith('BEFORE_SERVICE_PHOTO:')) {
          throw new BadRequestException('Cannot reuse a before-service photo as an after-service photo');
        }
        throw new BadRequestException('This exact photo has already been uploaded for this booking');
      }
    }

    const savedPhoto = await this.storageService.savePrivateFile(
      file.buffer,
      file.originalname,
      file.mimetype,
      allowedMimes,
      10 * 1024 * 1024,
    );

    const prefix = type === 'BEFORE' ? 'BEFORE_SERVICE_PHOTO' : 'AFTER_SERVICE_PHOTO';
    const isoCapture = capturedAt && !isNaN(Date.parse(capturedAt)) ? new Date(capturedAt).toISOString() : new Date().toISOString();
    const noteContent = `${prefix}:${savedPhoto.storedFilename}|hash:${photoHash}|capturedAt:${isoCapture}`;

    try {
      await this.prisma.$transaction(async (tx) => {
        const user = await lockAccount(tx, userId);
        if (!user || user.deletedAt) throw new NotFoundException('User not found');
        const [current] = await tx.$queryRaw<{ id: string }[]>`
          SELECT "id" FROM "Booking"
          WHERE "id" = ${booking.id} AND "userId" = ${booking.userId} AND "partnerId" = ${partner.id}
          FOR UPDATE
        `;
        if (!current) throw new NotFoundException('Booking not found or not assigned to you');
        await tx.bookingStatusHistory.create({
          data: {
            bookingId: booking.id,
            status: booking.status,
            notes: noteContent,
            actorUserId: userId,
          },
        });
      });
    } catch (error) {
      await this.storageService.deletePrivateFile(savedPhoto.storedFilename);
      throw error;
    }

    const updatedPhotos = await this.prisma.bookingStatusHistory.findMany({
      where: {
        bookingId: booking.id,
        notes: { startsWith: `${prefix}:` },
      },
    });

    return {
      success: true,
      storedFilename: savedPhoto.storedFilename,
      bookingId: booking.id,
      type,
      count: updatedPhotos.length,
      requiredCount: 2,
      ready: updatedPhotos.length >= 2,
      message: `${type === 'BEFORE' ? 'Before' : 'After'}-service photo uploaded (${updatedPhotos.length}/2)`,
    };
  }

  async uploadBeforeServicePhoto(
    userId: string,
    bookingId: string,
    file?: { buffer: Buffer; originalname: string; mimetype: string },
    capturedAt?: string,
  ) {
    return this.uploadServicePhoto(userId, bookingId, 'BEFORE', file, capturedAt);
  }

  async uploadAfterServicePhoto(
    userId: string,
    bookingId: string,
    file?: { buffer: Buffer; originalname: string; mimetype: string },
    capturedAt?: string,
  ) {
    return this.uploadServicePhoto(userId, bookingId, 'AFTER', file, capturedAt);
  }

  async getBookingPhotosStatus(userIdOrBookingId: string, bookingIdParam?: string) {
    const bookingId = bookingIdParam || userIdOrBookingId;
    const booking = await this.prisma.booking.findUnique({
      where: { id: bookingId },
    });
    if (!booking) throw new NotFoundException('Booking not found');

    const histories = await this.prisma.bookingStatusHistory.findMany({
      where: {
        bookingId: booking.id,
        notes: { contains: '_SERVICE_PHOTO:' },
      },
      orderBy: { createdAt: 'asc' },
    });

    const beforePhotos: Array<{
      filename: string;
      capturedAt: string | null;
      isAvailable: boolean;
      isExpired: boolean;
      status: string;
    }> = [];
    const afterPhotos: Array<{
      filename: string;
      capturedAt: string | null;
      isAvailable: boolean;
      isExpired: boolean;
      status: string;
    }> = [];

    const now = Date.now();
    const RETENTION_MS = 90 * 24 * 60 * 60 * 1000;

    for (const h of histories) {
      const note = h.notes || '';
      const isBefore = note.startsWith('BEFORE_SERVICE_PHOTO:');
      const isAfter = note.startsWith('AFTER_SERVICE_PHOTO:');
      if (!isBefore && !isAfter) continue;

      const prefix = isBefore ? 'BEFORE_SERVICE_PHOTO:' : 'AFTER_SERVICE_PHOTO:';
      const parts = note.replace(prefix, '').split('|');
      const filename = parts[0].trim();
      const capturedPart = parts.find((p) => p.startsWith('capturedAt:'));
      const capturedAt = capturedPart ? capturedPart.replace('capturedAt:', '') : null;

      const fileExists = this.storageService ? this.storageService.hasPrivateFile(filename) : false;
      const isPrunedMarker = note.includes('|PRUNED_RETENTION_90D');
      const isOver90Days = (now - h.createdAt.getTime()) >= RETENTION_MS;
      const isExpired = isPrunedMarker || (!fileExists && isOver90Days);
      const isAvailable = fileExists && !isExpired;

      const photoEntry = {
        filename,
        capturedAt,
        isAvailable,
        isExpired,
        status: isAvailable ? 'AVAILABLE' : (isExpired ? 'EXPIRED_90_DAYS' : 'UNAVAILABLE'),
      };

      if (isBefore) {
        beforePhotos.push(photoEntry);
      } else {
        afterPhotos.push(photoEntry);
      }
    }

    return {
      bookingId: booking.id,
      beforeCount: beforePhotos.length,
      afterCount: afterPhotos.length,
      canStartService: beforePhotos.length >= 2,
      canCompleteService: afterPhotos.length >= 2,
      hasPhoto: beforePhotos.length >= 2, // Backward compatibility
      photoFilename: beforePhotos.length > 0 ? beforePhotos[0].filename : null,
      beforePhotos,
      afterPhotos,
    };
  }

  async getBeforeServicePhotoStatus(userId: string, bookingId: string) {
    return this.getBookingPhotosStatus(userId, bookingId);
  }

  /** Photos belong to the customer, the assigned partner and admins. */
  async assertCanViewPhotos(user: { id: string; role?: string }, bookingId: string) {
    const booking = await this.prisma.booking.findUnique({ where: { id: bookingId }, include: { partner: true } });
    if (!booking) throw new NotFoundException('Booking not found');
    if (user.role !== 'ADMIN' && booking.userId !== user.id && booking.partner?.userId !== user.id) {
      throw new ForbiddenException('You do not have access to view photos for this booking');
    }
    return booking;
  }

  async getBookingPhotoFile(user: { id: string; role?: string }, bookingId: string, filename?: string) {
    const booking = await this.assertCanViewPhotos(user, bookingId);

    const histories = await this.prisma.bookingStatusHistory.findMany({
      where: {
        bookingId: booking.id,
        notes: { contains: '_SERVICE_PHOTO:' },
      },
      orderBy: { createdAt: 'desc' },
    });

    if (histories.length === 0) {
      throw new NotFoundException('No service photos found for this booking');
    }

    let targetFilename = filename;
    if (!targetFilename) {
      targetFilename = (histories[0].notes || '').replace(/^[A-Z_]+_SERVICE_PHOTO:/, '').split('|')[0].trim();
    }

    const targetHistory = histories.find((h) => (h.notes || '').includes(targetFilename!));
    if (!targetHistory) {
      throw new NotFoundException('Requested photo is not associated with this booking');
    }

    if (!this.storageService) throw new NotFoundException('Storage service unavailable');

    const isPrunedMarker = targetHistory.notes?.includes('|PRUNED_RETENTION_90D');
    const isOver90Days = (Date.now() - targetHistory.createdAt.getTime()) >= (90 * 24 * 60 * 60 * 1000);
    const fileExists = this.storageService.hasPrivateFile(targetFilename);

    if (isPrunedMarker || (!fileExists && isOver90Days)) {
      throw new NotFoundException('This service photo was removed under the 90-day retention policy.');
    }

    const filePath = this.storageService.getPrivateFilePath(targetFilename);

    let mimeType = 'image/jpeg';
    if (targetFilename.endsWith('.png')) mimeType = 'image/png';
    else if (targetFilename.endsWith('.webp')) mimeType = 'image/webp';

    return { filePath, mimeType, storedFilename: targetFilename };
  }

  async getBeforeServicePhotoFile(bookingId: string) {
    const photoHistory = await this.prisma.bookingStatusHistory.findFirst({
      where: {
        bookingId,
        notes: { startsWith: 'BEFORE_SERVICE_PHOTO:' },
      },
      orderBy: { createdAt: 'desc' },
    });

    if (!photoHistory || !photoHistory.notes) {
      throw new NotFoundException('Before-service photo not found for this booking');
    }

    const storedFilename = photoHistory.notes.replace('BEFORE_SERVICE_PHOTO:', '').split('|')[0].trim();
    if (!this.storageService) throw new NotFoundException('Storage service unavailable');
    const filePath = this.storageService.getPrivateFilePath(storedFilename);

    let mimeType = 'image/jpeg';
    if (storedFilename.endsWith('.png')) mimeType = 'image/png';
    else if (storedFilename.endsWith('.webp')) mimeType = 'image/webp';

    return { filePath, mimeType, storedFilename };
  }
}
