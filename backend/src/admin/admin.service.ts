import { Injectable, NotFoundException, BadRequestException, Logger } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { NotificationsService } from '../notifications/notifications.service';
import { ComplaintsService } from '../complaints/complaints.service';
import { UpdateComplaintDto } from '../complaints/complaints.dto';
import { CreatePartnerDto, UpdatePartnerAdminDto } from './admin.dto';
import { normalizeIndianPhone, phoneLookupVariants } from '../auth/phone.util';
import { generateRandomReferralCode } from '../rewards/referral-code.util';
import * as bcrypt from 'bcryptjs';

export const REQUEST_STATUSES = ['CONFIRMED', 'ASSIGNMENT_PENDING'];
export const ACTIVE_STATUSES = ['PARTNER_ASSIGNED', 'PARTNER_ON_THE_WAY', 'PARTNER_ARRIVED', 'SERVICE_STARTED', 'SERVICE_IN_PROGRESS'];

@Injectable()
export class AdminService {
  private readonly logger = new Logger(AdminService.name);

  constructor(
    private prisma: PrismaService,
    private notificationsService: NotificationsService,
    private complaintsService: ComplaintsService,
  ) {}

  async getStats() {
    const startOfDay = new Date();
    startOfDay.setHours(0, 0, 0, 0);

    const [total, requests, active, completed, pendingPayment, openComplaints, partnersAvailable, partnersTotal, todayRevenue, totalRevenue, todayBookings] =
      await Promise.all([
        this.prisma.booking.count({ where: { status: { notIn: ['DRAFT'] } } }),
        this.prisma.booking.count({ where: { status: { in: REQUEST_STATUSES as any } } }),
        this.prisma.booking.count({ where: { status: { in: ACTIVE_STATUSES as any } } }),
        this.prisma.booking.count({ where: { status: { in: ['SERVICE_COMPLETED', 'COMPLETED'] } } }),
        this.prisma.booking.count({ where: { status: 'PENDING_PAYMENT' } }),
        this.prisma.complaint.count({ where: { status: { in: ['OPEN', 'IN_PROGRESS'] } } }),
        this.prisma.partner.count({ where: { status: 'AVAILABLE', isActive: true } }),
        this.prisma.partner.count(),
        this.prisma.payment.aggregate({ _sum: { amount: true }, where: { status: 'captured', updatedAt: { gte: startOfDay } } }),
        this.prisma.payment.aggregate({ _sum: { amount: true }, where: { status: 'captured' } }),
        this.prisma.booking.count({ where: { createdAt: { gte: startOfDay }, status: { notIn: ['DRAFT'] } } }),
      ]);

    return {
      totalBookings: total,
      todayBookings,
      bookingRequests: requests,
      activeJobs: active,
      completedJobs: completed,
      pendingPayment,
      openComplaints,
      partnersAvailable,
      partnersTotal,
      revenueToday: todayRevenue._sum.amount ?? 0,
      revenueTotal: totalRevenue._sum.amount ?? 0,
    };
  }

  getComplaints(status?: string) {
    return this.complaintsService.listAll(status);
  }

  updateComplaint(id: string, dto: UpdateComplaintDto) {
    return this.complaintsService.update(id, dto);
  }

  async createPartner(dto: CreatePartnerDto) {
    const phone = normalizeIndianPhone(dto.phone);
    if (!phone) throw new BadRequestException('Enter a valid 10-digit Indian mobile number');
    const email = dto.email.trim().toLowerCase();

    const clash = await this.prisma.user.findFirst({
      where: { OR: [{ email }, { phone: { in: phoneLookupVariants(phone) } }] },
    });
    if (clash) throw new BadRequestException('A user with this email or phone already exists');

    const password = await bcrypt.hash(dto.password, 10);
    const user = await this.prisma.user.create({
      data: {
        email,
        phone,
        phoneVerified: false,
        fullName: dto.fullName.trim(),
        password,
        role: 'PARTNER',
        referralCode: generateRandomReferralCode(),
        partnerProfile: {
          create: { serviceArea: dto.serviceArea?.trim() || null, status: 'OFFLINE', isActive: true },
        },
      },
      include: { partnerProfile: true },
    });
    const { password: _pw, ...safe } = user;
    return safe;
  }

