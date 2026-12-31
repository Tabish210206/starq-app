import { Injectable, NotFoundException, BadRequestException, ConflictException, Logger, Optional } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { NotificationsService } from '../notifications/notifications.service';
import { ComplaintsService } from '../complaints/complaints.service';
import { UpdateComplaintDto } from '../complaints/complaints.dto';
import { CreatePartnerDto, UpdatePartnerAdminDto } from './admin.dto';
import { normalizeIndianPhone, phoneLookupVariants } from '../auth/phone.util';
import { generateRandomReferralCode } from '../rewards/referral-code.util';
import { ApplicationStatus, BookingStatus, Role } from '@prisma/client';
import { PrivateStorageService } from '../storage/private-storage.service';
import * as bcrypt from 'bcryptjs';
import { calculatePriority, startOfIstDay } from '../common/time.util';
import { adminActions, bookingPaymentStatus, unpaidStatuses } from '../bookings/booking-payment-view';
import {
  BLOCKING_SCHEDULE_STATUSES, findScheduleConflict, getSchedulingBufferMinutes, releasePartner, servesArea,
} from '../assignments/scheduling';
import { bookingNumber, notifyCustomer, notifyPartner, partnerEarningPaise, slotText } from '../notifications/booking-events';
import { RewardsService } from '../rewards/rewards.service';
import { lockBooking } from '../bookings/booking-lock';
import { razorpayClient } from '../payments/razorpay.config';


export const REQUEST_STATUSES = ['CONFIRMED', 'ASSIGNMENT_PENDING'];
export const ACTIVE_STATUSES = ['PARTNER_ASSIGNED', 'PARTNER_ON_THE_WAY', 'PARTNER_ARRIVED', 'SERVICE_STARTED', 'SERVICE_IN_PROGRESS'];
@Injectable()
export class AdminService {
  private readonly logger = new Logger(AdminService.name);

  constructor(
    private prisma: PrismaService,
    private notificationsService: NotificationsService,
    @Optional() private complaintsService?: ComplaintsService,
    @Optional() private storageService?: PrivateStorageService,
    @Optional() private rewardsService?: RewardsService,
  ) {}

