import { BookingStatus, Prisma } from '@prisma/client';

/** Jobs that hold a partner's time. */
export const BLOCKING_SCHEDULE_STATUSES: BookingStatus[] = [
  'PARTNER_ASSIGNED',
  'PARTNER_ON_THE_WAY',
  'PARTNER_ARRIVED',
  'SERVICE_STARTED',
  'SERVICE_IN_PROGRESS',
];

export function getSchedulingBufferMinutes(): number {
  const envVal = process.env.PARTNER_SCHEDULING_BUFFER_MINUTES;
  if (!envVal) return 30;
  const parsed = parseInt(envVal, 10);
  return isNaN(parsed) || parsed < 0 ? 30 : parsed;
}

type Scheduled = {
  id: string;
  scheduledAt: Date | string;
  items?: Array<{ serviceVariant?: { durationMins?: number | null } | null }>;
};

export function computeBookingDurationMinutes(booking: Pick<Scheduled, 'items'>): number {
  if (!booking.items || booking.items.length === 0) return 30;
  const total = booking.items.reduce((sum, it) => sum + (it.serviceVariant?.durationMins ?? 30), 0);
  return total > 0 ? total : 30;
}

/** The first job overlapping the target slot, each slot lasting the service time plus the travel buffer. */
export function findScheduleConflict<T extends Scheduled & { status: string }>(
  target: Scheduled, existing: T[], bufferMins: number,
): { booking: T; startMs: number; endMs: number } | null {
  const slot = (b: Scheduled) => {
    const startMs = new Date(b.scheduledAt).getTime();
    return { startMs, endMs: startMs + (computeBookingDurationMinutes(b) + bufferMins) * 60_000 };
  };
  const wanted = slot(target);
  for (const booking of existing) {
    if (booking.id === target.id || !BLOCKING_SCHEDULE_STATUSES.includes(booking.status as BookingStatus)) continue;
    const taken = slot(booking);
    if (wanted.startMs < taken.endMs && taken.startMs < wanted.endMs) return { booking, ...taken };
  }
  return null;
}

/** Partner areas are free text ("Noida, 201301"). An empty area means the partner has no limit set. */
export function servesArea(
  serviceArea: string | null | undefined,
  address?: { line1?: string | null; line2?: string | null; city?: string | null; zipCode?: string | null } | null,
): boolean {
  const areas = (serviceArea ?? '').toLowerCase().split(/[,;/|]/).map((a) => a.trim()).filter(Boolean);
  if (!areas.length || !address) return true;
  const place = [address.line1, address.line2, address.city, address.zipCode].filter(Boolean).join(' ').toLowerCase();
  const city = address.city?.trim().toLowerCase();
  return areas.some((area) => place.includes(area) || (!!city && area.includes(city)));
}

/** Makes a BUSY partner AVAILABLE again, unless they are offline or still hold another job. */
export function releasePartner(tx: Prisma.TransactionClient, partnerId: string, finishedBookingId: string) {
  return tx.partner.updateMany({
    where: {
      id: partnerId, status: 'BUSY',
      bookings: { none: { id: { not: finishedBookingId }, status: { in: BLOCKING_SCHEDULE_STATUSES } } },
    },
    data: { status: 'AVAILABLE' },
  });
}
