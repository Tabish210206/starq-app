import { Prisma } from '@prisma/client';

// Read booking/payment state only after taking this lock in a transaction.
export async function lockBooking(tx: Prisma.TransactionClient, bookingId: string) {
  await tx.$queryRaw`SELECT id FROM "Booking" WHERE id = ${bookingId} FOR UPDATE`;
}
