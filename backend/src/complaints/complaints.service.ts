import { BadRequestException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { NotificationsService } from '../notifications/notifications.service';
import { CreateComplaintDto, UpdateComplaintDto } from './complaints.dto';

const complaintInclude = {
  user: { select: { id: true, fullName: true, phone: true, email: true } },
  booking: {
    select: {
      id: true,
      status: true,
      scheduledAt: true,
      totalAmount: true,
      partner: { select: { id: true, user: { select: { fullName: true, phone: true } } } },
    },
  },
};

@Injectable()
export class ComplaintsService {
  private readonly logger = new Logger(ComplaintsService.name);

  constructor(private prisma: PrismaService, private notifications: NotificationsService) {}

  async create(userId: string, dto: CreateComplaintDto) {
    let bookingId: string | null = null;
    if (dto.bookingId && dto.bookingId.trim()) {
      const booking = await this.prisma.booking.findFirst({ where: { id: dto.bookingId.trim(), userId } });
      if (!booking) throw new BadRequestException('Selected booking not found');
      bookingId = booking.id;
    }
    const complaint = await this.prisma.complaint.create({
      data: {
        userId,
        bookingId,
        category: dto.category,
        subject: dto.subject.trim(),
        description: dto.description.trim(),
      },
      include: complaintInclude,
    });

    // Let every admin know a new ticket arrived.
    const admins = await this.prisma.user.findMany({ where: { role: 'ADMIN' }, select: { id: true } });
    for (const a of admins) {
      await this.notifications
        .sendNotification(a.id, 'New complaint', complaint.subject, 'COMPLAINT_CREATED', bookingId ?? undefined)
        .catch((e) => this.logger.warn(`notify admin failed: ${e?.message || e}`));
    }
    return complaint;
  }

  listMine(userId: string) {
    return this.prisma.complaint.findMany({
      where: { userId },
      include: complaintInclude,
      orderBy: { createdAt: 'desc' },
    });
  }

  listAll(status?: string) {
    const valid = ['OPEN', 'IN_PROGRESS', 'RESOLVED', 'CLOSED'];
    return this.prisma.complaint.findMany({
      where: status && valid.includes(status) ? { status: status as any } : undefined,
      include: complaintInclude,
      orderBy: { createdAt: 'desc' },
      take: 200,
    });
  }

  async update(id: string, dto: UpdateComplaintDto) {
    const existing = await this.prisma.complaint.findUnique({ where: { id } });
    if (!existing) throw new NotFoundException('Complaint not found');

    const resolving = dto.status && ['RESOLVED', 'CLOSED'].includes(dto.status);
    const updated = await this.prisma.complaint.update({
      where: { id },
      data: {
        ...(dto.status ? { status: dto.status } : {}),
        ...(dto.adminNotes !== undefined ? { adminNotes: dto.adminNotes } : {}),
        ...(resolving ? { resolvedAt: new Date() } : {}),
      },
      include: complaintInclude,
    });

    if (dto.status && dto.status !== existing.status) {
      await this.notifications
        .sendNotification(
          existing.userId,
          'Complaint update',
          `Your complaint "${existing.subject}" is now ${dto.status.replace('_', ' ').toLowerCase()}.`,
          'COMPLAINT_UPDATED',
          existing.bookingId ?? undefined,
        )
        .catch((e) => this.logger.warn(`notify user failed: ${e?.message || e}`));
    }
    return updated;
  }
}
