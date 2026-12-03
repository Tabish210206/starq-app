/**
 * Creates (or promotes) an ADMIN user.
 * Usage: provision ADMIN_PASSWORD in the environment, then npm run create-admin -- <email> [fullName] [phone]
 */
import { PrismaClient } from '@prisma/client';
import { hashProvisioningPassword } from './provisioning-password';
import { normalizeIndianPhone } from '../src/auth/phone.util';
import { isEmail } from 'class-validator';

async function main() {
  const [rawEmail, fullName = 'STARQ Admin', rawPhone] = process.argv.slice(2);
  const email = rawEmail?.trim().toLowerCase();
  if (!email || !isEmail(email)) throw new Error('Supply a valid admin email');
  const phone = rawPhone ? normalizeIndianPhone(rawPhone) : null;
  if (rawPhone && !phone) throw new Error('Supply a valid Indian mobile number or omit it');
  const password = await hashProvisioningPassword('ADMIN_PASSWORD');
  const prisma = new PrismaClient();
  try {
    const user = await prisma.$transaction(async (tx) => {
      const admin = await tx.user.upsert({
        where: { email },
        update: { role: 'ADMIN', password },
        create: { email, password, fullName, phone, role: 'ADMIN', roles: ['ADMIN'] },
        select: { id: true, email: true },
      });
      await tx.user.updateMany({
        where: { id: admin.id, NOT: { roles: { has: 'ADMIN' } } },
        data: { roles: { push: 'ADMIN' } },
      });
      return admin;
    });
    console.log(`Admin ready: ${user.email} (id ${user.id})`);
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((e) => {
  console.error(e.message);
  process.exitCode = 1;
});
