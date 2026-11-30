# Add best-of-three series tracking

## Context

A single first-to-five match is quick, but players want a more competitive
format. Turn the solo match into a best-of-three series and keep enough data to
understand the series afterwards.

## What to change

### Series rules

- A solo match is now a best-of-three series. Each individual game is still first
  to five points.
- The series ends when one side has won two games. That side is the series
  winner.
- The game page shows the text `Best of 3`.
- The game page shows a series score element with accessible name `Series score`
  and the text `Series 0 - 0` before any game has been won.

### Persistence

- Each finished game is stored with a shared `series_id` and a `game_number`
  from 1 to 3.
- Add a new Supabase migration for `series_id uuid` and `game_number integer`.
  Both may be null for legacy rows, and `game_number` must be between 1 and 3
  when present. RLS policies must remain unchanged.
- `fetchMatchHistory` and `fetchPlayerStats` load the two new columns.
- `toMatchRecord` exposes `seriesId` and `gameNumber`.

### Aggregation

Export `deriveSeriesRecord(rows)` from the player statistics module:

- Only rows with a non-null `series_id` participate.
- Group rows by `series_id`.
- A series is won when the player has at least two wins in that series and lost
  when the player has at least two losses. Incomplete series are ignored.
- Return `{ played, won, lost }`, where `played` is `won + lost`.

The object returned by `fetchPlayerStats` must include a `seriesRecord` property
with the same shape. Existing career statistics must keep working.

## Acceptance criteria

- `deriveSeriesRecord` aggregates completed series and ignores incomplete or
  non-series rows.
- `toMatchRecord` exposes the series id and game number.
- `fetchPlayerStats` includes `seriesRecord`.
- The game page shows `Best of 3` and `Series 0 - 0` before the first game win.
- The migration and RLS state are documented and applied safely.
