import { Test, TestingModule } from '@nestjs/testing';
import { BookingsService } from './bookings.service';
import { PrismaService } from '../prisma/prisma.service';
import { PricingService } from '../pricing/pricing.service';
import { NotificationsService } from '../notifications/notifications.service';
import { PaymentsService } from '../payments/payments.service';
import { BadRequestException, ForbiddenException, NotFoundException } from '@nestjs/common';

describe('BookingsService - Customer Booking Cancellation & Cutoff Rules', () => {
  let service: BookingsService;
  let prisma: any;
  let notificationsService: any;

  beforeEach(async () => {
    prisma = {
      $transaction: jest.fn((callback) => callback(prisma)),
      $queryRaw: jest.fn(),
      checkoutAttempt: { findFirst: jest.fn().mockResolvedValue(null), updateMany: jest.fn() },
      booking: {
        findUnique: jest.fn(),
        findFirst: jest.fn(),
        findMany: jest.fn(),
        update: jest.fn(),
      },
      bookingStatusHistory: {
        create: jest.fn(),
      },
      partner: {
        updateMany: jest.fn(),
      },
    };

    notificationsService = {
      sendNotification: jest.fn().mockResolvedValue(undefined),
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        BookingsService,
        { provide: PaymentsService, useValue: {} },
        { provide: PrismaService, useValue: prisma },
        { provide: PricingService, useValue: {} },
        { provide: NotificationsService, useValue: notificationsService },
      ],
    }).compile();

    service = module.get<BookingsService>(BookingsService);
  });

  describe('90-Minute Cancellation Cutoff & Eligibility Rules', () => {
    it('1. Cancellation succeeds before the 90-minute cutoff (e.g., 120 mins before)', async () => {
      const now = Date.now();
      const scheduledAt = new Date(now + 120 * 60 * 1000); // 120 mins in future

      prisma.booking.findUnique.mockResolvedValue({
        id: 'b-cancel-1',
        userId: 'cust-1',
        status: 'CONFIRMED',
        scheduledAt,
        partnerId: 'p-1',
        partner: { userId: 'u-partner-1' },
        payments: [{ status: 'captured', amount: 499 }],
      });
      prisma.booking.update.mockResolvedValue({ id: 'b-cancel-1', status: 'REFUND_PENDING' });

      const res = await service.cancelCustomerBooking('cust-1', 'b-cancel-1', 'Change of plans');

      expect(res.success).toBe(true);
      expect(res.status).toBe('REFUND_PENDING');
      expect(prisma.booking.update).toHaveBeenCalledWith({
        where: { id: 'b-cancel-1' },
        data: { status: 'REFUND_PENDING' },
      });
      // Partner slot released
      expect(prisma.partner.updateMany).toHaveBeenCalledWith({
        where: expect.objectContaining({ id: 'p-1', status: 'BUSY' }),
        data: { status: 'AVAILABLE' },
      });
      // Customer & Partner notified
      expect(notificationsService.sendNotification).toHaveBeenCalledTimes(2);
    });

    it('2. Cancellation is rejected exactly at the 90-minute cutoff (diff <= 90 mins)', async () => {
      const now = Date.now();
      const scheduledAt = new Date(now + 90 * 60 * 1000); // Exactly 90 mins

      prisma.booking.findUnique.mockResolvedValue({
        id: 'b-cancel-2',
        userId: 'cust-1',
        status: 'CONFIRMED',
        scheduledAt,
        partnerId: 'p-1',
        payments: [],
      });

      await expect(
        service.cancelCustomerBooking('cust-1', 'b-cancel-2'),
      ).rejects.toThrow(
        new BadRequestException(
          'Bookings can only be cancelled more than 90 minutes before scheduled start time. The cancellation window has closed.',
        ),
      );
      expect(prisma.booking.update).not.toHaveBeenCalled();
    });

    it('3. Cancellation is rejected after the cutoff (e.g., 30 mins before scheduled time)', async () => {
      const now = Date.now();
      const scheduledAt = new Date(now + 30 * 60 * 1000); // 30 mins in future

      prisma.booking.findUnique.mockResolvedValue({
        id: 'b-cancel-3',
        userId: 'cust-1',
        status: 'PARTNER_ASSIGNED',
        scheduledAt,
        partnerId: 'p-1',
        payments: [],
      });

      await expect(
        service.cancelCustomerBooking('cust-1', 'b-cancel-3'),
      ).rejects.toThrow(BadRequestException);
      expect(prisma.booking.update).not.toHaveBeenCalled();
    });

    it('4. Started bookings cannot be cancelled by customer', async () => {
      const now = Date.now();
      const scheduledAt = new Date(now + 180 * 60 * 1000); // In the future, but service already started

      prisma.booking.findUnique.mockResolvedValue({
        id: 'b-cancel-4',
        userId: 'cust-1',
        status: 'SERVICE_STARTED',
        scheduledAt,
        partnerId: 'p-1',
        payments: [],
      });

      await expect(
        service.cancelCustomerBooking('cust-1', 'b-cancel-4'),
      ).rejects.toThrow(/Cannot cancel booking in SERVICE STARTED state/i);
    });

    it('5. Completed bookings cannot be cancelled by customer', async () => {
      const now = Date.now();
      const scheduledAt = new Date(now - 120 * 60 * 1000);

      prisma.booking.findUnique.mockResolvedValue({
        id: 'b-cancel-5',
        userId: 'cust-1',
        status: 'COMPLETED',
        scheduledAt,
        partnerId: 'p-1',
        payments: [],
      });

      await expect(
        service.cancelCustomerBooking('cust-1', 'b-cancel-5'),
      ).rejects.toThrow(/Cannot cancel booking in COMPLETED state/i);
    });

    it('6. Other customer cannot cancel someone else booking', async () => {
      const now = Date.now();
      const scheduledAt = new Date(now + 180 * 60 * 1000);

      prisma.booking.findUnique.mockResolvedValue({
        id: 'b-cancel-6',
        userId: 'different-cust',
        status: 'CONFIRMED',
        scheduledAt,
        partnerId: 'p-1',
        payments: [],
      });

      await expect(
        service.cancelCustomerBooking('attacker-cust', 'b-cancel-6'),
      ).rejects.toThrow(ForbiddenException);
    });

    it('7. Unpaid booking cancellation sets status to CANCELLED instead of REFUND_PENDING', async () => {
      const now = Date.now();
      const scheduledAt = new Date(now + 120 * 60 * 1000);

      prisma.booking.findUnique.mockResolvedValue({
        id: 'b-cancel-7',
        userId: 'cust-1',
        status: 'DRAFT',
        scheduledAt,
        partnerId: null,
        payments: [], // No captured payment
      });
      prisma.booking.update.mockResolvedValue({ id: 'b-cancel-7', status: 'CANCELLED' });

      const res = await service.cancelCustomerBooking('cust-1', 'b-cancel-7');

      expect(res.success).toBe(true);
      expect(res.status).toBe('CANCELLED');
      expect(prisma.booking.update).toHaveBeenCalledWith({
        where: { id: 'b-cancel-7' },
        data: { status: 'CANCELLED' },
      });
    });
  
    it('8. Creating a booking with past scheduled date and time is strictly rejected', async () => {
      const pastTime = new Date(Date.now() - 30 * 60 * 1000).toISOString(); // 30 mins ago

      prisma.address = {
        findFirst: jest.fn().mockResolvedValue({ id: 'addr-1', userId: 'cust-1' }),
      };
      prisma.service = {
        findUnique: jest.fn().mockResolvedValue({
          id: 'srv-1',
          name: 'Basic Wash',
          category: 'CAR',
          variants: [{ id: 'var-1', price: 299 }],
        }),
      };
      prisma.vehicle = {
        findFirst: jest.fn().mockResolvedValue({
          id: 'veh-1',
          vehicleType: { name: 'CAR' },
        }),
      };

      await expect(
        service.create('cust-1', {
          addressId: 'addr-1',
          serviceId: 'srv-1',
          vehicleId: 'veh-1',
          scheduledAt: pastTime,
        } as any),
      ).rejects.toThrow(BadRequestException);
      await expect(
        service.create('cust-1', {
          addressId: 'addr-1',
          serviceId: 'srv-1',
          vehicleId: 'veh-1',
          scheduledAt: pastTime,
        } as any),
      ).rejects.toThrow(/Cannot book a service slot in the past/i);
    });
  });
});
