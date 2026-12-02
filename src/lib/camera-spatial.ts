import { haversine, type LngLat } from './geo';

/**
 * Shared, deterministic spatial intelligence for OSIRIS camera experiences.
 *
 * This module deliberately does not infer image capture time from catalogue
 * refreshes or browser image loads. A camera's location can be known while the
 * age of the image remains unknown; those are separate facts.
 */

export interface SpatialCamera {
  id: string | number;
  lat: number;
  lng: number;
  name?: string;
  source?: string;
  country?: string;
  city?: string;
  feed_url?: string;
  stream_url?: string;
  external_url?: string;
  stream_type?: string;
  /** Capture time supplied by the camera/source, in Unix milliseconds. */
  imageTimestamp?: number | null;
  /** Time OSIRIS fetched the image, if explicitly measured. */
  imageFetchedAt?: number | null;
}

export type ImageFreshness = 'recent' | 'delayed' | 'stale' | 'very-stale' | 'unknown';

export interface LocatedCamera<T extends SpatialCamera = SpatialCamera> {
  camera: T;
  distanceKm: number;
}

export interface RouteCamera<T extends SpatialCamera = SpatialCamera> extends LocatedCamera<T> {
  distanceAlongRouteKm: number;
  offsetFromRouteKm: number;
}

export interface RouteCoverage<T extends SpatialCamera = SpatialCamera> {
  routeLengthKm: number;
  cameras: RouteCamera<T>[];
  largestCameraGapKm: number;
  camerasPer100Km: number;
  /** Count of cameras with a source-captured image inside the recent window; null if timestamps are incomplete. */
  recentCameras: number | null;
  /** Share of cameras with a source-captured image inside the recent window; null if timestamps are incomplete. */
  recentCameraPercent: number | null;
}

const MINUTE = 60_000;

export function validCameraCoordinate(camera: Pick<SpatialCamera, 'lat' | 'lng'> | null | undefined): boolean {
  return !!camera &&
    Number.isFinite(camera.lat) &&
    Number.isFinite(camera.lng) &&
    camera.lat >= -90 && camera.lat <= 90 &&
    camera.lng >= -180 && camera.lng <= 180;
}

function uniqueValidCameras<T extends SpatialCamera>(cameras: readonly T[]): T[] {
  const seen = new Set<string>();
  const unique: T[] = [];
  for (const camera of cameras) {
    const id = String(camera?.id ?? '').trim();
    if (!id || !validCameraCoordinate(camera) || seen.has(id)) continue;
    seen.add(id);
    unique.push(camera);
  }
  return unique;
}

export function imageFreshness(imageTimestamp: number | null | undefined, now = Date.now()): ImageFreshness {
  if (typeof imageTimestamp !== 'number' || !Number.isFinite(imageTimestamp) || imageTimestamp > now + 60_000) return 'unknown';
  const age = Math.max(0, now - imageTimestamp!);
  if (age < 2 * MINUTE) return 'recent';
  if (age < 10 * MINUTE) return 'delayed';
  if (age < 30 * MINUTE) return 'stale';
  return 'very-stale';
}

export function nearestCameras<T extends SpatialCamera>(
  cameras: readonly T[],
  centre: LngLat,
  radiusKm = Infinity,
  limit = Infinity,
): LocatedCamera<T>[] {
  if (!Number.isFinite(centre[0]) || !Number.isFinite(centre[1]) ||
      centre[0] < -180 || centre[0] > 180 || centre[1] < -90 || centre[1] > 90 ||
      radiusKm < 0 || limit <= 0) return [];
  return uniqueValidCameras(cameras)
    .map(camera => ({ camera, distanceKm: haversine(centre, [camera.lng, camera.lat]) }))
    .filter(item => item.distanceKm <= radiusKm)
    .sort((a, b) => a.distanceKm - b.distanceKm || String(a.camera.id).localeCompare(String(b.camera.id)))
    .slice(0, Number.isFinite(limit) ? Math.floor(limit) : undefined);
}

function pointOnSegment(point: LngLat, a: LngLat, b: LngLat, epsilon = 1e-9): boolean {
  const cross = (point[1] - a[1]) * (b[0] - a[0]) - (point[0] - a[0]) * (b[1] - a[1]);
  if (Math.abs(cross) > epsilon) return false;
  const dot = (point[0] - a[0]) * (b[0] - a[0]) + (point[1] - a[1]) * (b[1] - a[1]);
  const lengthSq = (b[0] - a[0]) ** 2 + (b[1] - a[1]) ** 2;
  if (lengthSq <= epsilon * epsilon) {
    const dx = point[0] - a[0], dy = point[1] - a[1];
    return dx * dx + dy * dy <= epsilon * epsilon;
  }
  return dot >= -epsilon && dot <= lengthSq + epsilon;
}

