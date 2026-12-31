import { BadRequestException, Injectable, NotFoundException, Logger, OnModuleDestroy } from '@nestjs/common';
import { Notification, Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { BookingSmsProvider } from './booking-sms.provider';
import { MailProvider } from './mail.provider';
import { PushProvider } from './push.provider';

export type NotifyOptions = {
  /** Permanent once-only key for this event. Without one, repeats within five minutes are dropped. */
  dedupeKey?: string;
  /** Also text the user: booking number and a short status for the DLT template. */
  sms?: { bookingNumber: string; status: string };
  /** Also email the user, when they have a real address. */
  email?: boolean;
};

@Injectable()
export class NotificationsService implements OnModuleDestroy {
  private readonly logger = new Logger(NotificationsService.name);
  private readonly deliveries = new Set<Promise<unknown>>();

  constructor(
    private prisma: PrismaService,
    private push: PushProvider,
    private sms: BookingSmsProvider,
    private mail: MailProvider,
  ) {}

  /** Waits for deliveries still in flight. */
  async onModuleDestroy() {
    await Promise.all(this.deliveries);
  }

  async registerToken(userId: string, token: string, platform?: string) {
    if (typeof token !== 'string' || !token.trim() || token.length > 4096) {
      throw new BadRequestException('Token is required');
    }

    return this.prisma.deviceToken.upsert({
      where: { token },
      update: { userId, platform, updatedAt: new Date() },
      create: { userId, token, platform },
    });
  }

  /** Called on logout so the next person using the phone does not get this user's messages. */
  async removeToken(userId: string, token: string) {
    if (typeof token !== 'string' || !token) throw new BadRequestException('Token is required');
    const { count } = await this.prisma.deviceToken.deleteMany({ where: { userId, token } });
    return { removed: count };
  }

  async getUserNotifications(userId: string) {
    const rows = await this.prisma.notification.findMany({
      where: { userId },
      orderBy: { createdAt: 'desc' },
      take: 50,
    });
    return rows.map(({ dedupeKey, ...view }) => view);
  }

  async markRead(userId: string, id: string) {
    const notif = await this.prisma.notification.findFirst({ where: { id, userId } });
    if (!notif) throw new NotFoundException('Notification not found');

    const { dedupeKey, ...view } = await this.prisma.notification.update({
      where: { id },
      data: { readAt: new Date() },
    });
    return view;
  }

  async markAllRead(userId: string) {
    return this.prisma.notification.updateMany({
      where: { userId, readAt: null },
      data: { readAt: new Date() },
    });
  }

  /**
   * Saves the in-app notification, then sends push, SMS and email in the background.
   * Saving the row is the claim: whoever saves it first is the only one to send. Never throws, so a
   * notification problem cannot fail a booking, payment or job update.
   */
  async sendNotification(
    userId: string, title: string, body: string, type: string, bookingId?: string,
    data?: Record<string, string>, options: NotifyOptions = {},
  ): Promise<Notification | null> {
    let saved: Notification;
    try {
      if (bookingId && !options.dedupeKey) {
        const recent = await this.prisma.notification.findFirst({
          where: { userId, bookingId, type, createdAt: { gte: new Date(Date.now() - 5 * 60_000) } },
        });
        if (recent) return null;
      }
      saved = await this.prisma.notification.create({
        data: { userId, bookingId, title, body, type, data: data ?? {}, dedupeKey: options.dedupeKey },
      });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') return null;
      this.logger.error(`Could not save ${type} notification for booking ${bookingId ?? '-'}: ${reason(error)}`);
      return null;
    }

    const delivery = Promise.all([
      this.attempt('push', type, () => this.sendPush(saved, data)),
      this.attempt('SMS and email', type, () => this.sendSmsAndEmail(saved, options)),
    ]);
    this.deliveries.add(delivery);
    void delivery.then(() => this.deliveries.delete(delivery));
    return saved;
  }

  private async attempt(channel: string, type: string, send: () => Promise<unknown>) {
    try {
      await send();
    } catch (error) {
      this.logger.warn(`${channel} failed for ${type}: ${reason(error)}`);
    }
  }

  private async sendPush(saved: Notification, data?: Record<string, string>) {
    if (!this.push.isConfigured()) return;
    const tokens = await this.prisma.deviceToken.findMany({ where: { userId: saved.userId }, select: { token: true } });
    const dead = await this.push.send(tokens.map((t) => t.token), saved.title, saved.body, {
      ...data, type: saved.type, bookingId: saved.bookingId ?? '', notificationId: saved.id,
    });
    if (dead.length) await this.prisma.deviceToken.deleteMany({ where: { token: { in: dead } } });
  }

  private async sendSmsAndEmail(saved: Notification, { sms, email }: NotifyOptions) {
    const text = !!sms && this.sms.isConfigured();
    const mail = !!email && this.mail.isConfigured();
    if (!text && !mail) return;
    const user = await this.prisma.user.findUnique({
      where: { id: saved.userId }, select: { phone: true, email: true, deletedAt: true },
    });
    if (!user || user.deletedAt) return;
    await Promise.all([
      text && user.phone && this.attempt('SMS', saved.type, () => this.sms.send(user.phone, sms.bookingNumber, sms.status)),
      mail && user.email && this.attempt('email', saved.type, () => this.mail.send(user.email, `STARQ: ${saved.title}`, saved.body)),
    ]);
  }
}

// Provider errors can echo recipients; log only the class and code.
function reason(error: unknown) {
  const { name, code } = (error ?? {}) as { name?: string; code?: string };
  return [name ?? 'Error', code].filter(Boolean).join(' ');
}
