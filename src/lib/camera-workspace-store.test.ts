import { describe, expect, it } from 'vitest';
import { MAX_SAVED_AREAS, MAX_SAVED_ROUTES, canAddSavedArea, canAddSavedRoute } from './camera-workspace-store';

describe('camera workspace saved history limits', () => {
  it('keeps a practical route history without permitting unbounded storage', () => {
    expect(MAX_SAVED_ROUTES).toBe(50);
    expect(canAddSavedRoute(49)).toBe(true);
    expect(canAddSavedRoute(50)).toBe(false);
    expect(canAddSavedRoute(-1)).toBe(false);
  });

  it('keeps a practical area history without permitting unbounded storage', () => {
    expect(MAX_SAVED_AREAS).toBe(20);
    expect(canAddSavedArea(19)).toBe(true);
    expect(canAddSavedArea(20)).toBe(false);
    expect(canAddSavedArea(-1)).toBe(false);
  });
});
