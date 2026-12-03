/**
 * Creates a new ADMIN user.
 * Usage: provision ADMIN_PASSWORD in the environment, then npm run create-admin -- <email> [fullName] [phone]
 */
import { PrismaClient } from '@prisma/client';
import { hashProvisioningPassword } from './provisioning-password';
import { normalizeIndianPhone, phoneLookupVariants } from '../src/auth/phone.util';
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
    const collision = await prisma.user.findFirst({
      where: {
        OR: [
          { email: { equals: email, mode: 'insensitive' } },
          ...(phone ? [{ phone: { in: phoneLookupVariants(phone) } }] : []),
        ],
      },
      select: { id: true },
    });
    if (collision) throw new Error('Admin email or phone is already in use');
    const user = await prisma.user.create({
      data: { email, password, fullName, phone, role: 'ADMIN', roles: ['ADMIN'] },
      select: { id: true, email: true },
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
