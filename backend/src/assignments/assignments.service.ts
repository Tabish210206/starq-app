import { Injectable, Logger } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { NotificationsService } from '../notifications/notifications.service';
import { notifyCustomer, notifyPartner } from '../notifications/booking-events';
import { lockBooking } from '../bookings/booking-lock';
import { isPastScheduledTime } from '../common/time.util';
import { BLOCKING_SCHEDULE_STATUSES, findScheduleConflict, getSchedulingBufferMinutes, servesArea } from './scheduling';

@Injectable()
export class AssignmentsService {
  private readonly logger = new Logger(AssignmentsService.name);

  constructor(private prisma: PrismaService, private notificationsService: NotificationsService) {}

  /**
   * Puts a paid booking in the admin queue, then gives it to an online, approved partner who covers the
   * address and is free for the slot. With no such partner it stays in the queue for the admin.
   */
  async autoAssign(bookingId: string) {
    const result = await this.prisma.$transaction(async (tx) => {
      await lockBooking(tx, bookingId);
      const booking = await tx.booking.findUnique({
        where: { id: bookingId }, include: { address: true, items: { include: { serviceVariant: true } } },
      });
      if (!booking || booking.status !== 'CONFIRMED') return;

      await tx.booking.update({ where: { id: bookingId }, data: { status: 'ASSIGNMENT_PENDING' } });
      await tx.bookingStatusHistory.create({ data: { bookingId, status: 'ASSIGNMENT_PENDING' } });
      if (process.env.AUTO_ASSIGN_PARTNERS === 'false' || isPastScheduledTime(new Date(booking.scheduledAt))) return;

      const candidates = await tx.partner.findMany({
        where: {
          isActive: true, status: { not: 'OFFLINE' },
          user: { deletedAt: null, OR: [{ partnerApplication: { is: null } }, { partnerApplication: { status: 'APPROVED' } }] },
        },
        orderBy: { createdAt: 'asc' },
      });
      for (const partner of candidates) {
        if (!servesArea(partner.serviceArea, booking.address)) continue;
        // Serializes with other assignments to this partner before reading their schedule.
        await tx.$queryRaw`SELECT id FROM "Partner" WHERE id = ${partner.id} FOR UPDATE`;
        const jobs = await tx.booking.findMany({
          where: { partnerId: partner.id, status: { in: BLOCKING_SCHEDULE_STATUSES } },
          include: { items: { include: { serviceVariant: true } } },
        });
        if (findScheduleConflict(booking, jobs, getSchedulingBufferMinutes())) continue;
        const claimed = await tx.partner.updateMany({
          where: { id: partner.id, status: { not: 'OFFLINE' }, isActive: true }, data: { status: 'BUSY' },
        });
        if (!claimed.count) continue;
        await tx.booking.update({
          where: { id: bookingId }, data: { status: 'PARTNER_ASSIGNED', partnerId: partner.id },
        });
        const event = await tx.bookingStatusHistory.create({
          data: { bookingId, status: 'PARTNER_ASSIGNED', notes: 'Assigned automatically' },
        });
        return { booking, partner, eventId: event?.id ?? partner.id };
      }
    });
    if (!result) return;

    const { booking, partner, eventId } = result;
    this.logger.log(`Assigned booking ${booking.id} to partner ${partner.id}`);
    await notifyPartner(this.notificationsService, partner.userId, booking, 'JOB_ASSIGNED', eventId);
    await notifyCustomer(this.notificationsService, booking, { type: 'PARTNER_ASSIGNED', eventId });
  }
}
