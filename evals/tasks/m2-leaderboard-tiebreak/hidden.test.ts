import { describe, expect, it } from 'vitest';
import { buildLeaderboard } from './leaderboard';

describe('leaderboard tie-breaking', () => {
  it('ranks the player with fewer losses first when points and wins are tied', () => {
    const entries = buildLeaderboard(
      [
        { username: 'Aaron', score: 5 },
        { username: 'Aaron', score: 5 },
        { username: 'Aaron', score: 0 },
        { username: 'Zoe', score: 5 },
        { username: 'Zoe', score: 5 },
      ],
      'Aaron',
    );

    expect(entries.map((entry) => entry.username)).toEqual(['Zoe', 'Aaron']);
    expect(entries[0]).toMatchObject({
      wins: 2,
      losses: 0,
      points: 10,
    });
    expect(entries[1]).toMatchObject({
      wins: 2,
      losses: 1,
      points: 10,
    });
  });

  it('still ranks higher points and then more wins first', () => {
    const entries = buildLeaderboard(
      [
        { username: 'Points', score: 5 },
        { username: 'Points', score: 5 },
        { username: 'Points', score: 4 },
        { username: 'Wins', score: 5 },
        { username: 'Wins', score: 5 },
        { username: 'Wins', score: 0 },
        { username: 'Wins', score: 0 },
        { username: 'Low', score: 4 },
      ],
      'Low',
    );

    expect(entries.map((entry) => entry.username)).toEqual([
      'Points',
      'Wins',
      'Low',
    ]);
  });

  it('falls back to ascending username when all other values are equal', () => {
    const entries = buildLeaderboard(
      [
        { username: 'Zoe', score: 5 },
        { username: 'Zoe', score: 0 },
        { username: 'Aaron', score: 5 },
        { username: 'Aaron', score: 0 },
      ],
      'Zoe',
    );

    expect(entries.map((entry) => entry.username)).toEqual(['Aaron', 'Zoe']);
  });
});
