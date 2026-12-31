/**
 * Time and Timezone Utility for Asia/Kolkata (IST = UTC +05:30)
 * All timestamps stored in database are UTC Date objects.
 */

export const IST_OFFSET_MINUTES = 330; // +05:30
export const IST_OFFSET_MS = IST_OFFSET_MINUTES * 60 * 1000;

/**
 * Parses an incoming scheduledAt input into a valid UTC Date.
 * If a naive ISO string without timezone offset is provided (e.g. "2026-11-17T14:00:00"),
 * it interprets the date and time as Asia/Kolkata (IST) and converts to UTC.
 */
export function parseScheduledAt(input: string | Date | undefined | null): Date {
  if (!input) {
    throw new Error('Scheduled date and time is required');
  }

  if (input instanceof Date) {
    if (isNaN(input.getTime())) {
      throw new Error('Invalid scheduled date');
    }
    return input;
  }

  const str = input.trim();
  // Check if string contains explicit timezone indicator (Z or +/-HH:mm or +/-HHmm)
  const hasTimezone = /Z|[+-]\d{2}(:?\d{2})?$/i.test(str);

  if (hasTimezone) {
    const d = new Date(str);
    if (isNaN(d.getTime())) {
      throw new Error('Invalid ISO date string');
    }
    return d;
  }

  // Naive string: Parse as Asia/Kolkata (IST)
  // Format: YYYY-MM-DDTHH:mm:ss.sss or YYYY-MM-DD HH:mm:ss
  const match = str.match(/^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2}))?/);
  if (!match) {
    const fallback = new Date(str);
    if (isNaN(fallback.getTime())) {
      throw new Error('Invalid scheduled date format');
    }
    return fallback;
  }

  const year = parseInt(match[1], 10);
  const month = parseInt(match[2], 10) - 1; // 0-indexed
  const day = parseInt(match[3], 10);
  const hour = parseInt(match[4], 10);
  const minute = parseInt(match[5], 10);
  const second = match[6] ? parseInt(match[6], 10) : 0;

  // Construct UTC timestamp from IST components by subtracting 5 hours 30 mins
  const utcMillis = Date.UTC(year, month, day, hour, minute, second) - IST_OFFSET_MS;
  return new Date(utcMillis);
}

/**
 * Validates that the scheduled start time is strictly in the future.
 * No tolerance window is applied: past start times are rejected immediately.
 */
export function isPastScheduledTime(scheduledDate: Date, nowMs: number = Date.now()): boolean {
  return scheduledDate.getTime() <= nowMs;
}

/** Midnight IST of the current Indian calendar day, whatever timezone the server runs in. */
export function startOfIstDay(nowMs: number = Date.now()): Date {
  const dayMs = 24 * 60 * 60 * 1000;
  return new Date(Math.floor((nowMs + IST_OFFSET_MS) / dayMs) * dayMs - IST_OFFSET_MS);
}

export type PriorityLevel = 'OVERDUE' | 'RED' | 'YELLOW' | 'GREEN';

/**
 * Categorizes an unassigned booking according to STARQ priority rules:
 * - OVERDUE: Scheduled time has already passed (diffMs < 0)
 * - RED (URGENT): <= 24 hours remaining (0 <= diffHours <= 24)
 * - YELLOW (ATTENTION): > 24 hours and <= 48 hours remaining
 * - GREEN (NORMAL): >= 49 hours (or > 48 hours) remaining
 */
export function calculatePriority(scheduledDate: Date, nowMs: number = Date.now()): {
  category: PriorityLevel;
  diffHours: number;
  timeRemainingText: string;
} {
  const diffMs = scheduledDate.getTime() - nowMs;

  if (diffMs < 0) {
    const passedMs = Math.abs(diffMs);
    const h = Math.floor(passedMs / (1000 * 60 * 60));
    const m = Math.floor((passedMs % (1000 * 60 * 60)) / (1000 * 60));
    const label = h > 0 ? `${h}h ${m}m` : `${m}m`;
    return {
      category: 'OVERDUE',
      diffHours: diffMs / (1000 * 60 * 60),
      timeRemainingText: `Overdue by ${label} (Action required)`,
    };
  }

  const diffHours = diffMs / (1000 * 60 * 60);
  const h = Math.floor(diffHours);
  const m = Math.floor((diffMs % (1000 * 60 * 60)) / (1000 * 60));
  const timeText = h > 0 ? `${h}h ${m}m remaining` : `${m}m remaining`;

  if (diffHours <= 24) {
    return { category: 'RED', diffHours, timeRemainingText: timeText };
  } else if (diffHours <= 48) {
    return { category: 'YELLOW', diffHours, timeRemainingText: timeText };
  } else {
    return { category: 'GREEN', diffHours, timeRemainingText: timeText };
  }
}
