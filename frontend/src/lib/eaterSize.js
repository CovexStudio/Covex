// The desktop lockup grows a little each time it eats a fiat mark.
// Time does not change the size.

export const EATER_BASE_PX = 112;
export const EATER_MAX_PX = 280;
export const EATER_GROW_PER_EAT = 2;

export function eaterSizeAfterEats(eatenCount) {
  const n = Math.max(0, Math.floor(Number(eatenCount) || 0));
  return Math.min(EATER_MAX_PX, EATER_BASE_PX + n * EATER_GROW_PER_EAT);
}
