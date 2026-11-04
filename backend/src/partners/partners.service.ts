import { Injectable, NotFoundException, BadRequestException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { PartnerStatus } from '@prisma/client';
import { RewardsService } from '../rewards/rewards.service';
import { NotificationsService } from '../notifications/notifications.service';

@Injectable()
export class PartnersService {
  constructor(
    private prisma: PrismaService,
    private rewardsService: RewardsService,
    private notifications: NotificationsService,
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
      this.prisma.booking.update({ where: { id: booking.id }, data: { status: 'ASSIGNMENT_PENDING', partnerId: null } }),
      this.prisma.partner.update({ where: { id: partner.id }, data: { status: 'AVAILABLE' } }),
      this.prisma.bookingStatusHistory.create({ data: { bookingId: booking.id, status: 'ASSIGNMENT_PENDING', notes: note } }),
    ]);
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

    return this.prisma.booking.findMany({
      where: { partnerId: partner.id },
      include: {
        address: true,
        vehicle: true,
        items: { include: { serviceVariant: { include: { service: true } } } },
        addons: { include: { serviceAddon: true } },
        user: { select: { fullName: true, phone: true } },
      },
      orderBy: { scheduledAt: 'asc' },
      take: 100,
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

    const updated = await this.prisma.booking.update({
      where: { id: bookingId },
      data: { status },
    });
    
    await this.prisma.bookingStatusHistory.create({
        data: {
            bookingId: booking.id,
            status: status
        }
    });
    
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

    // Free the partner as soon as the wash is done (SERVICE_COMPLETED); previously the partner
    // stayed BUSY forever because nothing ever moved the booking on to COMPLETED.
    if (status === 'SERVICE_COMPLETED') {
      await this.prisma.partner.update({
        where: { id: partner.id },
        data: { status: 'AVAILABLE', totalCompletedJobs: { increment: 1 } },
      });
    } else if (status === 'COMPLETED' || status === 'CANCELLED') {
      await this.prisma.partner.update({
        where: { id: partner.id },
        data: { status: 'AVAILABLE' },
      });
    }

    if (status === 'SERVICE_COMPLETED' || status === 'COMPLETED') {
      try {
        await this.rewardsService.awardReferralRewardIfEligible(booking.id);
      } catch (err: any) {
        console.warn('Referral reward check error on booking completion:', err?.message || err);
      }
    }

    return updated;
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
}
