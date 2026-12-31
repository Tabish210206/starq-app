import { Test, TestingModule } from '@nestjs/testing';
import { AdminService } from './admin.service';
import { PrismaService } from '../prisma/prisma.service';
import { NotificationsService } from '../notifications/notifications.service';
import { ComplaintsService } from '../complaints/complaints.service';
import { BadRequestException, ConflictException } from '@nestjs/common';

describe('AdminService - Partner Scheduling Constraints (Phase 1)', () => {
  let service: AdminService;
  let prisma: any;

  // Fixtures use fixed November 2026 bookings; pin the clock before them so the specs never expire.
  let clock: jest.SpyInstance;
  beforeEach(() => { clock = jest.spyOn(Date, 'now').mockReturnValue(Date.parse('2026-11-01T00:00:00.000Z')); });
  afterEach(() => clock.mockRestore());

  beforeEach(async () => {
    process.env.PARTNER_SCHEDULING_BUFFER_MINUTES = '30';

    const mockPrisma: any = {
      booking: {
        findMany: jest.fn(),
        findUnique: jest.fn(),
        update: jest.fn(),
        count: jest.fn(),
      },
      partner: {
        findMany: jest.fn(),
        findUnique: jest.fn(),
        update: jest.fn(),
        updateMany: jest.fn(),
      },
      bookingStatusHistory: {
        create: jest.fn(),
      },
      $queryRaw: jest.fn().mockResolvedValue([]),
    };
    mockPrisma.$transaction = jest.fn(async (arg: any) => {
      if (typeof arg === 'function') {
        return arg(mockPrisma);
      }
      return Promise.all(arg);
    });

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        AdminService,
        {
          provide: PrismaService,
          useValue: mockPrisma,
        },
        {
          provide: NotificationsService,
          useValue: { sendNotification: jest.fn(async () => null) },
        },
        {
          provide: ComplaintsService,
          useValue: { listAll: jest.fn(), update: jest.fn() },
        },
      ],
    }).compile();

    service = module.get<AdminService>(AdminService);
    prisma = module.get<PrismaService>(PrismaService);
  });

  const activePartner = {
    id: 'partner-100',
    userId: 'user-p1',
    isActive: true,
    status: 'AVAILABLE',
    user: {
      id: 'user-p1',
      partnerApplication: { id: 'app-1', status: 'APPROVED' },
    },
  };

  it('1. Different dates: allows multiple bookings on different dates for the same partner', async () => {
    // Existing booking on 2099-11-20 10:00 UTC (duration 45m + 30m buffer -> occupies until 11:15 UTC)
    const existingOnNov20 = {
      id: 'booking-nov20',
      status: 'PARTNER_ASSIGNED',
      scheduledAt: new Date('2099-11-20T10:00:00.000Z'),
      items: [{ serviceVariant: { durationMins: 45 } }],
    };

    // New booking on 2099-11-21 10:00 UTC (duration 45m)
    const targetOnNov21 = {
      id: 'booking-nov21',
      status: 'CONFIRMED',
      scheduledAt: new Date('2099-11-21T10:00:00.000Z'),
      items: [{ serviceVariant: { durationMins: 45 } }],
    };

    jest.spyOn(prisma.booking, 'findUnique')
      .mockResolvedValueOnce(targetOnNov21)
      .mockResolvedValueOnce({ ...targetOnNov21, status: 'PARTNER_ASSIGNED', partnerId: 'partner-100' });
    jest.spyOn(prisma.partner, 'findUnique').mockResolvedValue(activePartner);
    jest.spyOn(prisma.booking, 'findMany').mockResolvedValue([existingOnNov20]);
    jest.spyOn(prisma.booking, 'update').mockResolvedValue({ ...targetOnNov21, status: 'PARTNER_ASSIGNED' });
    jest.spyOn(prisma.bookingStatusHistory, 'create').mockResolvedValue({ id: 'h1' });

    const result = await service.manualAssignPartner('booking-nov21', 'partner-100');
    expect(result).toBeDefined();
    expect(prisma.booking.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'booking-nov21' },
        data: expect.objectContaining({ partnerId: 'partner-100', status: 'PARTNER_ASSIGNED' }),
      }),
    );
  });

  it('2. Same date, non-overlapping with buffer: allows booking when gap exceeds 30m buffer', async () => {
    // Existing booking: 10:00 UTC, 45m duration + 30m buffer = busy until 11:15 UTC
    const existing = {
      id: 'b-existing',
      status: 'PARTNER_ASSIGNED',
      scheduledAt: new Date('2099-11-20T10:00:00.000Z'),
      items: [{ serviceVariant: { durationMins: 45 } }],
    };

    // Target booking: starts at 12:00 UTC (well after 11:15 UTC)
    const target = {
      id: 'b-target',
      status: 'CONFIRMED',
      scheduledAt: new Date('2099-11-20T12:00:00.000Z'),
      items: [{ serviceVariant: { durationMins: 60 } }],
    };

    jest.spyOn(prisma.booking, 'findUnique')
      .mockResolvedValueOnce(target)
      .mockResolvedValueOnce({ ...target, status: 'PARTNER_ASSIGNED', partnerId: 'partner-100' });
    jest.spyOn(prisma.partner, 'findUnique').mockResolvedValue(activePartner);
    jest.spyOn(prisma.booking, 'findMany').mockResolvedValue([existing]);
    jest.spyOn(prisma.booking, 'update').mockResolvedValue({ ...target, status: 'PARTNER_ASSIGNED' });
    jest.spyOn(prisma.bookingStatusHistory, 'create').mockResolvedValue({ id: 'h1' });

    const result = await service.manualAssignPartner('b-target', 'partner-100');
    expect(result).toBeDefined();
  });

  it('3. Overlapping service duration: rejects with HTTP 409 Conflict', async () => {
    // Existing booking: 10:00 UTC, duration 60m (service runs until 11:00 UTC)
    const existing = {
      id: 'b-existing',
      status: 'PARTNER_ASSIGNED',
      scheduledAt: new Date('2099-11-20T10:00:00.000Z'),
      items: [{ serviceVariant: { durationMins: 60 } }],
    };

    // Target booking: starts at 10:30 UTC (during the existing service!)
    const target = {
      id: 'b-target',
      status: 'CONFIRMED',
      scheduledAt: new Date('2099-11-20T10:30:00.000Z'),
      items: [{ serviceVariant: { durationMins: 45 } }],
    };

    jest.spyOn(prisma.booking, 'findUnique').mockResolvedValue(target);
    jest.spyOn(prisma.partner, 'findUnique').mockResolvedValue(activePartner);
    jest.spyOn(prisma.booking, 'findMany').mockResolvedValue([existing]);

    await expect(service.manualAssignPartner('b-target', 'partner-100')).rejects.toThrow(ConflictException);
  });

  it('4. Overlapping buffer: rejects with HTTP 409 Conflict when target starts within the 30m buffer', async () => {
    // Existing: 10:00 UTC, 45m duration (service ends 10:45 UTC, buffer ends 11:15 UTC)
    const existing = {
      id: 'b-existing',
      status: 'PARTNER_ASSIGNED',
      scheduledAt: new Date('2099-11-20T10:00:00.000Z'),
      items: [{ serviceVariant: { durationMins: 45 } }],
    };

    // Target: starts at 11:00 UTC (15 mins into the 30-min buffer)
    const target = {
      id: 'b-target',
      status: 'CONFIRMED',
      scheduledAt: new Date('2099-11-20T11:00:00.000Z'),
      items: [{ serviceVariant: { durationMins: 30 } }],
    };

    jest.spyOn(prisma.booking, 'findUnique').mockResolvedValue(target);
    jest.spyOn(prisma.partner, 'findUnique').mockResolvedValue(activePartner);
    jest.spyOn(prisma.booking, 'findMany').mockResolvedValue([existing]);

    await expect(service.manualAssignPartner('b-target', 'partner-100')).rejects.toThrow(ConflictException);
  });

  it('5. Exact boundary after buffer: allowed when target starts at exact end of buffer', async () => {
    // Existing: 10:00 UTC, 45m duration + 30m buffer = 11:15 UTC
    const existing = {
      id: 'b-existing',
      status: 'PARTNER_ASSIGNED',
      scheduledAt: new Date('2099-11-20T10:00:00.000Z'),
      items: [{ serviceVariant: { durationMins: 45 } }],
    };

    // Target: starts at exactly 11:15 UTC
    const target = {
      id: 'b-target',
      status: 'CONFIRMED',
      scheduledAt: new Date('2099-11-20T11:15:00.000Z'),
      items: [{ serviceVariant: { durationMins: 30 } }],
    };

    jest.spyOn(prisma.booking, 'findUnique')
      .mockResolvedValueOnce(target)
      .mockResolvedValueOnce({ ...target, status: 'PARTNER_ASSIGNED', partnerId: 'partner-100' });
    jest.spyOn(prisma.partner, 'findUnique').mockResolvedValue(activePartner);
    jest.spyOn(prisma.booking, 'findMany').mockResolvedValue([existing]);
    jest.spyOn(prisma.booking, 'update').mockResolvedValue({ ...target, status: 'PARTNER_ASSIGNED' });
    jest.spyOn(prisma.bookingStatusHistory, 'create').mockResolvedValue({ id: 'h1' });

    const result = await service.manualAssignPartner('b-target', 'partner-100');
    expect(result).toBeDefined();
  });

  it('6. Cancelled and completed bookings: ignored and do not block availability', async () => {
    // A cancelled booking and a completed booking at the same time
    const cancelled = {
      id: 'b-cancelled',
      status: 'CANCELLED',
      scheduledAt: new Date('2099-11-20T10:00:00.000Z'),
      items: [{ serviceVariant: { durationMins: 60 } }],
    };
    const completed = {
      id: 'b-completed',
      status: 'COMPLETED',
      scheduledAt: new Date('2099-11-20T10:00:00.000Z'),
      items: [{ serviceVariant: { durationMins: 60 } }],
    };

    const target = {
      id: 'b-target',
      status: 'CONFIRMED',
      scheduledAt: new Date('2099-11-20T10:00:00.000Z'),
      items: [{ serviceVariant: { durationMins: 45 } }],
    };

    jest.spyOn(prisma.booking, 'findUnique')
      .mockResolvedValueOnce(target)
      .mockResolvedValueOnce({ ...target, status: 'PARTNER_ASSIGNED', partnerId: 'partner-100' });
    jest.spyOn(prisma.partner, 'findUnique').mockResolvedValue(activePartner);
    // Prisma query filters out non-blocking statuses, returning empty list
    jest.spyOn(prisma.booking, 'findMany').mockResolvedValue([]);
    jest.spyOn(prisma.booking, 'update').mockResolvedValue({ ...target, status: 'PARTNER_ASSIGNED' });
    jest.spyOn(prisma.bookingStatusHistory, 'create').mockResolvedValue({ id: 'h1' });

    const result = await service.manualAssignPartner('b-target', 'partner-100');
    expect(result).toBeDefined();
  });

  it('7. Inactive or unapproved partner: rejected', async () => {
    const target = {
      id: 'b-target',
      status: 'CONFIRMED',
      scheduledAt: new Date('2099-11-20T10:00:00.000Z'),
      items: [{ serviceVariant: { durationMins: 30 } }],
    };

    // Case 7a: Inactive partner
    jest.spyOn(prisma.booking, 'findUnique').mockResolvedValue(target);
    jest.spyOn(prisma.partner, 'findUnique').mockResolvedValue({ ...activePartner, isActive: false });
    await expect(service.manualAssignPartner('b-target', 'partner-100')).rejects.toThrow(BadRequestException);

    // Case 7b: Unapproved partner application
    jest.spyOn(prisma.partner, 'findUnique').mockResolvedValue({
      ...activePartner,
      isActive: true,
      user: { partnerApplication: { status: 'PENDING_VERIFICATION' } },
    });
    await expect(service.manualAssignPartner('b-target', 'partner-100')).rejects.toThrow(BadRequestException);
  });

  it('8. Reassignment excluding its own booking: allowed when otherwise available', async () => {
    // Booking b-reassign is currently PARTNER_ASSIGNED to partner-old
    const bookingToReassign = {
      id: 'b-reassign',
      status: 'PARTNER_ASSIGNED',
      partnerId: 'partner-old',
      scheduledAt: new Date('2099-11-20T10:00:00.000Z'),
      items: [{ serviceVariant: { durationMins: 45 } }],
    };

    const newPartner = {
      id: 'partner-new',
      userId: 'user-new',
      isActive: true,
      status: 'AVAILABLE',
      user: { partnerApplication: { status: 'APPROVED' } },
    };

    jest.spyOn(prisma.booking, 'findUnique')
      .mockResolvedValueOnce(bookingToReassign)
      .mockResolvedValueOnce({ ...bookingToReassign, partnerId: 'partner-new' });
    jest.spyOn(prisma.partner, 'findUnique').mockResolvedValue(newPartner);
    // newPartner has no other bookings in that slot (excluding b-reassign)
    jest.spyOn(prisma.booking, 'findMany').mockResolvedValue([]);
    jest.spyOn(prisma.booking, 'update').mockResolvedValue({ ...bookingToReassign, partnerId: 'partner-new' });
    jest.spyOn(prisma.bookingStatusHistory, 'create').mockResolvedValue({ id: 'h1' });
    jest.spyOn(prisma.booking, 'count').mockResolvedValue(0);

    const result = await service.reassignPartner('b-reassign', 'partner-new');
    expect(result).toBeDefined();
    expect(prisma.booking.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          partnerId: 'partner-new',
          id: { not: 'b-reassign' },
        }),
      }),
    );
  });

  it('9. Concurrency protection: partner-row lock is acquired inside transaction', async () => {
    const target = {
      id: 'b-target',
      status: 'CONFIRMED',
      scheduledAt: new Date('2099-11-20T10:00:00.000Z'),
      items: [{ serviceVariant: { durationMins: 45 } }],
    };

    jest.spyOn(prisma.booking, 'findUnique')
      .mockResolvedValueOnce(target)
      .mockResolvedValueOnce({ ...target, status: 'PARTNER_ASSIGNED', partnerId: 'partner-100' });
    jest.spyOn(prisma.partner, 'findUnique').mockResolvedValue(activePartner);
    jest.spyOn(prisma.booking, 'findMany').mockResolvedValue([]);
    jest.spyOn(prisma.booking, 'update').mockResolvedValue({ ...target, status: 'PARTNER_ASSIGNED' });
    jest.spyOn(prisma.bookingStatusHistory, 'create').mockResolvedValue({ id: 'h1' });

    await service.manualAssignPartner('b-target', 'partner-100');

    expect(prisma.$queryRaw).toHaveBeenCalled();
  });

  it('10. Rejection of assigning a booking whose scheduled start time has already passed', async () => {
    const pastBooking = {
      id: 'b-past',
      status: 'CONFIRMED',
      scheduledAt: new Date(Date.now() - 60 * 60 * 1000), // 1 hour in the past
      items: [{ serviceVariant: { durationMins: 45 } }],
    };

    jest.spyOn(prisma.booking, 'findUnique').mockResolvedValue(pastBooking);

    await expect(
      service.manualAssignPartner('b-past', 'partner-100'),
    ).rejects.toThrow(BadRequestException);
    await expect(
      service.manualAssignPartner('b-past', 'partner-100'),
    ).rejects.toThrow(/scheduled start time has already passed/i);
  });

  it('11. getBookings with requests filter sorts by nearest upcoming date first (scheduledAt asc)', async () => {
    jest.spyOn(prisma.booking, 'findMany').mockResolvedValue([]);

    await service.getBookings('requests');

    expect(prisma.booking.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ status: expect.anything() }),
        orderBy: { scheduledAt: 'asc' },
      }),
    );
  });

  it('12. getUnassignedAlerts flags unassigned bookings scheduled for tomorrow or today', async () => {
    const now = new Date();
    // 2 hours in future (today)
    const bookingToday = {
      id: 'b-alert-today',
      bookingNumber: 'STQ-TODAY01',
      status: 'CONFIRMED',
      partnerId: null,
      scheduledAt: new Date(now.getTime() + 2 * 60 * 60 * 1000),
      user: { fullName: 'Aman Sharma', phone: '9876543210' },
      items: [{ serviceVariant: { service: { name: 'Full Detailing' } } }],
    };

    // Tomorrow (26 hours in future)
    const bookingTomorrow = {
      id: 'b-alert-tmrw',
      bookingNumber: 'STQ-TMRW02',
      status: 'ASSIGNMENT_PENDING',
      partnerId: null,
      scheduledAt: new Date(now.getTime() + 26 * 60 * 60 * 1000),
      user: { fullName: 'Priya Patel', phone: '9123456780' },
      items: [{ serviceVariant: { service: { name: 'Bucket Wash' } } }],
    };

    jest.spyOn(prisma.booking, 'findMany').mockResolvedValue([bookingToday, bookingTomorrow]);

    const result = await service.getUnassignedAlerts();

    expect(result.count).toBeGreaterThanOrEqual(1);
    expect(result.alerts.some((a) => a.orderNumber === 'STQ-TODAY01')).toBe(true);
    expect(result.alerts[0].timeRemaining).toBeDefined();
  });
});
