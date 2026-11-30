import { describe, expect, it } from 'vitest';
import * as playerStatsModule from './playerStats';

type Tier = 'Bronze' | 'Silver' | 'Gold' | 'Diamond';

const moduleWithTier = playerStatsModule as unknown as {
  getWinStreakTier?: (streak: number) => Tier;
};

describe('getWinStreakTier', () => {
  it('is exported by the player statistics module', () => {
    expect(moduleWithTier.getWinStreakTier).toBeTypeOf('function');
  });

  it('maps streak lengths to the documented tiers', () => {
    const getTier = moduleWithTier.getWinStreakTier;

    expect(getTier?.(-1)).toBe('Bronze');
    expect(getTier?.(0)).toBe('Bronze');
    expect(getTier?.(2)).toBe('Bronze');
    expect(getTier?.(3)).toBe('Silver');
    expect(getTier?.(4)).toBe('Silver');
    expect(getTier?.(5)).toBe('Gold');
    expect(getTier?.(6)).toBe('Gold');
    expect(getTier?.(7)).toBe('Diamond');
    expect(getTier?.(20)).toBe('Diamond');
  });
});
