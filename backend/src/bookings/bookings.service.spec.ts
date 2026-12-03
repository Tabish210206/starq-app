import { Test, TestingModule } from '@nestjs/testing';
import { BadRequestException } from '@nestjs/common';
import { BookingsService } from './bookings.service';
import { PrismaService } from '../prisma/prisma.service';
import { PricingService } from '../pricing/pricing.service';
import { PaymentsService } from '../payments/payments.service';


describe('BookingsService', () => {
  let service: BookingsService;
  let prisma: PrismaService;
  let pricing: PricingService;

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        BookingsService,
        { provide: PaymentsService, useValue: {} },
        {
          provide: PrismaService,
          useValue: {
            checkoutAttempt: { findFirst: jest.fn().mockResolvedValue(null), updateMany: jest.fn() },
            address: { findFirst: jest.fn(), create: jest.fn() },
            vehicle: { findFirst: jest.fn(), create: jest.fn() },
            vehicleType: { findFirst: jest.fn(), create: jest.fn() },
            service: { findUnique: jest.fn(), findFirst: jest.fn() },
            booking: { findFirst: jest.fn() },
            partnerLocation: { findFirst: jest.fn() },
            $transaction: jest.fn(),
            payment: { create: jest.fn() },
          },
        },
        {
          provide: PricingService,
          useValue: {
            getQuote: jest.fn(),
          },
        },
      ],
    }).compile();

    service = module.get<BookingsService>(BookingsService);
    prisma = module.get<PrismaService>(PrismaService);
    pricing = module.get<PricingService>(PricingService);
  });

  it('should be defined', () => {
    expect(service).toBeDefined();
  });

  it('should throw BadRequestException if addressId is not found or does not belong to user (foreign address)', async () => {
    jest.spyOn(prisma.address, 'findFirst').mockResolvedValue(null);

    await expect(service.create('u1', { 
      vehicleId: 'v1', 
      serviceId: 's1', 
      addressId: 'foreign_or_invalid_addr', 
      scheduledAt: new Date().toISOString() 
    })).rejects.toThrow(BadRequestException);
  });

  it('should throw BadRequestException if addressId is archived', async () => {
    jest.spyOn(prisma.address, 'findFirst').mockResolvedValue({
      id: 'a1_archived',
      userId: 'u1',
      line2: '[ARCHIVED] Home',
    } as any);

    await expect(service.create('u1', { 
      vehicleId: 'v1', 
      serviceId: 's1', 
      addressId: 'a1_archived', 
      scheduledAt: new Date().toISOString() 
    })).rejects.toThrow(BadRequestException);
  });

  it('should throw BadRequestException if both addressId and addressData are missing', async () => {
    await expect(service.create('u1', { 
      vehicleId: 'v1', 
      serviceId: 's1', 
      scheduledAt: new Date().toISOString() 
    })).rejects.toThrow(BadRequestException);
  });

  it('should throw BadRequestException if addressData is missing required line1 or city', async () => {
    await expect(service.create('u1', { 
      vehicleId: 'v1', 
      serviceId: 's1', 
      scheduledAt: new Date().toISOString(),
      addressData: { line1: '', city: 'Noida' }
    })).rejects.toThrow(BadRequestException);
  });



  it('should throw BadRequestException if serviceId is missing or empty', async () => {
    jest.spyOn(prisma.address, 'findFirst').mockResolvedValue({ id: 'a1', userId: 'u1' } as any);
    jest.spyOn(prisma.vehicle, 'findFirst').mockResolvedValue({ id: 'v1', userId: 'u1' } as any);

    await expect(service.create('u1', { 
      vehicleId: 'v1', 
      serviceId: '', 
      addressId: 'a1', 
      scheduledAt: new Date().toISOString() 
    })).rejects.toThrow(BadRequestException);
  });

  it('should throw BadRequestException if serviceId does not exist in database', async () => {
    jest.spyOn(prisma.address, 'findFirst').mockResolvedValue({ id: 'a1', userId: 'u1' } as any);
    jest.spyOn(prisma.vehicle, 'findFirst').mockResolvedValue({ id: 'v1', userId: 'u1' } as any);
    jest.spyOn((prisma as any).service, 'findUnique').mockResolvedValue(null);

    await expect(service.create('u1', { 
      vehicleId: 'v1', 
      serviceId: 'nonexistent_service_id', 
      addressId: 'a1', 
      scheduledAt: new Date().toISOString() 
    })).rejects.toThrow(BadRequestException);
  });

  it('should throw BadRequestException if service has no variants configured', async () => {
    jest.spyOn(prisma.address, 'findFirst').mockResolvedValue({ id: 'a1', userId: 'u1' } as any);
    jest.spyOn(prisma.vehicle, 'findFirst').mockResolvedValue({ id: 'v1', userId: 'u1' } as any);
    jest.spyOn((prisma as any).service, 'findUnique').mockResolvedValue({ id: 's1', name: 'Wash', variants: [] } as any);

    await expect(service.create('u1', { 
      vehicleId: 'v1', 
      serviceId: 's1', 
      addressId: 'a1', 
      scheduledAt: new Date().toISOString() 
    })).rejects.toThrow(BadRequestException);
  });

  it('should throw BadRequestException if vehicleId is provided but does not belong to user', async () => {
    jest.spyOn(prisma.address, 'findFirst').mockResolvedValue({ id: 'a1', userId: 'u1' } as any);
    jest.spyOn(prisma.vehicle, 'findFirst').mockResolvedValue(null);

    await expect(service.create('u1', { 
      vehicleId: 'foreign_vehicle_id', 
      serviceId: 's1', 
      addressId: 'a1', 
      scheduledAt: new Date().toISOString() 
    })).rejects.toThrow(BadRequestException);
  });

  it('should reject booking if car vehicle is paired with bike service', async () => {
    jest.spyOn(prisma.address, 'findFirst').mockResolvedValue({ id: 'a1', userId: 'u1' } as any);
    jest.spyOn(prisma.vehicle, 'findFirst').mockResolvedValue({
      id: 'v_car',
      userId: 'u1',
      vehicleType: { name: 'CAR' },
    } as any);
    jest.spyOn((prisma as any).service, 'findUnique').mockResolvedValue({
      id: 's_bike',
      name: 'Bucket Wash',
      category: 'BIKE',
      variants: [{ id: 'var_b', price: 299 }],
    } as any);

    await expect(service.create('u1', { 
      vehicleId: 'v_car', 
      serviceId: 's_bike', 
      addressId: 'a1', 
      scheduledAt: new Date().toISOString() 
    })).rejects.toThrow(BadRequestException);
  });

  it('should reject booking if bike vehicle is paired with car service', async () => {
    jest.spyOn(prisma.address, 'findFirst').mockResolvedValue({ id: 'a1', userId: 'u1' } as any);
    jest.spyOn(prisma.vehicle, 'findFirst').mockResolvedValue({
      id: 'v_bike',
      userId: 'u1',
      vehicleType: { name: 'BIKE' },
    } as any);
    jest.spyOn((prisma as any).service, 'findUnique').mockResolvedValue({
      id: 's_car',
      name: 'Exterior Wash',
      category: 'CAR',
      variants: [{ id: 'var_c', price: 249 }],
    } as any);

    await expect(service.create('u1', { 
      vehicleId: 'v_bike', 
      serviceId: 's_car', 
      addressId: 'a1', 
      scheduledAt: new Date().toISOString() 
    })).rejects.toThrow(BadRequestException);
  });


  it('getPartnerLocation should return available false if booking status not active', async () => {
    jest.spyOn(prisma.booking, 'findFirst').mockResolvedValue({ id: 'b1', status: 'CONFIRMED' } as any);
    const result = await service.getPartnerLocation('b1', 'u1');
    expect(result.available).toBe(false);
  });

  it('getPartnerLocation should return location if available', async () => {
    jest.spyOn(prisma.booking, 'findFirst').mockResolvedValue({ id: 'b1', partnerId: 'p1', status: 'SERVICE_STARTED' } as any);
    jest.spyOn(prisma.partnerLocation, 'findFirst').mockResolvedValue({ latitude: 12, longitude: 34 } as any);
    const result = await service.getPartnerLocation('b1', 'u1');
    expect(result.available).toBe(true);
    expect(result.latitude).toBe(12);
  });


  it('should reject booking when vehicleId is omitted and user has no vehicle of matching category', async () => {
    jest.spyOn(prisma.address, 'findFirst').mockResolvedValue({ id: 'a1', userId: 'u1' } as any);
    jest.spyOn(prisma.vehicle, 'findFirst').mockResolvedValue(null);

    jest.spyOn((prisma as any).service, 'findUnique').mockResolvedValue({
      id: 's_bike_bucket',
      name: 'Bucket Wash',
      category: 'BIKE',
      variants: [{ id: 'var_b', price: 299 }],
    } as any);

    await expect(
      service.create('u1', {
        serviceId: 's_bike_bucket',
        addressId: 'a1',
        scheduledAt: new Date(Date.now() + 3 * 3_600_000).toISOString(),
      }),
    ).rejects.toThrow('Please select or add a vehicle to complete your booking');
  });
});
