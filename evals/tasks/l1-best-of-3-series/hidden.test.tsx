import { screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { fetchPlayerStats } from '../data/matches';
import { toMatchRecord } from '../lib/matchHistory';
import * as playerStatsModule from '../lib/playerStats';
import type { PlayerStatRow } from '../lib/playerStats';
import {
  createUsersQuery,
  supabaseMock,
  TEST_PROFILE,
} from '../test/supabaseMock';
import { loginAsUser, navigateTo, renderApp } from '../test/testUtils';

vi.mock('../lib/supabase', async () => {
  const { supabaseMock } = await import('../test/supabaseMock');
  return { supabase: supabaseMock };
});

interface SeriesRecord {
  played: number;
  won: number;
  lost: number;
}

type SeriesRow = PlayerStatRow & {
  opponent: string;
  series_id: string | null;
};

const moduleWithSeries = playerStatsModule as unknown as {
  deriveSeriesRecord?: (rows: SeriesRow[]) => SeriesRecord;
};

const baseRow = {
  id: 'game-1',
  username: TEST_PROFILE.username,
  score: 5,
  opponent: 'SmashKing',
  opponent_score: 2,
  mode: 'Friendly',
  created_at: '2026-11-14T12:00:00.000Z',
};

function seriesRow(
  seriesId: string | null,
  score: number,
  opponentScore: number,
): SeriesRow {
  return {
    username: TEST_PROFILE.username,
    score,
    opponent: 'SmashKing',
    opponent_score: opponentScore,
    mode: 'Friendly',
    created_at: '2026-11-14T12:00:00.000Z',
    series_id: seriesId,
  };
}

describe('best-of-three series tracking', () => {
  it('aggregates completed series and ignores incomplete or non-series rows', () => {
    expect(moduleWithSeries.deriveSeriesRecord).toBeTypeOf('function');

    const record = moduleWithSeries.deriveSeriesRecord?.([
      seriesRow('series-a', 5, 2),
      seriesRow('series-a', 5, 3),
      seriesRow('series-b', 2, 5),
      seriesRow('series-b', 3, 5),
      seriesRow('series-c', 5, 2),
      seriesRow(null, 5, 0),
    ]);

    expect(record).toEqual({ played: 2, won: 1, lost: 1 });
  });

  it('maps series metadata onto match records', () => {
    const seriesMatch = {
      ...baseRow,
      series_id: 'series-a',
      game_number: 2,
    };
    const record = toMatchRecord(seriesMatch);

    expect((record as { seriesId?: string }).seriesId).toBe('series-a');
    expect((record as { gameNumber?: number }).gameNumber).toBe(2);
  });

  it('includes the series record in player statistics', async () => {
    supabaseMock.from.mockReturnValue(
      createUsersQuery({
        list: {
          data: [
            seriesRow('series-a', 5, 2),
            seriesRow('series-a', 5, 4),
            seriesRow(null, 3, 5),
          ],
          error: null,
        },
      }),
    );

    const stats = await fetchPlayerStats(TEST_PROFILE.username);

    expect((stats as { seriesRecord?: SeriesRecord }).seriesRecord).toEqual({
      played: 1,
      won: 1,
      lost: 0,
    });
  });

  it('labels the match as a best-of-three series on the game page', async () => {
    renderApp();
    await loginAsUser();
    navigateTo('Play');

    expect(screen.getByText('Best of 3')).toBeInTheDocument();
    expect(screen.getByText('Series 0 - 0')).toBeInTheDocument();
  });
});
