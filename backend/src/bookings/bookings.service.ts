import { Injectable, Logger, BadRequestException, NotFoundException, ForbiddenException, Optional } from '@nestjs/common';
import { CheckoutAttempt, Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { CreateBookingDto } from './dto/create-booking.dto';
import { PricingService } from '../pricing/pricing.service';
import { CheckoutSnapshot, PaymentsService } from '../payments/payments.service';
import { notifyCustomer, notifyPartner } from '../notifications/booking-events';
import { releasePartner } from '../assignments/scheduling';
import { NotificationsService } from '../notifications/notifications.service';
import { parseScheduledAt, isPastScheduledTime } from '../common/time.util';
import { RewardsService } from '../rewards/rewards.service';
import { lockBooking } from './booking-lock';

import { paymentUnderReview, receiptView, withoutPaymentMetadata } from './booking-payment-view';

const customerPaymentFields = {
  id: true, status: true, reconciliationReason: true, amountPaise: true, capturedAmountPaise: true,
  providerPaymentId: true, createdAt: true, refundedAt: true,
} satisfies Prisma.PaymentSelect;
const draftDetails = {
  vehicle: { select: { id: true, make: true, model: true, licensePlate: true } },
  address: { select: { id: true, line1: true, line2: true, city: true } },
  items: { select: { serviceVariant: { select: { service: { select: { id: true, name: true } } } } } },
  addons: { select: { serviceAddon: { select: { id: true, name: true } } } },
} satisfies Prisma.BookingInclude;

function customerBooking<T extends Omit<Parameters<typeof paymentUnderReview>[0], 'payments'> & {
  payments: Parameters<typeof receiptView>[0][];
  orderCreationStartedAt: Date | null;
}>(booking: T) {
  const { payments, ...view } = withoutPaymentMetadata(booking);
  return {
    ...view,
    paymentUnderReview: paymentUnderReview(booking),
    hasProcessedRefund: payments.some((payment) => payment.status === 'refunded'),
    receipts: payments.filter((p) => ['captured', 'refunded'].includes(p.status)).map((p) => receiptView(p, booking.status)),
  };
}

@Injectable()
export class BookingsService {
  private readonly logger = new Logger(BookingsService.name);

  constructor(
    private prisma: PrismaService,
    private pricingService: PricingService,
    private paymentsService: PaymentsService,
    @Optional() private rewardsService?: RewardsService,
    @Optional() private notificationsService?: NotificationsService,
  ) {}


  /**
   * Starts checkout, or resumes the user's open checkout draft from any device. The draft is the
   * server-owned checkout identity: while one is open, a submitted form never creates a second booking
   * unless the customer explicitly starts a new booking and the open draft cannot still be charged.
   */
  async create(userId: string, createBookingDto: CreateBookingDto) {
    if (process.env.PLAY_REVIEW_MODE === 'true') {
      throw new ForbiddenException('Checkout is unavailable in Play review');
    }
    const open = await this.prisma.checkoutAttempt.findFirst({ where: { userId, closedAt: null } });
    if (open) {
      const replace = createBookingDto.startNew === true && createBookingDto.replacesBookingId === open.bookingId;
      const { closed, snapshot } = replace || !(await this.draftIsLive(userId, open.bookingId))
        ? await this.paymentsService.closeDraft(userId, open.bookingId)
        : { closed: false, snapshot: undefined };
      if (!closed) return this.draftView(userId, open, snapshot, true);
    }

    const serviceId = createBookingDto.serviceId?.trim();
    const addonIds = [...(createBookingDto.addonIds ?? [])].sort();
    const addressId = createBookingDto.addressId?.trim();
    const requestedVehicleId = createBookingDto.vehicleId?.trim();
    const pointsToRedeem = createBookingDto.pointsToRedeem ?? 0;

    let inlineAddress: Prisma.AddressUncheckedCreateInput;
    if (!addressId) {
      const input = createBookingDto.addressData;
      if (!input) throw new BadRequestException('A valid addressId or addressData is required to create a booking');
      const { line1, city, line2, state, zipCode, latitude, longitude } = input;
      if (typeof line1 !== 'string' || !line1.trim() || typeof city !== 'string' || !city.trim()) {
        throw new BadRequestException('Address line1 and city are required for new address');
      }
      inlineAddress = {
        userId, line1: line1.trim(), city: city.trim(),
        line2: line2?.trim() || 'Service Location', state: state?.trim() || 'Uttar Pradesh',
        zipCode: zipCode?.trim() || '', latitude: latitude ?? 28.6280, longitude: longitude ?? 77.3649,
      };
    }

    let cleanDate: Date;
    try {
      cleanDate = parseScheduledAt(createBookingDto.scheduledAt);
    } catch {
      throw new BadRequestException('Invalid scheduled date or time');
    }
    if (!serviceId) throw new BadRequestException('A valid serviceId is required to create a booking');
    if (!Number.isSafeInteger(pointsToRedeem) || pointsToRedeem < 0) {
      throw new BadRequestException('Points to redeem must be a non-negative integer');
    }

    const address = addressId ? await this.prisma.address.findFirst({ where: { id: addressId, userId } }) : null;
    if (addressId && !address) throw new BadRequestException('Selected address not found or does not belong to you');
    if (address?.line2?.startsWith('[ARCHIVED]')) throw new BadRequestException('Selected address has been archived');

    let vehicle = requestedVehicleId ? await this.prisma.vehicle.findFirst({
      where: { id: requestedVehicleId, userId }, include: { vehicleType: true },
    }) : null;
    if (requestedVehicleId && !vehicle) {
      throw new BadRequestException('Selected vehicle was not found or does not belong to user');
    }

    if (isPastScheduledTime(cleanDate)) {
      throw new BadRequestException('Cannot book a service slot in the past. Please select an upcoming date and time.');
    }

    const service = await this.prisma.service.findUnique({ where: { id: serviceId }, include: { variants: true } });
    if (!service) throw new BadRequestException(`Service with id '${serviceId}' not found`);
    if (!service.variants.length) throw new BadRequestException(`Service '${service.name}' has no variants configured`);
    if (!vehicle) {
      vehicle = await this.prisma.vehicle.findFirst({
        where: { userId, vehicleType: { name: (service.category || 'CAR').toUpperCase() } },
        include: { vehicleType: true },
      });
      if (!vehicle) throw new BadRequestException('Please select or add a vehicle to complete your booking');
    }
    if (vehicle.vehicleType && service.category && vehicle.vehicleType.name.toUpperCase() !== service.category.toUpperCase()) {
      throw new BadRequestException(
        `Service '${service.name}' (${service.category}) is not compatible with vehicle type '${vehicle.vehicleType.name}'`,
      );
    }
    const vehicleId = vehicle.id;

    // 5. Get strictly verified Quote
    const quote = await this.pricingService.getQuote(userId, { vehicleId, serviceId, addonIds });

    let finalPayableTotal = quote.total;
    if (pointsToRedeem > 0) {
      if (this.rewardsService) {
        const pointsSummary = await this.rewardsService.getPointsSummary(userId);
        if (pointsToRedeem > pointsSummary.balance) {
          throw new BadRequestException(
            `Requested redemption of ${pointsToRedeem} points exceeds your available balance of ${pointsSummary.balance} points.`,
          );
        }
      }
      const maxAllowedDiscount = Math.floor((quote.subtotal * 30) / 100);
      if (pointsToRedeem > maxAllowedDiscount) {
        throw new BadRequestException(
          `Maximum discount allowed is 30% of booking value (₹${maxAllowedDiscount}).`,
        );
      }
      finalPayableTotal -= pointsToRedeem;
    }

    const amountPaise = Math.round(finalPayableTotal * 100);
    if (!Number.isInteger(amountPaise) || amountPaise < 1 || amountPaise > 2_147_483_647) {
      throw new BadRequestException('The booking amount is outside the supported payment range');
    }
    const payableQuote = { ...quote, discount: pointsToRedeem, total: amountPaise / 100 };

    let attempt: CheckoutAttempt;
    try {
      attempt = await this.prisma.$transaction(async (tx) => {
        const ownedAddress = address ?? await tx.address.create({ data: inlineAddress });
        const booking = await tx.booking.create({
          data: {
            userId, vehicleId, addressId: ownedAddress.id, status: 'PENDING_PAYMENT',
            totalAmount: amountPaise / 100, scheduledAt: cleanDate,
          },
        });
        const createdAttempt = await tx.checkoutAttempt.create({
          data: { userId, bookingId: booking.id, quote: payableQuote },
        });
        await tx.bookingStatusHistory.create({
          data: {
            bookingId: booking.id, status: 'PENDING_PAYMENT',
            notes: pointsToRedeem > 0 ? JSON.stringify({ pointsToRedeem, discountAmount: pointsToRedeem }) : 'Booking created',
          },
        });
        await tx.bookingItem.create({
          data: { bookingId: booking.id, serviceVariantId: service.variants[0].id, priceAtBooking: quote.basePrice },
        });
        if (quote.addons.length) {
          await tx.bookingAddon.createMany({
            data: quote.addons.map((addon) => ({ bookingId: booking.id, serviceAddonId: addon.id, priceAtBooking: addon.price })),
          });
        }
        return createdAttempt;
      });
    } catch (error) {
      // Another device or a double tap opened the user's draft first: resume that one.
      if (!(error instanceof Prisma.PrismaClientKnownRequestError) || error.code !== 'P2002') throw error;
      const existing = await this.prisma.checkoutAttempt.findFirst({ where: { userId, closedAt: null } });
      if (!existing) throw error;
      return this.draftView(userId, existing, undefined, true);
    }
    return this.draftView(userId, attempt, undefined, false);
  }

  /** The user's open checkout draft with its saved details, or null when there is none. */
  async activeCheckout(userId: string) {
    const open = await this.prisma.checkoutAttempt.findFirst({ where: { userId, closedAt: null } });
    if (!open) return { active: false as const };
    if (!(await this.draftIsLive(userId, open.bookingId))) {
      const { closed, snapshot } = await this.paymentsService.closeDraft(userId, open.bookingId);
      if (closed) return { active: false as const };
      return this.draftView(userId, open, snapshot, true);
    }
    return this.draftView(userId, open, undefined, true);
  }

  /** A paid or settled draft no longer holds the user's checkout. */
  private async draftIsLive(userId: string, bookingId: string) {
    const booking = await this.prisma.booking.findFirst({ where: { id: bookingId, userId }, select: { status: true } });
    return !!booking && ['PENDING_PAYMENT', 'PAYMENT_FAILED', 'PAYMENT_PROCESSING'].includes(booking.status);
  }

  private async draftView(userId: string, attempt: CheckoutAttempt, snapshot: CheckoutSnapshot | undefined, resumed: boolean) {
    const current = snapshot ?? await this.paymentsService.retryOrder(userId, attempt.bookingId);
    const booking = await this.prisma.booking.findFirstOrThrow({
      where: { id: attempt.bookingId, userId }, include: draftDetails,
    });
    const quote = attempt.quote as Prisma.JsonObject;
    return {
      ...current,
      active: true as const,
      resumed,
      quote,
      draft: {
        bookingId: booking.id,
        scheduledAt: booking.scheduledAt,
        service: booking.items[0]?.serviceVariant.service ?? null,
        addons: booking.addons.map((addon) => addon.serviceAddon),
        vehicle: booking.vehicle,
        address: booking.address,
        pointsToRedeem: typeof quote?.discount === 'number' ? quote.discount : 0,
      },
    };
  }

  async findAll(userId: string) {
    const bookings = await this.prisma.booking.findMany({
      where: { userId },
      include: {
        vehicle: true,
        address: true,
        items: { include: { serviceVariant: { include: { service: true } } } },
        addons: { include: { serviceAddon: true } },
        partner: { include: { user: { select: { fullName: true, phone: true } } } },
        payments: { select: customerPaymentFields },
      },
      orderBy: { createdAt: 'desc' }
    });
    return bookings.map(customerBooking);
  }

  async findOne(id: string, userId?: string) {
    const where: any = { id };
    if (userId) where.userId = userId;

    const booking = await this.prisma.booking.findFirst({
      where,
      include: {
        vehicle: true,
        address: true,
        items: { include: { serviceVariant: { include: { service: true } } } },
        addons: { include: { serviceAddon: true } },
        partner: { include: { user: { select: { fullName: true, phone: true } } } },
        payments: { select: customerPaymentFields },
        history: { orderBy: { createdAt: 'asc' } }
      }
    });

    if (!booking) throw new NotFoundException('Booking not found');
    const { history, ...view } = customerBooking(booking);
    return {
      ...view,
      history: history.map((event) => ({
        ...event,
        notes: (event.status === 'CONFIRMED' && event.notes?.startsWith('Payment ')) || event.notes?.startsWith('Razorpay refund ')
          ? null : event.notes,
      })),
    };
  }

  async getPartnerLocation(bookingId: string, userId: string) {
    const booking = await this.prisma.booking.findFirst({
      where: { id: bookingId, userId },
      include: {
        partner: {
          include: {
            user: { select: { fullName: true, phone: true } }
          }
        },
        vehicle: true,
        address: true,
        items: { include: { serviceVariant: { include: { service: true } } } },
      }
    });
    if (!booking) throw new NotFoundException('Booking not found');

    const activeStatuses = ['PARTNER_ASSIGNED', 'PARTNER_ON_THE_WAY', 'PARTNER_ARRIVED', 'SERVICE_STARTED', 'SERVICE_IN_PROGRESS'];
    const isEligible = activeStatuses.includes(booking.status) && !!booking.partnerId;

    let loc: any = null;
    let isLive = false;
    let reason = '';

    if (!booking.partnerId && !['CONFIRMED', 'ASSIGNMENT_PENDING'].includes(booking.status)) {
      reason = 'Live tracking is not available for this booking.';
    } else if (!booking.partnerId) {
      reason = 'Partner assignment in progress. Live tracking will activate once assigned.';
    } else if (!isEligible) {
      reason = booking.status === 'COMPLETED'
        ? 'Service completed. Live tracking has ended.'
        : `Service is currently ${booking.status.replace(/_/g, ' ')}. Live GPS is not active.`;
    } else {
      loc = await this.prisma.partnerLocation.findFirst({
        // Only fixes sent for this job: the partner may still be at another customer's address.
        where: { partnerId: booking.partnerId, bookingId: booking.id },
        orderBy: { recordedAt: 'desc' },
      });

      if (!loc) {
        reason = booking.status === 'PARTNER_ASSIGNED'
          ? 'Live location starts when your partner sets off.'
          : 'Waiting for your partner\'s location.';
      } else {
        const recordedDate = loc.recordedAt ? new Date(loc.recordedAt) : new Date();
        const ageSeconds = (Date.now() - recordedDate.getTime()) / 1000;
        isLive = !isNaN(ageSeconds) ? ageSeconds <= 300 : true; // Fresh within 5 minutes
        if (!isLive) {
          reason = `Partner GPS signal temporarily offline (last seen ${Math.round(ageSeconds / 60)} min ago).`;
        }
      }
    }

    const serviceName = booking.items?.[0]?.serviceVariant?.service?.name ?? 'STARQ Doorstep Wash';
    const locRecorded = loc?.recordedAt ? (typeof loc.recordedAt === 'string' ? loc.recordedAt : loc.recordedAt.toISOString()) : new Date().toISOString();

    return {
      success: true,
      available: isLive,
      latitude: loc && isLive ? loc.latitude : undefined,
      longitude: loc && isLive ? loc.longitude : undefined,
      recordedAt: loc && isLive ? locRecorded : undefined,
      data: {
        booking: {
          id: booking.id,
          bookingNumber: `STQ-${booking.id.substring(0, 8).toUpperCase()}`,
          status: booking.status,
          statusDisplay: booking.status ? booking.status.replace(/_/g, ' ') : 'CONFIRMED',
          scheduledDate: booking.scheduledAt ? booking.scheduledAt.toISOString() : new Date().toISOString(),
          scheduledTimeSlot: 'Scheduled Slot',
          service: { name: serviceName },
          partner: booking.partner ? {
            id: booking.partner.id,
            name: booking.partner.user?.fullName || 'STARQ Specialist',
            phone: booking.partner.user?.phone,
            rating: booking.partner.rating || 5.0,
            completedJobs: booking.partner.totalCompletedJobs || 0,
          } : null,
        },
        location: (loc && isLive) ? {
          latitude: loc.latitude,
          longitude: loc.longitude,
          recorded_at: locRecorded,
          heading: loc.heading,
          speed: loc.speed,
        } : null,
        tracking_active: isLive,
        reason: reason,
      }
    };
  }

  /**
   * Customer cancellation: strictly permitted only if > 90 minutes before scheduled start time.
   * At <= 90 minutes, rejection is enforced.
   * Transaction-safe: updates status, frees partner slot, and notifies parties.
   */
  async cancelCustomerBooking(userId: string, bookingId: string, reason?: string) {
    const { booking, status, eventId, refundPaise } = await this.prisma.$transaction(async (tx) => {
      await lockBooking(tx, bookingId);
      const booking = await tx.booking.findUnique({
        where: { id: bookingId },
        include: { payments: true, partner: { include: { user: { select: { fullName: true, phone: true } } } } },
      });

      if (!booking) {
        throw new NotFoundException('Booking not found');
      }

      if (booking.userId !== userId) {
        throw new ForbiddenException('You can only cancel your own bookings');
      }

      const uncancelable = [
        'SERVICE_STARTED',
        'SERVICE_IN_PROGRESS',
        'SERVICE_COMPLETED',
        'CUSTOMER_FEEDBACK_PENDING',
        'COMPLETED',
        'CANCELLED',
        'REFUND_PENDING',
        'REFUNDED',
      ];
      if (uncancelable.includes(booking.status)) {
        throw new BadRequestException(`Cannot cancel booking in ${booking.status.replace(/_/g, ' ')} state.`);
      }

      const nowMs = Date.now();
      const scheduledMs = new Date(booking.scheduledAt).getTime();
      const diffMinutes = (scheduledMs - nowMs) / (1000 * 60);

      if (diffMinutes <= 90) {
        throw new BadRequestException(
          'Bookings can only be cancelled more than 90 minutes before scheduled start time. The cancellation window has closed.',
        );
      }

      const captured = booking.payments.filter((p) => p.status === 'captured');
      const newStatus = captured.length ? 'REFUND_PENDING' : 'CANCELLED';

      await tx.booking.update({
        where: { id: booking.id },
        data: { status: newStatus },
      });

      const event = await tx.bookingStatusHistory.create({
        data: {
          bookingId: booking.id,
          status: newStatus,
          notes: reason ? `Cancelled by Customer: ${reason}` : 'Cancelled by Customer',
        },
      });

      if (booking.partnerId) await releasePartner(tx, booking.partnerId, booking.id);

      return {
        booking, status: newStatus as 'REFUND_PENDING' | 'CANCELLED', eventId: event?.id ?? newStatus,
        refundPaise: captured.reduce((sum, p) => sum + (p.capturedAmountPaise ?? p.amountPaise ?? 0), 0),
      };
    });

    await this.rewardsService?.refundBookingPoints(booking.userId, booking.id)
      .catch((error: unknown) => this.logger.warn(`Points were not returned for booking ${booking.id}: ${error}`));
    await notifyCustomer(this.notificationsService, booking,
      status === 'REFUND_PENDING' ? { type: status, eventId, amountPaise: refundPaise } : { type: status, eventId });
    if (booking.partner?.userId) {
      await notifyPartner(this.notificationsService, booking.partner.userId, booking, 'JOB_CANCELLED', eventId);
    }

    return {
      success: true,
      message: 'Booking cancelled successfully',
      status,
      bookingId: booking.id,
      orderNumber: `STQ-${booking.id.substring(0, 8).toUpperCase()}`,
    };
  }
}
