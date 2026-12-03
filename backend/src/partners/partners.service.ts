import * as crypto from 'crypto';
import { Injectable, NotFoundException, BadRequestException, ConflictException, ForbiddenException, Optional } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { PartnerStatus, Prisma } from '@prisma/client';
import { RewardsService } from '../rewards/rewards.service';
import { NotificationsService } from '../notifications/notifications.service';
import { PrivateStorageService } from '../storage/private-storage.service';
import { withoutPaymentMetadata } from '../bookings/booking-payment-view';
import { ApplyPartnerDto } from './dto/apply-partner.dto';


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
    const startOfDay = new Date();
    startOfDay.setHours(0, 0, 0, 0);
    const [todayCompleted, activeCount, todayEarnings] = await Promise.all([
      this.prisma.booking.count({
        where: { partnerId: partner.id, status: { in: ['SERVICE_COMPLETED', 'COMPLETED'] }, updatedAt: { gte: startOfDay } },
      }),
      this.prisma.booking.count({
        where: { partnerId: partner.id, status: { in: ['PARTNER_ASSIGNED', 'PARTNER_ON_THE_WAY', 'PARTNER_ARRIVED', 'SERVICE_STARTED', 'SERVICE_IN_PROGRESS'] } },
      }),
      this.prisma.booking.aggregate({
        _sum: { totalAmount: true },
        where: { partnerId: partner.id, status: { in: ['SERVICE_COMPLETED', 'COMPLETED'] }, updatedAt: { gte: startOfDay } },
      }),
    ]);
    return { ...partner, todayCompleted, activeCount, todayEarnings: todayEarnings._sum.totalAmount ?? 0 };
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
      this.prisma.partner.update({ where: { id: partner.id }, data: { status: 'AVAILABLE' } }),
      this.prisma.bookingStatusHistory.create({ data: { bookingId: booking.id, status: 'ASSIGNMENT_PENDING', notes: note } }),
    ]).catch(staleJob);
    const admins = await this.prisma.user.findMany({ where: { role: 'ADMIN' }, select: { id: true } });
    for (const a of admins) {
      await this.notifications
        .sendNotification(a.id, 'Job declined', `A partner declined booking #${booking.id.slice(0, 8).toUpperCase()}. Please re-assign.`, 'PARTNER_DECLINED', booking.id)
        .catch(() => undefined);
    }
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

    const updated = await this.prisma.$transaction(async (tx) => {
      const updated = await tx.booking.update({
        where: { id: bookingId, partnerId: partner.id, status: booking.status },
        data: { status },
      });
      await tx.bookingStatusHistory.create({ data: { bookingId, status } });
      if (status === 'SERVICE_COMPLETED') {
        await tx.partner.update({
          where: { id: partner.id },
          data: { status: 'AVAILABLE', totalCompletedJobs: { increment: 1 } },
        });
      } else if (status === 'COMPLETED') {
        await tx.partner.update({ where: { id: partner.id }, data: { status: 'AVAILABLE' } });
      }
      return updated;
    }).catch(staleJob);

    // Keep the customer informed at each step.
    const customerMsg: Record<string, [string, string]> = {
      PARTNER_ON_THE_WAY: ['Partner on the way', 'Your STARQ partner has started and is on the way.'],
      PARTNER_ARRIVED: ['Partner arrived', 'Your STARQ partner has reached your location.'],
      SERVICE_STARTED: ['Wash started', 'Your vehicle wash has started.'],
      SERVICE_COMPLETED: ['Wash completed', 'Your vehicle is ready! Please rate your experience.'],
    };
    if (customerMsg[status]) {
      await this.notifications
        .sendNotification(booking.userId, customerMsg[status][0], customerMsg[status][1], status, booking.id)
        .catch(() => undefined);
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

    // Find active booking
    const activeBooking = await this.prisma.booking.findFirst({
      where: { 
        partnerId: partner.id,
        status: {
          in: ['PARTNER_ASSIGNED', 'PARTNER_ON_THE_WAY', 'PARTNER_ARRIVED', 'SERVICE_STARTED', 'SERVICE_IN_PROGRESS']
        }
      }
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
    if (!this.storageService) {
      throw new BadRequestException('Storage service not initialized');
    }

    const allowedMimes =
      documentType === 'photo'
        ? ['image/jpeg', 'image/png']
        : ['image/jpeg', 'image/png', 'application/pdf'];

    const saved = await this.storageService.savePrivateFile(
      file.buffer,
      file.originalname,
      file.mimetype,
      allowedMimes,
      5 * 1024 * 1024,
    );

    return {
      success: true,
      documentType,
      storedFilename: saved.storedFilename,
      originalName: saved.originalName,
      sizeBytes: saved.sizeBytes,
      mimeType: saved.mimeType,
    };
  }

  async applyPartner(
    userId: string,
    dto: ApplyPartnerDto,
    profilePhotoFile?: { buffer: Buffer; originalname: string; mimetype: string },
    idDocumentFile?: { buffer: Buffer; originalname: string; mimetype: string },
  ) {
    if (!this.storageService) {
      throw new BadRequestException('Storage service not initialized');
    }

    const user = await this.prisma.user.findUnique({ where: { id: userId } });
    if (!user) throw new NotFoundException('User not found');

    const existingApplication = await this.prisma.partnerApplication.findUnique({
      where: { userId },
    });

    if (existingApplication && existingApplication.status === 'APPROVED') {
      throw new BadRequestException('Your partner application is already approved');
    }

    let savedPhoto: { storedFilename: string; originalName: string; mimeType: string };
    if (profilePhotoFile) {
      savedPhoto = await this.storageService.savePrivateFile(
        profilePhotoFile.buffer,
        profilePhotoFile.originalname,
        profilePhotoFile.mimetype,
        ['image/jpeg', 'image/png'],
      );
    } else if (dto.profilePhotoPath) {
      this.storageService.getPrivateFilePath(dto.profilePhotoPath);
      savedPhoto = { storedFilename: dto.profilePhotoPath, originalName: dto.profilePhotoPath, mimeType: 'image/jpeg' };
    } else {
      throw new BadRequestException('Profile photo is required');
    }

    let savedDoc: { storedFilename: string; originalName: string; mimeType: string };
    if (idDocumentFile) {
      savedDoc = await this.storageService.savePrivateFile(
        idDocumentFile.buffer,
        idDocumentFile.originalname,
        idDocumentFile.mimetype,
        ['image/jpeg', 'image/png', 'application/pdf'],
      );
    } else if (dto.idDocumentPath) {
      this.storageService.getPrivateFilePath(dto.idDocumentPath);
      savedDoc = { storedFilename: dto.idDocumentPath, originalName: dto.idDocumentPath, mimeType: 'application/pdf' };
    } else {
      throw new BadRequestException('Identity document (Aadhaar or PAN) is required');
    }

    const applicationId =
      existingApplication?.applicationId ||
      `STQ-APP-${Math.floor(10000 + Math.random() * 90000)}`;

    if (existingApplication) {
      await this.storageService.deletePrivateFile(existingApplication.profilePhotoPath);
      await this.storageService.deletePrivateFile(existingApplication.idDocumentPath);

      return this.prisma.partnerApplication.update({
        where: { userId },
        data: {
          fullName: dto.fullName.trim(),
          email: dto.email.trim().toLowerCase(),
          phone: user.phone || '',
          address: dto.address.trim(),
          city: dto.city.trim(),
          pinCode: dto.pinCode.trim(),
          profilePhotoPath: savedPhoto.storedFilename,
          idDocumentType: dto.idDocumentType,
          idDocumentPath: savedDoc.storedFilename,
          status: 'PENDING_VERIFICATION',
          rejectionReason: null,
          reviewedAt: null,
          reviewedById: null,
        },
      });
    }

    return this.prisma.partnerApplication.create({
      data: {
        applicationId,
        userId,
        fullName: dto.fullName.trim(),
        email: dto.email.trim().toLowerCase(),
        phone: user.phone || '',
        address: dto.address.trim(),
        city: dto.city.trim(),
        pinCode: dto.pinCode.trim(),
        profilePhotoPath: savedPhoto.storedFilename,
        idDocumentType: dto.idDocumentType,
        idDocumentPath: savedDoc.storedFilename,
        status: 'PENDING_VERIFICATION',
      },
    });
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

    await this.prisma.bookingStatusHistory.create({
      data: {
        bookingId: booking.id,
        status: booking.status,
        notes: noteContent,
      },
    });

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

  async getBookingPhotoFile(user: { id: string; role?: string }, bookingId: string, filename?: string) {
    const booking = await this.prisma.booking.findUnique({
      where: { id: bookingId },
      include: { partner: true },
    });
    if (!booking) throw new NotFoundException('Booking not found');

    const isAdmin = user.role === 'ADMIN';
    const isCustomer = booking.userId === user.id;
    const isPartner = booking.partner?.userId === user.id;

    if (!isAdmin && !isCustomer && !isPartner) {
      throw new ForbiddenException('You do not have access to view photos for this booking');
    }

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
