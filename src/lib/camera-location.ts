/**
 * Parse coordinates from plain pairs and full Google Maps URLs.
 * Short-link redirect expansion is intentionally not attempted in the browser.
 */
export function parseMapLocation(raw: string): { lat: number; lng: number } | null {
  const value = raw.trim();
  if (!value) return null;
  const patterns = [
    /@(-?\d+(?:\.\d+)?),\s*(-?\d+(?:\.\d+)?)/,
    /!3d(-?\d+(?:\.\d+)?)!4d(-?\d+(?:\.\d+)?)/,
    /^\s*(-?\d+(?:\.\d+)?)[,\s]+(-?\d+(?:\.\d+)?)\s*$/,
  ];
  const candidates = [value];
  try {
    const url = new URL(value);
    for (const key of ['q', 'query', 'll', 'center', 'destination']) {
      const candidate = url.searchParams.get(key);
      if (candidate) candidates.push(candidate);
    }
  } catch { /* Plain coordinate pairs are supported too. */ }
  for (const candidate of candidates) {
    for (const pattern of patterns) {
      const match = candidate.match(pattern);
      if (!match) continue;
      const lat = Number(match[1]), lng = Number(match[2]);
      if (Number.isFinite(lat) && Number.isFinite(lng) && Math.abs(lat) <= 90 && Math.abs(lng) <= 180) {
        return { lat, lng };
      }
    }
  }
  return null;
}
