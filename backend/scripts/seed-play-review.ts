import { PrismaClient, Role } from '@prisma/client';
import { validateEnvironment } from '../src/config/runtime-config';
import { hashProvisioningPassword } from './provisioning-password';

const accounts = [
  { id: 'play-review-customer', email: 'customer@review.starq.invalid', fullName: 'Play Review Customer', role: Role.CUSTOMER, roles: [Role.CUSTOMER] },
  { id: 'play-review-partner', email: 'partner@review.starq.invalid', fullName: 'Play Review Partner', role: Role.PARTNER, roles: [Role.CUSTOMER, Role.PARTNER] },
  { id: 'play-review-admin', email: 'admin@review.starq.invalid', fullName: 'Play Review Admin', role: Role.ADMIN, roles: [Role.ADMIN] },
];

async function main() {
  if (process.env.PLAY_REVIEW_MODE !== 'true') throw new Error('Set PLAY_REVIEW_MODE=true on an isolated review database');
  validateEnvironment(process.env);
  const keys = accounts.map(({ role }) => `PLAY_REVIEW_${role}_PASSWORD`);
  if (new Set(keys.map((key) => process.env[key])).size !== keys.length) {
    throw new Error('Set a different password for each Play reviewer account');
  }
  const passwords = await Promise.all(keys.map(hashProvisioningPassword));
  const prisma = new PrismaClient();
  try {
    await prisma.$transaction(async (tx) => {
      // Review admins have global access. Refuse any database with non-fixture users.
      await tx.$executeRaw`LOCK TABLE "User" IN SHARE ROW EXCLUSIVE MODE`;
      const existing = await tx.user.findMany({ select: { id: true, email: true }, take: accounts.length + 1 });
      if (existing.some((user) => !accounts.some(({ id, email }) => user.id === id && user.email === email))) {
        throw new Error('Refusing to seed reviewer admins into a database with other accounts');
      }
      for (const [index, { id, ...account }] of accounts.entries()) {
        const password = passwords[index];
        await tx.user.upsert({ where: { id }, update: { ...account, password }, create: { id, ...account, password } });
      }

      const [customer, partner] = accounts;
      const profile = await tx.partner.upsert({
        where: { userId: partner.id },
        update: {},
        create: { userId: partner.id, serviceArea: 'Play review only', totalCompletedJobs: 1 },
      });
      const vehicleType = await tx.vehicleType.findFirst({ where: { name: 'CAR' }, select: { id: true } })
        ?? await tx.vehicleType.create({ data: { name: 'CAR' }, select: { id: true } });
      const vehicle = await tx.vehicle.upsert({
        where: { id: 'play-review-car' }, update: {},
        create: { id: 'play-review-car', userId: customer.id, vehicleTypeId: vehicleType.id, make: 'Sample', model: 'Car' },
      });
      const address = await tx.address.upsert({
        where: { id: 'play-review-address' }, update: {},
        create: { id: 'play-review-address', userId: customer.id, line1: 'Sample address — not for dispatch', city: 'Play review' },
      });
      const service = await tx.service.upsert({
        where: { id: 'play-review-service' }, update: {},
        create: { id: 'play-review-service', name: 'Sample Wash (Review Only)', category: 'CAR' },
      });
      const variant = await tx.serviceVariant.upsert({
        where: { id: 'play-review-wash' }, update: {},
        create: { id: 'play-review-wash', serviceId: service.id, name: 'Sample Exterior Wash', price: 149 },
      });
      await tx.booking.upsert({
        where: { id: 'play-review-completed-booking' }, update: {},
        create: {
          id: 'play-review-completed-booking', userId: customer.id, partnerId: profile.id,
          vehicleId: vehicle.id, addressId: address.id, status: 'COMPLETED',
          scheduledAt: new Date(Date.now() - 24 * 60 * 60 * 1000),
          items: { create: { serviceVariantId: variant.id, priceAtBooking: 0 } },
          history: { create: { status: 'COMPLETED', notes: 'Synthetic history; no service or payment took place.' } },
        },
      });
    });
    console.log(`Play reviewer password login: ${accounts.map(({ email }) => email).join(', ')}`);
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
