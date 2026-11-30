import { describe, expect, it } from 'vitest';
import * as playerStatsModule from './playerStats';
import type { PlayerStatRow } from './playerStats';

interface HeadToHead {
  matches: number;
  wins: number;
  losses: number;
  winRate: number;
  pointsFor: number;
  pointsAgainst: number;
}

const moduleWithHeadToHead = playerStatsModule as unknown as {
  deriveHeadToHead?: (rows: PlayerStatRow[], opponent: string) => HeadToHead;
};

type Row = PlayerStatRow & { opponent: string };

function row(opponent: string, score: number, opponentScore: number): Row {
  return {
    username: 'TestPlayer',
    score,
    opponent,
    opponent_score: opponentScore,
    mode: 'Friendly',
    created_at: '2026-01-01T00:00:00.000Z',
  };
}

describe('deriveHeadToHead', () => {
  it('is exported by the player statistics module', () => {
    expect(moduleWithHeadToHead.deriveHeadToHead).toBeTypeOf('function');
  });

  it('summarises only the matches against the requested opponent', () => {
    const result = moduleWithHeadToHead.deriveHeadToHead?.(
      [
        row('SmashKing', 5, 2),
        row('SmashKing', 3, 5),
        row('SmashKing', 5, 4),
        row('SpinMaster', 5, 0),
      ],
      'SmashKing',
    );

    expect(result).toEqual({
      matches: 3,
      wins: 2,
      losses: 1,
      winRate: 67,
      pointsFor: 13,
      pointsAgainst: 11,
    });
  });

  it('returns zeroed values when the opponent was never played', () => {
    const result = moduleWithHeadToHead.deriveHeadToHead?.(
      [row('SmashKing', 5, 2)],
      'SpinMaster',
    );

    expect(result).toEqual({
      matches: 0,
      wins: 0,
      losses: 0,
      winRate: 0,
      pointsFor: 0,
      pointsAgainst: 0,
    });
  });
});
