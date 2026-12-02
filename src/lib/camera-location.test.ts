import { describe, expect, it } from 'vitest';
import { parseMapLocation } from './camera-location';

describe('parseMapLocation', () => {
  it('accepts a plain coordinate pair', () => {
    expect(parseMapLocation('-33.9608, 25.6022')).toEqual({ lat: -33.9608, lng: 25.6022 });
  });

  it('reads coordinates from Google Maps viewport URLs', () => {
    expect(parseMapLocation('https://www.google.com/maps/@-33.9608,25.6022,14z')).toEqual({ lat: -33.9608, lng: 25.6022 });
  });

  it('reads coordinates from Google Maps query URLs', () => {
    expect(parseMapLocation('https://www.google.com/maps?q=-33.9608%2C25.6022')).toEqual({ lat: -33.9608, lng: 25.6022 });
  });

  it('reads coordinates from place-detail URLs', () => {
    expect(parseMapLocation('https://www.google.com/maps/place/example/!3d-33.9608!4d25.6022')).toEqual({ lat: -33.9608, lng: 25.6022 });
  });

  it('rejects invalid and coordinate-free links', () => {
    expect(parseMapLocation('91, 200')).toBeNull();
    expect(parseMapLocation('https://maps.app.goo.gl/short')).toBeNull();
    expect(parseMapLocation('')).toBeNull();
  });
});
