import { Prisma } from '@prisma/client';
import { NotificationsService } from './notifications.service';
import { BookingSmsProvider } from './booking-sms.provider';
import { isRealEmail, MailProvider } from './mail.provider';
import { notifyCustomer, partnerEarningPaise, rupees, slotText } from './booking-events';

describe('NotificationsService channels', () => {
  const keys = new Set<string>();
  const user = { phone: '9876543210', email: 'asha@example.com', deletedAt: null as Date | null };
  const prisma: any = {
    notification: {
      findFirst: jest.fn().mockResolvedValue(null),
      create: jest.fn(async ({ data }) => {
        if (data.dedupeKey && keys.has(data.dedupeKey)) {
          throw new Prisma.PrismaClientKnownRequestError('duplicate', { code: 'P2002', clientVersion: 'test' });
        }
        keys.add(data.dedupeKey);
        return { id: 'n1', ...data };
      }),
    },
    deviceToken: { findMany: jest.fn().mockResolvedValue([{ token: 'live' }, { token: 'dead' }]), deleteMany: jest.fn().mockResolvedValue({ count: 1 }) },
    user: { findUnique: jest.fn(async () => user) },
  };
  const push = { isConfigured: jest.fn(() => true), send: jest.fn() };
  const sms = { isConfigured: jest.fn(() => true), send: jest.fn() };
  const mail = { isConfigured: jest.fn(() => true), send: jest.fn() };
  const booking = { id: 'abcdef12-0000', userId: 'u1', scheduledAt: '2027-01-10T04:30:00.000Z' };
  let service: NotificationsService;

  beforeEach(() => {
    jest.clearAllMocks();
    keys.clear();
    user.deletedAt = null;
    push.send.mockResolvedValue(['dead']);
    sms.send.mockResolvedValue(true);
    mail.send.mockResolvedValue(true);
    service = new NotificationsService(prisma, push as any, sms as any, mail as any);
  });

  it('sends one confirmation on every channel, however often the event repeats', async () => {
    await Promise.all([1, 2, 3].map(() => notifyCustomer(service, booking, { type: 'CONFIRMED' })));
    await service.onModuleDestroy();
    expect(push.send).toHaveBeenCalledTimes(1);
    expect(sms.send).toHaveBeenCalledTimes(1);
    expect(sms.send).toHaveBeenCalledWith('9876543210', 'STQ-ABCDEF12', 'Confirmed for 10 Jan, 10:00 AM');
    expect(mail.send).toHaveBeenCalledTimes(1);
    expect(prisma.deviceToken.deleteMany).toHaveBeenCalledWith({ where: { token: { in: ['dead'] } } });
  });

  it('keeps the other channels and the caller working when providers are down', async () => {
    push.send.mockRejectedValue(new Error('push down'));
    sms.send.mockRejectedValue(new Error('sms down'));
    await expect(notifyCustomer(service, booking, { type: 'CONFIRMED' })).resolves.toBeUndefined();
    await service.onModuleDestroy();
    expect(mail.send).toHaveBeenCalledTimes(1);
  });

  it('does not throw when the notification cannot be saved', async () => {
    prisma.notification.create.mockRejectedValueOnce(new Error('database down'));
    await expect(service.sendNotification('u1', 't', 'b', 'X', 'b1')).resolves.toBeNull();
    expect(push.send).not.toHaveBeenCalled();
  });

  it('does nothing extra when channels are not configured or the account is deleted', async () => {
    sms.isConfigured.mockReturnValueOnce(false);
    mail.isConfigured.mockReturnValueOnce(false);
    await notifyCustomer(service, booking, { type: 'CONFIRMED' });
    await service.onModuleDestroy();
    expect(prisma.user.findUnique).not.toHaveBeenCalled();
    user.deletedAt = new Date();
    await notifyCustomer(service, booking, { type: 'CANCELLED', eventId: 'h1' });
    await service.onModuleDestroy();
    expect(sms.send).not.toHaveBeenCalled();
    expect(mail.send).not.toHaveBeenCalled();
  });

  it('removes only the caller’s own device token', async () => {
    await service.removeToken('u1', 'tok');
    expect(prisma.deviceToken.deleteMany).toHaveBeenCalledWith({ where: { userId: 'u1', token: 'tok' } });
    await expect(service.registerToken('u1', '')).rejects.toThrow('Token is required');
  });
});

describe('Notification providers', () => {
  const env = { ...process.env };
  afterEach(() => { process.env = { ...env }; jest.restoreAllMocks(); });

  it('SMS stays off until the key, URL, template and sender are all set', async () => {
    const fetchMock = jest.spyOn(global, 'fetch').mockResolvedValue({ ok: true } as Response);
    const provider = new BookingSmsProvider();
    process.env.DIOTP_API_KEY = 'test-key';
    process.env.BOOKING_SMS_URL = 'https://sms.example.invalid/send';
    process.env.BOOKING_SMS_TEMPLATE_ID = 'tpl';
    delete process.env.BOOKING_SMS_SENDER_ID;
    expect(await provider.send('9876543210', 'STQ-1', 'Confirmed')).toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();
    process.env.BOOKING_SMS_SENDER_ID = 'STARQW';
    expect(await provider.send('+91 98765 43210', 'STQ-1', 'x'.repeat(40))).toBe(true);
    expect(JSON.parse(fetchMock.mock.calls[0][1]!.body as string)).toEqual({
      to: '9876543210', country_code: 91, channel: 'sms', sender_id: 'STARQW', template: 'tpl', variables: ['STQ-1', 'x'.repeat(30)],
    });
  });

  it('email stays off without SMTP and skips placeholder addresses', async () => {
    delete process.env.SMTP_HOST;
    expect(await new MailProvider().send('asha@example.com', 's', 'b')).toBe(false);
    expect(isRealEmail('asha@example.com')).toBe(true);
    expect(isRealEmail('9876543210@phone.starq.app')).toBe(false);
    expect(isRealEmail('retained-1@deleted.invalid')).toBe(false);
    expect(isRealEmail(null)).toBe(false);
  });

  it('formats money, Indian time and the partner share', () => {
    expect(rupees(29995)).toBe('₹299.95');
    expect(rupees(12000000)).toBe('₹1,20,000');
    expect(slotText('2026-12-31T19:00:00.000Z')).toBe('1 Jan, 12:30 AM');
    delete process.env.PARTNER_EARNING_PERCENT;
    expect(partnerEarningPaise(299)).toBeUndefined();
    process.env.PARTNER_EARNING_PERCENT = '70';
    expect(partnerEarningPaise(299)).toBe(20930);
  });
});
