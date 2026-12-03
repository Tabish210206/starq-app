import { Injectable, NotFoundException, BadRequestException, ConflictException, Logger, Optional } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { NotificationsService } from '../notifications/notifications.service';
import { ComplaintsService } from '../complaints/complaints.service';
import { UpdateComplaintDto } from '../complaints/complaints.dto';
import { CreatePartnerDto, UpdatePartnerAdminDto } from './admin.dto';
import { normalizeIndianPhone, phoneLookupVariants } from '../auth/phone.util';
import { generateRandomReferralCode } from '../rewards/referral-code.util';
import { ApplicationStatus, BookingStatus } from '@prisma/client';
import { PrivateStorageService } from '../storage/private-storage.service';
import * as bcrypt from 'bcryptjs';
import { calculatePriority } from '../common/time.util';
import { unpaidStatuses } from '../bookings/booking-payment-view';
import { lockBooking } from '../bookings/booking-lock';
import { razorpayClient } from '../payments/razorpay.config';


export const REQUEST_STATUSES = ['CONFIRMED', 'ASSIGNMENT_PENDING'];
export const ACTIVE_STATUSES = ['PARTNER_ASSIGNED', 'PARTNER_ON_THE_WAY', 'PARTNER_ARRIVED', 'SERVICE_STARTED', 'SERVICE_IN_PROGRESS'];
export const BLOCKING_SCHEDULE_STATUSES = [
  'PARTNER_ASSIGNED',
  'PARTNER_ON_THE_WAY',
  'PARTNER_ARRIVED',
  'SERVICE_STARTED',
  'SERVICE_IN_PROGRESS',
];

export function getSchedulingBufferMinutes(): number {
  const envVal = process.env.PARTNER_SCHEDULING_BUFFER_MINUTES;
  if (!envVal) return 30;
  const parsed = parseInt(envVal, 10);
  return isNaN(parsed) || parsed < 0 ? 30 : parsed;
}

export function computeBookingDurationMinutes(booking: {
  items?: Array<{ serviceVariant?: { durationMins?: number | null } | null }>;
}): number {
  if (!booking.items || booking.items.length === 0) return 30;
  const total = booking.items.reduce((sum, it) => sum + (it.serviceVariant?.durationMins ?? 30), 0);
  return total > 0 ? total : 30;
}

@Injectable()
export class AdminService {
  private readonly logger = new Logger(AdminService.name);

