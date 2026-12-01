import { screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { toMatchRecord } from '../lib/matchHistory';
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

const baseRow = {
  id: 'game-1',
  username: TEST_PROFILE.username,
  score: 5,
  opponent: 'SmashKing',
  opponent_score: 2,
  mode: 'Friendly',
  created_at: '2026-11-14T12:00:00.000Z',
};

describe('match difficulty', () => {
  it('maps the persisted difficulty onto the match record', () => {
    const hardRow = { ...baseRow, difficulty: 'Hard' };
    const record = toMatchRecord(hardRow);

    expect((record as { difficulty?: string }).difficulty).toBe('Hard');
  });

  it('normalises unknown difficulty values to Normal', () => {
    const unknownRow = { ...baseRow, difficulty: 'Impossible' };
    const record = toMatchRecord(unknownRow);

    expect((record as { difficulty?: string }).difficulty).toBe('Normal');
  });

  it('shows the difficulty column in the profile match history', async () => {
    renderApp();
    await loginAsUser();

    supabaseMock.from.mockReturnValue(
      createUsersQuery({
        list: {
          data: [
            { ...baseRow, id: 'game-1', difficulty: 'Hard' },
            {
              ...baseRow,
              id: 'game-2',
              mode: 'Ranked',
              difficulty: 'Easy',
            },
          ],
          error: null,
        },
      }),
    );

    navigateTo('Profile');

    const table = await screen.findByRole('table');

    expect(within(table).getByText('Difficulty')).toBeInTheDocument();
    expect(within(table).getByText('Hard')).toBeInTheDocument();
    expect(within(table).getByText('Easy')).toBeInTheDocument();
  });

  it('offers a difficulty selector on the game page', async () => {
    renderApp();
    await loginAsUser();
    navigateTo('Play');

    expect(screen.getByLabelText('Opponent difficulty')).toBeInTheDocument();
  });
});
