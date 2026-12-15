import { describe, it, expect } from 'vitest';
import { setEaterSpot, getEaterSpot, subscribeEaterSpot } from '../eaterSpot.js';

describe('eaterSpot', () => {
  it('publishes a pose and notifies subscribers', () => {
    let hits = 0;
    const stop = subscribeEaterSpot(() => { hits += 1; });
    setEaterSpot({ x: 800, y: 360, size: 100, visible: true });
    expect(getEaterSpot()).toEqual({ x: 800, y: 360, size: 100, visible: true });
    expect(hits).toBe(1);
    setEaterSpot({ x: 800, y: 360, size: 100, visible: true });
    expect(hits).toBe(1);
    stop();
  });
});
