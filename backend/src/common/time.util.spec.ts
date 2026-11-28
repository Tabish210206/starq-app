import {
  parseScheduledAt,
  isPastScheduledTime,
  calculatePriority,
  IST_OFFSET_MS,
} from './time.util';

describe('time.util', () => {
  describe('parseScheduledAt', () => {
    it('parses strict UTC ISO strings ending in Z', () => {
      const utcStr = '2026-11-17T08:30:00.000Z';
      const parsed = parseScheduledAt(utcStr);
      expect(parsed.toISOString()).toBe(utcStr);
      expect(parsed.getTime()).toBe(new Date(utcStr).getTime());
    });

    it('parses strings with explicit +05:30 offset', () => {
      const istStr = '2026-11-17T14:00:00+05:30';
      const parsed = parseScheduledAt(istStr);
      // 14:00 IST is 08:30 UTC
      expect(parsed.toISOString()).toBe('2026-11-17T08:30:00.000Z');
    });

    it('treats naive ISO strings without timezone offset as IST and converts to UTC', () => {
      const naiveStr = '2026-11-17T14:00:00';
      const parsed = parseScheduledAt(naiveStr);
      expect(parsed.toISOString()).toBe('2026-11-17T08:30:00.000Z');
    });

    it('throws error for invalid date strings', () => {
      expect(() => parseScheduledAt('invalid-date')).toThrow('Invalid scheduled date');
    });
  });

  describe('isPastScheduledTime', () => {
    const nowMs = new Date('2026-11-17T08:30:00.000Z').getTime();

    it('returns true if scheduled time is in the past', () => {
      const pastDate = new Date('2026-11-17T08:29:59.000Z');
      expect(isPastScheduledTime(pastDate, nowMs)).toBe(true);
    });

    it('returns true if scheduled time is exactly now (no grace tolerance)', () => {
      const exactNow = new Date('2026-11-17T08:30:00.000Z');
      expect(isPastScheduledTime(exactNow, nowMs)).toBe(true);
    });

    it('returns true if scheduled time is 30 seconds ago (strict zero-tolerance vs old 60s tolerance)', () => {
      const thirtySecondsAgo = new Date(nowMs - 30 * 1000);
      expect(isPastScheduledTime(thirtySecondsAgo, nowMs)).toBe(true);
    });

    it('returns false if scheduled time is in the future', () => {
      const futureDate = new Date('2026-11-17T08:30:01.000Z');
      expect(isPastScheduledTime(futureDate, nowMs)).toBe(false);
    });
  });

  describe('calculatePriority', () => {
    const nowMs = new Date('2026-11-17T12:00:00.000Z').getTime();

    it('classifies past slots as OVERDUE', () => {
      const pastDate = new Date(nowMs - 60 * 1000);
      expect(calculatePriority(pastDate, nowMs).category).toBe('OVERDUE');
      expect(calculatePriority(pastDate, nowMs).timeRemainingText).toContain('Overdue');
    });

    it('classifies slots within 24 hours as RED', () => {
      const in2Hours = new Date(nowMs + 2 * 3600 * 1000);
      expect(calculatePriority(in2Hours, nowMs).category).toBe('RED');

      const exact24Hours = new Date(nowMs + 24 * 3600 * 1000);
      expect(calculatePriority(exact24Hours, nowMs).category).toBe('RED');
    });

    it('classifies slots between 24 and 48 hours as YELLOW', () => {
      const in24Hours1Sec = new Date(nowMs + 24 * 3600 * 1000 + 1000);
      expect(calculatePriority(in24Hours1Sec, nowMs).category).toBe('YELLOW');

      const exact48Hours = new Date(nowMs + 48 * 3600 * 1000);
      expect(calculatePriority(exact48Hours, nowMs).category).toBe('YELLOW');
    });

    it('classifies slots over 48 hours (49h+) as GREEN', () => {
      const in48Hours1Sec = new Date(nowMs + 48 * 3600 * 1000 + 1000);
      expect(calculatePriority(in48Hours1Sec, nowMs).category).toBe('GREEN');

      const in72Hours = new Date(nowMs + 72 * 3600 * 1000);
      expect(calculatePriority(in72Hours, nowMs).category).toBe('GREEN');
    });
  });
});
