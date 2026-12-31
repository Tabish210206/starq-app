import { Test, TestingModule } from '@nestjs/testing';
import { PartnersService } from './partners.service';
import { PrismaService } from '../prisma/prisma.service';
import { RewardsService } from '../rewards/rewards.service';
import { NotificationsService } from '../notifications/notifications.service';
import { PrivateStorageService } from '../storage/private-storage.service';
import { BadRequestException, NotFoundException } from '@nestjs/common';

describe('PartnersService - Vehicle Photos & Lifecycle Verification', () => {
  let service: PartnersService;
  let prisma: any;
  let storageService: any;
  let rewardsService: any;

  const validJpeg1 = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x01]);
  const validJpeg2 = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x02]);
  const validJpeg3 = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x03]);
  const validJpeg4 = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x04]);

  beforeEach(async () => {
    prisma = {
      $transaction: jest.fn(function (this: any, work: any) { return typeof work === 'function' ? work(this) : Promise.all(work); }),
      partner: {
        findUnique: jest.fn(),
        update: jest.fn(),
        updateMany: jest.fn(),
      },
      booking: {
        findFirst: jest.fn(),
        findUnique: jest.fn(),
        update: jest.fn(),
      },
      bookingStatusHistory: {
        findFirst: jest.fn(),
        findMany: jest.fn(),
        create: jest.fn(),
      },
    };

    storageService = {
      savePrivateFile: jest.fn(),
      getPrivateFilePath: jest.fn(),
    };

    rewardsService = {
      awardBookingCompletionPoints: jest.fn().mockResolvedValue({ awarded: true, pointsAwarded: 25 }),
      awardReferralRewardIfEligible: jest.fn().mockResolvedValue({ awarded: false }),
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        PartnersService,
        { provide: PrismaService, useValue: prisma },
        { provide: RewardsService, useValue: rewardsService },
        { provide: NotificationsService, useValue: { sendNotification: jest.fn().mockResolvedValue(undefined) } },
        { provide: PrivateStorageService, useValue: storageService },
      ],
    }).compile();

    service = module.get<PartnersService>(PartnersService);
  });

  describe('Before-service photo requirements (>= 2 photos)', () => {
    it('1. Fewer than 2 before photos blocks service start (0 photos)', async () => {
      prisma.partner.findUnique.mockResolvedValue({ id: 'p1', userId: 'u1' });
      prisma.booking.findFirst.mockResolvedValue({
        id: 'b1',
        partnerId: 'p1',
        status: 'PARTNER_ARRIVED',
      });
      prisma.bookingStatusHistory.findMany.mockResolvedValue([]);

      await expect(
        service.updateBookingStatus('u1', 'b1', 'SERVICE_STARTED'),
      ).rejects.toThrow(BadRequestException);
    });

    it('2. Fewer than 2 before photos blocks service start (1 photo)', async () => {
      prisma.partner.findUnique.mockResolvedValue({ id: 'p1', userId: 'u1' });
      prisma.booking.findFirst.mockResolvedValue({
        id: 'b1',
        partnerId: 'p1',
        status: 'PARTNER_ARRIVED',
      });
      prisma.bookingStatusHistory.findMany.mockResolvedValue([
        { notes: 'BEFORE_SERVICE_PHOTO:photo1.jpg|hash:h1|capturedAt:2026-11-14T00:00:00Z' },
      ]);

      await expect(
        service.updateBookingStatus('u1', 'b1', 'SERVICE_STARTED'),
      ).rejects.toThrow(/At least 2 before-service vehicle photos must be uploaded/i);
    });

    it('3. Two before photos permit service start', async () => {
      prisma.partner.findUnique.mockResolvedValue({ id: 'p1', userId: 'u1' });
      prisma.booking.findFirst.mockResolvedValue({
        id: 'b1',
        userId: 'cust1',
        partnerId: 'p1',
        status: 'PARTNER_ARRIVED',
      });
      prisma.bookingStatusHistory.findMany.mockResolvedValue([
        { notes: 'BEFORE_SERVICE_PHOTO:photo1.jpg|hash:h1|capturedAt:2026-11-14T00:00:00Z' },
        { notes: 'BEFORE_SERVICE_PHOTO:photo2.jpg|hash:h2|capturedAt:2026-11-14T00:01:00Z' },
      ]);
      storageService.getPrivateFilePath.mockReturnValue('/path/to/photo.jpg');
      prisma.booking.update.mockResolvedValue({ id: 'b1', status: 'SERVICE_STARTED' });
      prisma.bookingStatusHistory.create.mockResolvedValue({});

      const res = await service.updateBookingStatus('u1', 'b1', 'SERVICE_STARTED');
      expect(res.status).toBe('SERVICE_STARTED');
      expect(prisma.booking.update).toHaveBeenCalledWith({
        where: { id: 'b1', partnerId: 'p1', status: 'PARTNER_ARRIVED' },
        data: { status: 'SERVICE_STARTED' },
      });
    });
  });

  describe('After-service photo requirements (>= 2 photos)', () => {
    it('4. Fewer than 2 after photos blocks service completion (0 after photos)', async () => {
      prisma.partner.findUnique.mockResolvedValue({ id: 'p1', userId: 'u1' });
      prisma.booking.findFirst.mockResolvedValue({
        id: 'b1',
        partnerId: 'p1',
        status: 'SERVICE_IN_PROGRESS',
      });
      prisma.bookingStatusHistory.findMany.mockResolvedValue([]);

      await expect(
        service.updateBookingStatus('u1', 'b1', 'SERVICE_COMPLETED'),
      ).rejects.toThrow(/At least 2 after-service vehicle photos must be uploaded/i);
    });

    it('5. Fewer than 2 after photos blocks service completion (1 after photo)', async () => {
      prisma.partner.findUnique.mockResolvedValue({ id: 'p1', userId: 'u1' });
      prisma.booking.findFirst.mockResolvedValue({
        id: 'b1',
        partnerId: 'p1',
        status: 'SERVICE_IN_PROGRESS',
      });
      prisma.bookingStatusHistory.findMany.mockResolvedValue([
        { notes: 'AFTER_SERVICE_PHOTO:after1.jpg|hash:ha1|capturedAt:2026-11-14T01:00:00Z' },
      ]);

      await expect(
        service.updateBookingStatus('u1', 'b1', 'SERVICE_COMPLETED'),
      ).rejects.toThrow(/At least 2 after-service vehicle photos must be uploaded/i);
    });

    it('6. Two after photos permit service completion and trigger completion rewards', async () => {
      prisma.partner.findUnique.mockResolvedValue({ id: 'p1', userId: 'u1' });
      prisma.booking.findFirst.mockResolvedValue({
        id: 'b1',
        userId: 'cust1',
        partnerId: 'p1',
        status: 'SERVICE_IN_PROGRESS',
      });
      prisma.bookingStatusHistory.findMany.mockResolvedValue([
        { notes: 'AFTER_SERVICE_PHOTO:after1.jpg|hash:ha1|capturedAt:2026-11-14T01:00:00Z' },
        { notes: 'AFTER_SERVICE_PHOTO:after2.jpg|hash:ha2|capturedAt:2026-11-14T01:02:00Z' },
      ]);
      storageService.getPrivateFilePath.mockReturnValue('/path/to/after.jpg');
      prisma.booking.update.mockResolvedValue({ id: 'b1', status: 'SERVICE_COMPLETED' });
      prisma.partner.update.mockResolvedValue({});
      prisma.bookingStatusHistory.create.mockResolvedValue({});

      const res = await service.updateBookingStatus('u1', 'b1', 'SERVICE_COMPLETED');
      expect(res.status).toBe('SERVICE_COMPLETED');
      expect(rewardsService.awardBookingCompletionPoints).toHaveBeenCalledWith('b1');
    });
  });

  describe('Photo upload validations & anti-reuse guards', () => {
    it('7. Unassigned partner cannot upload photos for a booking', async () => {
      prisma.partner.findUnique.mockResolvedValue({ id: 'p1', userId: 'u1' });
      prisma.booking.findFirst.mockResolvedValue(null); // Not assigned

      await expect(
        service.uploadServicePhoto('u1', 'b1', 'BEFORE', {
          buffer: validJpeg1,
          originalname: 'front.jpg',
          mimetype: 'image/jpeg',
        }),
      ).rejects.toThrow(NotFoundException);
    });

    it('8. Reusing before-service photo as after-service photo is rejected', async () => {
      prisma.partner.findUnique.mockResolvedValue({ id: 'p1', userId: 'u1' });
      prisma.booking.findFirst.mockResolvedValue({
        id: 'b1',
        partnerId: 'p1',
        status: 'SERVICE_IN_PROGRESS',
      });
      // Existing before photo with exact same hash
      const crypto = require('crypto');
      const hash = crypto.createHash('sha256').update(validJpeg1).digest('hex');

      prisma.bookingStatusHistory.findMany.mockResolvedValue([
        { notes: `BEFORE_SERVICE_PHOTO:front.jpg|hash:${hash}|capturedAt:2026-11-14T00:00:00Z` },
      ]);

      await expect(
        service.uploadServicePhoto('u1', 'b1', 'AFTER', {
          buffer: validJpeg1,
          originalname: 'car_after.jpg',
          mimetype: 'image/jpeg',
        }),
      ).rejects.toThrow(/Cannot reuse a before-service photo as an after-service photo/i);
    });

    it('9. Re-uploading duplicate photo buffer is rejected', async () => {
      prisma.partner.findUnique.mockResolvedValue({ id: 'p1', userId: 'u1' });
      prisma.booking.findFirst.mockResolvedValue({
        id: 'b1',
        partnerId: 'p1',
        status: 'PARTNER_ARRIVED',
      });
      const crypto = require('crypto');
      const hash = crypto.createHash('sha256').update(validJpeg1).digest('hex');

      prisma.bookingStatusHistory.findMany.mockResolvedValue([
        { notes: `BEFORE_SERVICE_PHOTO:front.jpg|hash:${hash}|capturedAt:2026-11-14T00:00:00Z` },
      ]);

      await expect(
        service.uploadServicePhoto('u1', 'b1', 'BEFORE', {
          buffer: validJpeg1,
          originalname: 'car_duplicate.jpg',
          mimetype: 'image/jpeg',
        }),
      ).rejects.toThrow(/This exact photo has already been uploaded/i);
    });

    it('10. Invalid non-image buffer is rejected', async () => {
      prisma.partner.findUnique.mockResolvedValue({ id: 'p1', userId: 'u1' });
      prisma.booking.findFirst.mockResolvedValue({ id: 'b1', partnerId: 'p1' });

      await expect(
        service.uploadServicePhoto('u1', 'b1', 'BEFORE', {
          buffer: Buffer.from('NOT_AN_IMAGE_FILE'),
          originalname: 'fake.jpg',
          mimetype: 'image/jpeg',
        }),
      ).rejects.toThrow(/Invalid image content detected/i);
    });
  });
});
