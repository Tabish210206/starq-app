import { HttpException, ServiceUnavailableException } from '@nestjs/common';
import { GeocodingService } from './geocoding.service';

const sector18 = {
  formatted_address: 'Atta Market, Sector 18, Noida, Uttar Pradesh 201301, India',
  geometry: { location: { lat: 28.5708, lng: 77.3261 } },
  address_components: [
    { long_name: 'Atta Market', types: ['route'] },
    { long_name: 'Sector 18', types: ['sublocality_level_1', 'sublocality'] },
    { long_name: 'Noida', types: ['locality', 'political'] },
    { long_name: 'Uttar Pradesh', types: ['administrative_area_level_1'] },
    { long_name: '201301', types: ['postal_code'] },
  ],
};

describe('GeocodingService', () => {
  const previousKey = process.env.GOOGLE_GEOCODING_API_KEY;
  let fetchMock: jest.Mock;
  let service: GeocodingService;

  function respond(body: unknown) {
    fetchMock.mockResolvedValueOnce({ json: async () => body });
  }

  beforeEach(() => {
    process.env.GOOGLE_GEOCODING_API_KEY = 'server-test-key';
    fetchMock = jest.fn();
    global.fetch = fetchMock as unknown as typeof fetch;
    service = new GeocodingService();
  });

  afterAll(() => {
    if (previousKey === undefined) delete process.env.GOOGLE_GEOCODING_API_KEY;
    else process.env.GOOGLE_GEOCODING_API_KEY = previousKey;
  });

  it('searches India-restricted addresses with the server key and returns the app address shape', async () => {
    respond({ status: 'OK', results: [sector18] });
    const results = await service.search('user-1', '  sector   18 noida ');
    expect(results).toEqual([{
      label: 'Atta Market', fullAddress: 'Atta Market, Sector 18, Noida, Uttar Pradesh 201301',
      street: 'Atta Market', area: 'Sector 18', city: 'Noida', state: 'Uttar Pradesh', pincode: '201301',
      latitude: 28.5708, longitude: 77.3261,
    }]);
    const url = new URL(fetchMock.mock.calls[0][0]);
    expect(url.origin + url.pathname).toBe('https://maps.googleapis.com/maps/api/geocode/json');
    expect(Object.fromEntries(url.searchParams)).toMatchObject({
      address: 'sector 18 noida', components: 'country:IN', key: 'server-test-key',
    });
  });

  it('serves repeated searches and nearby GPS fixes from the cache', async () => {
    respond({ status: 'OK', results: [sector18] });
    await service.search('user-1', 'Sector 18');
    await service.search('user-2', 'sector 18');
    respond({ status: 'OK', results: [sector18] });
    const first = await service.reverse('user-1', '28.57081', '77.32612');
    const second = await service.reverse('user-1', 28.57083, 77.32614);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(new URL(fetchMock.mock.calls[1][0]).searchParams.get('latlng')).toBe('28.5708,77.3261');
    expect(first).toMatchObject({ city: 'Noida', latitude: 28.57081, longitude: 77.32612 });
    expect(second).toMatchObject({ latitude: 28.57083, longitude: 77.32614 });
  });

  it('returns no results for ZERO_RESULTS and null for an unknown location', async () => {
    respond({ status: 'ZERO_RESULTS', results: [] });
    expect(await service.search('user-1', 'nowhere at all')).toEqual([]);
    respond({ status: 'ZERO_RESULTS', results: [] });
    expect(await service.reverse('user-1', 0, 0)).toBeNull();
  });

  it.each(['REQUEST_DENIED', 'OVER_QUERY_LIMIT'])('reports %s as unavailable without exposing the key', async (status) => {
    respond({ status, error_message: 'key server-test-key is invalid' });
    const error = await service.search('user-1', 'Sector 62').catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ServiceUnavailableException);
    expect(JSON.stringify((error as HttpException).getResponse())).not.toContain('server-test-key');
  });

  it('refuses to call Google without a configured key', async () => {
    process.env.GOOGLE_GEOCODING_API_KEY = 'YOUR_GOOGLE_GEOCODING_API_KEY';
    await expect(service.search('user-1', 'Sector 62')).rejects.toThrow('not configured');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('validates input and rate-limits each user', async () => {
    await expect(service.search('user-1', 'a')).rejects.toThrow(/2 to 200/);
    await expect(service.reverse('user-1', 'abc', 77)).rejects.toThrow(/latitude/);
    fetchMock.mockImplementation(async () => ({ json: async () => ({ status: 'ZERO_RESULTS', results: [] }) }));
    for (let i = 0; i < 30; i++) await service.search('user-1', `query ${i}`);
    await expect(service.search('user-1', 'one more')).rejects.toThrow(/Too many/);
    await expect(service.search('user-2', 'one more')).resolves.toEqual([]);
  });
});
