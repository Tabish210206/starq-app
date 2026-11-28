import * as dotenv from 'dotenv';
dotenv.config();

import { PrismaClient } from '@prisma/client';

const prisma = new PrismaClient();

async function main() {
  const v1 = await prisma.serviceVariant.updateMany({
    where: { serviceId: 'a0000005-0000-4000-8000-000000000005' },
    data: { price: 199.0 },
  });
  console.log(`Updated Bucket Wash variants to 199: count = ${v1.count}`);

  const v2 = await prisma.serviceVariant.updateMany({
    where: { serviceId: 'a0000006-0000-4000-8000-000000000006' },
    data: { price: 299.0 },
  });
  console.log(`Updated Pressure Wash variants to 299: count = ${v2.count}`);
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
