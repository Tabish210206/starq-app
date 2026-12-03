import { Test, TestingModule } from '@nestjs/testing';
import { PaymentsService } from './payments.service';
import { PrismaService } from '../prisma/prisma.service';
import { AssignmentsService } from '../assignments/assignments.service';
import { NotificationsService } from '../notifications/notifications.service';
import { RewardsService } from '../rewards/rewards.service';
import * as crypto from 'crypto';
import { BadRequestException } from '@nestjs/common';
import * as razorpay from './razorpay.config';

describe('PaymentsService', () => {
  let service: PaymentsService;
  let prisma: PrismaService;
  let assignments: AssignmentsService;
  let rewardsService: RewardsService;

  const mockRewardsService = {
    awardReferralRewardIfEligible: jest.fn().mockResolvedValue({ awarded: true }),
  };

  beforeEach(async () => {
    jest.clearAllMocks();

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        PaymentsService,
        {
          provide: PrismaService,
          useValue: {
            payment: { 
              findFirst: jest.fn(),
              update: jest.fn(),
              updateMany: jest.fn().mockResolvedValue({ count: 1 })
            },
            booking: {
              findFirst: jest.fn(),
              findUnique: jest.fn(),
              update: jest.fn()
            },
            bookingStatusHistory: {
              create: jest.fn()
            }
          },
        },
        {
          provide: AssignmentsService,
          useValue: {
            autoAssign: jest.fn()
          },
        },
        {
          provide: NotificationsService,
          useValue: { sendNotification: jest.fn() }
        },
        {
          provide: RewardsService,
          useValue: mockRewardsService,
        },
      ],
    }).compile();

    service = module.get<PaymentsService>(PaymentsService);
    prisma = module.get<PrismaService>(PrismaService);
    assignments = module.get<AssignmentsService>(AssignmentsService);
    rewardsService = module.get<RewardsService>(RewardsService);
  });

  afterEach(() => {
    delete process.env.RAZORPAY_WEBHOOK_SECRET;
    delete process.env.RAZORPAY_KEY_SECRET;
  });

  it('verifySignature should throw if RAZORPAY_WEBHOOK_SECRET is missing', () => {
    const originalSecret = process.env.RAZORPAY_WEBHOOK_SECRET;
    delete process.env.RAZORPAY_WEBHOOK_SECRET;
    expect(() => service.verifySignature('body', 'sig')).toThrow(BadRequestException);
    process.env.RAZORPAY_WEBHOOK_SECRET = originalSecret;
  });

  it('verifySignature should return true for valid signature', () => {
    process.env.RAZORPAY_WEBHOOK_SECRET = 'test_secret';
    const body = JSON.stringify({ event: 'payment.captured' });
    const signature = crypto.createHmac('sha256', 'test_secret').update(body).digest('hex');
    
    expect(service.verifySignature(body, signature)).toBe(true);
  });

  it('verifySignature should return false for invalid signature', () => {
    process.env.RAZORPAY_WEBHOOK_SECRET = 'test_secret';
    expect(service.verifySignature('body', 'invalid_sig')).toBe(false);
  });

  it('keeps a cancelled booking ineligible to rebook when the known order cannot be verified', async () => {
    const booking = {
      id: 'b1', userId: 'u1', status: 'CANCELLED', scheduledAt: new Date(Date.now() + 3_600_000),
      orderCreationStartedAt: new Date(), paymentReviewReason: null, totalAmount: 299.95,
      payments: [{ providerOrderId: 'order_1', status: 'created' }],
    };
    const findFirst = jest.mocked(prisma.booking.findFirst);
    findFirst.mockResolvedValue(booking as unknown as Awaited<ReturnType<typeof prisma.booking.findFirst>>);
    const create = jest.fn();
    const all = jest.fn().mockRejectedValue(new Error('provider unavailable'));
    const provider = jest.spyOn(razorpay, 'razorpayClient').mockReturnValue({ orders: { all, create } });
    const mockMode = jest.spyOn(razorpay, 'mockPaymentsAllowed').mockReturnValue(false);
    Object.assign(prisma, {
      $transaction: async (action: (tx: PrismaService) => Promise<unknown>) => action(prisma),
      $queryRaw: jest.fn(),
      checkoutAttempt: { findUnique: jest.fn().mockResolvedValue(null) },
    });
    try {
      await expect(service.retryOrder('u1', 'b1'))
        .resolves.toMatchObject({ checkoutState: 'closed', canRebook: false, orderId: null });
      expect(all).toHaveBeenCalledWith({ receipt: 'b1', count: 2 });
      expect(create).not.toHaveBeenCalled();
    } finally {
      provider.mockRestore();
      mockMode.mockRestore();
    }
  });

  it('does not confirm when the provider capture times out despite a valid checkout signature', async () => {
    process.env.RAZORPAY_KEY_ID = 'rzp_test_fixture';
    process.env.RAZORPAY_KEY_SECRET = 'test_secret';
    const booking = { id: 'b1', userId: 'u1', status: 'PENDING_PAYMENT', scheduledAt: new Date(Date.now() + 3_600_000) };
    const order = {
      id: 'p1', bookingId: booking.id, providerOrderId: 'order_1', providerPaymentId: null,
      status: 'created', amount: 299.95, amountPaise: 29995, currency: 'INR', booking,
      provider: 'razorpay', transactionId: null, reconciliationReason: null, capturedAmountPaise: null,
      providerRefundId: null, refundedAt: null, refundedById: null, createdAt: new Date(), updatedAt: new Date(),
    };
    jest.spyOn(prisma.payment, 'findFirst').mockResolvedValue(order);
    const snapshot = {
      ...booking, status: 'PENDING_PAYMENT' as const, vehicleId: 'v1', addressId: 'a1', partnerId: null,
      paymentReviewReason: null, orderCreationStartedAt: new Date(), totalAmount: 299.95,
      createdAt: new Date(), updatedAt: new Date(), payments: [order],
    };
    jest.spyOn(prisma.booking, 'findFirst').mockResolvedValue(snapshot);
    const fetch = jest.fn().mockResolvedValue({
      id: 'pay_1', order_id: 'order_1', amount: 29995, currency: 'INR', status: 'authorized',
    });
    const capture = jest.fn().mockRejectedValue(new Error('provider timeout'));
    const provider = jest.spyOn(razorpay, 'razorpayClient').mockReturnValue({ payments: { fetch, capture } });
    const signature = crypto.createHmac('sha256', 'test_secret').update('order_1|pay_1').digest('hex');
    try {
      const result = await service.verifyPayment('u1', 'order_1', 'pay_1', signature);
      expect(result.success).toBe(false);
      expect(prisma.booking.update).not.toHaveBeenCalled();
      expect(assignments.autoAssign).not.toHaveBeenCalled();
    } finally {
      provider.mockRestore();
      delete process.env.RAZORPAY_KEY_ID;
    }
  });

});