  constructor(
    private prisma: PrismaService,
    private notificationsService: NotificationsService,
    @Optional() private complaintsService?: ComplaintsService,
    @Optional() private storageService?: PrivateStorageService,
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
        payments: { select: { id: true, status: true, amount: true, provider: true, reconciliationReason: true } },
      },
      orderBy: status === 'requests' ? { scheduledAt: 'asc' } : { createdAt: 'desc' },
      take,
      skip,
    });
    return bookings.map((b) => ({
      ...b,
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
      orderNumber: (booking as any).bookingNumber || `STQ-${booking.id.substring(0, 8).toUpperCase()}`,
      bookingNumber: (booking as any).bookingNumber || `STQ-${booking.id.substring(0, 8).toUpperCase()}`,
    };
  }

  async getPartners(bookingId?: string) {
    let targetBooking: any = null;
    let targetStartMs = 0;
    let targetEndMs = 0;
    const bufferMins = getSchedulingBufferMinutes();

    if (bookingId) {
      targetBooking = await this.prisma.booking.findUnique({
        where: { id: bookingId },
        include: {
          items: {
            include: { serviceVariant: true },
          },
        },
      });
      if (targetBooking) {
        const targetDurationMins = computeBookingDurationMinutes(targetBooking);
        targetStartMs = new Date(targetBooking.scheduledAt).getTime();
        targetEndMs = targetStartMs + (targetDurationMins + bufferMins) * 60000;
      }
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

    return partners.map((p) => {
      let isAvailableForSlot = true;
      let conflictReason: string | null = null;

      if (!p.isActive) {
        isAvailableForSlot = false;
        conflictReason = 'Partner account deactivated';
      } else if (p.user?.partnerApplication && p.user.partnerApplication.status !== 'APPROVED') {
        isAvailableForSlot = false;
        conflictReason = `Partner application is ${p.user.partnerApplication.status.replace(/_/g, ' ').toLowerCase()}`;
      } else if (targetBooking) {
        for (const eb of p.bookings) {
          if (eb.id === targetBooking.id) continue;

          const ebDurationMins = computeBookingDurationMinutes(eb);
          const ebStartMs = new Date(eb.scheduledAt).getTime();
          const ebEndMs = ebStartMs + (ebDurationMins + bufferMins) * 60000;

          if (targetStartMs < ebEndMs && ebStartMs < targetEndMs) {
            isAvailableForSlot = false;
            const ebNumber = `STQ-${eb.id.substring(0, 8).toUpperCase()}`;
            const timeStr = new Date(ebStartMs).toLocaleTimeString('en-IN', {
              hour: '2-digit',
              minute: '2-digit',
              hour12: true,
              timeZone: 'Asia/Kolkata',
            });
            const endStr = new Date(ebEndMs).toLocaleTimeString('en-IN', {
              hour: '2-digit',
              minute: '2-digit',
              hour12: true,
              timeZone: 'Asia/Kolkata',
            });
            conflictReason = `Conflict with ${ebNumber} (${timeStr} - ${endStr} IST)`;
            break;
          }
        }
      }

      return {
        ...p,
        isAvailableForSlot,
        conflictReason,
      };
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

  assertNoScheduleConflict(
    partnerId: string,
    targetBooking: {
      id: string;
      scheduledAt: Date | string;
      items?: Array<{ serviceVariant?: { durationMins?: number | null } | null }>;
    },
    existingBookings: Array<{
      id: string;
      scheduledAt: Date | string;
      status: string;
      items?: Array<{ serviceVariant?: { durationMins?: number | null } | null }>;
    }>,
    bufferMins: number,
  ) {
    const targetDurationMins = computeBookingDurationMinutes(targetBooking);
    const targetStartMs = new Date(targetBooking.scheduledAt).getTime();
    const targetEndMs = targetStartMs + (targetDurationMins + bufferMins) * 60000;

    for (const eb of existingBookings) {
      if (eb.id === targetBooking.id) continue;
      if (!BLOCKING_SCHEDULE_STATUSES.includes(eb.status)) continue;

      const ebDurationMins = computeBookingDurationMinutes(eb);
      const ebStartMs = new Date(eb.scheduledAt).getTime();
      const ebEndMs = ebStartMs + (ebDurationMins + bufferMins) * 60000;

      if (targetStartMs < ebEndMs && ebStartMs < targetEndMs) {
        const ebNumber = `STQ-${eb.id.substring(0, 8).toUpperCase()}`;
        const ebStartIso = new Date(ebStartMs).toISOString();
        const ebEndIso = new Date(ebEndMs).toISOString();
        throw new ConflictException(
          `Partner already has booking ${ebNumber} scheduled from ${ebStartIso} to ${ebEndIso} (including ${bufferMins}m buffer). Cannot double-book partner.`,
        );
      }
    }
  }

  async manualAssignPartner(bookingId: string, partnerId: string) {
    const bufferMins = getSchedulingBufferMinutes();

    const assignedBooking = await this.prisma.$transaction(async (tx) => {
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
        throw new BadRequestException('Cannot assign a partner to a booking whose scheduled start time has already passed.');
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
      this.assertNoScheduleConflict(partner.id, booking, existingBookings, bufferMins);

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

      await tx.bookingStatusHistory.create({
        data: { bookingId: booking.id, status: 'PARTNER_ASSIGNED', notes: 'Manually assigned by Admin' },
      });

      return booking;
    });

    // 7. Send notifications asynchronously outside transaction
    try {
      const partner = await this.prisma.partner.findUnique({ where: { id: partnerId } });
      if (partner) {
        await this.notificationsService.sendNotification(
          partner.userId,
          'New Job Assigned',
          'An admin assigned a job to you.',
          'PARTNER_ASSIGNED',
          bookingId,
        );
      }
      await this.notificationsService.sendNotification(
        assignedBooking.userId,
        'Partner Assigned',
        'A partner has been assigned to your booking.',
        'PARTNER_ASSIGNED',
        bookingId,
      );
    } catch (err: any) {
      this.logger.warn(`Failed to dispatch notification on assignment: ${err?.message || err}`);
    }

    return this.getBookingDetails(bookingId);
  }

  async reassignPartner(bookingId: string, newPartnerId: string) {
    const bufferMins = getSchedulingBufferMinutes();

    const reassignedBooking = await this.prisma.$transaction(async (tx) => {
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
        include: {
          items: {
            include: { serviceVariant: true },
          },
        },
      });
      if (!booking) throw new NotFoundException('Booking not found');

      const activeStates = ['PARTNER_ASSIGNED', 'PARTNER_ON_THE_WAY', 'PARTNER_ARRIVED'];
      if (!activeStates.includes(booking.status)) {
        throw new BadRequestException(`Cannot reassign booking in ${booking.status} state.`);
      }
      if (new Date(booking.scheduledAt).getTime() <= Date.now()) {
        throw new BadRequestException('Cannot assign a partner to a booking whose scheduled start time has already passed.');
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
      this.assertNoScheduleConflict(newPartner.id, booking, existingBookings, bufferMins);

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

      await tx.bookingStatusHistory.create({
        data: { bookingId: booking.id, status: 'PARTNER_ASSIGNED', notes: 'Reassigned by Admin' },
      });

      // If old partner has no other active jobs, restore to AVAILABLE
      if (oldPartnerId && oldPartnerId !== newPartner.id) {
        const remainingActive = await tx.booking.count({
          where: {
            partnerId: oldPartnerId,
            id: { not: booking.id },
            status: { in: BLOCKING_SCHEDULE_STATUSES as any },
          },
        });
        if (remainingActive === 0) {
          const oldPartner = await tx.partner.findUnique({ where: { id: oldPartnerId } });
          if (oldPartner && oldPartner.status !== 'OFFLINE') {
            await tx.partner.update({
              where: { id: oldPartnerId },
              data: { status: 'AVAILABLE' },
            });
          }
        }
      }

      return { booking, oldPartnerId };
    });

    // 7. Send notifications
    try {
      const newPartner = await this.prisma.partner.findUnique({ where: { id: newPartnerId } });
      if (newPartner) {
        await this.notificationsService.sendNotification(
          newPartner.userId,
          'New Job Assigned',
          'An admin assigned a job to you.',
          'PARTNER_ASSIGNED',
          bookingId,
        );
      }
      await this.notificationsService.sendNotification(
        reassignedBooking.booking.userId,
        'Partner Assigned',
        'A new partner has been assigned to your booking.',
        'PARTNER_ASSIGNED',
        bookingId,
      );

      if (reassignedBooking.oldPartnerId) {
        const oldPartner = await this.prisma.partner.findUnique({ where: { id: reassignedBooking.oldPartnerId } });
        if (oldPartner) {
          await this.notificationsService.sendNotification(
            oldPartner.userId,
            'Job Reassigned',
            'A job assigned to you was reassigned.',
            'BOOKING_CANCELLED',
            bookingId,
          );
        }
      }
    } catch (err: any) {
      this.logger.warn(`Failed to dispatch notification on reassignment: ${err?.message || err}`);
    }

    return this.getBookingDetails(bookingId);
  }

  async cancelBooking(bookingId: string) {
    const { booking, newStatus } = await this.prisma.$transaction(async (tx) => {
      await lockBooking(tx, bookingId);
      const booking = await tx.booking.findUnique({
        where: { id: bookingId }, include: { payments: true },
      });
      if (!booking) throw new NotFoundException('Booking not found');

      const uncancelable = ['SERVICE_STARTED', 'SERVICE_IN_PROGRESS', 'SERVICE_COMPLETED',
        'CUSTOMER_FEEDBACK_PENDING', 'COMPLETED', 'CANCELLED', 'REFUND_PENDING', 'REFUNDED'];
      if (uncancelable.includes(booking.status)) {
        throw new BadRequestException(`Cannot cancel booking in ${booking.status} state.`);
      }

      const newStatus = booking.payments.some((p) => p.status === 'captured') ? 'REFUND_PENDING' : 'CANCELLED';
      await tx.booking.update({ where: { id: booking.id }, data: { status: newStatus } });
      await tx.bookingStatusHistory.create({
        data: { bookingId: booking.id, status: newStatus, notes: 'Cancelled by Admin' },
      });
      if (booking.partnerId) {
        await tx.partner.update({ where: { id: booking.partnerId }, data: { status: 'AVAILABLE' } });
      }
      return { booking, newStatus };
    });

    await this.notificationsService.sendNotification(booking.userId, 'Booking Cancelled', `Your booking has been ${newStatus.replace('_', ' ').toLowerCase()}.`, newStatus, booking.id);

    if (booking.partnerId) {
      const partner = await this.prisma.partner.findUnique({ where: { id: booking.partnerId } });
      if (partner) {
        await this.notificationsService.sendNotification(partner.userId, 'Job Cancelled', 'An assigned job was cancelled.', 'BOOKING_CANCELLED', booking.id);
      }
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
      await this.notificationsService.sendNotification(
        payment.booking.userId, 'Refund processed',
        'Razorpay processed a refund to your original payment method. Your bank may take longer to show it.',
        'REFUNDED', bookingId,
      ).catch((error: unknown) => this.logger.warn(`Refund notification failed for ${bookingId}: ${error}`));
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
      this.prisma.partner.updateMany({
        where: { userId: application.userId },
        data: {
          isActive: false,
          status: 'OFFLINE',
        },
      }),
    ]);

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
      this.prisma.partner.updateMany({
        where: { userId: application.userId },
        data: {
          isActive: false,
          status: 'OFFLINE',
        },
      }),
      this.prisma.user.update({
        where: { id: application.userId },
        data: { role: 'CUSTOMER' },
      }),
    ]);

    return updatedApp;
  }
}