/** Ray casting with polygon boundaries counted as inside. Coordinates are [lng, lat]. */
function orientation(a: LngLat, b: LngLat, c: LngLat): number {
  return (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
}

function onSegment(a: LngLat, b: LngLat, p: LngLat): boolean {
  const epsilon = 1e-12;
  return Math.abs(orientation(a, b, p)) <= epsilon &&
    p[0] >= Math.min(a[0], b[0]) - epsilon && p[0] <= Math.max(a[0], b[0]) + epsilon &&
    p[1] >= Math.min(a[1], b[1]) - epsilon && p[1] <= Math.max(a[1], b[1]) + epsilon;
}

function segmentsIntersect(a: LngLat, b: LngLat, c: LngLat, d: LngLat): boolean {
  const o1 = orientation(a, b, c), o2 = orientation(a, b, d);
  const o3 = orientation(c, d, a), o4 = orientation(c, d, b);
  if (((o1 > 0 && o2 < 0) || (o1 < 0 && o2 > 0)) &&
      ((o3 > 0 && o4 < 0) || (o3 < 0 && o4 > 0))) return true;
  return (o1 === 0 && onSegment(a, b, c)) || (o2 === 0 && onSegment(a, b, d)) ||
    (o3 === 0 && onSegment(c, d, a)) || (o4 === 0 && onSegment(c, d, b));
}

/** Reject malformed, repeated-vertex, and self-crossing area boundaries. */
export function isSimpleRing(ring: readonly LngLat[]): boolean {
  const points = ring.length > 1 && ring[0][0] === ring[ring.length - 1][0] &&
    ring[0][1] === ring[ring.length - 1][1] ? ring.slice(0, -1) : [...ring];
  if (points.length < 3 || points.some(point =>
    !Array.isArray(point) || !Number.isFinite(point[0]) || !Number.isFinite(point[1]) ||
    point[0] < -180 || point[0] > 180 || point[1] < -90 || point[1] > 90)) return false;
  const keys = new Set(points.map(point => point[0] + ',' + point[1]));
  if (keys.size !== points.length) return false;
  for (let i = 0; i < points.length; i++) {
    const next = points[(i + 1) % points.length];
    if (points[i][0] === next[0] && points[i][1] === next[1]) return false;
  }
  for (let i = 0; i < points.length; i++) {
    const a = points[i], b = points[(i + 1) % points.length];
    for (let j = i + 1; j < points.length; j++) {
      if (j === i || j === (i + 1) % points.length || i === (j + 1) % points.length) continue;
      if (segmentsIntersect(a, b, points[j], points[(j + 1) % points.length])) return false;
    }
  }
  return true;
}

export function pointInCameraArea(point: LngLat, ring: readonly LngLat[]): boolean {
  const vertices = ring.length > 3 && ring[0][0] === ring[ring.length - 1][0] &&
    ring[0][1] === ring[ring.length - 1][1] ? ring.slice(0, -1) : ring;
  if (vertices.length < 3 || !point.every(Number.isFinite)) return false;
  let inside = false;
  for (let i = 0, j = vertices.length - 1; i < vertices.length; j = i++) {
    const a = vertices[j], b = vertices[i];
    if (pointOnSegment(point, a, b)) return true;
    const crosses = (b[1] > point[1]) !== (a[1] > point[1]) &&
      point[0] < ((a[0] - b[0]) * (point[1] - b[1])) / (a[1] - b[1]) + b[0];
    if (crosses) inside = !inside;
  }
  return inside;
}

function projectToSegment(point: LngLat, start: LngLat, end: LngLat) {
  const meanLat = (point[1] + start[1] + end[1]) / 3 * Math.PI / 180;
  const scaleX = Math.cos(meanLat);
  const dx = (end[0] - start[0]) * scaleX;
  const dy = end[1] - start[1];
  const px = (point[0] - start[0]) * scaleX;
  const py = point[1] - start[1];
  const lengthSq = dx * dx + dy * dy;
  const t = lengthSq === 0 ? 0 : Math.max(0, Math.min(1, (px * dx + py * dy) / lengthSq));
  const projected: LngLat = [
    start[0] + (end[0] - start[0]) * t,
    start[1] + (end[1] - start[1]) * t,
  ];
  return { t, projected, offsetKm: haversine(point, projected) };
}

function validRoute(route: readonly LngLat[]): LngLat[] {
  if (route.length < 2 || route.some(p => !Array.isArray(p) || p.length < 2 ||
    !Number.isFinite(p[0]) || !Number.isFinite(p[1]) ||
    p[0] < -180 || p[0] > 180 || p[1] < -90 || p[1] > 90)) return [];
  return [...route];
}

/** Project each camera onto the nearest route segment, then sort in travel direction. */
export function camerasAlongRoute<T extends SpatialCamera>(
  cameras: readonly T[],
  coordinates: readonly LngLat[],
  corridorKm = 3,
): { routeLengthKm: number; cameras: RouteCamera<T>[] } {
  const route = validRoute(coordinates);
  if (route.length < 2 || corridorKm < 0) return { routeLengthKm: 0, cameras: [] };

  const segmentLengths: number[] = [];
  const cumulative: number[] = [0];
  for (let i = 1; i < route.length; i++) {
    const length = haversine(route[i - 1], route[i]);
    segmentLengths.push(length);
    cumulative.push(cumulative[cumulative.length - 1] + length);
  }
  const routeLengthKm = cumulative[cumulative.length - 1];
  if (routeLengthKm === 0) return { routeLengthKm: 0, cameras: [] };

  const results: RouteCamera<T>[] = [];
  for (const camera of uniqueValidCameras(cameras)) {
    const point: LngLat = [camera.lng, camera.lat];
    let best: RouteCamera<T> | null = null;
    for (let i = 0; i < segmentLengths.length; i++) {
      const projection = projectToSegment(point, route[i], route[i + 1]);
      if (!best || projection.offsetKm < best.offsetFromRouteKm) {
        best = {
          camera,
          distanceKm: projection.offsetKm,
          offsetFromRouteKm: projection.offsetKm,
          distanceAlongRouteKm: cumulative[i] + projection.t * segmentLengths[i],
        };
      }
    }
    if (best && best.offsetFromRouteKm <= corridorKm) results.push(best);
  }
  results.sort((a, b) => a.distanceAlongRouteKm - b.distanceAlongRouteKm ||
    a.offsetFromRouteKm - b.offsetFromRouteKm || String(a.camera.id).localeCompare(String(b.camera.id)));
  return { routeLengthKm, cameras: results };
}

export function camerasInArea<T extends SpatialCamera>(
  cameras: readonly T[],
  ring: readonly LngLat[],
  outsideNearKm = 5,
) {
  if (!isSimpleRing(ring) || !Number.isFinite(outsideNearKm) || outsideNearKm < 0) return { inside: [] as T[], nearOutside: [] as LocatedCamera<T>[], nearestOutside: [] as LocatedCamera<T>[] };
  const inside: T[] = [];
  const nearOutside: LocatedCamera<T>[] = [];
  const outside: LocatedCamera<T>[] = [];
  const closedRing = ring[0][0] === ring[ring.length - 1][0] && ring[0][1] === ring[ring.length - 1][1]
    ? [...ring]
    : [...ring, ring[0]];
  const boundarySegments = closedRing.slice(1).map((point, i) => [closedRing[i], point] as const);
  for (const camera of uniqueValidCameras(cameras)) {
    const point: LngLat = [camera.lng, camera.lat];
    if (pointInCameraArea(point, ring)) {
      inside.push(camera);
      continue;
    }
    let distanceKm = Infinity;
    for (const [a, b] of boundarySegments) {
      distanceKm = Math.min(distanceKm, projectToSegment(point, a, b).offsetKm);
    }
    const located = { camera, distanceKm };
    outside.push(located);
    if (distanceKm <= outsideNearKm) nearOutside.push(located);
  }
  const byDistance = (a: LocatedCamera<T>, b: LocatedCamera<T>) =>
    a.distanceKm - b.distanceKm || String(a.camera.id).localeCompare(String(b.camera.id));
  nearOutside.sort(byDistance);
  outside.sort(byDistance);
  return { inside, nearOutside, nearestOutside: outside.slice(0, 4) };
}

/** Summarise real camera positions; gaps include route endpoints. */
export function routeCoverage<T extends SpatialCamera>(
  route: readonly LngLat[],
  cameras: readonly T[],
  now = Date.now(),
  recentWithinMs = 10 * MINUTE,
  corridorKm = 3,
): RouteCoverage<T> {
  const ordered = camerasAlongRoute(cameras, route, corridorKm);
  const positions = [0, ...ordered.cameras.map(c => c.distanceAlongRouteKm), ordered.routeLengthKm]
    .sort((a, b) => a - b);
  let largestCameraGapKm = 0;
  for (let i = 1; i < positions.length; i++) {
    largestCameraGapKm = Math.max(largestCameraGapKm, positions[i] - positions[i - 1]);
  }

  const allHaveCaptureTimes = ordered.cameras.length > 0 &&
    ordered.cameras.every(c => typeof c.camera.imageTimestamp === 'number' && Number.isFinite(c.camera.imageTimestamp));
  const recentCameras = allHaveCaptureTimes
    ? ordered.cameras.filter(c => now >= c.camera.imageTimestamp! && now - c.camera.imageTimestamp! <= recentWithinMs).length
    : null;
  const recentCameraPercent = recentCameras === null
    ? null
    : recentCameras / ordered.cameras.length * 100;

  return {
    routeLengthKm: ordered.routeLengthKm,
    cameras: ordered.cameras,
    largestCameraGapKm,
    camerasPer100Km: ordered.routeLengthKm > 0 ? ordered.cameras.length / ordered.routeLengthKm * 100 : 0,
    recentCameras,
    recentCameraPercent,
  };
}
