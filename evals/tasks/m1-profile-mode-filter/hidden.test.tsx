import { fireEvent, screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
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

interface HistoryRow {
  id: string;
  username: string;
  score: number;
  opponent: string;
  opponent_score: number;
  mode: string;
  created_at: string;
}

function historyRow(
  id: string,
  opponent: string,
  mode: string,
  score = 5,
  opponentScore = 2,
): HistoryRow {
  return {
    id,
    username: TEST_PROFILE.username,
    score,
    opponent,
    opponent_score: opponentScore,
    mode,
    created_at: '2026-11-14T12:00:00.000Z',
  };
}

async function openProfileWithHistory(
  data: HistoryRow[],
): Promise<HTMLElement> {
  renderApp();
  await loginAsUser();
  supabaseMock.from.mockReturnValue(
    createUsersQuery({ list: { data, error: null } }),
  );
  navigateTo('Profile');

  return screen.findByRole('table');
}

describe('profile match mode filter', () => {
  it('filters the match history by mode', async () => {
    const table = await openProfileWithHistory([
      historyRow('game-1', 'SmashKing', 'Ranked'),
      historyRow('game-2', 'SpinMaster', 'Friendly'),
      historyRow('game-3', 'PaddlePro', 'Tournament', 2, 5),
      historyRow('game-4', 'SmashKing', 'Ranked'),
    ]);

    expect(within(table).getAllByText('SmashKing')).toHaveLength(2);

    const filter = await screen.findByLabelText('Filter by mode');

    fireEvent.change(filter, { target: { value: 'Ranked' } });

    expect(screen.getByText('2 matches')).toBeInTheDocument();
    expect(within(table).getAllByText('SmashKing')).toHaveLength(2);
    expect(within(table).queryByText('SpinMaster')).not.toBeInTheDocument();
    expect(within(table).queryByText('PaddlePro')).not.toBeInTheDocument();

    fireEvent.change(filter, { target: { value: 'Tournament' } });

    expect(within(table).getByText('PaddlePro')).toBeInTheDocument();
    expect(within(table).queryByText('SmashKing')).not.toBeInTheDocument();

    fireEvent.change(filter, { target: { value: 'all' } });

    expect(within(table).getAllByRole('row')).toHaveLength(5);
  });

  it('shows an empty message when no match uses the selected mode', async () => {
    await openProfileWithHistory([
      historyRow('game-1', 'SpinMaster', 'Friendly'),
    ]);

    const filter = await screen.findByLabelText('Filter by mode');

    fireEvent.change(filter, { target: { value: 'Ranked' } });

    expect(screen.getByText('No matches in this mode.')).toBeInTheDocument();
  });
});