  async updatePartner(id: string, dto: UpdatePartnerAdminDto) {
    const partner = await this.prisma.partner.findUnique({ where: { id } });
    if (!partner) throw new NotFoundException('Partner not found');
    return this.prisma.partner.update({
      where: { id },
      data: {
        ...(dto.isActive !== undefined ? { isActive: dto.isActive } : {}),
        ...(dto.status ? { status: dto.status } : {}),
        ...(dto.serviceArea !== undefined ? { serviceArea: dto.serviceArea } : {}),
      },
      include: { user: { select: { id: true, fullName: true, phone: true, email: true } } },
    });
  }

  async getBookings(status?: string, take: number = 50, skip: number = 0) {
    let where: any = { status: { not: 'DRAFT' } };
    if (status === 'requests') where = { status: { in: REQUEST_STATUSES } };
    else if (status === 'active') where = { status: { in: ACTIVE_STATUSES } };
    else if (status === 'completed') where = { status: { in: ['SERVICE_COMPLETED', 'COMPLETED'] } };
    else if (status === 'cancelled') where = { status: { in: ['CANCELLED', 'REFUND_PENDING', 'REFUNDED'] } };
    else if (status) where = { status: status as any };

    return this.prisma.booking.findMany({
      where,
      include: {
        items: { include: { serviceVariant: { include: { service: true } } } },
        addons: { include: { serviceAddon: true } },
        user: { select: { id: true, fullName: true, phone: true, email: true } },
        vehicle: true,
        address: true,
        partner: { include: { user: { select: { id: true, fullName: true, phone: true } } } },
        payments: { select: { id: true, status: true, amount: true, provider: true } },
      },
      orderBy: { createdAt: 'desc' },
      take,
      skip,
    });
  }

  async getBookingDetails(id: string) {
    const booking = await this.prisma.booking.findUnique({
      where: { id },
      include: {
        user: { select: { id: true, fullName: true, phone: true, email: true } },
        vehicle: true,
        items: { include: { serviceVariant: { include: { service: true } } } },
        addons: { include: { serviceAddon: true } },
        address: true,
        partner: { include: { user: { select: { fullName: true, phone: true } } } },
        payments: true,
        history: { orderBy: { createdAt: 'asc' } },
        complaints: { orderBy: { createdAt: 'desc' } },
      },
    });
    if (!booking) throw new NotFoundException('Booking not found');
    return booking;
  }

  async getPartners() {
    return this.prisma.partner.findMany({
      include: {
        user: { select: { id: true, fullName: true, phone: true, email: true } },
        bookings: {
          where: { status: { in: ['PARTNER_ASSIGNED', 'PARTNER_ON_THE_WAY', 'PARTNER_ARRIVED', 'SERVICE_STARTED', 'SERVICE_IN_PROGRESS'] } },
          select: { id: true, status: true },
        },
      },
      orderBy: { createdAt: 'desc' },
    });
  }

  async getPartnerDetails(id: string) {
    const partner = await this.prisma.partner.findUnique({
      where: { id },
      include: {
        user: { select: { id: true, fullName: true, phone: true, email: true } },
        bookings: { orderBy: { createdAt: 'desc' }, take: 10 },
      },
    });
    if (!partner) throw new NotFoundException('Partner not found');
    return partner;
  }

  async manualAssignPartner(bookingId: string, partnerId: string) {
    const booking = await this.prisma.booking.findUnique({ where: { id: bookingId } });
    if (!booking) throw new NotFoundException('Booking not found');
    if (!['CONFIRMED', 'ASSIGNMENT_PENDING'].includes(booking.status)) {
      throw new BadRequestException(`Cannot assign partner to a booking in ${booking.status} state.`);
    }

    const partner = await this.prisma.partner.findUnique({ where: { id: partnerId } });
    if (!partner) throw new NotFoundException('Partner not found');
    if (partner.isActive === false) throw new BadRequestException('Partner account is deactivated.');
    if (partner.status === 'BUSY') throw new BadRequestException('Partner is currently BUSY with another booking.');

    await this.prisma.$transaction([
      this.prisma.booking.update({
        where: { id: booking.id },
        data: { status: 'PARTNER_ASSIGNED', partnerId: partner.id },
      }),
      this.prisma.partner.update({
        where: { id: partner.id },
        data: { status: 'BUSY' },
      }),
      this.prisma.bookingStatusHistory.create({
        data: { bookingId: booking.id, status: 'PARTNER_ASSIGNED' },
      }),
    ]);

    await this.notificationsService.sendNotification(partner.userId, 'New Job Assigned', 'An admin assigned a job to you.', 'PARTNER_ASSIGNED', booking.id);
    await this.notificationsService.sendNotification(booking.userId, 'Partner Assigned', 'A partner has been assigned to your booking.', 'PARTNER_ASSIGNED', booking.id);

    return this.getBookingDetails(booking.id);
  }

