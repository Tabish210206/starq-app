import { HttpException, HttpStatus, Injectable, Logger, ServiceUnavailableException, BadRequestException } from '@nestjs/common';

/** The address shape the app's location screens consume. */
export type GeocodedAddress = {
  label: string;
  fullAddress: string;
  street: string;
  area: string;
  city: string;
  state: string;
  pincode: string;
  latitude: number;
  longitude: number;
};

type Component = { long_name?: unknown; types?: unknown };
type Result = { formatted_address?: unknown; address_components?: unknown; geometry?: { location?: { lat?: unknown; lng?: unknown } } };

const endpoint = 'https://maps.googleapis.com/maps/api/geocode/json';
const maxResults = 6;
// Google's Geocoding policy allows caching results for up to 30 days; a day keeps the cache small.
const cacheTtlMs = 24 * 3_600_000;
const cacheEntries = 2_000;
const userCallsPerMinute = 30;
const requestTimeoutMs = 5_000;

function text(value: unknown) {
  return typeof value === 'string' ? value.trim() : '';
}

function component(components: Component[], ...types: string[]) {
  for (const type of types) {
    const match = components.find((c) => Array.isArray(c.types) && c.types.includes(type));
    if (match) return text(match.long_name);
  }
  return '';
}

function normalize(result: Result): GeocodedAddress | undefined {
  const lat = result.geometry?.location?.lat;
  const lng = result.geometry?.location?.lng;
  if (typeof lat !== 'number' || typeof lng !== 'number' || !Number.isFinite(lat) || !Number.isFinite(lng)) return undefined;
  const components = Array.isArray(result.address_components) ? result.address_components as Component[] : [];
  const fullAddress = text(result.formatted_address).replace(/,\s*India$/, '');
  const street = component(components, 'route', 'premise', 'street_address');
  const area = component(components, 'sublocality_level_1', 'sublocality', 'neighborhood');
  const city = component(components, 'locality', 'postal_town', 'administrative_area_level_3', 'administrative_area_level_2');
  return {
    label: fullAddress.split(',')[0]?.trim() || street || area || city || 'Selected location',
    fullAddress: fullAddress || [street, area, city].filter(Boolean).join(', '),
    street,
    area,
    city,
    state: component(components, 'administrative_area_level_1'),
    pincode: component(components, 'postal_code'),
    latitude: lat,
    longitude: lng,
  };
}

/**
 * Address search and reverse geocoding through Google's Geocoding API. The API key stays on the
 * server; results are cached and each user is rate-limited so the app cannot run up provider cost.
 */
@Injectable()
export class GeocodingService {
  private readonly logger = new Logger(GeocodingService.name);
  private readonly cache = new Map<string, { at: number; results: GeocodedAddress[] }>();
  private readonly calls = new Map<string, number[]>();

  async search(userId: string, query: unknown) {
    const q = text(query).replace(/\s+/g, ' ');
    if (q.length < 2 || q.length > 200) throw new BadRequestException('Enter 2 to 200 characters to search for an address');
    return this.lookup(userId, `search:${q.toLowerCase()}`, {
      address: q, components: 'country:IN', region: 'in', language: 'en',
    });
  }

  async reverse(userId: string, latitude: unknown, longitude: unknown) {
    const lat = Number(latitude);
    const lng = Number(longitude);
    if (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) {
      throw new BadRequestException('A valid latitude and longitude are required');
    }
    // About 11 m of precision: nearby GPS fixes share one cached lookup.
    const [rLat, rLng] = [lat.toFixed(4), lng.toFixed(4)];
    const [first] = await this.lookup(userId, `reverse:${rLat},${rLng}`, { latlng: `${rLat},${rLng}`, language: 'en' });
    return first ? { ...first, latitude: lat, longitude: lng } : null;
  }

  private async lookup(userId: string, cacheKey: string, params: Record<string, string>) {
    const cached = this.cache.get(cacheKey);
    if (cached && Date.now() - cached.at < cacheTtlMs) return cached.results;

    const key = process.env.GOOGLE_GEOCODING_API_KEY?.trim();
    if (!key || /^(YOUR_|your_)/.test(key)) throw new ServiceUnavailableException('Address search is not configured');
    this.throttle(userId);

    let body: Record<string, unknown>;
    try {
      const response = await fetch(`${endpoint}?${new URLSearchParams({ ...params, key })}`, {
        signal: AbortSignal.timeout(requestTimeoutMs),
      });
      body = await response.json() as Record<string, unknown>;
    } catch {
      this.logger.warn('Geocoding request failed');
      throw new ServiceUnavailableException('Address search is temporarily unavailable');
    }
    if (body.status !== 'OK' && body.status !== 'ZERO_RESULTS') {
      this.logger.warn(`Geocoding returned ${String(body.status)}`);
      throw new ServiceUnavailableException('Address search is temporarily unavailable');
    }
    const results = (Array.isArray(body.results) ? body.results as Result[] : [])
      .map(normalize).filter((r): r is GeocodedAddress => !!r).slice(0, maxResults);

    this.cache.delete(cacheKey);
    this.cache.set(cacheKey, { at: Date.now(), results });
    if (this.cache.size > cacheEntries) this.cache.delete(this.cache.keys().next().value as string);
    return results;
  }

  private throttle(userId: string) {
    const now = Date.now();
    const recent = (this.calls.get(userId) ?? []).filter((at) => now - at < 60_000);
    if (recent.length >= userCallsPerMinute) {
      throw new HttpException('Too many address searches. Wait a moment and try again.', HttpStatus.TOO_MANY_REQUESTS);
    }
    recent.push(now);
    this.calls.set(userId, recent);
  }
}
