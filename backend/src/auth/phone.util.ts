/**
 * Normalises an Indian mobile number to its 10-digit national form.
 * Accepts "+91 98765 43210", "09876543210", "919876543210", "9876543210".
 * Returns null when the input is not a valid Indian mobile number.
 */
export function normalizeIndianPhone(raw?: string | null): string | null {
  if (!raw) return null;
  let digits = String(raw).replace(/\D/g, '');
  if (digits.length === 12 && digits.startsWith('91')) digits = digits.slice(2);
  if (digits.length === 11 && digits.startsWith('0')) digits = digits.slice(1);
  if (!/^[6-9]\d{9}$/.test(digits)) return null;
  return digits;
}

/** All stored spellings we may find for the same number (legacy rows were saved raw). */
export function phoneLookupVariants(normalized: string): string[] {
  return [normalized, `+91${normalized}`, `91${normalized}`, `0${normalized}`, `+91 ${normalized}`];
}
