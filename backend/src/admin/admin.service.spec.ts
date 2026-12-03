import { Test, TestingModule } from '@nestjs/testing';
import { AdminService } from './admin.service';
import { PrismaService } from '../prisma/prisma.service';
import { NotificationsService } from '../notifications/notifications.service';
import { ComplaintsService } from '../complaints/complaints.service';
import { NotFoundException, BadRequestException } from '@nestjs/common';

describe('AdminService', () => {
  let service: AdminService;
  let prisma: any;

  // Fixtures use fixed November 2026 bookings; pin the clock before them so the specs never expire.
  let clock: jest.SpyInstance;
  beforeEach(() => { clock = jest.spyOn(Date, 'now').mockReturnValue(Date.parse('2026-11-01T00:00:00.000Z')); });
  afterEach(() => clock.mockRestore());

  beforeEach(async () => {
    const mockPrisma: any = {
      booking: { findMany: jest.fn(), findUnique: jest.fn(), update: jest.fn(), count: jest.fn() },
      partner: { findMany: jest.fn(), findUnique: jest.fn(), update: jest.fn() },
      bookingStatusHistory: { create: jest.fn() },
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

  it('should list bookings', async () => {
    jest.spyOn(prisma.booking, 'findMany').mockResolvedValue([]);
    expect(await service.getBookings()).toEqual([]);
  });

  it('should list partners', async () => {
    jest.spyOn(prisma.partner, 'findMany').mockResolvedValue([]);
    expect(await service.getPartners()).toEqual([]);
  });

  it('should manually assign a partner', async () => {
    jest.spyOn(prisma.booking, 'findUnique')
      .mockResolvedValueOnce({
        id: 'b1',
        status: 'CONFIRMED',
        scheduledAt: new Date('2026-11-20T10:00:00.000Z'),
        items: [{ serviceVariant: { durationMins: 45 } }],
      } as any)
      .mockResolvedValueOnce({ id: 'b1', status: 'PARTNER_ASSIGNED' } as any);
    jest.spyOn(prisma.partner, 'findUnique').mockResolvedValue({ id: 'p1', isActive: true, status: 'AVAILABLE' } as any);
    jest.spyOn(prisma.booking, 'findMany').mockResolvedValue([]);
    jest.spyOn(prisma.booking, 'update').mockResolvedValue({ id: 'b1' } as any);
    jest.spyOn(prisma.bookingStatusHistory, 'create').mockResolvedValue({ id: 'h1' } as any);

    await service.manualAssignPartner('b1', 'p1');
    expect(prisma.$transaction).toHaveBeenCalled();
  });

  it('should throw if partner account is deactivated', async () => {
    jest.spyOn(prisma.booking, 'findUnique').mockResolvedValue({
      id: 'b1',
      status: 'CONFIRMED',
      scheduledAt: new Date('2026-11-20T10:00:00.000Z'),
    } as any);
    jest.spyOn(prisma.partner, 'findUnique').mockResolvedValue({ id: 'p1', isActive: false } as any);

    await expect(service.manualAssignPartner('b1', 'p1')).rejects.toThrow(BadRequestException);
  });
});
