import { Injectable, Logger } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { NotificationsService } from '../notifications/notifications.service';
import { lockBooking } from '../bookings/booking-lock';

@Injectable()
export class AssignmentsService {
  private readonly logger = new Logger(AssignmentsService.name);
  
  constructor(private prisma: PrismaService, private notificationsService: NotificationsService) {}

  async autoAssign(bookingId: string) {
    const result = await this.prisma.$transaction(async (tx) => {
      await lockBooking(tx, bookingId);
      const booking = await tx.booking.findUnique({ where: { id: bookingId } });
      if (!booking || booking.status !== 'CONFIRMED') return;

      await tx.booking.update({ where: { id: bookingId }, data: { status: 'ASSIGNMENT_PENDING' } });
      await tx.bookingStatusHistory.create({ data: { bookingId, status: 'ASSIGNMENT_PENDING' } });
      const availablePartner = await tx.partner.findFirst({ where: { status: 'AVAILABLE', isActive: true } });
      if (availablePartner) {
        const claimed = await tx.partner.updateMany({
          where: { id: availablePartner.id, status: 'AVAILABLE', isActive: true }, data: { status: 'BUSY' },
        });
        if (claimed.count) {
          await tx.booking.update({
            where: { id: bookingId }, data: { status: 'PARTNER_ASSIGNED', partnerId: availablePartner.id },
          });
          await tx.bookingStatusHistory.create({ data: { bookingId, status: 'PARTNER_ASSIGNED' } });
          return { booking, availablePartner };
        }
      }
      return { booking, availablePartner: null };
    });
    if (!result) return;
    const { booking, availablePartner } = result;
    if (availablePartner) {
      
      this.logger.log(`Assigned booking ${booking.id} to partner ${availablePartner.id}`);

      // Send notifications
      await this.notificationsService.sendNotification(
        availablePartner.userId,
        'New Job Assigned',
        'You have been assigned a new job.',
        'PARTNER_ASSIGNED',
        booking.id
      );

      await this.notificationsService.sendNotification(
        booking.userId,
        'Partner Assigned',
        'A partner has been assigned to your booking.',
        'PARTNER_ASSIGNED',
        booking.id
      );

    } else {
      this.logger.log(`No partner available for booking ${booking.id}`);
    }
  }
}
