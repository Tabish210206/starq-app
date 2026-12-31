import { Test, TestingModule } from '@nestjs/testing';
import { AssignmentsService } from './assignments.service';
import { PrismaService } from '../prisma/prisma.service';
import { NotificationsService } from '../notifications/notifications.service';

describe('AssignmentsService', () => {
  let service: AssignmentsService;
  let prisma: PrismaService;

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        AssignmentsService,
        {
          provide: PrismaService,
          useValue: {
            booking: { 
              findUnique: jest.fn(),
              findMany: jest.fn().mockResolvedValue([]),
              update: jest.fn()
            },
            partner: {
              findMany: jest.fn(),
              updateMany: jest.fn().mockResolvedValue({ count: 1 }),
            },
            bookingStatusHistory: {
              create: jest.fn()
            },
            $queryRaw: jest.fn(),
            $transaction: jest.fn((run) => run(prisma)),
          },
        },
        {
          provide: NotificationsService,
          useValue: { sendNotification: jest.fn() }
        }
      ],
    }).compile();

    service = module.get<AssignmentsService>(AssignmentsService);
    prisma = module.get<PrismaService>(PrismaService);
  });

  it('should transition to ASSIGNMENT_PENDING if no partner is available', async () => {
    jest.spyOn(prisma.booking, 'findUnique').mockResolvedValue({ id: 'b1', status: 'CONFIRMED', scheduledAt: new Date(Date.now() + 3_600_000) } as any);
    jest.spyOn(prisma.partner, 'findMany').mockResolvedValue([]);

    await service.autoAssign('b1');

    expect(prisma.booking.update).toHaveBeenCalledWith({
      where: { id: 'b1' },
      data: { status: 'ASSIGNMENT_PENDING' }
    });
  });

  it('should assign a partner and transition to PARTNER_ASSIGNED', async () => {
    jest.spyOn(prisma.booking, 'findUnique').mockResolvedValue({ id: 'b1', status: 'CONFIRMED', scheduledAt: new Date(Date.now() + 3_600_000) } as any);
    jest.spyOn(prisma.partner, 'findMany').mockResolvedValue([{ id: 'p1' }] as any);

    await service.autoAssign('b1');

    expect(prisma.booking.update).toHaveBeenLastCalledWith({
      where: { id: 'b1' },
      data: { status: 'PARTNER_ASSIGNED', partnerId: 'p1' },
    });
  });
});
