import { Injectable, Logger, OnModuleInit, OnModuleDestroy, Optional } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { PrivateStorageService } from './private-storage.service';

export const PHOTO_RETENTION_DAYS = 90;
export const PHOTO_RETENTION_MS = PHOTO_RETENTION_DAYS * 24 * 60 * 60 * 1000;

export interface PhotoCleanupResult {
  examined: number;
  eligibleForPruning: number;
  prunedCount: number;
  skippedAlreadyPruned: number;
  dryRun: boolean;
  retentionDays: number;
  prunedFiles: string[];
}

@Injectable()
export class PhotoRetentionService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(PhotoRetentionService.name);
  private timer: NodeJS.Timeout | null = null;

  constructor(
    private readonly prisma: PrismaService,
    @Optional() private readonly storageService?: PrivateStorageService,
  ) {}

  onModuleInit() {
    // In automated test environments or if explicitly disabled, do not start background intervals.
    const isTest = process.env.NODE_ENV === 'test';
    const isDisabled = process.env.DISABLE_PHOTO_RETENTION_CLEANUP === 'true';

    if (isTest || isDisabled) {
      this.logger.log('Photo retention scheduled runner disabled by environment configuration.');
      return;
    }

    // Schedule safe cleanup once every 24 hours with an initial delay of 5 minutes
    const TWENTY_FOUR_HOURS_MS = 24 * 60 * 60 * 1000;
    this.timer = setInterval(async () => {
      try {
        await this.cleanupExpiredPhotos();
      } catch (err: any) {
        this.logger.error(`Scheduled photo retention cleanup failed: ${err?.message || err}`);
      }
    }, TWENTY_FOUR_HOURS_MS);

    // Allow process to exit cleanly without waiting on interval
    if (this.timer.unref) {
      this.timer.unref();
    }
    this.logger.log(`Photo retention policy initialized: ${PHOTO_RETENTION_DAYS} days.`);
  }

  onModuleDestroy() {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  /**
   * Safe cleanup of before-service and after-service vehicle photos exceeding the 90-day retention policy.
   * - Deletes physical photo files from private storage.
   * - Preserves all booking records and status audit histories.
   * - Appends audit marker |PRUNED_RETENTION_90D to prevent false indications of availability.
   */
  async cleanupExpiredPhotos(options?: {
    olderThanMs?: number;
    dryRun?: boolean;
  }): Promise<PhotoCleanupResult> {
    const thresholdMs = options?.olderThanMs ?? PHOTO_RETENTION_MS;
    const dryRun = options?.dryRun ?? false;
    const cutoffDate = new Date(Date.now() - thresholdMs);

    const photoHistories = await this.prisma.bookingStatusHistory.findMany({
      where: {
        notes: { contains: '_SERVICE_PHOTO:' },
        createdAt: { lte: cutoffDate },
      },
      orderBy: { createdAt: 'asc' },
    });

    let eligible = 0;
    let pruned = 0;
    let skipped = 0;
    const prunedFiles: string[] = [];

    for (const h of photoHistories) {
      const note = h.notes || '';
      if (!note.includes('_SERVICE_PHOTO:')) continue;

      const rawParts = note.replace(/^[A-Z_]+_SERVICE_PHOTO:/, '').split('|');
      const filename = rawParts[0].trim();
      if (!filename) continue;

      eligible++;

      if (note.includes('|PRUNED_RETENTION_90D')) {
        skipped++;
        continue;
      }

      if (!dryRun) {
        if (this.storageService) {
          await this.storageService.deletePrivateFile(filename);
        }

        // Update history note to reflect retention pruning without deleting audit history
        await this.prisma.bookingStatusHistory.update({
          where: { id: h.id },
          data: {
            notes: `${note}|PRUNED_RETENTION_90D|prunedAt:${new Date().toISOString()}`,
          },
        });
      }

      pruned++;
      prunedFiles.push(filename);
    }

    this.logger.log(
      `Photo retention cleanup completed: examined=${photoHistories.length}, eligible=${eligible}, pruned=${pruned}, dryRun=${dryRun}`,
    );

    return {
      examined: photoHistories.length,
      eligibleForPruning: eligible,
      prunedCount: pruned,
      skippedAlreadyPruned: skipped,
      dryRun,
      retentionDays: PHOTO_RETENTION_DAYS,
      prunedFiles,
    };
  }

  /**
   * Helper to check retention availability for a photo.
   */
  getPhotoAvailability(historyCreatedAt: Date, storedFilename: string): {
    isAvailable: boolean;
    isExpired: boolean;
    status: 'AVAILABLE' | 'EXPIRED_90_DAYS' | 'FILE_MISSING';
    daysRemaining: number;
  } {
    const ageMs = Date.now() - historyCreatedAt.getTime();
    const isExpired = ageMs >= PHOTO_RETENTION_MS;
    const msRemaining = Math.max(0, PHOTO_RETENTION_MS - ageMs);
    const daysRemaining = Math.ceil(msRemaining / (24 * 60 * 60 * 1000));

    const fileExists = this.storageService ? this.storageService.hasPrivateFile(storedFilename) : false;

    let status: 'AVAILABLE' | 'EXPIRED_90_DAYS' | 'FILE_MISSING' = 'AVAILABLE';
    if (!fileExists) {
      status = isExpired ? 'EXPIRED_90_DAYS' : 'FILE_MISSING';
    }

    return {
      isAvailable: fileExists,
      isExpired,
      status,
      daysRemaining,
    };
  }
}
