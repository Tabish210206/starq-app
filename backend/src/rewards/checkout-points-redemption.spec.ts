import { Test, TestingModule } from '@nestjs/testing';
import { PricingService } from '../pricing/pricing.service';
import { PrismaService } from '../prisma/prisma.service';
import { RewardsService } from './rewards.service';
import { PaymentsService } from '../payments/payments.service';
import { AssignmentsService } from '../assignments/assignments.service';
import { NotificationsService } from '../notifications/notifications.service';

describe('Checkout STARQ Points Redemption & 30% Max Discount Cap', () => {
  describe('PricingService - 30% Dynamic Discount Cap Calculation', () => {
    let pricingService: PricingService;
    let prisma: any;

    beforeEach(async () => {
      prisma = {
        vehicle: { findFirst: jest.fn() },
        service: { findUnique: jest.fn() },
        serviceAddon: { findMany: jest.fn() },
      };

      const module: TestingModule = await Test.createTestingModule({
        providers: [
          PricingService,
          { provide: PrismaService, useValue: prisma },
        ],
      }).compile();

      pricingService = module.get<PricingService>(PricingService);
    });

    it('calculates dynamic 30% max discount for order value ₹1,899', async () => {
      prisma.vehicle.findFirst.mockResolvedValue({
        id: 'v1',
        userId: 'u1',
        vehicleType: { name: 'CAR' },
      });
      prisma.service.findUnique.mockResolvedValue({
        id: 's1',
        name: 'Full Detailing',
        category: 'CAR',
        variants: [{ id: 'var1', price: 1899.0, durationMins: 60 }],
      });

      // Customer requests 2000 points on ₹1899 subtotal
      const quoteWithExcessPoints = await pricingService.getQuote('u1', {
        vehicleId: 'v1',
        serviceId: 's1',
        pointsToRedeem: 2000,
      });

      // 30% of 1899 = 569.7 -> Math.floor = 569
      expect(quoteWithExcessPoints.subtotal).toBe(1899);
      expect(quoteWithExcessPoints.maxPointsRedeemable).toBe(569);
      expect(quoteWithExcessPoints.discount).toBe(569);
      expect(quoteWithExcessPoints.total).toBe(1899 - 569); // 1330

      // Customer requests 200 points on ₹1899 subtotal
      const quoteWithPartialPoints = await pricingService.getQuote('u1', {
        vehicleId: 'v1',
        serviceId: 's1',
        pointsToRedeem: 200,
      });

      expect(quoteWithPartialPoints.discount).toBe(200);
      expect(quoteWithPartialPoints.total).toBe(1899 - 200); // 1699
    });

    it('applies 0 discount if pointsToRedeem is 0 or omitted', async () => {
      prisma.vehicle.findFirst.mockResolvedValue({
        id: 'v1',
        userId: 'u1',
        vehicleType: { name: 'CAR' },
      });
      prisma.service.findUnique.mockResolvedValue({
        id: 's1',
        name: 'Standard Wash',
        category: 'CAR',
        variants: [{ id: 'var1', price: 999.0, durationMins: 45 }],
      });

      const quote = await pricingService.getQuote('u1', {
        vehicleId: 'v1',
        serviceId: 's1',
      });

      expect(quote.discount).toBe(0);
      expect(quote.maxPointsRedeemable).toBe(Math.floor((999 * 30) / 100)); // 299
      expect(quote.total).toBe(999);
    });
  });

  describe('RewardsService - deductBookingPoints & refundBookingPoints Idempotency', () => {
    let rewardsService: RewardsService;
    let prisma: any;

    beforeEach(async () => {
      prisma = {
        pointsLedger: {
          findFirst: jest.fn(),
          create: jest.fn(),
        },
      };

      const module: TestingModule = await Test.createTestingModule({
        providers: [
          RewardsService,
          { provide: PrismaService, useValue: prisma },
        ],
      }).compile();

      rewardsService = module.get<RewardsService>(RewardsService);
    });

    it('deducts points on successful payment with idempotency key', async () => {
      prisma.pointsLedger.findFirst.mockResolvedValue(null);
      prisma.pointsLedger.create.mockResolvedValue({ id: 'pl_1' });

      await rewardsService.deductBookingPoints('user_123', 'booking_456', 300);

      expect(prisma.pointsLedger.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          userId: 'user_123',
          points: -300,
          type: 'redeemed_discount',
          bookingId: 'booking_456',
          idempotencyKey: 'redeem_booking_booking_456',
        }),
      });
    });

    it('skips deduction if idempotency key already exists (prevents duplicate deduction)', async () => {
      prisma.pointsLedger.findFirst.mockResolvedValue({ id: 'existing_pl' });

      await rewardsService.deductBookingPoints('user_123', 'booking_456', 300);

      expect(prisma.pointsLedger.create).not.toHaveBeenCalled();
    });

    it('refunds points on booking cancellation with idempotency key', async () => {
      prisma.pointsLedger.findFirst.mockImplementation(({ where }: any) => {
        if (where.idempotencyKey === 'refund_points_booking_booking_456') return null;
        if (where.idempotencyKey === 'redeem_booking_booking_456') {
          return { points: -300 };
        }
        return null;
      });
      prisma.pointsLedger.create.mockResolvedValue({ id: 'pl_refund' });

      await rewardsService.refundBookingPoints('user_123', 'booking_456');

      expect(prisma.pointsLedger.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          userId: 'user_123',
          points: 300,
          type: 'refunded_points',
          bookingId: 'booking_456',
          idempotencyKey: 'refund_points_booking_booking_456',
        }),
      });
    });
  });

  describe('PaymentsService - captures payment and triggers points deduction', () => {
    let paymentsService: PaymentsService;
    let prisma: any;
    let rewardsService: any;
    let assignmentsService: any;
    let notificationsService: any;

    beforeEach(async () => {
      prisma = {
        checkoutAttempt: { findFirst: jest.fn().mockResolvedValue(null), updateMany: jest.fn() },
        booking: {
          findUnique: jest.fn(),
          findUniqueOrThrow: jest.fn(),
          update: jest.fn(),
          updateMany: jest.fn(),
        },
        payment: {
          findFirst: jest.fn(),
          findUnique: jest.fn(),
          update: jest.fn(),
          updateMany: jest.fn(),
        },
        bookingStatusHistory: {
          create: jest.fn(),
          findFirst: jest.fn(),
        },
        pointsLedger: {
          create: jest.fn(),
        },
        $transaction: jest.fn((cb) => cb(prisma)),
        $queryRaw: jest.fn(),
      };

      rewardsService = {
        awardBookingPaymentPoints: jest.fn(),
        awardReferralRewardIfEligible: jest.fn().mockRejectedValue(new Error('referral lookup failed')),
        deductBookingPoints: jest.fn(),
      };

      assignmentsService = {
        autoAssign: jest.fn().mockResolvedValue(true),
      };

      notificationsService = {
        sendNotification: jest.fn().mockResolvedValue(true),
      };

      const module: TestingModule = await Test.createTestingModule({
        providers: [
          PaymentsService,
          { provide: PrismaService, useValue: prisma },
          { provide: RewardsService, useValue: rewardsService },
          { provide: AssignmentsService, useValue: assignmentsService },
          { provide: NotificationsService, useValue: notificationsService },
        ],
      }).compile();

      paymentsService = module.get<PaymentsService>(PaymentsService);
    });

    it('deducts the redeemed points upon payment capture based on booking status history note', async () => {
      const payment = {
        id: 'pay_1', bookingId: 'b_1', amount: 1330, amountPaise: 133000, currency: 'INR',
        status: 'created', providerOrderId: 'order_123',
      };
      prisma.booking.findUniqueOrThrow.mockResolvedValue({
        id: 'b_1', userId: 'u_1', totalAmount: 1330, status: 'PENDING_PAYMENT',
        scheduledAt: new Date(Date.now() + 3 * 3_600_000), paymentReviewReason: null, payments: [payment],
      });
      prisma.bookingStatusHistory.findFirst.mockResolvedValue({
        notes: JSON.stringify({ pointsToRedeem: 569, discountAmount: 569 }),
      });

      await (paymentsService as any).markCaptured('b_1', {
        id: 'rzp_pay_123', orderId: 'order_123', amount: 133000, currency: 'INR', status: 'captured',
      });

      expect(rewardsService.deductBookingPoints).toHaveBeenCalledWith('u_1', 'b_1', 569);
    });
  });
});