  async getStats() {
    const startOfDay = startOfIstDay();
    // Extra or mismatched charges are owed back to the customer, so they are not revenue.
    const earned = { status: 'captured', reconciliationReason: null, booking: { status: { not: 'REFUND_PENDING' as const } } };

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
        this.prisma.payment.aggregate({ _sum: { amount: true }, where: { ...earned, createdAt: { gte: startOfDay } } }),
        this.prisma.payment.aggregate({ _sum: { amount: true }, where: earned }),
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

  /**
   * Alert when an unassigned booking is on the calendar day before its scheduled service date (IST),
   * or today/overdue.
   */
  async getUnassignedAlerts() {
    const unassigned = await this.prisma.booking.findMany({
      where: {
        status: { in: REQUEST_STATUSES as any },
        partnerId: null,
      },
      include: {
        user: { select: { id: true, fullName: true, phone: true } },
        items: { include: { serviceVariant: { include: { service: true } } } },
      },
      orderBy: { scheduledAt: 'asc' },
    });

    const now = new Date();
    const toISTDateString = (date: Date) => {
      const istTime = new Date(date.getTime() + 5.5 * 60 * 60 * 1000);
      return istTime.toISOString().substring(0, 10);
    };

    const overdue: any[] = [];
    const red: any[] = [];
    const yellow: any[] = [];
    const green: any[] = [];

    for (const b of unassigned) {
      const scheduled = new Date(b.scheduledAt);
      const scheduledIST = toISTDateString(scheduled);
      const priorityInfo = calculatePriority(scheduled, now.getTime());

      const alertItem = {
        id: b.id,
        orderNumber: (b as any).bookingNumber || `STQ-${b.id.substring(0, 8).toUpperCase()}`,
        customerName: b.user?.fullName || 'Customer',
        customerPhone: b.user?.phone || '',
        serviceName: b.items?.[0]?.serviceVariant?.service?.name || 'Wash Service',
        scheduledAt: b.scheduledAt.toISOString(),
        scheduledDateIST: scheduledIST,
        priority: priorityInfo.category,
        diffHours: priorityInfo.diffHours,
        timeRemaining: priorityInfo.timeRemainingText,
        isOverdue: priorityInfo.category === 'OVERDUE',
      };

      if (priorityInfo.category === 'OVERDUE') {
        overdue.push(alertItem);
      } else if (priorityInfo.category === 'RED') {
        red.push(alertItem);
      } else if (priorityInfo.category === 'YELLOW') {
        yellow.push(alertItem);
      } else {
        green.push(alertItem);
      }
    }

    return {
      count: overdue.length + red.length + yellow.length + green.length,
      counts: {
        overdue: overdue.length,
        red: red.length,
        yellow: yellow.length,
        green: green.length,
        total: overdue.length + red.length + yellow.length + green.length,
      },
      overdue,
      red,
      yellow,
      green,
      alerts: [...overdue, ...red, ...yellow, ...green],
    };
  }

  async getBookings(status?: string, take: number = 50, skip: number = 0) {
    let where: any = { status: { not: 'DRAFT' } };
    if (status === 'requests') where = { status: { in: REQUEST_STATUSES } };
    else if (status === 'active') where = { status: { in: ACTIVE_STATUSES } };
    else if (status === 'completed') where = { status: { in: ['SERVICE_COMPLETED', 'CUSTOMER_FEEDBACK_PENDING', 'COMPLETED'] } };
    else if (status === 'cancelled') where = { status: { in: ['CANCELLED', 'REFUND_PENDING', 'REFUNDED'] } };
    else if (status === 'payment-review') where = { OR: [
      { status: 'REFUND_PENDING' },
      { status: { in: [...unpaidStatuses, 'CANCELLED'] }, payments: { some: { status: 'captured' } } },
      { paymentReviewReason: { not: null } },
      { orderCreationStartedAt: { lte: new Date(Date.now() - 120_000) }, payments: { none: {} } },
      { payments: { some: { status: 'captured', reconciliationReason: { not: null } } } },
    ] };
    else if (status) where = { status: status as any };

    const bookings = await this.prisma.booking.findMany({
      where,
      include: {
        items: { include: { serviceVariant: { include: { service: true } } } },
        addons: { include: { serviceAddon: true } },
        user: { select: { id: true, fullName: true, phone: true, email: true } },
        vehicle: true,
        address: true,
        partner: { include: { user: { select: { id: true, fullName: true, phone: true } } } },
        payments: { select: {
          id: true, status: true, amount: true, amountPaise: true, capturedAmountPaise: true, provider: true, reconciliationReason: true,
        } },
      },
      orderBy: status === 'requests' ? { scheduledAt: 'asc' } : { createdAt: 'desc' },
      take: Math.min(Math.max(Number.isInteger(take) ? take : 50, 1), 200),
      skip: Math.max(Number.isInteger(skip) ? skip : 0, 0),
    });
    return bookings.map((b) => ({
      ...b,
      paymentStatus: bookingPaymentStatus(b),
      adminActions: adminActions(b),
      orderNumber: (b as any).bookingNumber || `STQ-${b.id.substring(0, 8).toUpperCase()}`,
      bookingNumber: (b as any).bookingNumber || `STQ-${b.id.substring(0, 8).toUpperCase()}`,
    }));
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
    return {
      ...booking,
      paymentStatus: bookingPaymentStatus({ ...booking, payments: booking.payments ?? [] }),
      adminActions: adminActions(booking),
      orderNumber: (booking as any).bookingNumber || `STQ-${booking.id.substring(0, 8).toUpperCase()}`,
      bookingNumber: (booking as any).bookingNumber || `STQ-${booking.id.substring(0, 8).toUpperCase()}`,
    };
  }

  async getPartners(bookingId?: string) {
    let targetBooking: any = null;
    const bufferMins = getSchedulingBufferMinutes();

    if (bookingId) {
      targetBooking = await this.prisma.booking.findUnique({
        where: { id: bookingId },
        include: { address: true, items: { include: { serviceVariant: true } } },
      });
      if (!targetBooking) throw new NotFoundException('Booking not found');
    }

    const partners = await this.prisma.partner.findMany({
      include: {
        user: {
          select: {
            id: true,
            fullName: true,
            phone: true,
            email: true,
            partnerApplication: {
              select: { id: true, status: true },
            },
          },
        },
        bookings: {
          where: {
            status: { in: BLOCKING_SCHEDULE_STATUSES as any },
          },
          include: {
            items: {
              include: { serviceVariant: true },
            },
          },
          orderBy: { scheduledAt: 'asc' },
        },
      },
      orderBy: { createdAt: 'desc' },
    });

    const listed = partners.map((p) => {
      let isAvailableForSlot = true;
      let conflictReason: string | null = null;

      if (!p.isActive) {
        isAvailableForSlot = false;
        conflictReason = 'Partner account deactivated';
      } else if (p.user?.partnerApplication && p.user.partnerApplication.status !== 'APPROVED') {
        isAvailableForSlot = false;
        conflictReason = `Partner application is ${p.user.partnerApplication.status.replace(/_/g, ' ').toLowerCase()}`;
      } else if (targetBooking) {
        const conflict = findScheduleConflict(targetBooking, p.bookings, bufferMins);
        if (conflict) {
          isAvailableForSlot = false;
          conflictReason = `Busy with ${bookingNumber(conflict.booking.id)}, ${slotText(new Date(conflict.startMs))} to ${slotText(new Date(conflict.endMs))}`;
        }
      }

      return {
        ...p,
        isAvailableForSlot,
        conflictReason,
        coversArea: servesArea(p.serviceArea, targetBooking?.address),
        isCurrentPartner: !!targetBooking && targetBooking.partnerId === p.id,
      };
    });
    if (!targetBooking) return listed;
    // Partners who are free, nearby and online come first.
    const rank = (p: (typeof listed)[number]) =>
      (p.isAvailableForSlot ? 4 : 0) + (p.coversArea ? 2 : 0) + (p.status !== 'OFFLINE' ? 1 : 0);
    return listed.sort((a, b) => rank(b) - rank(a));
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

  private assertNoScheduleConflict(
    targetBooking: Parameters<typeof findScheduleConflict>[0],
    existingBookings: Parameters<typeof findScheduleConflict>[1],
    bufferMins: number,
  ) {
    const conflict = findScheduleConflict(targetBooking, existingBookings, bufferMins);
    if (conflict) {
      throw new ConflictException(
        `Partner already has booking ${bookingNumber(conflict.booking.id)} from ${slotText(new Date(conflict.startMs))} to ` +
        `${slotText(new Date(conflict.endMs))} (including ${bufferMins} min travel time). Choose another partner or time.`,
      );
    }
  }

  async manualAssignPartner(bookingId: string, partnerId: string) {
    const bufferMins = getSchedulingBufferMinutes();

    const { booking, partnerUserId, eventId } = await this.prisma.$transaction(async (tx) => {
      await lockBooking(tx, bookingId);
      // 1. Concurrency guard: Row lock on partner row to serialize concurrent assignments to this partner
      if (typeof tx.$queryRaw === 'function') {
        try {
          await tx.$queryRaw`SELECT id FROM "Partner" WHERE id = ${partnerId} FOR UPDATE`;
        } catch (e) {
          this.logger.debug?.(`Row lock skipped or unsupported: ${e}`);
        }
      }

      // 2. Fetch booking with items & variants
      const booking = await tx.booking.findUnique({
        where: { id: bookingId },
        include: {
          items: {
            include: { serviceVariant: true },
          },
        },
      });
      if (!booking) throw new NotFoundException('Booking not found');
      if (!['CONFIRMED', 'ASSIGNMENT_PENDING'].includes(booking.status)) {
        throw new BadRequestException(`Cannot assign partner to a booking in ${booking.status} state.`);
      }
      if (new Date(booking.scheduledAt).getTime() <= Date.now()) {
        throw new BadRequestException('Cannot assign a partner to a booking whose scheduled start time has already passed. Reschedule it first.');
      }

      // 3. Fetch partner with user and application
      const partner = await tx.partner.findUnique({
        where: { id: partnerId },
        include: {
          user: {
            include: { partnerApplication: true },
          },
        },
      });
      if (!partner) throw new NotFoundException('Partner not found');
      if (partner.isActive === false) throw new BadRequestException('Partner account is deactivated.');
      if (partner.user?.partnerApplication && partner.user.partnerApplication.status !== 'APPROVED') {
        throw new BadRequestException('Partner application is not approved.');
      }

      // 4. Query active bookings assigned to this partner (excluding current booking)
      const existingBookings = await tx.booking.findMany({
        where: {
          partnerId: partner.id,
          id: { not: bookingId },
          status: { in: BLOCKING_SCHEDULE_STATUSES as any },
        },
        include: {
          items: {
            include: { serviceVariant: true },
          },
        },
      });

      // 5. Assert no schedule conflicts
      this.assertNoScheduleConflict(booking, existingBookings, bufferMins);

      // 6. Update booking & history
      await tx.booking.update({
        where: { id: booking.id },
        data: { status: 'PARTNER_ASSIGNED', partnerId: partner.id },
      });

      // Synchronize partner operational status if currently online
      if (partner.status !== 'OFFLINE') {
        await tx.partner.update({
          where: { id: partner.id },
          data: { status: 'BUSY' },
        });
      }

      const event = await tx.bookingStatusHistory.create({
        data: { bookingId: booking.id, status: 'PARTNER_ASSIGNED', notes: 'Manually assigned by Admin' },
      });

      return { booking, partnerUserId: partner.userId, eventId: event.id };
    });

    await notifyPartner(this.notificationsService, partnerUserId, booking, 'JOB_ASSIGNED', eventId);
    await notifyCustomer(this.notificationsService, booking, { type: 'PARTNER_ASSIGNED', eventId });

    return this.getBookingDetails(bookingId);
  }

  async reassignPartner(bookingId: string, newPartnerId: string) {
    const bufferMins = getSchedulingBufferMinutes();

    const { booking, partnerUserId, oldPartnerUserId, eventId } = await this.prisma.$transaction(async (tx) => {
      await lockBooking(tx, bookingId);
      // 1. Concurrency guard: Row lock on new partner
      if (typeof tx.$queryRaw === 'function') {
        try {
          await tx.$queryRaw`SELECT id FROM "Partner" WHERE id = ${newPartnerId} FOR UPDATE`;
        } catch (e) {
          this.logger.debug?.(`Row lock skipped or unsupported: ${e}`);
        }
      }

      // 2. Fetch booking with items & variants
      const booking = await tx.booking.findUnique({
        where: { id: bookingId },
        include: { partner: { select: { userId: true } }, items: { include: { serviceVariant: true } } },
      });
      if (!booking) throw new NotFoundException('Booking not found');

      const activeStates = ['PARTNER_ASSIGNED', 'PARTNER_ON_THE_WAY', 'PARTNER_ARRIVED'];
      if (!activeStates.includes(booking.status)) {
        throw new BadRequestException(`Cannot reassign booking in ${booking.status} state.`);
      }
      if (booking.partnerId === newPartnerId) {
        throw new BadRequestException('This partner already has the job. Choose a different partner.');
      }

      // 3. Fetch new partner with user and application
      const newPartner = await tx.partner.findUnique({
        where: { id: newPartnerId },
        include: {
          user: {
            include: { partnerApplication: true },
          },
        },
      });
      if (!newPartner) throw new NotFoundException('New partner not found');
      if (newPartner.isActive === false) throw new BadRequestException('New partner is deactivated.');
      if (newPartner.user?.partnerApplication && newPartner.user.partnerApplication.status !== 'APPROVED') {
        throw new BadRequestException('New partner application is not approved.');
      }

      // 4. Query active bookings assigned to new partner (excluding current booking being reassigned!)
      const existingBookings = await tx.booking.findMany({
        where: {
          partnerId: newPartner.id,
          id: { not: bookingId },
          status: { in: BLOCKING_SCHEDULE_STATUSES as any },
        },
        include: {
          items: {
            include: { serviceVariant: true },
          },
        },
      });

      // 5. Assert no schedule conflicts for new partner
      this.assertNoScheduleConflict(booking, existingBookings, bufferMins);

      const oldPartnerId = booking.partnerId;

      // 6. Update booking & history
      await tx.booking.update({
        where: { id: booking.id },
        data: { status: 'PARTNER_ASSIGNED', partnerId: newPartner.id },
      });

      if (newPartner.status !== 'OFFLINE') {
        await tx.partner.update({
          where: { id: newPartner.id },
          data: { status: 'BUSY' },
        });
      }

      const event = await tx.bookingStatusHistory.create({
        data: { bookingId: booking.id, status: 'PARTNER_ASSIGNED', notes: 'Reassigned by Admin' },
      });

      if (oldPartnerId) await releasePartner(tx, oldPartnerId, booking.id);
      return { booking, partnerUserId: newPartner.userId, oldPartnerUserId: booking.partner?.userId, eventId: event.id };
    });

    await notifyPartner(this.notificationsService, partnerUserId, booking, 'JOB_ASSIGNED', eventId);
    await notifyCustomer(this.notificationsService, booking, { type: 'PARTNER_ASSIGNED', eventId });
    if (oldPartnerUserId) {
      await notifyPartner(this.notificationsService, oldPartnerUserId, booking, 'JOB_REMOVED', eventId);
    }

    return this.getBookingDetails(bookingId);
  }

  /** Moves a booking that has not started. A partner already on the job keeps it, if they are free then. */
  async rescheduleBooking(bookingId: string, scheduledAt: string) {
    const when = new Date(scheduledAt);
    if (typeof scheduledAt !== 'string' || isNaN(when.getTime())) throw new BadRequestException('Choose a valid date and time');
    if (when.getTime() <= Date.now()) throw new BadRequestException('Choose a time in the future');

    const { booking, eventId } = await this.prisma.$transaction(async (tx) => {
      await lockBooking(tx, bookingId);
      const booking = await tx.booking.findUnique({
        where: { id: bookingId },
        include: { partner: { select: { userId: true } }, items: { include: { serviceVariant: true } } },
      });
      if (!booking) throw new NotFoundException('Booking not found');
      if (![...REQUEST_STATUSES, 'PARTNER_ASSIGNED'].includes(booking.status)) {
        throw new BadRequestException(`Cannot reschedule a booking in ${booking.status} state.`);
      }
      if (booking.partnerId) {
        await tx.$queryRaw`SELECT id FROM "Partner" WHERE id = ${booking.partnerId} FOR UPDATE`;
        const jobs = await tx.booking.findMany({
          where: { partnerId: booking.partnerId, id: { not: bookingId }, status: { in: BLOCKING_SCHEDULE_STATUSES } },
          include: { items: { include: { serviceVariant: true } } },
        });
        this.assertNoScheduleConflict({ ...booking, scheduledAt: when }, jobs, getSchedulingBufferMinutes());
      }
      await tx.booking.update({ where: { id: bookingId }, data: { scheduledAt: when } });
      const event = await tx.bookingStatusHistory.create({
        data: { bookingId, status: booking.status, notes: `Rescheduled by Admin to ${slotText(when)}` },
      });
      return { booking: { ...booking, scheduledAt: when }, eventId: event.id };
    });

    await notifyCustomer(this.notificationsService, booking, { type: 'RESCHEDULED', eventId });
    if (booking.partner) {
      await notifyPartner(this.notificationsService, booking.partner.userId, booking, 'JOB_RESCHEDULED', eventId);
    }
    return this.getBookingDetails(bookingId);
  }

  /**
   * Finishes a job the partner could not finish in their app, or closes a finished one.
   * The admin takes responsibility here, so the two-photo rule does not apply.
   */
  async completeBooking(bookingId: string) {
    const { booking, status, eventId } = await this.prisma.$transaction(async (tx) => {
      await lockBooking(tx, bookingId);
      const booking = await tx.booking.findUnique({
        where: { id: bookingId }, include: { partner: { select: { userId: true } } },
      });
      if (!booking) throw new NotFoundException('Booking not found');
      const finishing = ['PARTNER_ARRIVED', 'SERVICE_STARTED', 'SERVICE_IN_PROGRESS'].includes(booking.status);
      if (!finishing && !['SERVICE_COMPLETED', 'CUSTOMER_FEEDBACK_PENDING'].includes(booking.status)) {
        throw new BadRequestException(`Cannot complete a booking in ${booking.status} state.`);
      }
      const status: BookingStatus = finishing ? 'SERVICE_COMPLETED' : 'COMPLETED';
      await tx.booking.update({ where: { id: bookingId }, data: { status } });
      const event = await tx.bookingStatusHistory.create({
        data: { bookingId, status, notes: finishing ? 'Marked complete by Admin' : 'Closed by Admin' },
      });
      if (finishing && booking.partnerId) {
        await tx.partner.update({ where: { id: booking.partnerId }, data: { totalCompletedJobs: { increment: 1 } } });
        await releasePartner(tx, booking.partnerId, bookingId);
      }
      return { booking, status, eventId: event.id };
    });

    if (status === 'SERVICE_COMPLETED') {
      await notifyCustomer(this.notificationsService, booking, { type: 'SERVICE_COMPLETED', eventId });
      if (booking.partner) {
        await notifyPartner(this.notificationsService, booking.partner.userId, booking, 'JOB_COMPLETED', 'once', partnerEarningPaise(booking.totalAmount));
      }
    }
    try {
      await this.rewardsService?.awardBookingCompletionPoints(bookingId);
      await this.rewardsService?.awardReferralRewardIfEligible(bookingId);
    } catch (error) {
      this.logger.warn(`Rewards were not added for booking ${bookingId}: ${error}`);
    }
    return this.getBookingDetails(bookingId);
  }

  async cancelBooking(bookingId: string) {
    const { booking, newStatus, eventId } = await this.prisma.$transaction(async (tx) => {
      await lockBooking(tx, bookingId);
      const booking = await tx.booking.findUnique({
        where: { id: bookingId }, include: { payments: true, partner: { select: { userId: true } } },
      });
      if (!booking) throw new NotFoundException('Booking not found');

      const uncancelable = ['SERVICE_STARTED', 'SERVICE_IN_PROGRESS', 'SERVICE_COMPLETED',
        'CUSTOMER_FEEDBACK_PENDING', 'COMPLETED', 'CANCELLED', 'REFUND_PENDING', 'REFUNDED'];
      if (uncancelable.includes(booking.status)) {
        throw new BadRequestException(`Cannot cancel booking in ${booking.status} state.`);
      }

      const newStatus = booking.payments.some((p) => p.status === 'captured') ? 'REFUND_PENDING' as const : 'CANCELLED' as const;
      await tx.booking.update({ where: { id: booking.id }, data: { status: newStatus } });
      const event = await tx.bookingStatusHistory.create({
        data: { bookingId: booking.id, status: newStatus, notes: 'Cancelled by Admin' },
      });
      if (booking.partnerId) await releasePartner(tx, booking.partnerId, booking.id);
      return { booking, newStatus, eventId: event.id };
    });

    await this.rewardsService?.refundBookingPoints(booking.userId, booking.id)
      .catch((error: unknown) => this.logger.warn(`Points were not returned for booking ${booking.id}: ${error}`));
    const amountPaise = booking.payments.filter((p) => p.status === 'captured')
      .reduce((sum, p) => sum + (p.capturedAmountPaise ?? p.amountPaise), 0);
    await notifyCustomer(this.notificationsService, booking,
      newStatus === 'REFUND_PENDING' ? { type: newStatus, eventId, amountPaise } : { type: newStatus, eventId });
    if (booking.partner) {
      await notifyPartner(this.notificationsService, booking.partner.userId, booking, 'JOB_CANCELLED', eventId);
    }

    return this.getBookingDetails(booking.id);
  }

  async completeRefund(bookingId: string, paymentId: string, refundId: string, adminId: string) {
    if (typeof refundId !== 'string' || !/^rfnd_[A-Za-z0-9]+$/.test(refundId) || refundId.length > 64) {
      throw new BadRequestException('A valid Razorpay refund ID is required');
    }
    const payment = await this.prisma.payment.findFirst({ where: { id: paymentId, bookingId }, include: { booking: true } });
    if (!payment) throw new NotFoundException('Booking payment not found');
    if (payment.providerRefundId === refundId) return this.getBookingDetails(bookingId);
    const refundEligible = (p: { status: string; reconciliationReason: string | null }, status: BookingStatus) =>
      p.status === 'captured' && (['REFUND_PENDING', 'CANCELLED'].includes(status) || unpaidStatuses.includes(status) || !!p.reconciliationReason);
    if (!refundEligible(payment, payment.booking.status) || !payment.providerPaymentId || !payment.providerOrderId) {
      throw new ConflictException('This payment is not awaiting a refund');
    }
    const client = razorpayClient();
    if (!client) throw new BadRequestException('Razorpay is not configured on the server');
    // The capture amount comes from Razorpay, never from the booking's expected charge.
    let charge: Record<string, unknown>;
    let refund: Record<string, unknown>;
    try {
      const [fetchedCharge, fetchedRefund] = await Promise.all([
        client.payments.fetch(payment.providerPaymentId),
        client.payments.fetchRefund(payment.providerPaymentId, refundId),
      ]);
      charge = fetchedCharge && typeof fetchedCharge === 'object' ? fetchedCharge as Record<string, unknown> : {};
      refund = fetchedRefund && typeof fetchedRefund === 'object' ? fetchedRefund as Record<string, unknown> : {};
    } catch {
      throw new BadRequestException('Could not verify this refund with Razorpay. Check the refund ID and retry.');
    }
    const capturedPaise = charge.amount;
    if (charge.id !== payment.providerPaymentId || charge.order_id !== payment.providerOrderId ||
        typeof capturedPaise !== 'number' || !Number.isSafeInteger(capturedPaise) || capturedPaise <= 0 ||
        charge.currency !== payment.currency || charge.status !== 'refunded' || charge.amount_refunded !== capturedPaise ||
        (payment.capturedAmountPaise !== null && payment.capturedAmountPaise !== capturedPaise)) {
      throw new BadRequestException('Razorpay must show this payment as fully refunded');
    }
    if (refund.id !== refundId || refund.status !== 'processed' || refund.payment_id !== payment.providerPaymentId ||
        refund.amount !== capturedPaise || refund.currency !== payment.currency) {
      throw new BadRequestException('Razorpay must show a processed full refund for this payment');
    }

    const updated = await this.prisma.$transaction(async (tx) => {
      await lockBooking(tx, bookingId);
      const booking = await tx.booking.findUniqueOrThrow({ where: { id: bookingId }, include: { payments: true } });
      const current = booking.payments.find((p) => p.id === paymentId);
      if (!current) throw new NotFoundException('Booking payment not found');
      if (current.providerRefundId === refundId) return false;
      if (!refundEligible(current, booking.status)) throw new ConflictException('This payment is not awaiting a refund');
      if (current.providerPaymentId !== payment.providerPaymentId || current.providerOrderId !== payment.providerOrderId ||
          (current.capturedAmountPaise !== null && current.capturedAmountPaise !== capturedPaise)) {
        throw new ConflictException('This payment changed while the refund was being verified. Retry.');
      }
      if (await tx.payment.findUnique({ where: { providerRefundId: refundId }, select: { id: true } })) {
        throw new ConflictException('This refund ID is already recorded on another payment');
      }
      await tx.payment.update({
        where: { id: paymentId },
        data: {
          status: 'refunded', providerRefundId: refundId, refundedAt: new Date(), refundedById: adminId,
          capturedAmountPaise: capturedPaise,
        },
      });
      const fullyRefunded = !booking.payments.some((p) => p.id !== paymentId && p.status === 'captured');
      const status = fullyRefunded && (unpaidStatuses.includes(booking.status) || ['REFUND_PENDING', 'CANCELLED'].includes(booking.status)) ? 'REFUNDED' : booking.status;
      if (status !== booking.status) await tx.booking.update({ where: { id: bookingId }, data: { status } });
      await tx.bookingStatusHistory.create({ data: { bookingId, status, notes: 'Refund processed' } });
      return true;
    });

    if (updated) {
      await notifyCustomer(this.notificationsService, payment.booking, { type: 'REFUNDED', paymentId, amountPaise: capturedPaise });
    }
    return this.getBookingDetails(bookingId);
  }

  // ==========================================
  // PARTNER APPLICATION VERIFICATION METHODS
  // ==========================================

  async getPartnerApplications(status?: ApplicationStatus) {
    return this.prisma.partnerApplication.findMany({
      where: status ? { status } : undefined,
      include: {
        user: { select: { id: true, fullName: true, phone: true, email: true } },
        reviewedBy: { select: { id: true, fullName: true, email: true } },
      },
      orderBy: { createdAt: 'desc' },
    });
  }

  async getPartnerApplicationDetails(id: string) {
    const application = await this.prisma.partnerApplication.findUnique({
      where: { id },
      include: {
        user: { select: { id: true, fullName: true, phone: true, email: true, roles: true, role: true } },
        reviewedBy: { select: { id: true, fullName: true, email: true } },
      },
    });
    if (!application) throw new NotFoundException('Partner application not found');
    return application;
  }

  async getPartnerApplicationDocument(id: string, type: 'photo' | 'id-proof'): Promise<{ filePath: string; mimeType: string }> {
    const application = await this.prisma.partnerApplication.findUnique({ where: { id } });
    if (!application) throw new NotFoundException('Partner application not found');

    if (!this.storageService) {
      throw new BadRequestException('Storage service is not available');
    }

    const storedFilename = type === 'photo' ? application.profilePhotoPath : application.idDocumentPath;
    const filePath = this.storageService.getPrivateFilePath(storedFilename);

    const ext = storedFilename.toLowerCase();
    let mimeType = 'application/octet-stream';
    if (ext.endsWith('.jpg') || ext.endsWith('.jpeg')) mimeType = 'image/jpeg';
    else if (ext.endsWith('.png')) mimeType = 'image/png';
    else if (ext.endsWith('.pdf')) mimeType = 'application/pdf';

    return { filePath, mimeType };
  }

  async approvePartnerApplication(applicationId: string, adminUserId: string) {
    const application = await this.prisma.partnerApplication.findUnique({
      where: { id: applicationId },
      include: { user: true },
    });
    if (!application) throw new NotFoundException('Partner application not found');

    if (application.userId === adminUserId) {
      throw new BadRequestException('Admins cannot approve their own application');
    }

    if (application.status === 'APPROVED') {
      const existingPartner = await this.prisma.partner.findUnique({
        where: { userId: application.userId },
      });
      const currentRoles = Array.isArray(application.user.roles)
        ? application.user.roles
        : [application.user.role];
      if (existingPartner && currentRoles.includes('PARTNER')) {
        return application;
      }
      // If manually marked APPROVED but missing Partner record or PARTNER role, continue below to reconcile
    }

    if (!application.profilePhotoPath || !application.idDocumentPath) {
      throw new BadRequestException(
        'Cannot approve application: mandatory documents (profile photo and ID proof) are missing or not provided',
      );
    }

    if (this.storageService) {
      try {
        this.storageService.getPrivateFilePath(application.profilePhotoPath);
        this.storageService.getPrivateFilePath(application.idDocumentPath);
      } catch (err) {
        throw new BadRequestException(
          'Cannot approve application: mandatory documents (profile photo and ID proof) are missing or inaccessible',
        );
      }
    }

    const existingRoles = Array.isArray(application.user.roles) ? application.user.roles : [application.user.role];
    const updatedRoles = Array.from(new Set([...existingRoles, 'PARTNER']));

    // Transactional approval: update application, update user roles, and activate Partner model
    const [updatedApp] = await this.prisma.$transaction([
      this.prisma.partnerApplication.update({
        where: { id: applicationId },
        data: {
          status: 'APPROVED',
          rejectionReason: null,
          reviewedAt: new Date(),
          reviewedById: adminUserId,
        },
      }),
      this.prisma.user.update({
        where: { id: application.userId },
        data: {
          roles: updatedRoles as any,
          role: 'PARTNER',
        },
      }),
      this.prisma.partner.upsert({
        where: { userId: application.userId },
        create: {
          userId: application.userId,
          isActive: true,
          status: 'OFFLINE',
          serviceArea: application.city,
        },
        update: {
          isActive: true,
          serviceArea: application.city,
        },
      }),
    ]);

    await this.notificationsService.sendNotification(
      application.userId,
      'Application Approved!',
      'Congratulations! Your STARQ Service Partner account has been approved.',
      'PARTNER_APPROVED',
    );

    return updatedApp;
  }

  async rejectPartnerApplication(applicationId: string, adminUserId: string, rejectionReason: string) {
    if (!rejectionReason || rejectionReason.trim().length === 0) {
      throw new BadRequestException('A rejection reason is mandatory when rejecting a partner application');
    }

    const application = await this.prisma.partnerApplication.findUnique({
      where: { id: applicationId },
      include: { user: true },
    });
    if (!application) throw new NotFoundException('Partner application not found');

    const [updated] = await this.prisma.$transaction([
      this.prisma.partnerApplication.update({
        where: { id: applicationId },
        data: {
          status: 'REJECTED',
          rejectionReason: rejectionReason.trim(),
          reviewedAt: new Date(),
          reviewedById: adminUserId,
        },
      }),
      ...this.removePartnerAccess(application.user),
    ]);
    await this.returnJobs(application.userId, adminUserId);

    await this.notificationsService.sendNotification(
      application.userId,
      'Application Update',
      `Your partner application requires correction: ${rejectionReason.trim()}`,
      'PARTNER_REJECTED',
    );

    return updated;
  }

  async suspendPartner(applicationId: string, adminUserId: string) {
    const application = await this.prisma.partnerApplication.findUnique({
      where: { id: applicationId },
      include: { user: true },
    });
    if (!application) throw new NotFoundException('Partner application not found');

    const [updatedApp] = await this.prisma.$transaction([
      this.prisma.partnerApplication.update({
        where: { id: applicationId },
        data: {
          status: 'SUSPENDED',
          reviewedAt: new Date(),
          reviewedById: adminUserId,
        },
      }),
      ...this.removePartnerAccess(application.user),
    ]);
    await this.returnJobs(application.userId, adminUserId);

    return updatedApp;
  }

  private removePartnerAccess(user: { id: string; role: Role; roles: Role[] }) {
    const role = user.role === 'PARTNER' ? 'CUSTOMER' : user.role;
    return [
      this.prisma.partner.updateMany({ where: { userId: user.id }, data: { isActive: false, status: 'OFFLINE' } }),
      this.prisma.user.update({
        where: { id: user.id },
        data: { role, roles: [...new Set([...(user.roles ?? []).filter((r) => r !== 'PARTNER'), role])] },
      }),
    ];
  }

  /** Jobs a removed partner has not started go back to the admin queue. Started ones need a call, so they stay visible as active. */
  private async returnJobs(partnerUserId: string, adminUserId: string) {
    const jobs = await this.prisma.booking.findMany({
      where: { status: 'PARTNER_ASSIGNED', partner: { userId: partnerUserId } },
      select: { id: true, userId: true, scheduledAt: true, partnerId: true },
    });
    for (const job of jobs) {
      const eventId = await this.prisma.$transaction(async (tx) => {
        const moved = await tx.booking.updateMany({
          where: { id: job.id, partnerId: job.partnerId, status: 'PARTNER_ASSIGNED' },
          data: { status: 'ASSIGNMENT_PENDING', partnerId: null },
        });
        if (!moved.count) return null; // Changed by someone else meanwhile.
        const entry = await tx.bookingStatusHistory.create({
          data: { bookingId: job.id, status: 'ASSIGNMENT_PENDING', notes: 'Partner access removed', actorUserId: adminUserId },
        });
        return entry.id;
      });
      if (eventId) await notifyPartner(this.notificationsService, partnerUserId, job, 'JOB_REMOVED', eventId);
    }
  }
}

