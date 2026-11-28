import { Test, TestingModule } from '@nestjs/testing';
import { ReviewsService } from './reviews.service';
import { PrismaService } from '../prisma/prisma.service';
import { RewardsService } from '../rewards/rewards.service';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';

describe('ReviewsService', () => {
  let service: ReviewsService;
  let prisma: any;

  beforeEach(async () => {
    prisma = {
      $transaction: jest.fn((callback) => callback(prisma)),
      $queryRaw: jest.fn(),
      booking: {
        findUnique: jest.fn(),
      },
      review: {
        findFirst: jest.fn(),
        create: jest.fn(),
        findMany: jest.fn(),
      },
      partner: {
        findFirst: jest.fn(),
        update: jest.fn(),
      },
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        ReviewsService,
        { provide: PrismaService, useValue: prisma },
        { provide: RewardsService, useValue: { awardReviewReward: jest.fn().mockResolvedValue({ awarded: true, pointsAwarded: 10 }) } },
      ],
    }).compile();

    service = module.get<ReviewsService>(ReviewsService);
  });

  describe('createReview', () => {
    it('should reject invalid ratings', async () => {
      await expect(
        service.createReview('user1', { bookingId: 'b1', rating: 0 }),
      ).rejects.toThrow(BadRequestException);

      await expect(
        service.createReview('user1', { bookingId: 'b1', rating: 6 }),
      ).rejects.toThrow(BadRequestException);
    });

    it('should throw NotFoundException if booking does not exist', async () => {
      prisma.$queryRaw.mockResolvedValue([]);

      await expect(
        service.createReview('user1', { bookingId: 'b-missing', rating: 5 }),
      ).rejects.toThrow(NotFoundException);
    });

    it('should throw ForbiddenException if user is not the booking customer', async () => {
      prisma.$queryRaw.mockResolvedValue([
        {
          id: 'b1',
          userId: 'other-user',
          status: 'COMPLETED',
          partnerId: 'p1',
        },
      ]);

      await expect(
        service.createReview('user1', { bookingId: 'b1', rating: 5 }),
      ).rejects.toThrow(ForbiddenException);
    });

    it('should reject reviews for incomplete bookings', async () => {
      prisma.$queryRaw.mockResolvedValue([
        {
          id: 'b1',
          userId: 'user1',
          status: 'SERVICE_IN_PROGRESS',
          partnerId: 'p1',
        },
      ]);

      await expect(
        service.createReview('user1', { bookingId: 'b1', rating: 5 }),
      ).rejects.toThrow(BadRequestException);
    });

    it('should reject reviews if no partner was assigned', async () => {
      prisma.$queryRaw.mockResolvedValue([
        {
          id: 'b1',
          userId: 'user1',
          status: 'COMPLETED',
          partnerId: null,
        },
      ]);

      await expect(
        service.createReview('user1', { bookingId: 'b1', rating: 5 }),
      ).rejects.toThrow(BadRequestException);
    });

    it('should reject duplicate review for the same booking', async () => {
      prisma.$queryRaw.mockResolvedValue([
        {
          id: 'b1',
          userId: 'user1',
          status: 'COMPLETED',
          partnerId: 'p1',
        },
      ]);
      prisma.review.findFirst.mockResolvedValue({ id: 'rev-existing' });

      await expect(
        service.createReview('user1', { bookingId: 'b1', rating: 5 }),
      ).rejects.toThrow(ConflictException);
    });

    it('should successfully create review and recalculate partner average rating', async () => {
      prisma.$queryRaw.mockResolvedValue([
        {
          id: 'b1',
          userId: 'user1',
          status: 'COMPLETED',
          partnerId: 'p1',
        },
      ]);
      prisma.review.findFirst.mockResolvedValue(null);
      prisma.review.create.mockResolvedValue({
        id: 'rev1',
        bookingId: 'b1',
        userId: 'user1',
        rating: 5,
        comment: 'Great service!',
      });
      prisma.review.findMany.mockResolvedValue([
        { rating: 5 },
        { rating: 4 },
      ]);
      prisma.partner.update.mockResolvedValue({ id: 'p1', rating: 4.5 });

      const res = await service.createReview('user1', {
        bookingId: 'b1',
        rating: 5,
        comment: 'Great service!',
      });

      expect(res.success).toBe(true);
      expect(res.averageRating).toBe(4.5);
      expect(res.reviewCount).toBe(2);
      expect(prisma.partner.update).toHaveBeenCalledWith({
        where: { id: 'p1' },
        data: { rating: 4.5 },
      });
    });
  });

  describe('getPartnerReviews', () => {
    it('should return reviews and average rating for a partner', async () => {
      prisma.partner.findFirst.mockResolvedValue({ id: 'p1', userId: 'u-partner' });
      prisma.review.findMany.mockResolvedValue([
        {
          id: 'rev1',
          bookingId: 'b1',
          rating: 5,
          comment: 'Super fast!',
          createdAt: new Date(),
          user: { fullName: 'Rahul Sharma' },
          booking: {
            scheduledAt: new Date(),
            items: [{ serviceVariant: { service: { name: 'Express Wash' } } }],
          },
        },
      ]);

      const res = await service.getPartnerReviews('u-partner');
      expect(res.reviewCount).toBe(1);
      expect(res.averageRating).toBe(5);
      expect(res.reviews[0].customerName).toBe('Rahul');
      expect(res.reviews[0].serviceName).toBe('Express Wash');
    });

    it('should return empty list and 0.0 rating if partner has no reviews', async () => {
      prisma.partner.findFirst.mockResolvedValue({ id: 'p1', userId: 'u-partner' });
      prisma.review.findMany.mockResolvedValue([]);

      const res = await service.getPartnerReviews('u-partner');
      expect(res.reviewCount).toBe(0);
      expect(res.averageRating).toBe(0.0);
      expect(res.reviews).toEqual([]);
    });
  });
});
