export const MAX_SAVED_ROUTES = 50;
export const MAX_SAVED_AREAS = 20;

export function canAddSavedRoute(currentCount: number): boolean {
  return Number.isInteger(currentCount) && currentCount >= 0 && currentCount < MAX_SAVED_ROUTES;
}

export function canAddSavedArea(currentCount: number): boolean {
  return Number.isInteger(currentCount) && currentCount >= 0 && currentCount < MAX_SAVED_AREAS;
}
