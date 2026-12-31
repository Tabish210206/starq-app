import {
  Injectable,
  NotFoundException,
  BadRequestException,
  ConflictException,
  ForbiddenException,
} from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { CreateReviewDto } from './dto/create-review.dto';
import { RewardsService } from '../rewards/rewards.service';

@Injectable()
export class ReviewsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly rewardsService?: RewardsService,
  ) {}

  async createReview(userId: string, dto: CreateReviewDto) {
    if (!dto.bookingId) {
      throw new BadRequestException('Booking ID is required');
    }
    if (typeof dto.rating !== 'number' || dto.rating < 1 || dto.rating > 5) {
      throw new BadRequestException('Rating must be an integer between 1 and 5');
    }

    const result = await this.prisma.$transaction(async (tx) => {
      const lockedBooking = await tx.$queryRaw<any[]>`
        SELECT id, "userId", "partnerId", status
        FROM "Booking"
        WHERE id = ${dto.bookingId}
        FOR UPDATE
      `;

      if (!lockedBooking || lockedBooking.length === 0) {
        throw new NotFoundException('Booking not found');
      }

      const booking = lockedBooking[0];

      if (booking.userId !== userId) {
        throw new ForbiddenException('You can only review your own bookings');
      }

      const completedStatuses = ['COMPLETED', 'SERVICE_COMPLETED', 'CUSTOMER_FEEDBACK_PENDING'];
      if (!completedStatuses.includes(booking.status)) {
        throw new BadRequestException('Only completed bookings can be reviewed');
      }

      if (!booking.partnerId) {
        throw new BadRequestException('No service partner is associated with this booking');
      }

      const existingReview = await tx.review.findFirst({
        where: { bookingId: dto.bookingId },
      });
      if (existingReview) {
        throw new ConflictException('This booking has already been reviewed');
      }

      const review = await tx.review.create({
        data: {
          bookingId: dto.bookingId,
          userId,
          rating: Math.round(dto.rating),
          comment: dto.comment?.trim() || null,
        },
      });

      // Recompute partner average rating
      const partnerReviews = await tx.review.findMany({
        where: {
          booking: { partnerId: booking.partnerId },
        },
        select: { rating: true },
      });

      const reviewCount = partnerReviews.length;
      const ratingSum = partnerReviews.reduce((sum, r) => sum + r.rating, 0);
      const averageRating = reviewCount > 0 ? Math.round((ratingSum / reviewCount) * 10) / 10 : 0.0;

      await tx.partner.update({
        where: { id: booking.partnerId },
        data: { rating: averageRating },
      });

      if (tx.booking?.update) {
        await tx.booking.update({
          where: { id: dto.bookingId },
          data: { status: 'COMPLETED' },
        });
      }

      // Credit review reward points exactly once
      if (this.rewardsService) {
        try {
          await this.rewardsService.awardReviewReward(userId, dto.bookingId, review.id);
        } catch (err: any) {
          console.warn('Review reward award error:', err?.message || err);
        }
      }

      return {
        success: true,
        review,
        averageRating,
        reviewCount,
      };
    });

    // The review closes the booking, which is what makes a referral reward due.
    try {
      await this.rewardsService?.awardReferralRewardIfEligible(dto.bookingId);
    } catch (err: any) {
      console.warn('Referral reward check error on review:', err?.message || err);
    }
    return result;
  }

  async getPartnerReviews(partnerIdOrUserId: string) {
    const partner = await this.prisma.partner.findFirst({
      where: {
        OR: [{ id: partnerIdOrUserId }, { userId: partnerIdOrUserId }],
      },
    });

    if (!partner) {
      throw new NotFoundException('Partner profile not found');
    }

    const reviews = await this.prisma.review.findMany({
      where: {
        booking: { partnerId: partner.id },
      },
      include: {
        user: { select: { fullName: true } },
        booking: {
          select: {
            scheduledAt: true,
            items: {
              include: {
                serviceVariant: {
                  include: { service: true },
                },
              },
            },
          },
        },
      },
      orderBy: { createdAt: 'desc' },
    });

    const reviewCount = reviews.length;
    const ratingSum = reviews.reduce((sum, r) => sum + r.rating, 0);
    const averageRating = reviewCount > 0 ? Math.round((ratingSum / reviewCount) * 10) / 10 : 0.0;

    return {
      averageRating,
      reviewCount,
      reviews: reviews.map((r) => {
        const rawName = r.user?.fullName?.trim() || 'Customer';
        const firstName = rawName.split(' ')[0];
        const serviceName =
          r.booking?.items?.[0]?.serviceVariant?.service?.name ?? 'Wash Service';

        return {
          id: r.id,
          bookingId: r.bookingId,
          rating: r.rating,
          comment: r.comment,
          customerName: firstName,
          serviceName,
          createdAt: r.createdAt,
        };
      }),
    };
  }


  async getPendingReviews(userId: string) {
    const completedBookings = await this.prisma.booking.findMany({
      where: {
        userId,
        status: { in: ['COMPLETED', 'SERVICE_COMPLETED', 'CUSTOMER_FEEDBACK_PENDING'] },
        partnerId: { not: null },
        reviews: { none: {} },
      },
      include: {
        partner: {
          include: {
            user: { select: { fullName: true } },
          },
        },
        items: {
          include: {
            serviceVariant: { include: { service: true } },
          },
        },
      },
      orderBy: { scheduledAt: 'desc' },
      take: 20,
    });

    return completedBookings.map((b) => {
      const orderNumber = b.id.length >= 8 ? `STQ-${b.id.substring(0, 8).toUpperCase()}` : `STQ-${b.id.toUpperCase()}`;
      const serviceName = b.items?.[0]?.serviceVariant?.service?.name || 'STARQ Doorstep Wash';
      const partnerName = b.partner?.user?.fullName || 'STARQ Specialist';

      return {
        id: b.id,
        bookingId: b.id,
        orderNumber,
        bookingNumber: orderNumber,
        serviceName,
        partnerId: b.partnerId,
        partnerName,
        scheduledAt: b.scheduledAt ? b.scheduledAt.toISOString() : new Date().toISOString(),
      };
    });
  }

  async getBookingReview(user: { id: string; role?: string }, bookingId: string) {
    const review = await this.prisma.review.findFirst({
      where: {
        bookingId,
        ...(user.role === 'ADMIN' ? {} : { booking: { OR: [{ userId: user.id }, { partner: { userId: user.id } }] } }),
      },
    });
    return {
      isReviewed: !!review,
      review: review || null,
    };
  }
}