  async reassignPartner(bookingId: string, newPartnerId: string) {
    const booking = await this.prisma.booking.findUnique({ where: { id: bookingId } });
    if (!booking) throw new NotFoundException('Booking not found');

    const activeStates = ['PARTNER_ASSIGNED', 'PARTNER_ON_THE_WAY', 'PARTNER_ARRIVED'];
    if (!activeStates.includes(booking.status)) {
      throw new BadRequestException(`Cannot reassign booking in ${booking.status} state.`);
    }

    const newPartner = await this.prisma.partner.findUnique({ where: { id: newPartnerId } });
    if (!newPartner) throw new NotFoundException('New partner not found');
    if (newPartner.status === 'BUSY') throw new BadRequestException('New partner is currently BUSY.');

    const oldPartnerId = booking.partnerId;

    const txs: any[] = [
      this.prisma.booking.update({
        where: { id: booking.id },
        data: { status: 'PARTNER_ASSIGNED', partnerId: newPartner.id },
      }),
      this.prisma.partner.update({
        where: { id: newPartner.id },
        data: { status: 'BUSY' },
      }),
      this.prisma.bookingStatusHistory.create({
        data: { bookingId: booking.id, status: 'PARTNER_ASSIGNED', notes: 'Reassigned by Admin' },
      }),
    ];

    if (oldPartnerId) {
      txs.push(
        this.prisma.partner.update({
          where: { id: oldPartnerId },
          data: { status: 'AVAILABLE' },
        })
      );
    }

    await this.prisma.$transaction(txs);

    await this.notificationsService.sendNotification(newPartner.userId, 'New Job Assigned', 'An admin assigned a job to you.', 'PARTNER_ASSIGNED', booking.id);
    await this.notificationsService.sendNotification(booking.userId, 'Partner Assigned', 'A new partner has been assigned to your booking.', 'PARTNER_ASSIGNED', booking.id);
    
    if (oldPartnerId) {
      const oldPartner = await this.prisma.partner.findUnique({ where: { id: oldPartnerId } });
      if (oldPartner) {
        await this.notificationsService.sendNotification(oldPartner.userId, 'Job Reassigned', 'A job assigned to you was reassigned.', 'BOOKING_CANCELLED', booking.id);
      }
    }

    return this.getBookingDetails(booking.id);
  }

  async cancelBooking(bookingId: string) {
    const booking = await this.prisma.booking.findUnique({
      where: { id: bookingId },
      include: { payments: true },
    });
    if (!booking) throw new NotFoundException('Booking not found');

    const uncancelable = ['SERVICE_STARTED', 'SERVICE_IN_PROGRESS', 'SERVICE_COMPLETED', 'COMPLETED', 'CANCELLED', 'REFUNDED'];
    if (uncancelable.includes(booking.status)) {
      throw new BadRequestException(`Cannot cancel booking in ${booking.status} state.`);
    }

    const hasSuccessfulPayment = booking.payments.some((p) => p.status === 'captured');
    const newStatus = hasSuccessfulPayment ? 'REFUND_PENDING' : 'CANCELLED';

    const txs: any[] = [
      this.prisma.booking.update({
        where: { id: booking.id },
        data: { status: newStatus },
      }),
      this.prisma.bookingStatusHistory.create({
        data: { bookingId: booking.id, status: newStatus, notes: 'Cancelled by Admin' },
      }),
    ];

    if (booking.partnerId) {
      txs.push(
        this.prisma.partner.update({
          where: { id: booking.partnerId },
          data: { status: 'AVAILABLE' },
        })
      );
    }

    await this.prisma.$transaction(txs);

    await this.notificationsService.sendNotification(booking.userId, 'Booking Cancelled', `Your booking has been ${newStatus.replace('_', ' ').toLowerCase()}.`, newStatus, booking.id);

    if (booking.partnerId) {
      const partner = await this.prisma.partner.findUnique({ where: { id: booking.partnerId } });
      if (partner) {
        await this.notificationsService.sendNotification(partner.userId, 'Job Cancelled', 'An assigned job was cancelled.', 'BOOKING_CANCELLED', booking.id);
      }
    }

    return this.getBookingDetails(booking.id);
  }
}
