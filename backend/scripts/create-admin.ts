/**
 * Creates (or promotes) an ADMIN user.
 * Usage:  npm run create-admin -- admin@starq.in "StrongPass123" "STARQ Admin" 9876543210
 */
import { PrismaClient } from '@prisma/client';
import * as bcrypt from 'bcryptjs';

async function main() {
  const [email, password, fullName = 'STARQ Admin', phone] = process.argv.slice(2);
  if (!email || !password) {
    console.error('Usage: npm run create-admin -- <email> <password> [fullName] [phone]');
    process.exit(1);
  }
  if (password.length < 6) {
    console.error('Password must be at least 6 characters');
    process.exit(1);
  }
  const prisma = new PrismaClient();
  const hash = await bcrypt.hash(password, 10);
  const user = await prisma.user.upsert({
    where: { email: email.trim().toLowerCase() },
    update: { role: 'ADMIN', password: hash },
    create: {
      email: email.trim().toLowerCase(),
      password: hash,
      fullName,
      phone: phone || null,
      role: 'ADMIN',
    },
  });
  console.log(`Admin ready: ${user.email} (id ${user.id})`);
  await prisma.$disconnect();
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
