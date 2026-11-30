import { screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { toMatchRecord } from '../lib/matchHistory';
import * as validationModule from '../lib/validation';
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

const moduleWithNormalizeTags = validationModule as unknown as {
  normalizeTags?: (input: string | string[] | null | undefined) => string[];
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

describe('match notes and tags', () => {
  it('exports the tag normaliser', () => {
    expect(moduleWithNormalizeTags.normalizeTags).toBeTypeOf('function');
  });

  it('trims, dedupes, drops invalid tags and caps at five', () => {
    const result = moduleWithNormalizeTags.normalizeTags?.(
      ' Ace, ace , ,Team Player,ThisTagIsWayTooLongToBeAllowed,Defense,Serve,Extra1,Extra2 ',
    );

    expect(result).toEqual([
      'Ace',
      'Team Player',
      'Defense',
      'Serve',
      'Extra1',
    ]);
  });

  it('maps notes and tags onto the match record', () => {
    const annotatedMatch = {
      ...baseRow,
      notes: '  Great comeback  ',
      tags: ['Ace', ' ace ', 'Defense'],
    };
    const record = toMatchRecord(annotatedMatch);

    expect((record as { notes?: string }).notes).toBe('Great comeback');
    expect((record as { tags?: string[] }).tags).toEqual(['Ace', 'Defense']);
  });

  it('shows notes and tags in the profile match history', async () => {
    renderApp();
    await loginAsUser();

    supabaseMock.from.mockReturnValue(
      createUsersQuery({
        list: {
          data: [
            {
              ...baseRow,
              notes: 'Great comeback',
              tags: ['Ace', 'Defense'],
            },
          ],
          error: null,
        },
      }),
    );

    navigateTo('Profile');

    const table = await screen.findByRole('table');

    expect(within(table).getByText('Great comeback')).toBeInTheDocument();
    expect(within(table).getByText('Ace')).toBeInTheDocument();
    expect(within(table).getByText('Defense')).toBeInTheDocument();
  });

  it('offers notes and tags inputs on the game page', async () => {
    renderApp();
    await loginAsUser();
    navigateTo('Play');

    expect(screen.getByLabelText('Match notes')).toBeInTheDocument();
    expect(screen.getByLabelText('Tags (comma separated)')).toBeInTheDocument();
  });
});
