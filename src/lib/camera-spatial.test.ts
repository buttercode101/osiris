import { describe, expect, it } from 'vitest';
import {
  camerasAlongRoute, camerasInArea, imageFreshness, nearestCameras,
  isSimpleRing, pointInCameraArea, routeCoverage, validCameraCoordinate,
  type SpatialCamera,
} from './camera-spatial';

const cam = (id: string, lat: number, lng: number, extra: Partial<SpatialCamera> = {}): SpatialCamera =>
  ({ id, lat, lng, ...extra });

describe('camera coordinate and image provenance', () => {
  it('accepts valid zero coordinates and rejects malformed/out-of-range coordinates', () => {
    expect(validCameraCoordinate(cam('zero', 0, 0))).toBe(true);
    expect(validCameraCoordinate(cam('bad', 91, 0))).toBe(false);
    expect(validCameraCoordinate(cam('bad', 0, Number.NaN))).toBe(false);
  });

  it('never treats a missing image capture timestamp as recent', () => {
    expect(imageFreshness(null, 1_000_000)).toBe('unknown');
    expect(imageFreshness(undefined, 1_000_000)).toBe('unknown');
    expect(imageFreshness(0, 1_000_000)).toBe('stale');
  });

  it('classifies source capture time independently of fetch time', () => {
    const now = 1_000_000;
    expect(imageFreshness(now - 60_000, now)).toBe('recent');
    expect(imageFreshness(now - 5 * 60_000, now)).toBe('delayed');
    expect(imageFreshness(now - 20 * 60_000, now)).toBe('stale');
    expect(imageFreshness(now - 45 * 60_000, now)).toBe('very-stale');
    expect(imageFreshness(now + 5 * 60_000, now)).toBe('unknown');
  });
});

describe('nearest cameras', () => {
  it('filters by radius and sorts by actual great-circle distance', () => {
    const found = nearestCameras([
      cam('far', 0, 1), cam('near', 0, 0.1), cam('invalid', 95, 0),
    ], [0, 0], 20);
    expect(found.map(x => x.camera.id)).toEqual(['near']);
    expect(found[0].distanceKm).toBeGreaterThan(10);
  });

  it('is deterministic when two cameras are equally distant', () => {
    const found = nearestCameras([cam('b', 0, -1), cam('a', 0, 1)], [0, 0]);
    expect(found.map(x => x.camera.id)).toEqual(['a', 'b']);
  });

  it('counts a repeated camera identity only once', () => {
    const found = nearestCameras([cam('same', 0, 0.1), cam('same', 0, 0.2)], [0, 0]);
    expect(found).toHaveLength(1);
  });
});

describe('area selection', () => {
  const ring: [number, number][] = [[0, 0], [2, 0], [2, 2], [0, 2], [0, 0]];

  it('includes points on the boundary and excludes points outside', () => {
    expect(pointInCameraArea([1, 1], ring)).toBe(true);
    expect(pointInCameraArea([2, 1], ring)).toBe(true);
    expect(pointInCameraArea([3, 1], ring)).toBe(false);
    expect(pointInCameraArea([0, 0], ring)).toBe(true);
    expect(pointInCameraArea([3, 1], ring.slice(0, -1))).toBe(false);
  });

  it('rejects self-crossing and repeated-vertex boundaries', () => {
    const bowTie: [number, number][] = [[0, 0], [2, 2], [0, 2], [2, 0], [0, 0]];
    const repeated: [number, number][] = [[0, 0], [2, 0], [1, 1], [2, 2], [0, 2], [1, 1], [0, 0]];
    expect(isSimpleRing(ring)).toBe(true);
    expect(isSimpleRing(bowTie)).toBe(false);
    expect(isSimpleRing(repeated)).toBe(false);
    expect(camerasInArea([cam('inside', 1, 1)], bowTie).inside).toEqual([]);
  });

  it('separates cameras inside the drawn area from nearby outside cameras', () => {
    const result = camerasInArea([cam('inside', 1, 1), cam('outside', 1, 2.01), cam('far', 1, 5)], ring, 2);
    expect(result.inside.map(x => x.id)).toEqual(['inside']);
    expect(result.nearOutside.map(x => x.camera.id)).toEqual(['outside']);
    expect(result.nearestOutside.map(x => x.camera.id)).toEqual(['outside', 'far']);
    const remote = camerasInArea([cam('remote', 1, 20)], ring, 2);
    expect(remote.nearOutside).toEqual([]);
    expect(remote.nearestOutside.map(x => x.camera.id)).toEqual(['remote']);
  });
});

describe('route projection and coverage', () => {
  const route: [number, number][] = [[0, 0], [1, 0], [2, 0]];

  it('orders cameras along travel direction, not by straight-line distance to origin', () => {
    const result = camerasAlongRoute([
      cam('later', 0.01, 1.5), cam('first', 0.01, 0.25), cam('off-route', 1, 1),
    ], route, 3);
    expect(result.cameras.map(x => x.camera.id)).toEqual(['first', 'later']);
    expect(result.cameras[0].distanceAlongRouteKm).toBeLessThan(result.cameras[1].distanceAlongRouteKm);
  });

  it('reverses the ordered sequence when the route direction reverses', () => {
    const cameras = [cam('west', 0, 0.25), cam('east', 0, 1.75)];
    const forward = camerasAlongRoute(cameras, route, 3).cameras.map(x => x.camera.id);
    const reverse = camerasAlongRoute(cameras, [...route].reverse(), 3).cameras.map(x => x.camera.id);
    expect(forward).toEqual(['west', 'east']);
    expect(reverse).toEqual(['east', 'west']);
  });

  it('counts only source-timestamped cameras in the recent sample metric', () => {
    const now = 1_000_000;
    const coverage = routeCoverage(route, [
      cam('recent', 0, 0.5, { imageTimestamp: now - 5 * 60_000 }),
      cam('stale', 0, 1.5, { imageTimestamp: now - 20 * 60_000 }),
    ], now);
    expect(coverage.recentCameras).toBe(1);
    expect(coverage.recentCameraPercent).toBe(50);
  });

  it('reports camera density and endpoint-inclusive largest gaps without inventing freshness', () => {
    const coverage = routeCoverage(route, [cam('a', 0, 0.5), cam('b', 0, 1.5)]);
    expect(coverage.routeLengthKm).toBeGreaterThan(200);
    expect(coverage.camerasPer100Km).toBeGreaterThan(0);
    expect(coverage.largestCameraGapKm).toBeGreaterThan(50);
    expect(coverage.recentCameraPercent).toBeNull();
  });

  it('rejects an invalid route vertex instead of silently bridging across it', () => {
    const result = camerasAlongRoute([cam('near', 0, 1)], [[0, 0], [Number.NaN, 1], [2, 0]], 3);
    expect(result.routeLengthKm).toBe(0);
    expect(result.cameras).toEqual([]);
  });

  it('does not count cameras outside the route corridor', () => {
    const result = camerasAlongRoute([cam('far', 1, 1)], route, 3);
    expect(result.cameras).toEqual([]);
  });
});
