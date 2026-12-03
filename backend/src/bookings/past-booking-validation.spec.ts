import { Test, TestingModule } from '@nestjs/testing';
import { BadRequestException } from '@nestjs/common';
import { BookingsService } from './bookings.service';
import { PrismaService } from '../prisma/prisma.service';
import { PricingService } from '../pricing/pricing.service';
import { NotificationsService } from '../notifications/notifications.service';
import { PaymentsService } from '../payments/payments.service';
import { parseScheduledAt, isPastScheduledTime } from '../common/time.util';

describe('Past Booking Validation (BookingsService)', () => {
  let service: BookingsService;
  let prisma: any;
  let pricingService: any;

  beforeEach(async () => {
    prisma = {
      checkoutAttempt: { findFirst: jest.fn().mockResolvedValue(null), updateMany: jest.fn() },
      user: { findUnique: jest.fn() },
      vehicle: { findFirst: jest.fn().mockResolvedValue({ id: 'veh-1', userId: 'user-1' }) },
      service: {
        findUnique: jest.fn().mockResolvedValue({ id: 'srv-1', active: true, variants: [] }),
        findFirst: jest.fn().mockResolvedValue({ id: 'srv-1', active: true, variants: [] }),
      },
      address: { findFirst: jest.fn().mockResolvedValue({ id: 'addr-1', userId: 'user-1' }) },
      booking: { create: jest.fn() },
    };

    pricingService = {
      calculateTotal: jest.fn().mockResolvedValue({
        basePrice: 500,
        addonsTotal: 0,
        subtotal: 500,
        discount: 0,
        tax: 0,
        finalTotal: 500,
      }),
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        BookingsService,
        { provide: PaymentsService, useValue: {} },
        { provide: PrismaService, useValue: prisma },
        { provide: PricingService, useValue: pricingService },
        { provide: NotificationsService, useValue: { emitAdminAlert: jest.fn() } },
      ],
    }).compile();

    service = module.get<BookingsService>(BookingsService);
  });

  it('rejects booking creation if scheduledAt is in the past', async () => {
    const pastIso = new Date(Date.now() - 5 * 60 * 1000).toISOString();

    await expect(
      service.create('user-1', {
        vehicleId: 'veh-1',
        serviceId: 'srv-1',
        scheduledAt: pastIso,
        addressId: 'addr-1',
      } as any),
    ).rejects.toThrow(BadRequestException);
  });

  it('rejects booking creation even if scheduledAt was only 5 seconds ago (zero grace tolerance)', async () => {
    const fiveSecondsAgo = new Date(Date.now() - 5000).toISOString();

    await expect(
      service.create('user-1', {
        vehicleId: 'veh-1',
        serviceId: 'srv-1',
        scheduledAt: fiveSecondsAgo,
        addressId: 'addr-1',
      } as any),
    ).rejects.toThrow(BadRequestException);
  });

  it('correctly handles same-day past slots vs future slots in Asia/Kolkata timezone', () => {
    const nowUtcMs = new Date('2026-11-17T03:00:00.000Z').getTime(); // 08:30 AM IST
    
    // A slot scheduled at 08:00 AM IST (02:30 UTC) is in the past
    const pastSlotIst = parseScheduledAt('2026-11-17T08:00:00+05:30');
    expect(isPastScheduledTime(pastSlotIst, nowUtcMs)).toBe(true);

    // A slot scheduled at 08:30 AM IST (03:00 UTC) is strictly now -> rejected
    const exactNowSlotIst = parseScheduledAt('2026-11-17T08:30:00+05:30');
    expect(isPastScheduledTime(exactNowSlotIst, nowUtcMs)).toBe(true);

    // A slot scheduled at 02:00 PM IST (08:30 UTC) is in the future
    const futureSlotIst = parseScheduledAt('2026-11-17T14:00:00+05:30');
    expect(isPastScheduledTime(futureSlotIst, nowUtcMs)).toBe(false);
  });
});
