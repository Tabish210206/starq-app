import { Test, TestingModule } from '@nestjs/testing';
import { PhotoRetentionService, PHOTO_RETENTION_MS } from './photo-retention.service';
import { PrismaService } from '../prisma/prisma.service';
import { PrivateStorageService } from './private-storage.service';

describe('PhotoRetentionService', () => {
  let service: PhotoRetentionService;
  let mockPrisma: any;
  let mockStorage: any;

  beforeEach(async () => {
    mockPrisma = {
      bookingStatusHistory: {
        findMany: jest.fn(),
        update: jest.fn(),
      },
    };

    mockStorage = {
      deletePrivateFile: jest.fn().mockResolvedValue(undefined),
      hasPrivateFile: jest.fn().mockReturnValue(true),
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        PhotoRetentionService,
        { provide: PrismaService, useValue: mockPrisma },
        { provide: PrivateStorageService, useValue: mockStorage },
      ],
    }).compile();

    service = module.get<PhotoRetentionService>(PhotoRetentionService);
  });

  it('should be defined', () => {
    expect(service).toBeDefined();
  });

  it('should delete only photos older than 90 days and preserve booking audit records', async () => {
    const ninetyOneDaysAgo = new Date(Date.now() - (91 * 24 * 60 * 60 * 1000));
    const mockHistories = [
      {
        id: 'h1',
        bookingId: 'b1',
        createdAt: ninetyOneDaysAgo,
        notes: 'BEFORE_SERVICE_PHOTO:1700000000_photo1.jpg|sha256hash1|capturedAt:2026-08-15T10:00:00Z',
      },
      {
        id: 'h2',
        bookingId: 'b1',
        createdAt: ninetyOneDaysAgo,
        notes: 'AFTER_SERVICE_PHOTO:1700000000_photo2.jpg|sha256hash2|capturedAt:2026-08-15T11:00:00Z',
      },
    ];

    mockPrisma.bookingStatusHistory.findMany.mockResolvedValue(mockHistories);
    mockPrisma.bookingStatusHistory.update.mockResolvedValue({});

    const result = await service.cleanupExpiredPhotos();

    expect(result.examined).toBe(2);
    expect(result.eligibleForPruning).toBe(2);
    expect(result.prunedCount).toBe(2);
    expect(result.dryRun).toBe(false);

    // Physical storage files deleted
    expect(mockStorage.deletePrivateFile).toHaveBeenCalledWith('1700000000_photo1.jpg');
    expect(mockStorage.deletePrivateFile).toHaveBeenCalledWith('1700000000_photo2.jpg');

    // Audit notes updated with PRUNED_RETENTION_90D marker
    expect(mockPrisma.bookingStatusHistory.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'h1' },
        data: expect.objectContaining({
          notes: expect.stringContaining('|PRUNED_RETENTION_90D'),
        }),
      }),
    );
  });

  it('should skip photos that already have PRUNED_RETENTION_90D marker', async () => {
    const ninetyOneDaysAgo = new Date(Date.now() - (91 * 24 * 60 * 60 * 1000));
    mockPrisma.bookingStatusHistory.findMany.mockResolvedValue([
      {
        id: 'h1',
        bookingId: 'b1',
        createdAt: ninetyOneDaysAgo,
        notes: 'BEFORE_SERVICE_PHOTO:already_pruned.jpg|sha256hash|PRUNED_RETENTION_90D',
      },
    ]);

    const result = await service.cleanupExpiredPhotos();

    expect(result.examined).toBe(1);
    expect(result.skippedAlreadyPruned).toBe(1);
    expect(result.prunedCount).toBe(0);
    expect(mockStorage.deletePrivateFile).not.toHaveBeenCalled();
  });

  it('should respect dryRun mode without deleting files or updating database', async () => {
    const ninetyFiveDaysAgo = new Date(Date.now() - (95 * 24 * 60 * 60 * 1000));
    mockPrisma.bookingStatusHistory.findMany.mockResolvedValue([
      {
        id: 'h1',
        bookingId: 'b1',
        createdAt: ninetyFiveDaysAgo,
        notes: 'BEFORE_SERVICE_PHOTO:dryrun_photo.jpg|hash',
      },
    ]);

    const result = await service.cleanupExpiredPhotos({ dryRun: true });

    expect(result.examined).toBe(1);
    expect(result.eligibleForPruning).toBe(1);
    expect(result.prunedCount).toBe(1);
    expect(result.dryRun).toBe(true);

    expect(mockStorage.deletePrivateFile).not.toHaveBeenCalled();
    expect(mockPrisma.bookingStatusHistory.update).not.toHaveBeenCalled();
  });

  it('should accurately calculate photo availability and retention expiration', () => {
    const ninetyOneDaysAgo = new Date(Date.now() - (91 * 24 * 60 * 60 * 1000));
    const tenDaysAgo = new Date(Date.now() - (10 * 24 * 60 * 60 * 1000));

    // Case 1: Fresh photo present on disk
    mockStorage.hasPrivateFile.mockReturnValue(true);
    const freshStatus = service.getPhotoAvailability(tenDaysAgo, 'fresh.jpg');
    expect(freshStatus.isAvailable).toBe(true);
    expect(freshStatus.isExpired).toBe(false);
    expect(freshStatus.status).toBe('AVAILABLE');
    expect(freshStatus.daysRemaining).toBe(80);

    // Case 2: Expired photo deleted from disk
    mockStorage.hasPrivateFile.mockReturnValue(false);
    const expiredStatus = service.getPhotoAvailability(ninetyOneDaysAgo, 'expired.jpg');
    expect(expiredStatus.isAvailable).toBe(false);
    expect(expiredStatus.isExpired).toBe(true);
    expect(expiredStatus.status).toBe('EXPIRED_90_DAYS');
    expect(expiredStatus.daysRemaining).toBe(0);
  });
});
